import { api, state, t, esc, richText, $, $$, header, wireBack, dataTable, wireRows, toast, errText, fmtDate, fmtWeek, pct, n, tierLabel, metricLabel, typeLabel, isRole, isApprover, loading, S } from '../core.js';
import { refreshBadges } from '../app.js';

// ---------------- Approval queue (Tom) ----------------
export async function approvals(el) {
  el.innerHTML = loading();
  const r = await api('/api/approvals');
  el.innerHTML = header(t('appr.title')) + `<div class="pad">
    <p class="muted">${esc(r.posts.length ? t('appr.intro', { n: r.posts.length }) : t('appr.empty'))}</p>
    ${r.posts.map((p) => `<article class="card appr" data-id="${p.id}">
      <div class="post-meta"><span class="chip type-${esc(p.type)}">${esc(typeLabel(p.type))}</span><span class="chip">${esc(t('appr.source.' + (p.automation_key ? 'automation' : p.source)))}</span>${p.private ? `<span class="chip">${esc(t('sent.private'))}</span>` : ''}</div>
      <p class="muted small">${esc(t('appr.to', { n: p.recipients }))}: ${esc(p.recipient_names.join(', '))}${p.recipients > p.recipient_names.length ? '…' : ''}</p>
      <div class="view">
        <h2>${esc(p.title)}</h2><div class="body">${richText(p.body)}</div>
        ${p.sms_text && p.deliver_sms ? `<p class="sms-preview"><span class="muted small">${esc(t('appr.text'))}</span><br>${esc(p.sms_text)}</p>` : ''}
      </div>
      <div class="edit stack" hidden>
        <label>${esc(t('compose.headline'))}<input class="e-title" value="${esc(p.title)}" maxlength="200"></label>
        <label>${esc(t('compose.message'))}<textarea class="e-body" rows="7">${esc(p.body)}</textarea></label>
        ${p.deliver_sms ? `<label>${esc(t('appr.text'))}<textarea class="e-sms" rows="2" maxlength="300">${esc(p.sms_text || '')}</textarea></label>` : ''}
      </div>
      <details class="sched"><summary>${esc(t('appr.schedule'))}</summary><input type="datetime-local" class="e-when" aria-label="${esc(t('compose.send_at'))}"></details>
      <div class="btn-row">
        <button class="btn primary big" data-act="approve">✓ ${esc(t('appr.approve'))}</button>
        <button class="btn big" data-act="edit">✎ ${esc(t('edit'))}</button>
        <button class="btn big danger" data-act="reject">✕ ${esc(t('appr.reject'))}</button>
      </div></article>`).join('')}
  </div>`;
  $$('.appr', el).forEach((card) => {
    const id = card.dataset.id;
    $('[data-act=edit]', card).addEventListener('click', () => { $('.view', card).hidden = true; $('.edit', card).hidden = false; $('.e-body', card).focus(); });
    $('[data-act=approve]', card).addEventListener('click', async () => {
      const editing = !$('.edit', card).hidden;
      const when = $('.e-when', card).value;
      const body = { send_at: when ? new Date(when).toISOString() : null };
      if (editing) { body.title = $('.e-title', card).value; body.body = $('.e-body', card).value; if ($('.e-sms', card)) body.sms_text = $('.e-sms', card).value; }
      try { const res = await api(`/api/approvals/${id}/approve`, { method: 'POST', body }); toast(res.scheduled ? t('appr.scheduled') : t('appr.sent', { n: res.recipients || 0 })); card.remove(); refreshBadges(); } catch (e) { toast(errText(e), 'bad'); }
    });
    $('[data-act=reject]', card).addEventListener('click', async () => {
      const reason = prompt(t('appr.reject_reason'));
      if (reason === null) return;
      try { await api(`/api/approvals/${id}/reject`, { method: 'POST', body: { reason } }); toast(t('appr.rejected')); card.remove(); refreshBadges(); } catch (e) { toast(errText(e), 'bad'); }
    });
  });
}

// ---------------- Dashboard ----------------
export async function dashboard(el) {
  el.innerHTML = loading();
  const r = await api('/api/dashboard');
  const T = r.tiles;
  const tile = (key, href, value, fmt = pct) => `<a class="tile" href="${href}"><div class="tl">${esc(t('dash.' + key))}</div><div class="tv">${value === null || value === undefined ? '-' : fmt(value)}</div><div class="td muted small">${esc(T[key].detail || '')}</div><span class="chev" aria-hidden="true">›</span></a>`;
  const vid = T.view_rate.video_id;
  el.innerHTML = header(t('dash.title')) + `<div class="pad">
    <p class="muted">${esc(fmtWeek(r.week))}${isRole('rm') ? ' · ' + esc(t('dash.your_region')) : ''}</p>
    ${r.pending_approvals ? `<a class="banner" href="#/approvals">✔ ${esc(t('dash.pending', { n: r.pending_approvals }))} ›</a>` : ''}
    <div class="tiles">
      ${tile('view_rate', vid ? `#/reports/views/${vid}` : '#/videos', T.view_rate.value)}
      ${tile('huddle', vid ? `#/reports/huddles/${vid}` : '#/videos', T.huddle.value)}
      ${tile('must_read', '#/reports/must-read', T.must_read.value)}
      ${tile('commitments', '#/reports/commitments', T.commitments.value)}
      ${tile('bottom10', '#/reports/bottom10', T.bottom10.value, (v) => esc(String(v)))}
      ${tile('sms_optin', '#/reports/sms', T.sms_optin.value)}
    </div>
    <div class="quick">
      <a class="btn" href="#/rm/calls">📞 ${esc(t('rm.call_list'))}</a>
      <a class="btn" href="#/rm">🗺 ${esc(t('tab.rm'))}</a>
      ${isRole('exec', 'admin') ? `<a class="btn" href="#/stories">🎬 ${esc(t('stories.tom_list'))}</a>` : ''}
      <a class="btn" href="#/compose">✍ ${esc(t('nav.compose'))}</a>
    </div>
  </div>`;
}

const rateCols = [
  { key: 'people', label: t('col.people'), num: true },
  { key: 'opened', label: t('col.opened'), num: true },
  { key: 'completed', label: t('col.completed'), num: true },
  { key: 'rate', label: t('col.view_rate'), num: true, render: (s) => `<span class="${s.rate < 50 ? 'bad' : s.rate >= 80 ? 'ok' : ''}">${pct(s.rate)}</span>` },
];
const storeCol = { key: 'number', label: t('col.store'), render: (s) => `${esc(t('store_n', { n: s.number }))} ${esc(s.name)}` };
const huddleCol = { key: 'huddle_played_at', label: t('col.huddle'), render: (s) => s.huddle_played_at ? `<span class="ok">✓ ${esc(fmtDate(s.huddle_played_at))}</span>` : `<span class="bad">${esc(t('no'))}</span>` };

export async function viewReport(el, { videoId }) {
  el.innerHTML = loading();
  const r = await api(`/api/reports/views/${videoId}`);
  el.innerHTML = header(t('rep.views'), { back: '#/dashboard' }) + `<div class="pad">
    <p class="lead">${esc(r.video.title)}</p>
    <div class="tiles small">
      <div class="tile static"><div class="tl">${esc(t('dash.view_rate'))}</div><div class="tv">${pct(r.totals.rate)}</div><div class="td small muted">${esc(r.totals.completed)} / ${esc(r.totals.people)}</div></div>
      <a class="tile" href="#/reports/huddles/${videoId}"><div class="tl">${esc(t('dash.huddle'))}</div><div class="tv">${pct(r.totals.huddle_pct)}</div><div class="td small muted">${esc(r.totals.huddles)} / ${esc(r.totals.stores)}</div><span class="chev">›</span></a>
    </div>
    ${r.regions.length > 1 ? `<h2>${esc(t('rep.by_region'))}</h2>${dataTable([{ key: 'region', label: t('col.region') }, { key: 'stores', label: t('col.stores'), num: true }, ...rateCols], r.regions, { href: (g) => `#/reports/views/${videoId}/region/${g.region_id || 0}` })}` : ''}
    <h2>${esc(t('rep.by_store'))}</h2>
    ${dataTable([storeCol, ...rateCols, huddleCol], [...r.stores].sort((a, b) => a.rate - b.rate), { href: (s) => `#/reports/views/${videoId}/store/${s.store_id}` })}
  </div>`;
  wireBack(el); wireRows(el);
}

export async function viewRegion(el, { videoId, regionId }) {
  el.innerHTML = loading();
  const r = await api(`/api/reports/views/${videoId}`);
  const stores = r.stores.filter((s) => String(s.region_id || 0) === String(regionId)).sort((a, b) => a.rate - b.rate);
  el.innerHTML = header(stores[0] ? stores[0].region : t('rep.views'), { back: `#/reports/views/${videoId}` }) + `<div class="pad">
    <p class="lead">${esc(r.video.title)}</p>
    ${dataTable([storeCol, ...rateCols, huddleCol], stores, { href: (s) => `#/reports/views/${videoId}/store/${s.store_id}` })}</div>`;
  wireBack(el); wireRows(el);
}

export async function viewStore(el, { videoId, storeId }) {
  el.innerHTML = loading();
  const r = await api(`/api/reports/views/${videoId}/store/${storeId}`);
  const back = isRole('manager') ? `#/video/${videoId}` : `#/reports/views/${videoId}`;
  el.innerHTML = header(`${t('store_n', { n: r.store.number })} ${r.store.name}`, { back }) + `<div class="pad">
    <p class="lead">${esc(r.video.title)}</p>
    <p>${r.huddle_played_at ? `<span class="chip ok">✓ ${esc(t('video.huddle_marked', { when: fmtDate(r.huddle_played_at) }))}</span>` : `<span class="chip warn">${esc(t('video.huddle_todo'))}</span>`}</p>
    ${dataTable([
      { key: 'name', label: t('col.name') },
      { key: 'role', label: t('col.role'), render: (p) => esc(S.role[p.role]) },
      { key: 'pct', label: t('col.watched'), num: true, render: (p) => pct(p.pct) },
      { key: 'seconds_watched', label: t('col.seconds'), num: true, render: (p) => esc(Math.round(p.seconds_watched || 0)) },
      { key: 'completed_at', label: t('col.status'), render: (p) => p.completed_at ? `<span class="ok">✓ ${esc(t('video.watched'))}</span>` : p.opened_at ? `<span class="warn">${esc(t('rep.started'))}</span>` : `<span class="bad">${esc(t('rep.not_opened'))}</span>` },
    ], r.people)}</div>`;
  wireBack(el);
}

export async function huddleReport(el, { videoId }) {
  el.innerHTML = loading();
  const r = await api(`/api/reports/views/${videoId}`);
  const stores = [...r.stores].sort((a, b) => (a.huddle_played_at ? 1 : 0) - (b.huddle_played_at ? 1 : 0) || a.number - b.number);
  el.innerHTML = header(t('rep.huddles'), { back: '#/dashboard' }) + `<div class="pad">
    <p class="lead">${esc(r.video.title)} · ${esc(t('rep.huddle_sum', { a: r.totals.huddles, b: r.totals.stores }))}</p>
    ${dataTable([storeCol, { key: 'region', label: t('col.region') }, huddleCol, { key: 'rate', label: t('col.view_rate'), num: true, render: (s) => pct(s.rate) }], stores, { href: (s) => `#/reports/views/${videoId}/store/${s.store_id}` })}</div>`;
  wireBack(el); wireRows(el);
}

export async function mustRead(el) {
  el.innerHTML = loading();
  const r = await api('/api/reports/must-read');
  el.innerHTML = header(t('dash.must_read'), { back: '#/dashboard' }) + `<div class="pad"><p class="muted">${esc(t('rep.since', { date: fmtDate(r.since, false) }))}</p>
    ${dataTable([
      { key: 'title', label: t('col.post'), render: (p) => `${esc(p.title || typeLabel(p.type))}<br><small class="muted">${esc(fmtDate(p.sent_at))}</small>` },
      { key: 'recipients', label: t('col.people'), num: true },
      { key: 'reads', label: t('col.read'), num: true },
      { key: 'rate', label: t('col.rate'), num: true, render: (p) => pct(p.rate) },
    ], r.posts, { href: (p) => `#/post/${p.id}/receipts` })}</div>`;
  wireBack(el); wireRows(el);
}

export async function commitments(el, params, query) {
  el.innerHTML = loading();
  const r = await api('/api/commitments' + (query.get('week') ? '?week=' + encodeURIComponent(query.get('week')) : ''));
  el.innerHTML = header(t('dash.commitments'), { back: '#/dashboard' }) + `<div class="pad">
    <p class="lead">${esc(fmtWeek(r.week))} · ${esc(t('rep.replied', { a: r.replied, b: r.total }))}</p>
    ${dataTable([
      { key: 'number', label: t('col.store'), render: (x) => `${esc(t('store_n', { n: x.number }))} ${esc(x.store_name)}` },
      { key: 'name', label: t('col.manager') },
      { key: 'body', label: t('col.commitment'), render: (x) => x.body ? esc(x.body) : `<span class="bad">${esc(t('rep.no_reply'))}</span>` },
    ], r.rows, { href: (x) => `#/store/${x.store_id}` })}</div>`;
  wireBack(el); wireRows(el);
}

export async function bottom10(el) {
  el.innerHTML = loading();
  const r = await api('/api/reports/bottom10');
  el.innerHTML = header(t('dash.bottom10'), { back: '#/dashboard' }) + `<div class="pad">
    <p class="private-note">🔒 ${esc(t('rep.private'))}</p><p class="muted">${esc(fmtWeek(r.week))}</p>
    ${dataTable([
      { key: 'number', label: t('col.store'), render: (x) => `${esc(t('store_n', { n: x.number }))} ${esc(x.store_name)}` },
      { key: 'region', label: t('col.region') },
      { key: 'red_metric', label: t('col.red_metric'), render: (x) => esc(metricLabel(x.red_metric)) },
      { key: 'rank', label: t('col.rank'), num: true },
      { key: 'pastdue_pct', label: t('col.pastdue'), num: true, render: (x) => x.pastdue_pct != null ? esc(x.pastdue_pct) + '%' : '-' },
      { key: 'turnaround_since', label: t('col.plan'), render: (x) => x.turnaround_since ? `<span class="bad">${esc(t('rep.in_plan'))}</span>` : '-' },
    ], r.stores, { href: (x) => `#/store/${x.store_id}` })}</div>`;
  wireBack(el); wireRows(el);
}

export async function smsReport(el) {
  el.innerHTML = loading();
  const r = await api('/api/reports/sms');
  el.innerHTML = header(t('dash.sms_optin'), { back: '#/dashboard' }) + `<div class="pad">
    ${dataTable([
      { key: 'number', label: t('col.store'), render: (x) => x.number ? `${esc(t('store_n', { n: x.number }))} ${esc(x.store_name)}` : esc(x.store_name) },
      { key: 'people', label: t('col.people'), num: true },
      { key: 'opted_in', label: t('col.opted_in'), num: true },
      { key: 'opted_out', label: t('col.opted_out'), num: true },
      { key: 'push', label: t('col.push'), num: true },
    ], r.stores, { href: (x) => `#/reports/sms/${x.number || 0}` })}</div>`;
  wireBack(el); wireRows(el);
}

export async function smsStore(el, { store }) {
  el.innerHTML = loading();
  const r = await api('/api/reports/sms?store=' + encodeURIComponent(store));
  el.innerHTML = header(store !== '0' ? t('store_n', { n: store }) : t('rep.leadership'), { back: '#/reports/sms' }) + `<div class="pad">
    ${dataTable([
      { key: 'name', label: t('col.name') },
      { key: 'role', label: t('col.role'), render: (p) => esc(S.role[p.role]) },
      { key: 'consent_sms', label: t('col.texts'), render: (p) => p.sms_opt_out ? `<span class="bad">${esc(t('rep.stopped'))}</span>` : p.consent_sms ? `<span class="ok">✓ ${esc(t('rep.opted_in'))}</span>` : `<span class="warn">${esc(t('rep.no_consent'))}</span>` },
      { key: 'has_push', label: t('col.push'), render: (p) => p.has_push ? '✓' : '-' },
      { key: 'consent_at', label: t('col.app_consent'), render: (p) => esc(p.consent_at ? fmtDate(p.consent_at, false) : '-') },
    ], r.people || [])}</div>`;
  wireBack(el);
}

// ---------------- RM tools ----------------
export async function rmStores(el, params, query) {
  el.innerHTML = loading();
  const regionId = query.get('region') || '';
  const r = await api('/api/rm/stores' + (regionId ? '?region_id=' + encodeURIComponent(regionId) : ''));
  let regions = [];
  if (isRole('exec', 'admin')) regions = (await api('/api/admin/stores')).regions;
  el.innerHTML = header(t('rm.title'), { actions: `<a class="btn small" href="#/rm/calls">📞 ${esc(t('rm.call_list'))}</a>` }) + `<div class="pad">
    ${regions.length ? `<label for="rg">${esc(t('col.region'))}</label><select id="rg"><option value="">${esc(t('rm.all_regions'))}</option>${regions.map((g) => `<option value="${g.id}" ${String(g.id) === regionId ? 'selected' : ''}>${esc(g.name)}${g.rm_name ? ' · ' + esc(g.rm_name) : ''}</option>`).join('')}</select>` : ''}
    <p class="muted">${esc(fmtWeek(r.week))} · ${esc(t('rm.intro'))}</p>
    ${r.stores.map((s) => `<article class="card rm-store ${s.tier === 'bottom10' ? 'b10' : ''}">
      <a class="row link-row" href="#/store/${s.id}"><strong class="grow">${esc(t('store_n', { n: s.number }))} ${esc(s.name)} <span class="muted small">${esc(s.state)}</span></strong>${s.tier ? `<span class="chip tier-${esc(s.tier)}">${esc(tierLabel(s.tier))}</span>` : ''}<span class="chev">›</span></a>
      <dl class="dcard-grid">
        <div><dt>${esc(t('col.manager'))}</dt><dd>${esc(s.manager_name || '-')}</dd></div>
        <div><dt>${esc(t('col.rank'))}</dt><dd class="num">${esc(n(s.rank))}</dd></div>
        <div><dt>${esc(t('col.pastdue'))}</dt><dd class="num ${s.pastdue_pct > (state.config.pastDueTarget || 6) ? 'bad' : ''}">${s.pastdue_pct != null ? esc(s.pastdue_pct) + '%' : '-'}</dd></div>
        <div><dt>${esc(t('col.red_metric'))}</dt><dd>${esc(metricLabel(s.red_metric) || '-')}</dd></div>
        <div class="full"><dt>${esc(t('col.commitment'))}</dt><dd>${s.commitment ? esc(s.commitment) : `<span class="muted">${esc(t('rep.no_reply'))}</span>`}</dd></div>
      </dl>
      ${isRole('rm') ? `<form class="note-form" data-store="${s.id}"><label class="sr-only" for="n${s.id}">${esc(t('rm.note_this_week'))}</label><textarea id="n${s.id}" rows="2" maxlength="600" placeholder="${esc(t('rm.note_ph'))}">${esc(s.my_note || '')}</textarea><button class="btn small primary">${esc(t('save'))}</button></form>` : ''}
    </article>`).join('') || `<p class="empty">${esc(t('nothing_here'))}</p>`}
  </div>`;
  const rg = $('#rg', el);
  if (rg) rg.addEventListener('change', () => { location.hash = '#/rm' + (rg.value ? '?region=' + rg.value : ''); });
  $$('.note-form', el).forEach((f) => f.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/rm/notes', { method: 'POST', body: { store_id: Number(f.dataset.store), body: $('textarea', f).value } }); toast(t('saved')); } catch (ex) { toast(errText(ex), 'bad'); }
  }));
}

export async function callList(el) {
  el.innerHTML = loading();
  const r = await api('/api/rm/call-list');
  el.innerHTML = header(t('rm.call_list'), { back: '#/rm' }) + `<div class="pad">
    <p class="muted">${esc(t('rm.call_intro', { target: state.config.pastDueTarget || 6 }))}</p>
    ${dataTable([
      { key: 'number', label: t('col.store'), render: (x) => `${esc(t('store_n', { n: x.number }))} ${esc(x.store_name)}` },
      { key: 'manager_name', label: t('col.manager'), render: (x) => x.manager_phone ? `${esc(x.manager_name)} <a class="btn small" href="tel:${esc(x.manager_phone)}">📞 ${esc(t('rm.call'))}</a>` : esc(x.manager_name || '-') },
      { key: 'last_week', label: t('col.last_week'), num: true, render: (x) => esc(x.last_week) + '%' },
      { key: 'this_week', label: t('col.this_week'), num: true, render: (x) => `<span class="bad">${esc(x.this_week)}%</span>` },
    ], r.stores, { empty: t('rm.call_empty') })}</div>`;
  wireBack(el);
}
