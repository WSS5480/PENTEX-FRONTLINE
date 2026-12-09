'use strict';
// Org structure: auto-built groups, group chats, and audience resolution.
const db = require('./db');

/** Rebuild auto groups: All Company, Store Managers, each region, each store. */
async function syncGroups() {
  await db.query(`INSERT INTO groups(key,name,kind) VALUES('all','All Company','all') ON CONFLICT (key) DO UPDATE SET name=EXCLUDED.name`);
  await db.query(`INSERT INTO groups(key,name,kind) VALUES('managers','Store Managers','managers') ON CONFLICT (key) DO UPDATE SET name=EXCLUDED.name`);
  await db.query(`INSERT INTO groups(key,name,kind,region_id)
                  SELECT 'region:'||id, name||' Region', 'region', id FROM regions
                  ON CONFLICT (key) DO UPDATE SET name=EXCLUDED.name`);
  await db.query(`INSERT INTO groups(key,name,kind,store_id)
                  SELECT 'store:'||id, 'Store '||number||' - '||name, 'store', id FROM stores WHERE active
                  ON CONFLICT (key) DO UPDATE SET name=EXCLUDED.name`);
  await db.query(`DELETE FROM groups WHERE kind='store' AND store_id IN (SELECT id FROM stores WHERE NOT active)`);
  await syncGroupChats();
}

/** User ids in a group key (active users only). */
async function groupMembers(key) {
  if (key === 'all') return (await db.many('SELECT id FROM users WHERE active')).map((r) => r.id);
  if (key === 'managers') return (await db.many(`SELECT id FROM users WHERE active AND role='manager'`)).map((r) => r.id);
  let m = /^region:(\d+)$/.exec(key);
  if (m) {
    const rows = await db.many(
      `SELECT u.id FROM users u LEFT JOIN stores s ON s.id=u.store_id
        WHERE u.active AND (s.region_id=$1 OR (u.role='rm' AND u.region_id=$1) OR u.id=(SELECT rm_user_id FROM regions WHERE id=$1))`, [Number(m[1])]);
    return rows.map((r) => r.id);
  }
  m = /^store:(\d+)$/.exec(key);
  if (m) return (await db.many('SELECT id FROM users WHERE active AND store_id=$1', [Number(m[1])])).map((r) => r.id);
  return [];
}

/** Group chats exist for: each store, each region, Store Managers. Members follow the roster. */
async function syncGroupChats() {
  const groups = await db.many(`SELECT key, name FROM groups WHERE kind IN ('store','region','managers')`);
  for (const g of groups) {
    const chat = await db.one(
      `INSERT INTO chats(kind,name,group_key) VALUES('group',$1,$2)
       ON CONFLICT (group_key) DO UPDATE SET name=EXCLUDED.name RETURNING id`, [g.name, g.key]);
    const ids = await groupMembers(g.key);
    // Leaders sit in the managers chat too.
    if (g.key === 'managers') {
      const lead = await db.many(`SELECT id FROM users WHERE active AND role IN ('rm','exec','admin')`);
      lead.forEach((r) => ids.push(r.id));
    }
    await db.query(
      `INSERT INTO chat_members(chat_id,user_id, last_read_id)
       SELECT $1, x, COALESCE((SELECT max(id) FROM messages WHERE chat_id=$1),0) FROM unnest($2::int[]) x
       ON CONFLICT DO NOTHING`, [chat.id, ids]);
    await db.query('DELETE FROM chat_members WHERE chat_id=$1 AND NOT (user_id = ANY($2::int[]))', [chat.id, ids]);
  }
}

/**
 * Audience JSON -> active user ids.
 * {all:true} | {groups:[keys], stores:[ids], regions:[ids], users:[ids], roles:[roles]}
 * Union of all/groups/stores/regions/users. Roles alone = everyone with those roles;
 * roles with other selectors = filter that union by role.
 */
async function resolveAudience(aud = {}) {
  const set = new Set();
  let base = false;
  if (aud.all) { base = true; (await groupMembers('all')).forEach((id) => set.add(id)); }
  for (const k of aud.groups || []) { base = true; (await groupMembers(String(k))).forEach((id) => set.add(id)); }
  for (const s of aud.stores || []) { base = true; (await groupMembers('store:' + Number(s))).forEach((id) => set.add(id)); }
  for (const r of aud.regions || []) { base = true; (await groupMembers('region:' + Number(r))).forEach((id) => set.add(id)); }
  if ((aud.users || []).length) {
    base = true;
    const rows = await db.many('SELECT id FROM users WHERE active AND id = ANY($1::int[])', [(aud.users || []).map(Number)]);
    rows.forEach((r) => set.add(r.id));
  }
  const roles = (aud.roles || []).filter((r) => ['staff', 'manager', 'rm', 'exec', 'admin'].includes(r));
  if (roles.length) {
    if (!base) {
      const rows = await db.many('SELECT id FROM users WHERE active AND role = ANY($1::text[])', [roles]);
      return rows.map((r) => r.id);
    }
    const rows = await db.many('SELECT id FROM users WHERE id = ANY($1::int[]) AND role = ANY($2::text[])', [[...set], roles]);
    return rows.map((r) => r.id);
  }
  return [...set];
}

/** Stores (ids) an audience touches — used to check a manager/RM stays inside their scope. */
async function audienceStoreIds(aud = {}) {
  const ids = await resolveAudience(aud);
  const rows = await db.many('SELECT DISTINCT store_id FROM users WHERE id = ANY($1::int[]) AND store_id IS NOT NULL', [ids]);
  return { userIds: ids, storeIds: rows.map((r) => r.store_id) };
}

async function storeLabel(storeId) {
  const s = await db.one('SELECT number, name FROM stores WHERE id=$1', [storeId]);
  return s ? `Store ${s.number} - ${s.name}` : '';
}

module.exports = { syncGroups, syncGroupChats, groupMembers, resolveAudience, audienceStoreIds, storeLabel };
