'use strict';
const db = require('../db');
const perm = require('../perm');
const push = require('../push');
const realtime = require('../realtime');
const { HttpError, intParam } = require('../http');
const strings = require('../i18n').en;

/**
 * Who may start a 1:1 with whom.
 * staff: own store, own RM, admin. manager: own store, own RM, other managers, exec/admin.
 * rm/exec/admin: anyone.
 */
async function canDirect(me, other) {
  if (!other || !other.active || other.id === me.id) return false;
  if (['rm', 'exec', 'admin'].includes(me.role)) return true;
  if (other.store_id && other.store_id === me.store_id) return true;
  if (other.role === 'admin') return true;
  if (other.role === 'rm') {
    const s = await db.one('SELECT region_id FROM stores WHERE id=$1', [me.store_id || 0]);
    const regionOk = s && (other.region_id === s.region_id || (await db.one('SELECT 1 FROM regions WHERE id=$1 AND rm_user_id=$2', [s.region_id, other.id])));
    if (regionOk) return true;
  }
  if (me.role === 'manager' && (other.role === 'manager' || other.role === 'exec')) return true;
  return false;
}

async function membership(chatId, userId) {
  return db.one('SELECT * FROM chat_members WHERE chat_id=$1 AND user_id=$2', [chatId, userId]);
}

module.exports = (r) => {
  r.get('/api/chats', async (ctx) => {
    const rows = await db.many(
      `SELECT c.id, c.kind, c.name, c.group_key, cm.muted, cm.last_read_id,
              lm.id AS last_id, lm.body AS last_body, lm.created_at AS last_at, lm.image_media_id AS last_image, lu.name AS last_name,
              (SELECT count(*) FROM messages m WHERE m.chat_id=c.id AND m.id > cm.last_read_id AND m.user_id IS DISTINCT FROM $1) AS unread,
              (SELECT string_agg(u.name, ', ') FROM chat_members x JOIN users u ON u.id=x.user_id WHERE x.chat_id=c.id AND x.user_id<>$1 AND c.kind='direct') AS other_name
         FROM chat_members cm JOIN chats c ON c.id=cm.chat_id
         LEFT JOIN LATERAL (SELECT * FROM messages m WHERE m.chat_id=c.id ORDER BY m.id DESC LIMIT 1) lm ON true
         LEFT JOIN users lu ON lu.id=lm.user_id
        WHERE cm.user_id=$1
        ORDER BY lm.id DESC NULLS LAST, c.name`, [ctx.user.id]);
    rows.forEach((c) => { if (c.kind === 'direct') c.name = c.other_name || c.name; delete c.other_name; });
    return { chats: rows };
  });

  r.get('/api/directory', async (ctx) => {
    const q = String(ctx.query.get('q') || '').trim().slice(0, 50);
    const rows = await db.many(
      `SELECT u.id, u.name, u.role, u.store_id, u.region_id, u.active, s.number AS store_number
         FROM users u LEFT JOIN stores s ON s.id=u.store_id
        WHERE u.active AND u.id<>$1 AND ($2 = '' OR u.name ILIKE '%'||$2||'%' OR s.number::text = $2)
        ORDER BY (u.store_id IS NOT DISTINCT FROM $3) DESC, u.name LIMIT 200`, [ctx.user.id, q, ctx.user.store_id]);
    const out = [];
    for (const u of rows) if (await canDirect(ctx.user, u)) out.push({ id: u.id, name: u.name, role: u.role, store_number: u.store_number });
    return { users: out.slice(0, 50) };
  });

  r.post('/api/chats/direct', async (ctx) => {
    const { user_id } = await ctx.body();
    const other = await db.one('SELECT id, name, role, store_id, region_id, active FROM users WHERE id=$1', [Number(user_id)]);
    if (!(await canDirect(ctx.user, other))) throw new HttpError(403, 'forbidden');
    const key = [ctx.user.id, other.id].sort((a, b) => a - b).join(':');
    const chat = await db.one(
      `INSERT INTO chats(kind,name,direct_key,created_by) VALUES('direct','',$1,$2)
       ON CONFLICT (direct_key) DO UPDATE SET direct_key=EXCLUDED.direct_key RETURNING id`, [key, ctx.user.id]);
    await db.query('INSERT INTO chat_members(chat_id,user_id) VALUES($1,$2),($1,$3) ON CONFLICT DO NOTHING', [chat.id, ctx.user.id, other.id]);
    return { id: chat.id };
  });

  r.get('/api/chats/:id', async (ctx) => {
    const id = intParam(ctx.params.id);
    const m = await membership(id, ctx.user.id);
    const audit = !m && ctx.user.role === 'admin';
    if (!m && !audit) throw new HttpError(404, 'not_found');
    const chat = await db.one('SELECT id, kind, name, group_key FROM chats WHERE id=$1', [id]);
    if (!chat) throw new HttpError(404, 'not_found');
    const members = await db.many(`SELECT u.id, u.name, u.role FROM chat_members cm JOIN users u ON u.id=cm.user_id WHERE cm.chat_id=$1 ORDER BY u.name LIMIT 300`, [id]);
    if (chat.kind === 'direct') chat.name = members.filter((x) => x.id !== ctx.user.id).map((x) => x.name).join(', ');
    return { chat, members, member_count: members.length, muted: m ? m.muted : false, audit };
  });

  r.get('/api/chats/:id/messages', async (ctx) => {
    const id = intParam(ctx.params.id);
    const m = await membership(id, ctx.user.id);
    if (!m) {
      if (ctx.user.role !== 'admin') throw new HttpError(404, 'not_found');
      await db.query('INSERT INTO audit_log(user_id, action, detail) VALUES($1,$2,$3)', [ctx.user.id, 'chat_audit_read', String(id)]);
    }
    const before = Math.max(0, Math.trunc(Number(ctx.query.get('before')) || 0));
    const rows = await db.many(
      `SELECT m.id, m.body, m.image_media_id, m.created_at, m.user_id, u.name AS user_name
         FROM messages m LEFT JOIN users u ON u.id=m.user_id
        WHERE m.chat_id=$1 AND ($2 = 0 OR m.id < $2) ORDER BY m.id DESC LIMIT 50`, [id, before]);
    return { messages: rows.reverse() };
  });

  r.post('/api/chats/:id/messages', async (ctx) => {
    const id = intParam(ctx.params.id);
    const m = await membership(id, ctx.user.id);
    if (!m) throw new HttpError(403, 'forbidden'); // admin audit is read-only
    const b = await ctx.body();
    const body = String(b.body || '').trim().slice(0, 4000);
    const img = b.image_media_id ? Number(b.image_media_id) : null;
    if (!body && !img) throw new HttpError(400, 'empty_message');
    if (img && !(await db.one(`SELECT 1 FROM media WHERE id=$1 AND kind='image' AND uploaded_by=$2`, [img, ctx.user.id]))) throw new HttpError(400, 'bad_image');
    const msg = await db.one(
      `INSERT INTO messages(chat_id,user_id,body,image_media_id) VALUES($1,$2,$3,$4) RETURNING id, body, image_media_id, created_at, user_id`,
      [id, ctx.user.id, body, img]);
    msg.user_name = ctx.user.name; msg.chat_id = id;
    await db.query('UPDATE chat_members SET last_read_id=$3 WHERE chat_id=$1 AND user_id=$2', [id, ctx.user.id, msg.id]);
    const members = await db.many('SELECT user_id, muted FROM chat_members WHERE chat_id=$1', [id]);
    realtime.publish(members.map((x) => x.user_id), 'message', msg);
    const chat = await db.one('SELECT kind, name FROM chats WHERE id=$1', [id]);
    // Push to members who aren't muted and aren't connected right now (no SMS for chat).
    const title = strings.push_new_message.replace('{name}', ctx.user.name);
    for (const x of members) {
      if (x.user_id === ctx.user.id || x.muted || realtime.isOnline(x.user_id)) continue;
      push.sendPush(x.user_id, { title: chat.kind === 'group' ? `${chat.name}` : title, body: chat.kind === 'group' ? `${ctx.user.name}: ${body || '📷'}`.slice(0, 160) : (body || '📷').slice(0, 160), url: `/#/chat/${id}`, tag: 'chat-' + id }).catch(() => {});
    }
    return { message: msg };
  });

  r.post('/api/chats/:id/read', async (ctx) => {
    const id = intParam(ctx.params.id);
    const { last_id } = await ctx.body();
    await db.query('UPDATE chat_members SET last_read_id=GREATEST(last_read_id,$3) WHERE chat_id=$1 AND user_id=$2', [id, ctx.user.id, Number(last_id) || 0]);
    return { ok: true };
  });

  r.post('/api/chats/:id/mute', async (ctx) => {
    const id = intParam(ctx.params.id);
    const { muted } = await ctx.body();
    const res = await db.one('UPDATE chat_members SET muted=$3 WHERE chat_id=$1 AND user_id=$2 RETURNING muted', [id, ctx.user.id, !!muted]);
    if (!res) throw new HttpError(404, 'not_found');
    return { muted: res.muted };
  });

  // Admin read-only audit list.
  r.get('/api/admin/chats', async (ctx) => {
    perm.need(ctx.user, 'admin');
    const rows = await db.many(
      `SELECT c.id, c.kind, c.name, (SELECT count(*) FROM messages m WHERE m.chat_id=c.id) AS messages,
              (SELECT max(created_at) FROM messages m WHERE m.chat_id=c.id) AS last_at,
              (SELECT string_agg(u.name, ', ') FROM chat_members x JOIN users u ON u.id=x.user_id WHERE x.chat_id=c.id AND c.kind='direct') AS people
         FROM chats c ORDER BY last_at DESC NULLS LAST, c.name LIMIT 300`);
    rows.forEach((c) => { if (c.kind === 'direct') c.name = c.people || 'Direct'; });
    return { chats: rows };
  });
};
