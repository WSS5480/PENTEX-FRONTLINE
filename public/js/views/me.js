import { api, state, t, esc, $, $$, header, wireBack, toast, errText, fmtDate, badge, isRole, loading, S } from '../core.js';
import { refreshBadges, sideLinks } from '../app.js';

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function urlB64ToUint8Array(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

/** Ask permission + subscribe + register with the server. */
export async function enablePush(silent = false) {
  if (!pushSupported()) { if (!silent) toast(isIos() && !isStandalone() ? t('push.ios_first') : t('push.unsupported'), 'bad'); return false; }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { if (!silent) toast(t('push.denied'), 'bad'); return false; }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(state.config.vapidPublicKey) });
  await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
  if (!silent) toast(t('push.on'));
  return true;
}

async function pushState() {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  try { const reg = await navigator.serviceWorker.getRegistration(); const sub = reg && (await reg.pushManager.getSubscription()); return sub ? 'on' : 'off'; } catch { return 'off'; }
}

/** Feed banner: install app (iPhone instructions) and/or turn on notifications. */
export function pushBanner() {
  if (localStorage.getItem('pf_banner_hidden') === '1') return '';
  if (isIos() && !isStandalone()) return `<div class="banner info" id="pbanner"><div class="grow"><strong>${esc(t('install.title'))}</strong><br>${esc(t('install.ios'))}</div><button class="icon-btn" id="pb-x" aria-label="${esc(t('close'))}">✕</button></div>`;
  if (pushSupported() && Notification.permission === 'default') return `<div class="banner info" id="pbanner"><div class="grow"><strong>${esc(t('push.title'))}</strong><br>${esc(t('push.why'))}</div><button class="btn small primary" id="pb-on">${esc(t('push.turn_on'))}</button><button class="icon-btn" id="pb-x" aria-label="${esc(t('close'))}">✕</button></div>`;
  return '';
}
export function wirePushBanner(el) {
  const x = $('#pb-x', el); if (x) x.addEventListener('click', () => { localStorage.setItem('pf_banner_hidden', '1'); $('#pbanner', el).remove(); });
  const on = $('#pb-on', el); if (on) on.addEventListener('click', async () => { try { if (await enablePush()) $('#pbanner', el).remove(); } catch (e) { toast(t('push.failed'), 'bad'); } });
}

export async function profile(el) {
  const me = (state.me = await api('/api/me'));
  const u = me.user;
  const ps = await pushState();
  el.innerHTML = header(t('nav.profile'), { back: '#/more' }) + `<div class="pad">
    <section class="card"><h2>${esc(u.name)}</h2>
      <p>${esc(S.role[u.role])}${me.store ? ' · ' + esc(t('store_n', { n: me.store.number })) + ' ' + esc(me.store.name) : ''}${me.region ? ' · ' + esc(me.region.name) : ''}</p>
      <p class="muted">${esc(u.phone)}</p>
      ${me.region && me.region.rm_booking && isRole('staff', 'manager') ? `<a class="btn" href="${esc(me.region.rm_booking)}" target="_blank" rel="noopener">📅 ${esc(t('store.book_rm', { name: me.region.rm_name || '' }))} ↗</a>` : ''}
    </section>

    <section class="card"><h2>${esc(t('push.title'))}</h2>
      <p>${esc(t('push.state.' + ps))}</p>
      ${ps === 'off' ? `<button class="btn primary" id="push-on">${esc(t('push.turn_on'))}</button>` : ''}
      ${ps === 'on' ? `<button class="btn" id="push-test">${esc(t('push.test'))}</button> <button class="btn" id="push-off">${esc(t('push.turn_off'))}</button>` : ''}
      ${isIos() && !isStandalone() ? `<div class="install-steps"><strong>${esc(t('install.title'))}</strong><ol><li>${esc(t('install.step1'))}</li><li>${esc(t('install.step2'))}</li><li>${esc(t('install.step3'))}</li></ol></div>` : ''}
      ${window.__installPrompt ? `<button class="btn" id="install">${esc(t('install.button'))}</button>` : ''}
    </section>

    <section class="card"><h2>${esc(t('profile.texts'))}</h2>
      <label class="check"><input type="checkbox" id="sms" ${u.consent_sms && !u.sms_opt_out ? 'checked' : ''}> <span>${esc(t('consent.sms'))}</span></label>
      <p class="muted small">${esc(t('profile.stop_hint'))}</p>
    </section>

    ${isRole('rm', 'exec', 'admin') ? `<section class="card"><h2>${esc(t('profile.booking'))}</h2>
      <form id="bf" class="stack"><label for="bl">${esc(t('profile.booking_hint'))}</label><input id="bl" type="url" placeholder="https://outlook.office.com/bookwithme/..." value="${esc(u.booking_link || '')}"><button class="btn primary">${esc(t('save'))}</button></form></section>` : ''}

    <section class="card"><h2>${esc(t('profile.consent'))}</h2><p class="muted small">${esc(t('profile.consented', { when: fmtDate(u.consent_at) }))}</p><details><summary>${esc(t('profile.wording'))}</summary><p class="small">${esc(me.consentText)}</p></details></section>
    <button class="btn wide danger" id="logout">${esc(t('logout'))}</button>
  </div>`;
  wireBack(el);
  const on = $('#push-on', el); if (on) on.addEventListener('click', async () => { try { await enablePush(); profile(el); } catch { toast(t('push.failed'), 'bad'); } });
  const test = $('#push-test', el); if (test) test.addEventListener('click', async () => { const r = await api('/api/push/test', { method: 'POST' }); toast(r.delivered ? t('push.test_sent') : t('push.failed')); });
  const off = $('#push-off', el); if (off) off.addEventListener('click', async () => {
    const reg = await navigator.serviceWorker.getRegistration(); const sub = reg && (await reg.pushManager.getSubscription());
    if (sub) { await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }); await sub.unsubscribe(); }
    profile(el);
  });
  const ins = $('#install', el); if (ins) ins.addEventListener('click', async () => { window.__installPrompt.prompt(); window.__installPrompt = null; });
  $('#sms', el).addEventListener('change', async (e) => { await api('/api/me', { method: 'PUT', body: { sms: e.target.checked } }); toast(t('saved')); });
  const bf = $('#bf', el); if (bf) bf.addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/api/me', { method: 'PUT', body: { booking_link: $('#bl', el).value } }); toast(t('saved')); } catch (ex) { toast(errText(ex), 'bad'); } });
  $('#logout', el).addEventListener('click', async () => { await api('/api/auth/logout', { method: 'POST' }); location.hash = '#/login'; });
}

export async function notifications(el) {
  el.innerHTML = loading();
  const r = await api('/api/notifications');
  el.innerHTML = header(t('nav.notifications'), { back: '#/more' }) + `<div class="pad">
    ${r.notifications.map((x) => `<a class="card ${x.read_at ? '' : 'unread'}" href="${esc(x.url || '#/')}"><strong>${esc(x.title)}</strong>${x.body ? `<p>${esc(x.body)}</p>` : ''}<span class="muted small">${esc(fmtDate(x.created_at))}</span></a>`).join('') || `<p class="empty">${esc(t('nothing_here'))}</p>`}
  </div>`;
  wireBack(el);
  if (r.notifications.some((x) => !x.read_at)) api('/api/notifications/read', { method: 'POST' }).then(refreshBadges).catch(() => {});
}

export async function more(el) {
  const links = sideLinks().filter((l) => !['#/', '#/chat'].includes(l.href));
  const b = state.badges || {};
  el.innerHTML = header(t('tab.more')) + `<div class="pad"><nav class="menu">
    ${links.map((l) => `<a class="menu-item" href="${l.href}"><span class="grow">${esc(l.label)}</span>${l.href === '#/notifications' ? badge(b.notifications) : ''}${l.href === '#/approvals' ? badge(b.approvals) : ''}<span class="chev">›</span></a>`).join('')}
  </nav>
  <p class="muted small center">${esc(t('app_name'))} · ${esc(state.me.user.name)}</p></div>`;
}
