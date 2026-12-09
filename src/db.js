'use strict';
const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');
// DATE columns come back as 'YYYY-MM-DD' strings (no timezone shifting).
types.setTypeParser(1082, (v) => v);
// numeric -> JS number (values here are small: percents, seconds).
types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
// bigint counts -> number
types.setTypeParser(20, (v) => (v === null ? null : Number(v)));
const config = require('./config');

let pool = null;

function getPool() {
  if (!pool) {
    if (!config.databaseUrl) throw new Error('DATABASE_URL is required');
    const ssl = /sslmode=require|render\.com/.test(config.databaseUrl) && !/localhost|127\.0\.0\.1/.test(config.databaseUrl)
      ? { rejectUnauthorized: false } : undefined;
    pool = new Pool({ connectionString: config.databaseUrl, ssl, max: 10 });
    pool.on('error', (e) => console.error('[db] pool error', e.message));
  }
  return pool;
}

// Parameterized queries only. Never interpolate user input into SQL text.
async function query(text, params = []) {
  return getPool().query(text, params);
}
async function one(text, params = []) {
  const r = await query(text, params);
  return r.rows[0] || null;
}
async function many(text, params = []) {
  const r = await query(text, params);
  return r.rows;
}
async function tx(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const out = await fn({
      query: (t, p = []) => client.query(t, p),
      one: async (t, p = []) => (await client.query(t, p)).rows[0] || null,
      many: async (t, p = []) => (await client.query(t, p)).rows,
    });
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

async function migrate() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  // Serialize concurrent boots with an advisory lock.
  const client = await getPool().connect();
  try {
    await client.query('SELECT pg_advisory_lock(424242)');
    await client.query(sql);
  } finally {
    await client.query('SELECT pg_advisory_unlock(424242)').catch(() => {});
    client.release();
  }
}

async function getSetting(key, fallback = null) {
  const r = await one('SELECT value FROM settings WHERE key=$1', [key]);
  return r ? r.value : fallback;
}
async function setSetting(key, value) {
  await query(
    `INSERT INTO settings(key,value,updated_at) VALUES($1,$2,now())
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`,
    [key, String(value)]
  );
}

async function close() {
  if (pool) { const p = pool; pool = null; await p.end(); }
}

module.exports = { query, one, many, tx, migrate, getSetting, setSetting, close, getPool };
