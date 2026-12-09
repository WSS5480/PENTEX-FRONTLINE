'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

let fx; let admin; let mgr; let staff; let videoId; let mediaId;
// A fake MP4: just needs the ftyp box header for type sniffing.
const fakeMp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(2000, 7)]);

before(async () => {
  ({ fx } = await h.start());
  admin = await h.login(fx.users.admin);
  mgr = await h.login(fx.users.mgr1);
  staff = await h.login(fx.users.staff1);
});
after(h.stop);

test('upload checks file type by content, not by header', async () => {
  const txt = await admin.post('/api/media?kind=video', Buffer.from('hello this is not a video at all'), { 'Content-Type': 'video/mp4' });
  assert.equal(txt.status, 415);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
  const wrongKind = await admin.post('/api/media?kind=video', png, { 'Content-Type': 'video/mp4' });
  assert.equal(wrongKind.status, 415);
  const img = await staff.post('/api/media?kind=image', png, { 'Content-Type': 'image/png' });
  assert.equal(img.status, 200);
  assert.equal(img.data.media.mime, 'image/png');
  const big = await staff.post('/api/media?kind=image', Buffer.concat([png, Buffer.alloc(11 * 1024 * 1024)]), { 'Content-Type': 'image/png' });
  assert.equal(big.status, 413);
});

test('upload + create video, published to the feed', async () => {
  const up = await admin.post('/api/media?kind=video', fakeMp4, { 'Content-Type': 'video/mp4', 'X-Filename': 'monday.mp4' });
  assert.equal(up.status, 200);
  mediaId = up.data.media.id;
  const v = await admin.post('/api/videos', { title: 'Monday Huddle', kind: 'monday', media_id: mediaId, publish: true, must_read: true });
  assert.equal(v.status, 200);
  videoId = v.data.video.id;
  const feed = await staff.get('/api/feed');
  assert.ok(feed.data.posts.some((p) => p.video_id === videoId && p.type === 'monday_video'));
});

test('streaming supports HTTP Range requests', async () => {
  const full = await staff.get(`/media/${mediaId}`);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  const part = await staff.get(`/media/${mediaId}`, { Range: 'bytes=0-99' });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 0-99/${fakeMp4.length}`);
  assert.equal(part.headers.get('content-length'), '100');
  const suffix = await staff.get(`/media/${mediaId}`, { Range: 'bytes=-10' });
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get('content-range'), `bytes ${fakeMp4.length - 10}-${fakeMp4.length - 1}/${fakeMp4.length}`);
  const bad = await staff.get(`/media/${mediaId}`, { Range: `bytes=${fakeMp4.length + 5}-` });
  assert.equal(bad.status, 416);
  assert.equal((await h.client().get(`/media/${mediaId}`)).status, 401, 'login required');
});

test('progress beacons: seconds accumulate (capped), pct never drops, completed at >= 90%', async () => {
  assert.equal((await staff.post(`/api/videos/${videoId}/open`)).status, 200);
  let r = await staff.post(`/api/videos/${videoId}/progress`, { position: 10, duration: 200, delta: 10 });
  assert.equal(r.data.pct, 5); assert.equal(r.data.completed, false);
  r = await staff.post(`/api/videos/${videoId}/progress`, { position: 100, duration: 200, delta: 500 });
  assert.equal(r.data.pct, 50);
  assert.equal(r.data.seconds_watched, 40, 'delta capped at 30s per beacon');
  r = await staff.post(`/api/videos/${videoId}/progress`, { position: 20, duration: 200, delta: 5 });
  assert.equal(r.data.pct, 50, 'seeking back does not lower pct');
  r = await staff.post(`/api/videos/${videoId}/progress`, { position: 179, duration: 200, delta: 10 });
  assert.equal(r.data.completed, false, '89.5% is not complete');
  r = await staff.post(`/api/videos/${videoId}/progress`, { position: 180, duration: 200, delta: 1 });
  assert.equal(r.data.completed, true, '90% completes');
  const row = await h.db.one('SELECT completed_at, pct FROM video_views WHERE video_id=$1 AND user_id=$2', [videoId, fx.users.staff1.id]);
  assert.ok(row.completed_at);
  const dur = await h.db.one('SELECT duration_sec FROM videos WHERE id=$1', [videoId]);
  assert.equal(dur.duration_sec, 200, 'duration learned from the player when ffprobe has none');
});

test('view-rate report counts completions by store and drills to people', async () => {
  const tom = await h.login(fx.users.tom);
  const r = await tom.get(`/api/reports/views/${videoId}`);
  const s1 = r.data.stores.find((s) => s.number === 1);
  assert.equal(s1.people, 2); assert.equal(s1.completed, 1); assert.equal(s1.rate, 50);
  const ppl = await tom.get(`/api/reports/views/${videoId}/store/${fx.stores[0].id}`);
  assert.equal(ppl.data.people.length, 2);
  assert.equal((await mgr.get(`/api/reports/views/${videoId}/store/${fx.stores[1].id}`)).status, 403, 'manager only own store');
  assert.equal((await mgr.get(`/api/reports/views/${videoId}/store/${fx.stores[0].id}`)).status, 200);
});

test('huddle "played" check-off is store-level and manager-only', async () => {
  assert.equal((await staff.post(`/api/videos/${videoId}/huddle`, {})).status, 403);
  const r = await mgr.post(`/api/videos/${videoId}/huddle`, {});
  assert.equal(r.status, 200); assert.equal(r.data.played, true);
  const row = await h.db.one('SELECT store_id, marked_by FROM huddle_plays WHERE video_id=$1', [videoId]);
  assert.equal(row.store_id, fx.stores[0].id); assert.equal(row.marked_by, fx.users.mgr1.id);
  const rmA = await h.login(fx.users.rmA);
  assert.equal((await rmA.post(`/api/videos/${videoId}/huddle`, { store_id: fx.stores[3].id })).status, 403, 'RM outside region');
  assert.equal((await rmA.post(`/api/videos/${videoId}/huddle`, { store_id: fx.stores[1].id })).status, 200);
  const dash = await (await h.login(fx.users.tom)).get('/api/dashboard');
  assert.equal(dash.data.tiles.huddle.value, 50);
});
