// Pentex Frontline SPA: hash router, shell (top bar, bottom tabs / side nav), live updates.
import { api, state, t, esc, $, $$, badge, isRole, isApprover, toast } from './core.js';
import * as authV from './views/auth.js';
import * as feedV from './views/feed.js';
import * as videoV from './views/videos.js';
import * as chatV from './views/chat.js';
import * as storeV from './views/store.js';
import * as storyV from './views/stories.js';
import * as leadV from './views/leaders.js';
import * as adminV from './views/admin.js';
import * as meV from './views/me.js';

const ALL = ['staff', 'manager', 'rm', 'exec', 'admin'];
const MGR = ['manager', 'rm', 'exec', 'admin'];
const LEAD = ['rm', 'exec', 'admin'];
const EXEC = ['exec', 'admin'];
const ADMIN = ['admin'];

// [pattern, render, roles, navKey]
const ROUTES = [
  ['/', feedV.feed, ALL, 'feed'],
  ['/post/:id', feedV.post, ALL, 'feed'],
  ['/post/:id/receipts', feedV.receipts, MGR, 'feed'],
  ['/post/:id/receipts/:storeId', feedV.receiptPeople, MGR, 'feed'],
  ['/compose', feedV.compose, MGR, 'more'],
  ['/sent', feedV.sent, MGR, 'more'],
  ['/videos', videoV.list, ALL, 'videos'],
  ['/video/:id', videoV.player, ALL, 'videos'],
  ['/videos/upload', videoV.upload, LEAD, 'videos'],
  ['/chat', chatV.list, ALL, 'chat'],
  ['/chat/new', chatV.newChat, ALL, 'chat'],
  ['/chat/:id', chatV.thread, ALL, 'chat'],
  ['/store', storeV.myStore, ['staff', 'manager'], 'store'],
  ['/store/:id', storeV.store, ALL, 'store'],
  ['/leaderboard', storeV.leaderboard, ALL, 'more'],
  ['/playbooks', storeV.playbooks, ALL, 'more'],
  ['/playbook/:metric', storeV.playbook, ALL, 'more'],
  ['/stories', storyV.list, MGR, 'more'],
  ['/stories/new', storyV.submit, MGR, 'more'],
  ['/approvals', leadV.approvals, EXEC, 'approvals'],
  ['/dashboard', leadV.dashboard, LEAD, 'dashboard'],
  ['/reports/views/:videoId', leadV.viewReport, LEAD, 'dashboard'],
  ['/reports/views/:videoId/region/:regionId', leadV.viewRegion, LEAD, 'dashboard'],
  ['/reports/views/:videoId/store/:storeId', leadV.viewStore, MGR, 'dashboard'],
  ['/reports/huddles/:videoId', leadV.huddleReport, LEAD, 'dashboard'],
  ['/reports/must-read', leadV.mustRead, LEAD, 'dashboard'],
  ['/reports/commitments', leadV.commitments, LEAD, 'dashboard'],
  ['/reports/bottom10', leadV.bottom10, LEAD, 'dashboard'],
  ['/reports/sms', leadV.smsReport, LEAD, 'dashboard'],
  ['/reports/sms/:store', leadV.smsStore, LEAD, 'dashboard'],
  ['/rm', leadV.rmStores, LEAD, 'rm'],
  ['/rm/calls', leadV.callList, LEAD, 'rm'],
  ['/notifications', meV.notifications, ALL, 'more'],
  ['/profile', meV.profile, ALL, 'more'],
  ['/more', meV.more, ALL, 'more'],
  ['/admin', adminV.menu, ADMIN, 'admin'],
  ['/admin/users', adminV.users, ADMIN, 'admin'],
  ['/admin/user/:id', adminV.userEdit, ADMIN, 'admin'],
  ['/admin/import', adminV.importPage, ADMIN, 'admin'],
  ['/admin/stores', adminV.stores, ADMIN, 'admin'],
  ['/admin/tiers', adminV.tiersPage, ADMIN, 'admin'],
  ['/admin/automations', adminV.automations, ADMIN, 'admin'],
  ['/admin/automation/:key', adminV.automationEdit, ADMIN, 'admin'],
  ['/admin/settings', adminV.settings, ADMIN, 'admin'],
  ['/admin/outbox', adminV.outbox, ADMIN, 'admin'],
  ['/admin/chats', adminV.chats, ADMIN, 'admin'],
  ['/admin/audit', adminV.audit, ADMIN, 'admin'],
].map(([p, fn, roles, nav]) => {
  const keys = [];
  const re = new RegExp('^' + p.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  return { re, keys, fn, roles, nav };
});

/** Tabs per role (phone bottom bar). Desktop side nav shows the full list. */
function tabsFor(role) {
  const T = {
    feed: ['#/', 'tab.feed', '🏠'], videos: ['#/videos', 'tab.videos', '▶'], chat: ['#/chat', 'tab.chat', '💬'],
    store: ['#/store', 'tab.store', '🏬'], more: ['#/more', 'tab.more', '☰'], dashboard: ['#/dashboard', 'tab.dashboard', '📊'],
    approvals: ['#/approvals', 'tab.approvals', '✔'], rm: ['#/rm', 'tab.rm', '🗺'],
  };
  let keys;
  if (role === 'staff' || role === 'manager') keys = ['feed', 'videos', 'chat', 'store', 'more'];
  else if (role === 'rm') keys = ['feed', 'dashboard', 'rm', 'chat', 'more'];
  else if (isApprover()) keys = ['feed', 'dashboard', 'approvals', 'chat', 'more'];
  else keys = ['feed', 'dashboard', 'videos', 'chat', 'more'];
  return keys.map((k) => ({ key: k, href: T[k][0], label: t(T[k][1]), icon: T[k][2] }));
}
export function sideLinks() {
  const r = state.me.user.role;
  const L = [];
  const add = (href, key, nav, cond = true) => { if (cond) L.push({ href, label: t(key), nav }); };
  add('#/', 'tab.feed', 'feed');
  add('#/dashboard', 'tab.dashboard', 'dashboard', LEAD.includes(r));
  add('#/approvals', 'tab.approvals', 'approvals', isApprover());
  add('#/videos', 'tab.videos', 'videos');
  add('#/chat', 'tab.chat', 'chat');
  add('#/store', 'tab.store', 'store', r === 'staff' || r === 'manager');
  add('#/rm', 'tab.rm', 'rm', LEAD.includes(r));
  add('#/leaderboard', 'nav.leaderboard', 'more');
  add('#/playbooks', 'nav.playbooks', 'more');
  add('#/stories', 'nav.stories', 'more', MGR.includes(r));
  add('#/compose', 'nav.compose', 'more', MGR.includes(r));
  add('#/sent', 'nav.sent', 'more', MGR.includes(r));
  add('#/notifications', 'nav.notifications', 'more');
  add('#/profile', 'nav.profile', 'more');
  add('#/admin', 'nav.admin', 'admin', r === 'admin');
  return L;
}

function shell() {
  const me = state.me;
  const tabs = tabsFor(me.user.role);
  document.body.innerHTML = `
    ${state.config.demo ? `<div class="demo-banner" role="note">${esc(t('demo_banner'))}</div>` : ''}
    <div class="app">
      <nav class="side" aria-label="${esc(t('nav.main'))}">
        <div class="brand"><span class="logo">B</span><span>${esc(t('app_name'))}</span></div>
        <div class="side-links">${sideLinks().map((l) => `<a href="${l.href}" data-nav="${l.nav}" data-href="${l.href}">${esc(l.label)}<span class="nb" data-badge-for="${l.href}"></span></a>`).join('')}</div>
        <div class="side-user">${esc(me.user.name)}<br><small>${esc(t('role.' + me.user.role))}${me.store ? ' · ' + esc(t('store_n', { n: me.store.number })) : ''}</small></div>
      </nav>
      <main id="view" tabindex="-1"></main>
      <nav class="tabs" aria-label="${esc(t('nav.main'))}">
        ${tabs.map((x) => `<a href="${x.href}" data-nav="${x.key}" data-href="${x.href}"><span class="ti" aria-hidden="true">${x.icon}</span><span class="tl">${esc(x.label)}</span><span class="nb" data-badge-for="${x.href}"></span></a>`).join('')}
      </nav>
    </div>`;
  const banner = $('.demo-banner');
  const setBanner = () => document.documentElement.style.setProperty('--banner-h', (banner ? banner.offsetHeight : 0) + 'px');
  setBanner(); window.addEventListener('resize', setBanner);
}

function setActiveNav(nav, hash) {
  $$('[data-nav]').forEach((a) => {
    const on = a.getAttribute('data-nav') === nav || a.getAttribute('data-href') === hash;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

export async function refreshBadges() {
  if (!state.me) return;
  try {
    const b = await api('/api/badges');
    state.badges = b;
    const map = { '#/': b.feed, '#/chat': b.chat, '#/approvals': b.approvals, '#/notifications': b.notifications, '#/more': b.notifications };
    $$('[data-badge-for]').forEach((el) => { el.innerHTML = badge(map[el.getAttribute('data-badge-for')] || 0); });
    if (navigator.setAppBadge) navigator.setAppBadge((b.feed || 0) + (b.chat || 0)).catch(() => {});
  } catch {}
}

let es = null;
function startStream() {
  if (es) es.close();
  es = new EventSource('/api/stream');
  es.addEventListener('message', (e) => { window.dispatchEvent(new CustomEvent('pf:message', { detail: JSON.parse(e.data) })); refreshBadges(); });
  es.addEventListener('badge', () => refreshBadges());
}

let cleanup = null;
async function route() {
  const hash = location.hash.replace(/^#/, '') || '/';
  if (typeof cleanup === 'function') { try { cleanup(); } catch {} }
  cleanup = null;
  if (hash === '/login') { if (es) { es.close(); es = null; } return authV.login(); }
  if (!state.me) {
    try { state.me = await api('/api/me'); } catch { location.hash = '#/login'; return; }
  }
  if (!state.me.user.consent_at) return authV.consent();
  if (!$('.app')) { shell(); startStream(); refreshBadges(); }
  const path = hash.split('?')[0];
  let match = null;
  for (const r of ROUTES) { const m = r.re.exec(path); if (m) { match = { r, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) }; break; } }
  // Each navigation renders into a fresh container, so a slow view that finishes late writes into
  // a detached element instead of overwriting the screen the user has moved on to.
  const el = document.createElement('div');
  el.className = 'view-root';
  $('#view').replaceChildren(el);
  if (!match) { el.innerHTML = `<div class="pad"><h1>${esc(t('not_found'))}</h1><a class="btn" href="#/">${esc(t('go_home'))}</a></div>`; return; }
  if (!match.r.roles.includes(state.me.user.role) || (match.r.nav === 'approvals' && !isApprover())) { el.innerHTML = `<div class="pad"><h1>${esc(t('no_access'))}</h1><a class="btn" href="#/">${esc(t('go_home'))}</a></div>`; return; }
  setActiveNav(match.r.nav, '#' + path);
  el.scrollTop = 0; window.scrollTo(0, 0);
  try {
    cleanup = await match.r.fn(el, match.params, new URLSearchParams(hash.split('?')[1] || ''));
  } catch (e) {
    console.error(e);
    el.innerHTML = `<div class="pad"><h1>${esc(t('errors.generic'))}</h1><a class="btn" href="/">${esc(t('reload'))}</a></div>`;
  }
  $('#view').focus({ preventScroll: true });
}

// In-app navigation stack so Back returns to where you came from (or the parent route if you deep-linked).
window.__navStack = [location.hash || '#/'];
window.addEventListener('hashchange', () => {
  const h = location.hash || '#/';
  const st = window.__navStack;
  if (st.length > 1 && st[st.length - 2] === h) st.pop(); else st.push(h);
  if (st.length > 50) st.splice(0, st.length - 50);
  route();
});

export async function boot() {
  try { state.config = await api('/api/config'); } catch { state.config = { demo: false }; }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); window.__installPrompt = e; });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshBadges(); });
  route();
}

export function resetSession() { state.me = null; if (es) { es.close(); es = null; } document.body.innerHTML = ''; }
export function rerender() { route(); }
export { toast, isRole };

boot();
