'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const db = require('../src/db');
const clean = require('../src/clean');
before(async () => { await h.start(); });
after(async () => { await h.stop(); });

test('a finished job switches published videos to the cleaned file and back', async () => {
  const m1 = await db.one(`INSERT INTO media(kind,filename,mime,size,path) VALUES('video','a.mp4','video/mp4',1,'a.mp4') RETURNING id`);
  const m2 = await db.one(`INSERT INTO media(kind,filename,mime,size,path) VALUES('video','a (cleaned).mp4','video/mp4',1,'b.mp4') RETURNING id`);
  const v = await db.one(`INSERT INTO videos(title,kind,week,media_id) VALUES('T','monday','2026-12-28',$1) RETURNING id`, [m1.id]);
  const j = await db.one(`INSERT INTO clean_jobs(media_id,status,out_media_id) VALUES($1,'done',$2) RETURNING id`, [m1.id, m2.id]);
  assert.equal((await clean.useVersion(j.id, 'cleaned')).videos, 1);
  assert.equal((await db.one('SELECT media_id FROM videos WHERE id=$1', [v.id])).media_id, m2.id);
  await clean.useVersion(j.id, 'original');
  assert.equal((await db.one('SELECT media_id FROM videos WHERE id=$1', [v.id])).media_id, m1.id);
});
