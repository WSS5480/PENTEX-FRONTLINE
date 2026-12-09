// Core helpers shared by every view: strings, API, escaping, formatting, UI building blocks.
export const S = window.I18N.en;

/** t('key') or t('a.b'); {vars} merged. Missing keys show the key (and warn). */
export function t(key, vars) {
  let v = key.split('.').reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), S.ui);
  if (v === undefined) v = key.split('.').reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), S);
  if (v === undefined) { console.warn('missing string', key); v = key; }
  if (vars) v = String(v).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));
  return v;
}

/** Escape any user content before it goes into HTML. */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
/** Escape then turn URLs into links and newlines into <br>. */
export function richText(s) {
  return esc(s).replace(/(https?:\/\/[^\s<]+)/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`).replace(/\n/g, '<br>');
}

export const state = { me: null, config: null, badges: {} };

export class ApiError extends Error { constructor(status, code, data) { super(code); this.status = status; this.code = code; this.data = data; } }

export async function api(path, { method = 'GET', body, raw, headers = {}, keepalive } = {}) {
  const opts = { method, headers: { ...headers }, credentials: 'same-origin', keepalive };
  if (raw !== undefined) opts.body = raw;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  const r = await fetch(path, opts);
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json().catch(() => ({})) : await r.text();
  if (!r.ok) {
    if (r.status === 401 && !path.startsWith('/api/auth') && location.hash !== '#/login') { location.hash = '#/login'; }
    throw new ApiError(r.status, (data && data.error) || 'error', data);
  }
  return data;
}

export function errText(e) {
  const code = e && e.code ? e.code : 'error';
  const m = S.ui.errors[code];
  return m || S.ui.errors.generic;
}

// ---------- formatting ----------
const TZ = 'America/Chicago';
export function fmtDate(d, withTime = true) {
  if (!d) return '';
  const x = new Date(d);
  return x.toLocaleString('en-US', withTime ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: TZ } : { month: 'short', day: 'numeric', year: 'numeric', timeZone: TZ });
}
export function fmtWeek(w) {
  if (!w) return '';
  const [y, m, d] = w.split('-').map(Number);
  return t('week_of', { date: new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) });
}
export function ago(d) {
  if (!d) return '';
  const s = Math.max(0, (Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return t('time.now');
  if (s < 3600) return t('time.min', { n: Math.floor(s / 60) });
  if (s < 86400) return t('time.hr', { n: Math.floor(s / 3600) });
  if (s < 7 * 86400) return t('time.day', { n: Math.floor(s / 86400) });
  return fmtDate(d, false);
}
export const pct = (v) => (v === null || v === undefined ? '-' : `${Math.round(v)}%`);
export const n = (v) => (v === null || v === undefined || v === '' ? '-' : String(v));
export function initials(name) { return String(name || '?').split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase(); }

// ---------- UI building blocks ----------
export function $(sel, root = document) { return root.querySelector(sel); }
export function $$(sel, root = document) { return [...root.querySelectorAll(sel)]; }

/** Header with optional Back button. back = route string or true (history). */
export function header(title, { back, actions = '' } = {}) {
  const b = back ? `<button class="back" data-back="${esc(back === true ? '' : back)}" aria-label="${esc(t('back'))}">‹ ${esc(t('back'))}</button>` : '';
  return `<header class="view-head">${b}<h1>${esc(title)}</h1><div class="head-actions">${actions}</div></header>`;
}

/** Wire Back buttons: go back in app history if we navigated here, else to the parent route. */
export function wireBack(root) {
  $$('[data-back]', root).forEach((btn) => btn.addEventListener('click', () => {
    const target = btn.getAttribute('data-back');
    if (window.__navStack && window.__navStack.length > 1) history.back();
    else location.hash = target || '#/';
  }));
}

/**
 * Responsive data list: a real table on desktop (headers aligned with their data: numbers right,
 * text left) and wrapped cards on phones (no sideways scrolling).
 * cols: [{key,label,num,render(row)}]. opts.href(row) makes rows drill down.
 */
export function dataTable(cols, rows, opts = {}) {
  if (!rows.length) return `<p class="empty">${esc(opts.empty || t('nothing_here'))}</p>`;
  const cell = (c, r) => (c.render ? c.render(r) : esc(n(r[c.key])));
  const href = opts.href || (() => null);
  const head = cols.map((c) => `<th class="${c.num ? 'num' : 'txt'}" scope="col">${esc(c.label)}</th>`).join('');
  const body = rows.map((r) => {
    const h = href(r);
    return `<tr${h ? ` class="link" data-href="${esc(h)}" tabindex="0"` : ''}>${cols.map((c) => `<td class="${c.num ? 'num' : 'txt'}">${cell(c, r)}</td>`).join('')}${h ? '<td class="chev" aria-hidden="true">›</td>' : ''}</tr>`;
  }).join('');
  const cards = rows.map((r) => {
    const h = href(r);
    const [first, ...rest] = cols;
    const tag = h ? 'a' : 'div';
    return `<${tag} class="dcard${h ? ' link' : ''}"${h ? ` href="${esc(h)}"` : ''}>
      <div class="dcard-title">${cell(first, r)}${h ? '<span class="chev" aria-hidden="true">›</span>' : ''}</div>
      <dl class="dcard-grid">${rest.map((c) => `<div><dt>${esc(c.label)}</dt><dd class="${c.num ? 'num' : ''}">${cell(c, r)}</dd></div>`).join('')}</dl>
    </${tag}>`;
  }).join('');
  return `<div class="dt"><table class="dt-table"><thead><tr>${head}${rows.some(href) ? '<th aria-hidden="true"></th>' : ''}</tr></thead><tbody>${body}</tbody></table><div class="dt-cards">${cards}</div></div>`;
}
export function wireRows(root) {
  $$('tr[data-href]', root).forEach((tr) => {
    const go = () => { location.hash = tr.getAttribute('data-href').replace(/^#/, '#'); };
    tr.addEventListener('click', go);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  });
}

export function toast(msg, kind = 'ok') {
  let el = $('#toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.className = `toast show ${kind}`;
  el.textContent = msg;
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.className = 'toast'; }, 3200);
}

export function confirmBox(message) { return Promise.resolve(window.confirm(message)); }

export function badge(count) { return count ? `<span class="badge">${count > 99 ? '99+' : count}</span>` : ''; }

export function roleLabel(r) { return S.role[r] || r; }
export function tierLabel(tr) { return tr ? S.tier[tr] || tr : ''; }
export function metricLabel(m) { return m ? S.metric[m] || String(m).replace(/_/g, ' ') : ''; }
export function typeLabel(x) { return S.post_type[x] || x; }

export function isRole(...roles) { return state.me && roles.includes(state.me.user.role); }
export const isLeader = () => isRole('exec', 'admin');
export const isApprover = () => state.me && (state.me.user.role === 'admin' || (state.me.user.role === 'exec' && state.me.user.is_approver));

/** Upload a File to /api/media. Returns media row. */
export async function upload(file, kind) {
  const r = await fetch(`/api/media?kind=${kind}`, {
    method: 'POST', body: file, credentials: 'same-origin',
    headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name || 'upload').slice(0, 120) },
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, data.error || 'error', data);
  return data.media;
}

export function loading() { return `<div class="loading" aria-busy="true">${esc(t('loading'))}</div>`; }
