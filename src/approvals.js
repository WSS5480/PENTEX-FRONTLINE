'use strict';
// Tells approvers (Tom) when drafts land. Coalesced so a batch of 20 drafts = 1 notification.
const db = require('./db');
const strings = require('./i18n').en;

let timer = null;
function notifyApproversSoon(delayMs = 1500) {
  if (timer) return;
  timer = setTimeout(async () => {
    timer = null;
    try { await notifyApprovers(); } catch (e) { console.error('[approvals] notify failed', e.message); }
  }, delayMs);
  if (timer.unref) timer.unref();
}

async function notifyApprovers() {
  const delivery = require('./delivery');
  const n = (await db.one(`SELECT count(*) AS n FROM posts WHERE status='pending_approval'`)).n;
  if (!n) return;
  const approvers = await db.many(`SELECT id FROM users WHERE active AND role='exec' AND is_approver`);
  for (const a of approvers) {
    await delivery.notify(a.id, strings.notif_approval_waiting.replace('{n}', n), '', '/#/approvals');
  }
}

function cancel() { if (timer) clearTimeout(timer); timer = null; }

module.exports = { notifyApproversSoon, notifyApprovers, cancel };
