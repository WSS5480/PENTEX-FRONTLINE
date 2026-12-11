'use strict';
// npm run seed:demo — wipes the database and loads a realistic FAKE org for testing.
// 62 stores / 4 states (TX, PA, WA, NM) / 6 regions + RMs / managers / ~5 staff per store /
// Tom, Patrick, Randi, Tommy Jr. (exec) / Steve (admin) / 4 weeks of tiers / a Monday video /
// posts, chats, stories. Refuses to run outside DEMO mode unless FORCE_SEED=1.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const config = require('../src/config');
const db = require('../src/db');
const server = require('../src/server');
const org = require('../src/org');
const media = require('../src/media');
const auto = require('../src/automations');
const delivery = require('../src/delivery');
const { weekStart, addDays, chicagoToUtc } = require('../src/time');

let seed = 20261209;
function rnd() { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const pickOne = (a) => a[Math.floor(rnd() * a.length)];
const between = (a, b) => a + Math.floor(rnd() * (b - a + 1));

const REGIONS = [
  { name: 'San Antonio', state: 'TX', area: '210', rm: 'Rudy Garza', start: 101, cities: ['Military Dr', 'Culebra', 'Bandera Rd', 'Pleasanton Rd', 'Zarzamora', 'Seguin', 'New Braunfels', 'Kerrville', 'Del Rio', 'Uvalde', 'Eagle Pass', 'Converse'] },
  { name: 'Rio Grande Valley', state: 'TX', area: '956', rm: 'Diana Salinas', start: 201, cities: ['McAllen', 'Pharr', 'Edinburg', 'Mission', 'Weslaco', 'Harlingen', 'Brownsville', 'Rio Grande City', 'San Benito', 'Mercedes', 'Laredo', 'Zapata'] },
  { name: 'East Texas', state: 'TX', area: '903', rm: 'Curtis Long', start: 301, cities: ['Palestine', 'Tyler', 'Longview', 'Lufkin', 'Nacogdoches', 'Jacksonville', 'Athens', 'Corsicana', 'Marshall', 'Kilgore'] },
  { name: 'Pennsylvania', state: 'PA', area: '717', rm: 'Megan Kowalski', start: 401, cities: ['Enola', 'Harrisburg', 'York', 'Lancaster', 'Carlisle', 'Chambersburg', 'Lebanon', 'Reading', 'Pottsville', 'Sunbury'] },
  { name: 'Washington', state: 'WA', area: '509', rm: 'Jake Lindqvist', start: 501, cities: ['Yakima', 'Kennewick', 'Pasco', 'Wenatchee', 'Moses Lake', 'Walla Walla', 'Sunnyside', 'Spokane Valley', 'Ellensburg'] },
  { name: 'New Mexico', state: 'NM', area: '505', rm: 'Andrea Baca', start: 601, cities: ['Albuquerque', 'Las Cruces', 'Santa Fe', 'Roswell', 'Farmington', 'Clovis', 'Hobbs', 'Gallup', 'Rio Rancho'] },
];
const FIRST = ['Maria', 'Jose', 'Juan', 'Ana', 'Luis', 'Carlos', 'Rosa', 'Jesus', 'Laura', 'David', 'Daniel', 'Sarah', 'Mike', 'Chris', 'Jessica', 'Ashley', 'Brandon', 'Kayla', 'Tyler', 'Emily', 'Marcus', 'Andre', 'Tasha', 'Kevin', 'Nicole', 'Ryan', 'Brittany', 'Eric', 'Monica', 'Victor', 'Yesenia', 'Ruben', 'Alma', 'Hector', 'Erica', 'Josh', 'Amber', 'Derek', 'Paula', 'Omar', 'Lupe', 'Ray', 'Tina', 'Gabe', 'Irene', 'Samuel', 'Bianca', 'Travis', 'Megan', 'Cody'];
const LAST = ['Garcia', 'Martinez', 'Hernandez', 'Lopez', 'Gonzalez', 'Rodriguez', 'Perez', 'Sanchez', 'Ramirez', 'Torres', 'Flores', 'Rivera', 'Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Miller', 'Davis', 'Wilson', 'Anderson', 'Taylor', 'Thomas', 'Moore', 'Jackson', 'Martin', 'Lee', 'Thompson', 'White', 'Harris', 'Clark', 'Lewis', 'Young', 'Walker', 'Hall', 'Allen', 'King', 'Wright', 'Scott', 'Green', 'Baker', 'Adams', 'Nelson', 'Hill', 'Campbell', 'Mitchell', 'Roberts', 'Carter', 'Phillips', 'Evans'];
const METRICS = ['past_due', 'charge_offs', 'new_agreements', 'idle_inventory'];

let phoneSeq = 1000;
const phone = (area) => `+1${area}555${String(phoneSeq++).padStart(4, '0')}`;
const personName = () => `${pickOne(FIRST)} ${pickOne(LAST)}`;

function makeVideo(file, label, seconds, freq) {
  // A friendlier sample clip for sales demos: scripts/demo-video.mp4 (Bella-narrated card), used when present.
  const sample = path.join(__dirname, 'demo-video.mp4');
  if (fs.existsSync(sample)) { fs.copyFileSync(sample, file); return file; }
  const base = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=24:duration=${seconds}`, '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${seconds}`];
  const enc = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', file];
  try {
    execFileSync('ffmpeg', [...base, '-vf', `drawtext=text='${label}':fontcolor=white:fontsize=34:box=1:boxcolor=black@0.6:boxborderw=12:x=(w-text_w)/2:y=h-80`, ...enc]);
  } catch {
    execFileSync('ffmpeg', [...base, ...enc]);
  }
  return file;
}

async function main() {
  if (!config.demo && process.env.FORCE_SEED !== '1') {
    console.error('Refusing to seed: not in DEMO mode (needs DEMO_MODE=1 and no Twilio vars). Set FORCE_SEED=1 to wipe and seed anyway.');
    process.exit(1);
  }
  await server.init();
  console.log('Wiping data...');
  await db.query(`TRUNCATE post_recipients, posts, video_views, huddle_plays, videos, media, messages, chat_members, chats, stories, notifications,
    tiers, job_runs, commitments, playbooks, rm_notes, push_subs, sms_outbox, audit_log, sessions, login_codes, groups, users, stores, regions RESTART IDENTITY CASCADE`);
  await db.query(`DELETE FROM automations`);
  await auto.ensureDefaults();
  await db.query(`DELETE FROM settings WHERE key IN ('pilot_region_id','tier_csv_url','demo_seeded')`);

  // ----- leadership -----
  const mkUser = (name, ph, role, extra = {}) => db.one(
    `INSERT INTO users(name,phone,role,store_id,region_id,is_approver,consent_sms,consent_text,consent_at,booking_link)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [name, ph, role, extra.store_id || null, extra.region_id || null, !!extra.approver, extra.consent !== false,
      extra.consent !== false ? 'Written opt-in collected by RM (roster import)' : null, extra.consent_at || null, extra.booking || null]);
  const steve = await mkUser('Steve Smith', '+19565550001', 'admin', { consent_at: new Date() });
  const tom = await mkUser('Tom Mitchell', '+12105550002', 'exec', { approver: true, consent_at: new Date() });
  await mkUser('Patrick Doyle', '+12105550003', 'exec', { consent_at: new Date() });
  await mkUser('Randi Cole', '+12105550004', 'exec', { consent_at: new Date() });
  await mkUser('Tommy Mitchell Jr.', '+12105550005', 'exec', { consent_at: new Date() });

  // ----- regions, RMs, stores, managers, staff -----
  const stores = [];
  for (const rg of REGIONS) {
    const region = await db.one('INSERT INTO regions(name) VALUES($1) RETURNING id', [rg.name]);
    const rm = await mkUser(rg.rm, phone(rg.area), 'rm', { region_id: region.id, booking: `https://outlook.office.com/bookwithme/user/demo-${rg.rm.split(' ')[0].toLowerCase()}`, consent_at: new Date() });
    await db.query('UPDATE regions SET rm_user_id=$1 WHERE id=$2', [rm.id, region.id]);
    for (let i = 0; i < rg.cities.length; i++) {
      const s = await db.one('INSERT INTO stores(number,name,state,region_id) VALUES($1,$2,$3,$4) RETURNING *', [rg.start + i, rg.cities[i], rg.state, region.id]);
      const mgr = await mkUser(personName(), phone(rg.area), 'manager', { store_id: s.id, consent_at: rnd() < 0.85 ? new Date() : null });
      await db.query('UPDATE stores SET manager_user_id=$1 WHERE id=$2', [mgr.id, s.id]);
      const staffCount = between(4, 6);
      for (let k = 0; k < staffCount; k++) {
        const consent = rnd() < 0.88;
        await mkUser(personName(), phone(rg.area), 'staff', { store_id: s.id, consent, consent_at: consent && rnd() < 0.6 ? new Date() : null });
      }
      stores.push({ ...s, manager: mgr, rm, region });
    }
  }
  console.log(`Stores: ${stores.length}`);
  // A couple of people opted out by texting STOP.
  await db.query(`UPDATE users SET sms_opt_out=true WHERE id IN (SELECT id FROM users WHERE role='staff' ORDER BY id LIMIT 6 OFFSET 40)`);

  // ----- tiers: 4 weeks -----
  const w0 = weekStart();
  const weeks = [addDays(w0, -21), addDays(w0, -14), addDays(w0, -7), w0];
  const base = new Map(stores.map((s) => [s.id, rnd() * 100]));
  // Stores that stay stuck in the bottom 10 for 3+ weeks (week-3 escalation demo) and one that climbs.
  const stuck = [stores[13], stores[44]].map((s) => s.id); // RGV 202 Pharr, WA 503 Pasco... (index-based)
  const climber = stores[5].id;
  const streaks = new Map(stores.map((s) => [s.id, 0]));
  const prevRank = new Map();
  for (let wi = 0; wi < weeks.length; wi++) {
    const wk = weeks[wi];
    const scores = stores.map((s) => {
      let sc = base.get(s.id) + (rnd() - 0.5) * 18;
      if (stuck.includes(s.id)) sc = -50 - wi; // always worst, slightly worse each week
      if (s.id === climber) sc = 5 + wi * 30;
      return { s, sc };
    }).sort((a, b) => b.sc - a.sc);
    const ranks = new Map(scores.map((x, i) => [x.s.id, i + 1]));
    // most improved: biggest rank gain vs previous week, outside the top 10
    const gains = scores.map((x) => ({ id: x.s.id, gain: prevRank.has(x.s.id) ? prevRank.get(x.s.id) - ranks.get(x.s.id) : 0 }))
      .filter((g) => ranks.get(g.id) > 10 && ranks.get(g.id) <= 52).sort((a, b) => b.gain - a.gain).slice(0, 3).map((g) => g.id);
    for (const { s } of scores) {
      const rank = ranks.get(s.id);
      const tier = rank <= 10 ? 'top10' : rank > 52 ? 'bottom10' : gains.includes(s.id) ? 'most_improved' : 'middle';
      const pastdue = Math.round((stuck.includes(s.id) ? 9 + wi * 0.4 : 3 + rnd() * 6) * 10) / 10;
      streaks.set(s.id, pastdue <= config.pastDueTarget ? streaks.get(s.id) + 1 : 0);
      const red = tier === 'bottom10' ? (stuck.includes(s.id) ? 'past_due' : pickOne(METRICS)) : null;
      const redValue = red === 'past_due' ? pastdue : red ? Math.round(rnd() * 40) : null;
      await db.query(
        `INSERT INTO tiers(week,store_id,tier,focus_metric,red_metric,red_value,gap,pastdue_pct,streak,rank,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'demo')`,
        [wk, s.id, tier, 'new_agreements', red, redValue, rank <= 10 ? 0 : Math.max(1, Math.round((rank - 10) * 0.9 + rnd() * 3)), pastdue, streaks.get(s.id), rank]);
    }
    scores.forEach((x) => prevRank.set(x.s.id, ranks.get(x.s.id)));
  }

  // ----- videos -----
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-seed-'));
  let mondayVideo = null; let clip = null; let tip = null;
  try {
    const vfile = makeVideo(path.join(tmp, 'monday.mp4'), 'Monday Video - Tom', 24, 440);
    const m = await media.registerFile(vfile, 'video', 'video/mp4', steve.id);
    mondayVideo = await db.one(`INSERT INTO videos(title,kind,week,media_id,duration_sec,created_by) VALUES($1,'monday',$2,$3,$4,$5) RETURNING *`,
      [`Monday Huddle - week of ${w0}`, w0, m.id, (await media.probeDuration(m)) || 24, steve.id]);
    const cfile = makeVideo(path.join(tmp, 'clip.mp4'), 'Past due - 90 sec clip', 10, 660);
    const cm = await media.registerFile(cfile, 'video', 'video/mp4', steve.id);
    clip = await db.one(`INSERT INTO videos(title,kind,week,media_id,duration_sec,created_by) VALUES('Past due: the 1-7 day call','clip',$1,$2,10,$3) RETURNING *`, [w0, cm.id, steve.id]);
    const tfile = makeVideo(path.join(tmp, 'tip.mp4'), 'Thursday Tip - Store 104', 12, 550);
    const tm = await media.registerFile(tfile, 'video', 'video/mp4', steve.id);
    tip = await db.one(`INSERT INTO videos(title,kind,week,media_id,duration_sec,created_by) VALUES('Thursday Tip: closing the add-on sale','thursday',$1,$2,12,$3) RETURNING *`, [addDays(w0, -7), tm.id, steve.id]);
  } catch (e) {
    console.warn('ffmpeg not available - skipping demo videos:', e.message);
  }

  // ----- playbooks -----
  const PB = {
    past_due: ['Past due: get it under 6%', 'Goal: 15+ day past due under 6% by Saturday.\n\n1. Pull the 1-7 day list from the POS at open.\n2. Call every 1-7 day customer by noon Monday. Be friendly: confirm the payment date.\n3. Text anyone you can\'t reach, then try again at 5 PM.\n4. 15+ days: manager calls personally and sets a pickup date if needed.\n5. Log every promise in the POS. Check promises every morning.\n\nWhat good looks like: every account touched before Wednesday.'],
    charge_offs: ['Charge-offs: stop them early', '1. Review every 30+ day account with your RM on Tuesday.\n2. Make a visit plan for 45+ day accounts.\n3. Recover merchandise before it becomes a charge-off.\n4. Verify references on every new agreement.'],
    new_agreements: ['New agreements: open more doors', '1. Greet every guest within 10 seconds.\n2. Ask about the whole room, not one piece.\n3. Follow up on every application within 24 hours.\n4. Call last month\'s returns and paid-outs: they already like us.'],
    idle_inventory: ['Idle inventory: make it work', '1. Walk the floor Monday: anything idle 60+ days moves to the front.\n2. Price-tag check with the Pricing Calculator.\n3. Bundle idle pieces into room packages.\n4. Ask your RM about transfers to stores that need it.'],
  };
  for (const [metric, [title, body]] of Object.entries(PB)) {
    await db.query('INSERT INTO playbooks(metric,title,body,clip_video_id) VALUES($1,$2,$3,$4)', [metric, title, body, metric === 'past_due' && clip ? clip.id : null]);
  }

  await org.syncGroups();

  // ----- posts: Monday video to all (sent Mon 8 AM), via the real delivery path -----
  const mkPost = async (fields) => {
    const p = await db.one(
      `INSERT INTO posts(type,title,body,link_url,video_id,author_id,audience,must_read,deliver_push,deliver_sms,status,send_at,source)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,true,$9,'scheduled',$10,'manual') RETURNING id`,
      [fields.type, fields.title, fields.body || '', fields.link || null, fields.video_id || null, fields.author || tom.id, JSON.stringify(fields.audience || { all: true }), !!fields.must_read, !!fields.sms, fields.send_at || null]);
    await delivery.deliverPost(p.id);
    if (fields.sent_at) await db.query('UPDATE posts SET sent_at=$2 WHERE id=$1', [p.id, fields.sent_at]);
    return p.id;
  };
  const mon8 = chicagoToUtc(w0, 8, 0);
  if (tip) await mkPost({ type: 'thursday_tip', title: tip.title, body: 'Store 104 shows how they turn a sofa sale into a living room. 60 seconds.', video_id: tip.id, sent_at: chicagoToUtc(addDays(w0, -4), 10, 0) });
  await mkPost({ type: 'friday_wins', title: 'Friday Wins', body: 'Shoutout to Store 205 McAllen for 14 new agreements this week, and to Store 503 for climbing 9 spots. Let\'s finish strong Saturday! - Tom', sent_at: chicagoToUtc(addDays(w0, -3), 15, 0) });
  const annId = await mkPost({ type: 'announcement', title: 'New price tags start Monday', body: 'Every store switches to the new package tags this week. Your RM will walk you through it. Please read and confirm.', must_read: true, author: steve.id, sent_at: chicagoToUtc(w0, 7, 0) });
  let videoPost = null;
  if (mondayVideo) videoPost = await mkPost({ type: 'monday_video', title: mondayVideo.title, body: 'Play this in your 9:45 huddle. Focus this week: call every 1-7 day past-due customer by noon Monday.', video_id: mondayVideo.id, must_read: true, sent_at: mon8 });

  // Reads + views: ~65% read; ~60% watched (most to completion).
  const people = await db.many(`SELECT id, store_id, role FROM users WHERE active AND role IN ('staff','manager')`);
  for (const u of people) {
    if (rnd() < 0.65) await db.query(`UPDATE post_recipients SET read_at=now() - interval '2 hours' WHERE post_id=$1 AND user_id=$2`, [annId, u.id]);
    if (mondayVideo && rnd() < (u.role === 'manager' ? 0.9 : 0.6)) {
      const pct = rnd() < 0.8 ? 100 : between(10, 85);
      const dur = Number(mondayVideo.duration_sec) || 24;
      await db.query(`INSERT INTO video_views(video_id,user_id,seconds_watched,max_position,pct,completed_at) VALUES($1,$2,$3,$4,$5,$6)`,
        [mondayVideo.id, u.id, (dur * pct) / 100, (dur * pct) / 100, pct, pct >= 90 ? new Date() : null]);
      if (videoPost) await db.query(`UPDATE post_recipients SET read_at=now() WHERE post_id=$1 AND user_id=$2`, [videoPost, u.id]);
    }
  }
  if (mondayVideo) {
    for (const s of stores) if (rnd() < 0.72) await db.query('INSERT INTO huddle_plays(video_id,store_id,marked_by,played_at) VALUES($1,$2,$3,$4)', [mondayVideo.id, s.id, s.manager.id, chicagoToUtc(w0, 9, 50)]);
  }

  // ----- automations, through the real code: bottom-10 alerts (sent, private) + personal-note drafts (queue) -----
  const now = new Date();
  await auto.runBottom10Alert(now);
  await auto.runPersonalNotes(now);
  // A Friday Wins draft waiting for Tom, like Friday at 3 PM.
  await auto.runFridayWins(now);

  // ----- commitments (~60% of managers), RM notes, stories -----
  const COMMITS = ['Call every 1-7 day past due by noon Monday.', 'Two new agreements a day, every day.', 'Move all 60+ day idle pieces to the front by Wednesday.', 'Every guest greeted in 10 seconds.', 'Get 15+ day past due under 6% by Saturday.'];
  for (const s of stores) if (rnd() < 0.6) await db.query('INSERT INTO commitments(user_id,store_id,week,body) VALUES($1,$2,$3,$4)', [s.manager.id, s.id, w0, pickOne(COMMITS)]);
  for (const s of stores.slice(0, 8)) await db.query('INSERT INTO rm_notes(store_id,week,author_id,body) VALUES($1,$2,$3,$4)', [s.id, w0, s.rm.id, pickOne(['Manager is new; needs help with the past-due list.', 'Strong team. Asked for a delivery driver.', 'Floor looked great. Idle inventory moved to the front.', 'Visited Tuesday. Committed to calling all 15+ day accounts.'])]);
  const STORIES = [
    ['customer', 'A single mom came in after a fire took everything. We had her kids\' beds delivered the same afternoon. She cried at the door.'],
    ['team', 'Rosa stayed two hours after close to help a customer pick a whole living room. They signed 3 agreements.'],
    ['quote', '"Persistence beats resistance." Our crew called every past-due by noon and hit target for the first time this year.'],
    ['customer', 'A grandfather furnished his grandson\'s first apartment. He said Buddy\'s was the only place that treated him like family.'],
    ['team', 'Our driver Marcus fixed a customer\'s wobbly table on the spot during a delivery. She called the store to thank him.'],
    ['own', 'Tom: the time I lost a store\'s biggest account because I didn\'t call back. Never again.'],
  ];
  for (let i = 0; i < STORIES.length; i++) {
    const s = stores[i * 7];
    const by = STORIES[i][0] === 'own' ? tom : i % 2 ? s.rm : s.manager;
    await db.query('INSERT INTO stories(submitted_by,store_id,category,body,used_at,used_by) VALUES($1,$2,$3,$4,$5,$6)',
      [by.id, by.store_id || null, STORIES[i][0], STORIES[i][1], i === 1 ? new Date() : null, i === 1 ? tom.id : null]);
  }

  // ----- chats -----
  const chatFor = async (key) => (await db.one('SELECT id FROM chats WHERE group_key=$1', [key])).id;
  const say = async (chatId, userId, body, minsAgo) => db.query('INSERT INTO messages(chat_id,user_id,body,created_at) VALUES($1,$2,$3, now() - ($4 || \' minutes\')::interval)', [chatId, userId, body, String(minsAgo)]);
  for (const s of stores.slice(0, 12)) {
    const c = await chatFor('store:' + s.id);
    const staff = await db.many(`SELECT id FROM users WHERE store_id=$1 AND role='staff' ORDER BY id LIMIT 2`, [s.id]);
    await say(c, s.manager.id, 'Huddle at 9:45 sharp. Tom\'s video is up.', 300);
    if (staff[0]) await say(c, staff[0].id, 'On my way, running 5 min late.', 290);
    if (staff[1]) await say(c, staff[1].id, 'Got 2 past-due promises already this morning!', 120);
  }
  const mgrChat = await chatFor('managers');
  await say(mgrChat, stores[0].manager.id, 'Anyone have extra queen frames? Customer needs one today.', 200);
  await say(mgrChat, stores[3].manager.id, 'I have two. Can send with the afternoon truck.', 190);
  await say(mgrChat, tom.id, 'This is what I like to see. Thank you both.', 60);
  const saChat = await chatFor('region:' + stores[0].region.id);
  await say(saChat, stores[0].rm.id, 'Reminder: Thursday call list is up in the RM tab.', 500);
  // A 1:1 between Tom and a manager
  const dm = await db.one(`INSERT INTO chats(kind,name,direct_key,created_by) VALUES('direct','',$1,$2) RETURNING id`, [[tom.id, stores[0].manager.id].sort((a, b) => a - b).join(':'), tom.id]);
  await db.query('INSERT INTO chat_members(chat_id,user_id) VALUES($1,$2),($1,$3)', [dm.id, tom.id, stores[0].manager.id]);
  await say(dm.id, tom.id, 'Great week. What made the difference on past due?', 100);
  await say(dm.id, stores[0].manager.id, 'We started the 1-7 day calls before opening. Thanks Tom!', 80);

  await db.setSetting('demo_seeded', 'true');
  const counts = await db.one(`SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM stores) AS stores, (SELECT count(*) FROM posts) AS posts,
    (SELECT count(*) FROM posts WHERE status='pending_approval') AS pending, (SELECT count(*) FROM sms_outbox) AS sms`);
  console.log('Seeded:', counts);
  fs.rmSync(tmp, { recursive: true, force: true });
  await db.close();
}

main().catch(async (e) => { console.error(e); await db.close().catch(() => {}); process.exit(1); });
