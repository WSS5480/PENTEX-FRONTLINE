import { api, t, esc, $, $$, header, wireBack, dataTable, wireRows, toast, errText, fmtDate, fmtWeek, tierLabel, metricLabel, loading, S } from '../core.js';

export function menu(el) {
  const items = [
    ['#/admin/users', 'admin.users', 'admin.users_d'], ['#/admin/import', 'admin.import', 'admin.import_d'],
    ['#/admin/stores', 'admin.stores', 'admin.stores_d'], ['#/admin/tiers', 'admin.tiers', 'admin.tiers_d'],
    ['#/admin/automations', 'admin.automations', 'admin.automations_d'], ['#/admin/settings', 'admin.settings', 'admin.settings_d'],
    ['#/admin/outbox', 'admin.outbox', 'admin.outbox_d'], ['#/admin/chats', 'admin.chats', 'admin.chats_d'], ['#/admin/audit', 'admin.audit', 'admin.audit_d'],
  ];
  el.innerHTML = header(t('nav.admin')) + `<div class="pad"><nav class="menu">${items.map(([h, k, d]) => `<a class="menu-item" href="${h}"><span class="grow"><strong>${esc(t(k))}</strong><br><small class="muted">${esc(t(d))}</small></span><span class="chev">›</span></a>`).join('')}</nav></div>`;
}

export async function users(el, params, query) {
  const q = query.get('q') || ''; const role = query.get('role') || '';
  el.innerHTML = loading();
  const r = await api(`/api/admin/users?q=${encodeURIComponent(q)}&role=${encodeURIComponent(role)}`);
  el.innerHTML = header(t('admin.users'), { back: '#/admin', actions: `<a class="btn small primary" href="#/admin/user/new">${esc(t('admin.add_person'))}</a>` }) + `<div class="pad">
    <form id="sf" class="row wrap filters"><input id="q" type="search" placeholder="${esc(t('admin.search_people'))}" value="${esc(q)}" aria-label="${esc(t('admin.search_people'))}">
      <select id="role" aria-label="${esc(t('col.role'))}"><option value="">${esc(t('admin.all_roles'))}</option>${Object.keys(S.role).map((x) => `<option value="${x}" ${x === role ? 'selected' : ''}>${esc(S.role[x])}</option>`).join('')}</select>
      <button class="btn">${esc(t('search'))}</button></form>
    <p class="muted small">${esc(t('admin.count', { n: r.users.length }))}</p>
    ${dataTable([
      { key: 'name', label: t('col.name'), render: (u) => `${esc(u.name)}${u.active ? '' : ` <span class="chip bad">${esc(t('admin.inactive'))}</span>`}${u.is_approver ? ` <span class="chip">${esc(t('admin.approver'))}</span>` : ''}` },
      { key: 'role', label: t('col.role'), render: (u) => esc(S.role[u.role]) },
      { key: 'store_number', label: t('col.store'), render: (u) => esc(u.store_number ? t('store_n', { n: u.store_number }) : u.region || '-') },
      { key: 'phone', label: t('col.phone') },
      { key: 'consent_sms', label: t('col.texts'), render: (u) => u.sms_opt_out ? `<span class="bad">${esc(t('rep.stopped'))}</span>` : u.consent_sms ? '✓' : '-' },
      { key: 'last_login_at', label: t('col.last_login'), render: (u) => esc(u.last_login_at ? fmtDate(u.last_login_at, false) : t('admin.never')) },
    ], r.users, { href: (u) => `#/admin/user/${u.id}` })}</div>`;
  wireBack(el); wireRows(el);
  $('#sf', el).addEventListener('submit', (e) => { e.preventDefault(); location.hash = `#/admin/users?q=${encodeURIComponent($('#q', el).value)}&role=${$('#role', el).value}`; });
}

export async function userEdit(el, { id }) {
  el.innerHTML = loading();
  const isNew = id === 'new';
  const [{ stores, regions }, u] = await Promise.all([api('/api/admin/stores'), isNew ? null : api(`/api/admin/users/${encodeURIComponent(id)}`).then((r) => r.user)]);
  const v = u || { role: 'staff', active: true };
  el.innerHTML = header(isNew ? t('admin.add_person') : v.name, { back: '#/admin/users' }) + `<form class="pad stack" id="f">
    <label for="name">${esc(t('col.name'))}</label><input id="name" value="${esc(v.name || '')}" required maxlength="120">
    <label for="phone">${esc(t('col.phone'))}</label><input id="phone" type="tel" value="${esc(v.phone || '')}" required>
    <label for="role">${esc(t('col.role'))}</label><select id="role">${Object.keys(S.role).map((x) => `<option value="${x}" ${x === v.role ? 'selected' : ''}>${esc(S.role[x])}</option>`).join('')}</select>
    <label for="store">${esc(t('col.store'))}</label><select id="store"><option value="">${esc(t('none'))}</option>${stores.map((s) => `<option value="${s.id}" ${s.id === v.store_id ? 'selected' : ''}>${esc(t('store_n', { n: s.number }))} ${esc(s.name)} (${esc(s.state)})</option>`).join('')}</select>
    <label for="region">${esc(t('admin.region_rm'))}</label><select id="region"><option value="">${esc(t('none'))}</option>${regions.map((g) => `<option value="${g.id}" ${g.id === v.region_id ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select>
    <label for="booking">${esc(t('profile.booking'))}</label><input id="booking" type="url" value="${esc(v.booking_link || '')}" placeholder="https://">
    <label class="check"><input type="checkbox" id="approver" ${v.is_approver ? 'checked' : ''}> <span>${esc(t('admin.is_approver'))}</span></label>
    ${isNew ? `<label class="check"><input type="checkbox" id="optin"> <span>${esc(t('admin.written_optin'))}</span></label>` : `<label class="check"><input type="checkbox" id="active" ${v.active ? 'checked' : ''}> <span>${esc(t('admin.active'))}</span></label>`}
    <p id="err" class="error" role="alert"></p>
    <button class="btn primary big wide">${esc(t('save'))}</button>
    ${!isNew && v.consent_at ? `<p class="muted small">${esc(t('profile.consented', { when: fmtDate(v.consent_at) }))}</p>` : ''}
  </form>`;
  wireBack(el);
  $('#f', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { name: $('#name', el).value, phone: $('#phone', el).value, role: $('#role', el).value, store_id: $('#store', el).value || null, region_id: $('#region', el).value || null,
      booking_link: $('#booking', el).value, is_approver: $('#approver', el).checked, active: $('#active', el) ? $('#active', el).checked : true, sms_opt_in: $('#optin', el) ? $('#optin', el).checked : undefined };
    try { await api(isNew ? '/api/admin/users' : `/api/admin/users/${id}`, { method: isNew ? 'POST' : 'PUT', body }); toast(t('saved')); location.hash = '#/admin/users'; } catch (ex) { $('#err', el).textContent = errText(ex); }
  });
}

function importResult(r) {
  const errs = r.errors || [];
  return `<div class="card"><p class="ok-note">✓ ${esc(t('admin.import_done', r.created !== undefined ? { a: r.created, b: r.updated } : { a: r.imported ?? r.stores ?? 0, b: 0 }))}</p>
    ${errs.length ? `<p class="bad">${esc(t('admin.import_errors', { n: errs.length }))}</p><ul class="errs">${errs.slice(0, 50).map((x) => `<li>${esc(t('admin.line', { n: x.line }))}: ${esc(x.error)}</li>`).join('')}</ul>` : ''}</div>`;
}

export function importPage(el) {
  el.innerHTML = header(t('admin.import'), { back: '#/admin' }) + `<div class="pad">
    <section class="card"><h2>${esc(t('admin.csv_roster'))}</h2>
      <p class="muted small">${esc(t('admin.csv_roster_cols'))}</p>
      <pre class="code">name,phone,store,role,region,sms_opt_in\nMaria Garcia,(210) 555-0101,101,staff,San Antonio,yes\nJose Lopez,210-555-0102,101,manager,San Antonio,yes</pre>
      <label class="btn file-btn">📄 ${esc(t('admin.choose_csv'))}<input type="file" id="file" accept=".csv,text/csv" hidden></label>
      <label for="paste">${esc(t('admin.or_paste'))}</label><textarea id="paste" rows="5"></textarea>
      <button class="btn primary" id="go">${esc(t('admin.import_btn'))}</button>
      <div id="res"></div></section>
    <section class="card"><h2>${esc(t('admin.domo_stores'))}</h2><p class="muted small">${esc(t('admin.domo_stores_d'))}</p>
      <button class="btn" id="domo">${esc(t('admin.pull_domo'))}</button><div id="dres"></div></section>
  </div>`;
  wireBack(el);
  $('#file', el).addEventListener('change', async (e) => { const f = e.target.files[0]; if (f) $('#paste', el).value = await f.text(); });
  $('#go', el).addEventListener('click', async () => {
    try { const r = await api('/api/admin/roster/import', { method: 'POST', raw: $('#paste', el).value, headers: { 'Content-Type': 'text/csv' } }); $('#res', el).innerHTML = importResult(r); } catch (ex) { $('#res', el).innerHTML = `<p class="error">${esc(errText(ex))}</p>`; }
  });
  $('#domo', el).addEventListener('click', async () => {
    try { const r = await api('/api/admin/roster/domo', { method: 'POST' }); $('#dres', el).innerHTML = importResult(r); } catch (ex) { $('#dres', el).innerHTML = `<p class="error">${esc(errText(ex))}</p>`; }
  });
}

export async function stores(el) {
  el.innerHTML = loading();
  const [{ stores: list, regions }, rms] = await Promise.all([api('/api/admin/stores'), api('/api/admin/users?role=rm')]);
  el.innerHTML = header(t('admin.stores'), { back: '#/admin' }) + `<div class="pad">
    <h2>${esc(t('admin.regions'))}</h2>
    ${regions.map((g) => `<form class="card row wrap region-f" data-id="${g.id}"><strong class="grow">${esc(g.name)} <span class="muted small">${esc(t('admin.n_stores', { n: g.stores }))}</span></strong>
      <label class="sr-only" for="rm${g.id}">${esc(t('admin.rm'))}</label><select id="rm${g.id}"><option value="">${esc(t('admin.no_rm'))}</option>${rms.users.map((u) => `<option value="${u.id}" ${u.id === g.rm_user_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select>
      <button class="btn small">${esc(t('save'))}</button></form>`).join('')}
    <form id="nr" class="row wrap"><input id="nrn" placeholder="${esc(t('admin.new_region'))}" aria-label="${esc(t('admin.new_region'))}"><button class="btn small">${esc(t('add'))}</button></form>
    <h2>${esc(t('admin.stores'))} (${list.length})</h2>
    ${dataTable([
      { key: 'number', label: t('col.store'), render: (s) => `${esc(t('store_n', { n: s.number }))} ${esc(s.name)}${s.active ? '' : ` <span class="chip bad">${esc(t('admin.inactive'))}</span>`}` },
      { key: 'state', label: t('col.state') },
      { key: 'region', label: t('col.region') },
      { key: 'manager_name', label: t('col.manager') },
      { key: 'people', label: t('col.people'), num: true },
    ], list, { href: (s) => `#/store/${s.id}` })}
  </div>`;
  wireBack(el); wireRows(el);
  $$('.region-f', el).forEach((f) => f.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api(`/api/admin/regions/${f.dataset.id}`, { method: 'PUT', body: { rm_user_id: $('select', f).value || null } }); toast(t('saved')); } catch (ex) { toast(errText(ex), 'bad'); }
  }));
  $('#nr', el).addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/api/admin/regions', { method: 'POST', body: { name: $('#nrn', el).value } }); stores(el); } catch (ex) { toast(errText(ex), 'bad'); } });
}

export async function tiersPage(el) {
  el.innerHTML = loading();
  const [settings, tr] = await Promise.all([api('/api/admin/settings'), api('/api/tiers')]);
  el.innerHTML = header(t('admin.tiers'), { back: '#/admin' }) + `<div class="pad">
    <section class="card"><h2>${esc(t('admin.tier_csv'))}</h2>
      <p class="muted small">${esc(t('admin.tier_cols'))}</p>
      <pre class="code">store,week,tier,focus_metric,red_metric,red_value,gap,pastdue_pct,streak,rank\n101,2026-12-07,top10,new_agreements,,,0,4.2,3,1\n202,2026-12-07,bottom10,new_agreements,past_due,9.8,22,9.8,0,61</pre>
      <label class="btn file-btn">📄 ${esc(t('admin.choose_csv'))}<input type="file" id="file" accept=".csv,text/csv" hidden></label>
      <label for="paste">${esc(t('admin.or_paste'))}</label><textarea id="paste" rows="4"></textarea>
      <button class="btn primary" id="go">${esc(t('admin.import_btn'))}</button><div id="res"></div></section>
    <section class="card"><h2>${esc(t('admin.tier_url'))}</h2><p class="muted small">${esc(t('admin.tier_url_d'))}</p>
      <form id="uf" class="stack"><input id="url" type="url" placeholder="https://..." value="${esc(settings.tier_csv_url)}" aria-label="${esc(t('admin.tier_url'))}">
      <button class="btn">${esc(t('admin.save_import'))}</button></form><div id="ures"></div></section>
    <section class="card"><h2>${esc(t('admin.tier_domo'))}</h2><p class="muted small">${esc(settings.status.domo && settings.status.domo_tiers ? t('admin.domo_ready') : t('admin.domo_missing'))}</p>
      <button class="btn" id="domo" ${settings.status.domo && settings.status.domo_tiers ? '' : 'disabled'}>${esc(t('admin.pull_domo'))}</button><div id="dres"></div></section>
    <h2>${esc(fmtWeek(tr.week))}</h2>
    <p class="private-note">🔒 ${esc(t('admin.tiers_private'))}</p>
    ${dataTable([
      { key: 'number', label: t('col.store'), render: (s) => `${esc(t('store_n', { n: s.number }))} ${esc(s.store_name)}` },
      { key: 'tier', label: t('col.tier'), render: (s) => esc(tierLabel(s.tier)) },
      { key: 'rank', label: t('col.rank'), num: true },
      { key: 'gap', label: t('col.gap'), num: true },
      { key: 'pastdue_pct', label: t('col.pastdue'), num: true, render: (s) => s.pastdue_pct != null ? esc(s.pastdue_pct) + '%' : '-' },
      { key: 'red_metric', label: t('col.red_metric'), render: (s) => esc(metricLabel(s.red_metric) || '-') },
    ], tr.rows, { href: (s) => `#/store/${s.store_id}` })}
  </div>`;
  wireBack(el); wireRows(el);
  $('#file', el).addEventListener('change', async (e) => { const f = e.target.files[0]; if (f) $('#paste', el).value = await f.text(); });
  $('#go', el).addEventListener('click', async () => {
    try { const r = await api('/api/admin/tiers/import', { method: 'POST', raw: $('#paste', el).value, headers: { 'Content-Type': 'text/csv' } }); $('#res', el).innerHTML = importResult(r); } catch (ex) { $('#res', el).innerHTML = `<p class="error">${esc(errText(ex))}</p>`; }
  });
  $('#uf', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    try { const r = await api('/api/admin/tiers/url', { method: 'POST', body: { url: $('#url', el).value, save: true } }); $('#ures', el).innerHTML = r.saved ? `<p class="ok-note">${esc(t('saved'))}</p>` : importResult(r); } catch (ex) { $('#ures', el).innerHTML = `<p class="error">${esc(errText(ex))} ${esc((ex.data && ex.data.detail) || '')}</p>`; }
  });
  $('#domo', el).addEventListener('click', async () => {
    try { $('#dres', el).innerHTML = importResult(await api('/api/admin/tiers/domo', { method: 'POST' })); } catch (ex) { $('#dres', el).innerHTML = `<p class="error">${esc(errText(ex))} ${esc((ex.data && ex.data.detail) || '')}</p>`; }
  });
}

export async function automations(el) {
  el.innerHTML = loading();
  const [r, st] = await Promise.all([api('/api/admin/automations'), api('/api/admin/stores')]);
  el.innerHTML = header(t('admin.automations'), { back: '#/admin' }) + `<div class="pad">
    <p class="muted">${esc(t('auto.intro'))}</p>
    <form id="pilot" class="card row wrap"><label for="pr" class="grow"><strong>${esc(t('auto.pilot'))}</strong><br><small class="muted">${esc(t('auto.pilot_d'))}</small></label>
      <select id="pr"><option value="">${esc(t('auto.pilot_off'))}</option>${st.regions.map((g) => `<option value="${g.id}" ${String(g.id) === String(r.pilot_region_id) ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select>
      <button class="btn small">${esc(t('save'))}</button></form>
    ${r.automations.map((a) => `<article class="card auto" data-key="${esc(a.key)}">
      <div class="row wrap"><div class="grow"><strong>${esc(a.name)}</strong><br><small class="muted">${esc(a.when)}</small></div>
        <label class="switch"><input type="checkbox" class="en" ${a.enabled ? 'checked' : ''}> <span>${esc(a.enabled ? t('auto.on') : t('auto.off'))}</span></label></div>
      <p class="small">${esc(a.desc)}</p>
      <div class="row wrap">
        ${a.key !== 'tier_import' ? `<label class="sr-only" for="m-${esc(a.key)}">${esc(t('auto.mode'))}</label><select id="m-${esc(a.key)}" class="mode" ${a.key === 'personal_notes' ? 'disabled' : ''}>
          <option value="auto" ${a.mode === 'auto' ? 'selected' : ''}>${esc(t('auto.mode_auto'))}</option>
          <option value="approval" ${a.mode === 'approval' || a.key === 'personal_notes' ? 'selected' : ''}>${esc(t('auto.mode_approval'))}</option></select>
        <a class="btn small" href="#/admin/automation/${esc(a.key)}">${esc(t('auto.edit_template'))} ›</a>` : ''}
        ${a.job && a.job !== 'skip' && ['bottom10_alert', 'day7_progress', 'week3_escalation', 'middle_nudge', 'midweek_pulse', 'friday_wins', 'saturday_rally', 'personal_notes', 'view_rate_report', 'tier_import'].includes(a.key) ? `<button class="btn small" data-run="${esc(a.job)}">▶ ${esc(t('auto.run_now'))}</button>` : ''}
      </div></article>`).join('')}
    <h2>${esc(t('auto.recent'))}</h2>
    ${dataTable([
      { key: 'job_key', label: t('col.job') },
      { key: 'period_key', label: t('col.period') },
      { key: 'status', label: t('col.status') },
      { key: 'detail', label: t('col.result'), render: (x) => `<code class="small">${esc(x.detail || '')}</code>` },
      { key: 'started_at', label: t('col.when'), render: (x) => esc(fmtDate(x.started_at)) },
    ], r.runs)}
  </div>`;
  wireBack(el);
  $$('.auto', el).forEach((card) => {
    const key = card.dataset.key;
    $('.en', card).addEventListener('change', async (e) => { await api(`/api/admin/automations/${key}`, { method: 'PUT', body: { enabled: e.target.checked } }); e.target.nextElementSibling.textContent = e.target.checked ? t('auto.on') : t('auto.off'); toast(t('saved')); });
    const m = $('.mode', card); if (m) m.addEventListener('change', async () => { await api(`/api/admin/automations/${key}`, { method: 'PUT', body: { mode: m.value } }); toast(t('saved')); });
  });
  $$('[data-run]', el).forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(t('auto.run_confirm'))) return;
    try {
      let r = await api(`/api/admin/jobs/${b.dataset.run}/run`, { method: 'POST', body: {} });
      if (r.already && confirm(t('auto.run_again'))) r = await api(`/api/admin/jobs/${b.dataset.run}/run`, { method: 'POST', body: { force: true } });
      toast(r.error ? r.error : t('auto.ran', { r: JSON.stringify(r.result || r) }), r.error ? 'bad' : 'ok');
      automations(el);
    } catch (ex) { toast(errText(ex), 'bad'); }
  }));
  $('#pilot', el).addEventListener('submit', async (e) => { e.preventDefault(); await api('/api/admin/settings', { method: 'PUT', body: { pilot_region_id: $('#pr', el).value } }); toast(t('saved')); });
}

export async function automationEdit(el, { key }) {
  el.innerHTML = loading();
  const r = await api('/api/admin/automations');
  const a = r.automations.find((x) => x.key === key);
  if (!a) { el.innerHTML = header(t('not_found'), { back: '#/admin/automations' }); wireBack(el); return; }
  el.innerHTML = header(a.name, { back: '#/admin/automations' }) + `<form class="pad stack" id="f">
    <p class="muted">${esc(a.when)} · ${esc(a.desc)}</p>
    <p class="small">${esc(t('auto.fields'))} ${r.merge_fields.concat(['target', 'top_store', 'leaderboard', 'top10', 'most_improved', 'rank', 'tier_label', 'manager_name', 'stores', 'rate']).map((f) => `<code>{${esc(f)}}</code>`).join(' ')}</p>
    <label for="tt">${esc(t('auto.title_tpl'))}</label><input id="tt" value="${esc(a.title_template)}" maxlength="200">
    <label for="bt">${esc(t('auto.body_tpl'))}</label><textarea id="bt" rows="8" maxlength="5000">${esc(a.template)}</textarea>
    <label class="check"><input type="checkbox" id="ds" ${a.deliver_sms ? 'checked' : ''}> <span>${esc(t('auto.send_sms'))}</span></label>
    <label for="st">${esc(t('auto.sms_tpl'))}</label><textarea id="st" rows="2" maxlength="320">${esc(a.sms_template)}</textarea>
    <p class="muted small" id="len"></p>
    <button class="btn primary big wide">${esc(t('save'))}</button>
    <button class="btn wide" type="button" id="reset">${esc(t('auto.reset'))}</button>
  </form>`;
  wireBack(el);
  const len = () => { $('#len', el).textContent = t('auto.sms_len', { n: $('#st', el).value.length }); };
  $('#st', el).addEventListener('input', len); len();
  $('#f', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api(`/api/admin/automations/${key}`, { method: 'PUT', body: { title_template: $('#tt', el).value, template: $('#bt', el).value, sms_template: $('#st', el).value, deliver_sms: $('#ds', el).checked } }); toast(t('saved')); } catch (ex) { toast(errText(ex), 'bad'); }
  });
  $('#reset', el).addEventListener('click', async () => { if (!confirm(t('auto.reset_confirm'))) return; await api(`/api/admin/automations/${key}/reset`, { method: 'POST' }); automationEdit(el, { key }); toast(t('saved')); });
}

export async function settings(el) {
  el.innerHTML = loading();
  const s = await api('/api/admin/settings');
  const st = s.status;
  const row = (k, ok, val) => `<div class="kv-row"><span class="grow">${esc(t('set.' + k))}</span><span class="${ok ? 'ok' : 'warn'}">${esc(val !== undefined ? val : ok ? t('set.yes') : t('set.no'))}</span></div>`;
  el.innerHTML = header(t('admin.settings'), { back: '#/admin' }) + `<div class="pad">
    <section class="card"><h2>${esc(t('set.status'))}</h2>
      ${row('mode', st.twilio, st.demo ? t('set.demo') : st.twilio ? t('set.live') : t('set.not_ready'))}${row('public_url', st.public_url !== '(not set)', st.public_url)}${row('twilio', st.twilio)}
      ${row('vapid', st.vapid_env)}${row('session', st.session_secret_env)}${row('api_key', st.api_key)}${row('export_key', st.export_key)}
      ${row('domo', st.domo)}${row('domo_roster', st.domo_roster)}${row('domo_tiers', st.domo_tiers)}${row('media', true, st.media_dir)}
    </section>
    <form class="card stack" id="cf"><h2>${esc(t('set.consent'))}</h2><p class="muted small">${esc(t('set.consent_d'))}</p>
      <label for="ct" class="sr-only">${esc(t('set.consent'))}</label><textarea id="ct" rows="8">${esc(s.consent_text)}</textarea>
      <button class="btn primary">${esc(t('save'))}</button></form>
    <form class="card stack" id="lf"><h2>${esc(t('set.legal'))}</h2><p class="muted small">${esc(t('set.legal_d'))} <a href="/terms" target="_blank">/terms</a> · <a href="/sms-optin" target="_blank">/sms-optin</a> · <a href="/privacy" target="_blank">/privacy</a></p>
      <label for="lc" class="sr-only">${esc(t('set.legal'))}</label><textarea id="lc" rows="3" placeholder="${esc(window.I18N.en.legal.default_contact)}">${esc(s.legal_contact)}</textarea>
      <button class="btn primary">${esc(t('save'))}</button></form>
  </div>`;
  wireBack(el);
  $('#lf', el).addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/api/admin/settings', { method: 'PUT', body: { legal_contact: $('#lc', el).value } }); toast(t('saved')); } catch (ex) { toast(errText(ex), 'bad'); } });
  $('#cf', el).addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/api/admin/settings', { method: 'PUT', body: { consent_text: $('#ct', el).value } }); toast(t('saved')); } catch (ex) { toast(errText(ex), 'bad'); } });
}

export async function outbox(el) {
  el.innerHTML = loading();
  const r = await api('/api/admin/outbox');
  el.innerHTML = header(t('admin.outbox'), { back: '#/admin' }) + `<div class="pad">
    <p class="muted">${esc(r.demo ? t('outbox.demo') : t('outbox.live'))}</p>
    ${r.messages.map((m) => `<div class="card sms"><div class="post-meta"><strong>${esc(m.name || m.to_phone)}</strong><span class="chip status-${esc(m.status)}">${esc(m.status)}</span><span class="muted small right">${esc(fmtDate(m.created_at))}</span></div>
      <p class="muted small">${esc(m.to_phone)}</p><p class="sms-body">${esc(m.body)}</p>${m.error ? `<p class="bad small">${esc(m.error)}</p>` : ''}</div>`).join('') || `<p class="empty">${esc(t('nothing_here'))}</p>`}
  </div>`;
  wireBack(el);
}

export async function chats(el) {
  el.innerHTML = loading();
  const r = await api('/api/admin/chats');
  el.innerHTML = header(t('admin.chats'), { back: '#/admin' }) + `<div class="pad"><p class="muted">${esc(t('admin.chats_note'))}</p>
    ${dataTable([
      { key: 'name', label: t('col.chat') },
      { key: 'kind', label: t('col.kind'), render: (c) => esc(t('chat.kind_' + c.kind)) },
      { key: 'messages', label: t('col.messages'), num: true },
      { key: 'last_at', label: t('col.last'), render: (c) => esc(c.last_at ? fmtDate(c.last_at) : '-') },
    ], r.chats, { href: (c) => `#/chat/${c.id}` })}</div>`;
  wireBack(el); wireRows(el);
}

export async function audit(el) {
  el.innerHTML = loading();
  const r = await api('/api/admin/audit');
  el.innerHTML = header(t('admin.audit'), { back: '#/admin' }) + `<div class="pad">
    ${dataTable([
      { key: 'created_at', label: t('col.when'), render: (x) => esc(fmtDate(x.created_at)) },
      { key: 'name', label: t('col.name') },
      { key: 'action', label: t('col.action') },
      { key: 'detail', label: t('col.detail'), render: (x) => `<code class="small">${esc(x.detail || '')}</code>` },
    ], r.entries)}</div>`;
  wireBack(el);
}
