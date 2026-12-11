'use strict';
// Push first, text second: a push that got through delays the text; it goes only if the person hasn't opened it.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const push = require('../src/push');
const delivery = require('../src/delivery');

let fx; let origPush;
before(async () => {
  ({ fx } = await h.start());
  origPush = push.sendPush;
  push.sendPush = async (userId) => (userId === fx.users.staff1.id ? 1 : 0);   // only Staff 1 has the app's notifications on
});
after(async () => { push.sendPush = origPush; await h.stop(); });

async function mkPost(fallback, title, source = 'domo', videoId = null) {
  const aud = JSON.stringify({ users: [fx.users.staff1.id, fx.users.staff2.id] });
  return (await h.db.one(
    `INSERT INTO posts(type,title,body,audience,deliver_push,deliver_sms,status,source,sms_fallback_min,video_id)
     VALUES('announcement',$1,'Body',$2,true,true,'scheduled',$4,$3,$5) RETURNING id`, [title, aud, fallback, source, videoId])).id;
}
const texts = async (postTitle) => (await h.db.many(
  `SELECT user_id FROM sms_outbox WHERE body LIKE $1 ORDER BY id`, ['%' + postTitle + '%'])).map((r) => r.user_id);

test('push now, text only the person without push; the other is texted after the wait', async () => {
  const id = await mkPost(30, 'Wait test');
  const r = await delivery.deliverPost(id);
  assert.equal(r.pushed, 1); assert.equal(r.texted, 1); assert.equal(r.text_later, 1);
  assert.deepEqual(await texts('Wait test'), [fx.users.staff2.id], 'only the no-push person is texted now');
  const early = await delivery.sendDueTexts(new Date(Date.now() + 10 * 60000));
  assert.equal(early.texted, 0, 'nothing before the wait is over');
  const late = await delivery.sendDueTexts(new Date(Date.now() + 26 * 3600000));   // past any quiet-hours hold
  assert.equal(late.texted, 1);
  assert.deepEqual(await texts('Wait test'), [fx.users.staff2.id, fx.users.staff1.id]);
  const again = await delivery.sendDueTexts(new Date(Date.now() + 27 * 3600000));
  assert.equal(again.texted, 0, 'never texted twice');
});

test('opening the post before the wait cancels the text', async () => {
  const id = await mkPost(30, 'Opened test');
  await delivery.deliverPost(id);
  await h.db.query('UPDATE post_recipients SET read_at=now() WHERE post_id=$1 AND user_id=$2', [id, fx.users.staff1.id]);
  const r = await delivery.sendDueTexts(new Date(Date.now() + 26 * 3600000));
  assert.equal(r.skipped, 1); assert.equal(r.texted, 0);
  assert.deepEqual(await texts('Opened test'), [fx.users.staff2.id], 'Staff 1 opened it, so no text');
});

test('fallback 0 = old behaviour: push and text together', async () => {
  const id = await mkPost(0, 'Zero test');
  const r = await delivery.deliverPost(id);
  assert.equal(r.texted, 2); assert.equal(r.text_later, 0);
});

test('Frontline default is 60 minutes when Domo sends none', async () => {
  const id = await mkPost(null, 'Default test');
  const r = await delivery.deliverPost(id);
  assert.equal(r.fallback_min, 60);
});

const FAR = () => new Date(Date.now() + 26 * 3600000);

test('starting the video counts as opened', async () => {
  const m = await h.db.one(`INSERT INTO media(kind,filename,mime,size,path) VALUES('video','x.mp4','video/mp4',1,'x.mp4') RETURNING id`);
  const v = await h.db.one(`INSERT INTO videos(title,kind,week,media_id) VALUES('V','monday',CURRENT_DATE,$1) RETURNING id`, [m ? m.id : null]);
  const id = await mkPost(30, 'Video test', 'domo', v.id);
  await delivery.deliverPost(id);
  await h.db.query('INSERT INTO video_views(video_id,user_id) VALUES($1,$2)', [v.id, fx.users.staff1.id]);
  const r = await delivery.sendDueTexts(FAR());
  assert.equal(r.skipped, 1); assert.deepEqual(await texts('Video test'), [fx.users.staff2.id]);
});

test('texting STOP after the push means no text later', async () => {
  const id = await mkPost(30, 'Stop test');
  await delivery.deliverPost(id);
  await h.db.query('UPDATE users SET sms_opt_out=true WHERE id=$1', [fx.users.staff1.id]);
  const r = await delivery.sendDueTexts(FAR());
  assert.equal(r.texted, 0); assert.deepEqual(await texts('Stop test'), [fx.users.staff2.id]);
  await h.db.query('UPDATE users SET sms_opt_out=false WHERE id=$1', [fx.users.staff1.id]);
  const left = await h.db.one('SELECT sms_due_at FROM post_recipients WHERE post_id=$1 AND user_id=$2', [id, fx.users.staff1.id]);
  assert.equal(left.sms_due_at, null, 'not retried');
});

test('a Twilio failure is retried, up to 3 tries', async () => {
  const sms = require('../src/sms'); const orig = sms.sendSms; let calls = 0;
  const id = await mkPost(30, 'Retry test');
  await delivery.deliverPost(id);
  sms.sendSms = async () => { calls++; return { status: 'failed' }; };
  try {
    for (let i = 0; i < 5; i++) await delivery.sendDueTexts(new Date(Date.now() + (26 + i) * 3600000));
  } finally { sms.sendSms = orig; }
  assert.equal(calls, 3, 'tried 3 times then gave up');
  const row = await h.db.one('SELECT sms_due_at, sms_tries FROM post_recipients WHERE post_id=$1 AND user_id=$2', [id, fx.users.staff1.id]);
  assert.equal(row.sms_tries, 3); assert.equal(row.sms_due_at, null);
});

test('quiet hours: a text due at night waits for 8am Chicago', async () => {
  const { chicagoParts } = require('../src/time');
  const at = (iso) => chicagoParts(delivery.textDueAt(new Date(iso), 60));
  const night = at('2026-12-11T03:30:00Z');   // 9:30pm Chicago + 60 min = 10:30pm -> next day 8:00
  assert.equal(night.hour, 8); assert.equal(night.minute, 0); assert.equal(night.date, '2026-12-11');
  const day = at('2026-12-11T16:00:00Z');     // 10am + 60 = 11am, unchanged
  assert.equal(day.hour, 11);
});

test('admin-composer posts keep push+text together unless the setting is set', async () => {
  const id = await mkPost(null, 'Composer test', 'app');
  const r = await delivery.deliverPost(id);
  assert.equal(r.fallback_min, 0); assert.equal(r.texted, 2);
  await h.db.setSetting('sms_fallback_min', '');
  const id2 = await mkPost(null, 'Blank setting', 'domo');
  assert.equal((await delivery.deliverPost(id2)).fallback_min, 60, 'blank setting = default, not 0');
  await h.db.setSetting('sms_fallback_min', '1.5');
  const id3 = await mkPost(null, 'Fraction setting', 'domo');
  try { assert.equal((await delivery.deliverPost(id3)).fallback_min, 2, 'rounded, no crash'); }
  finally { await h.db.query(`DELETE FROM settings WHERE key='sms_fallback_min'`); }
});

test('one broken scheduled post does not stop the others', async () => {
  const bad = (await h.db.one(`INSERT INTO posts(type,title,body,audience,deliver_push,deliver_sms,status,source) VALUES('announcement','Bad','B','{"regions":["x"]}',true,false,'scheduled','domo') RETURNING id`)).id;
  const org = require('../src/org'); const orig = org.resolveAudience;
  org.resolveAudience = async (a) => { if (a.regions) throw new Error('boom'); return orig(a); };
  const good = await mkPost(0, 'Good after bad');
  try { await delivery.sendDuePosts(); } finally { org.resolveAudience = orig; }
  assert.deepEqual((await texts('Good after bad')).length, 2);
  await h.db.query('DELETE FROM posts WHERE id=$1', [bad]);
});
