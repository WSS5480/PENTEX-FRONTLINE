'use strict';
// Role + scope rules. Every API route calls into these; the UI only mirrors them.
const db = require('./db');
const { HttpError } = require('./http');

const ROLES = ['staff', 'manager', 'rm', 'exec', 'admin'];
const RANK = { staff: 1, manager: 2, rm: 3, exec: 4, admin: 5 };

function need(user, ...roles) {
  if (!user) throw new HttpError(401, 'login_required');
  if (!roles.includes(user.role)) throw new HttpError(403, 'forbidden');
}
function atLeast(user, role) {
  if (!user) throw new HttpError(401, 'login_required');
  if (RANK[user.role] < RANK[role]) throw new HttpError(403, 'forbidden');
}
const isLeader = (u) => u && (u.role === 'exec' || u.role === 'admin');
const isApprover = (u) => u && (u.role === 'admin' || (u.role === 'exec' && u.is_approver));

/** Region ids an RM covers (regions.rm_user_id or their own region_id). */
async function rmRegionIds(user) {
  if (user._rmRegions) return user._rmRegions;
  const rows = await db.many('SELECT id FROM regions WHERE rm_user_id=$1', [user.id]);
  const ids = new Set(rows.map((r) => r.id));
  if (user.region_id) ids.add(user.region_id);
  user._rmRegions = [...ids];
  return user._rmRegions;
}

/**
 * Store ids the user may see reporting for. null = all stores.
 * staff/manager: own store. rm: stores in their regions. exec/admin: all.
 */
async function scopeStoreIds(user) {
  if (isLeader(user)) return null;
  if (user.role === 'rm') {
    const regions = await rmRegionIds(user);
    if (!regions.length) return [];
    const rows = await db.many('SELECT id FROM stores WHERE region_id = ANY($1::int[])', [regions]);
    return rows.map((r) => r.id);
  }
  return user.store_id ? [user.store_id] : [];
}

async function canSeeStore(user, storeId) {
  const scope = await scopeStoreIds(user);
  return scope === null || scope.includes(Number(storeId));
}

/**
 * Bottom-10 privacy: only the store's own manager, its RM, and exec/admin may ever see
 * that a store is bottom 10. Staff never see the bottom10 label (even for their own store).
 */
async function canSeeBottom10For(user, storeId) {
  if (isLeader(user)) return true;
  if (user.role === 'rm') return canSeeStore(user, storeId);
  if (user.role === 'manager') return Number(user.store_id) === Number(storeId);
  return false;
}

module.exports = { ROLES, RANK, need, atLeast, isLeader, isApprover, rmRegionIds, scopeStoreIds, canSeeStore, canSeeBottom10For };
