import { api, state, t, esc, richText, $, $$, header, wireBack, dataTable, wireRows, toast, errText, ago, fmtDate, pct, typeLabel, isLeader, isRole, upload, loading, S } from '../core.js';
import { refreshBadges } from '../app.js';
import { pushBanner, wirePushBanner } from './me.js';

function postCard(p) {
  const unread = !p.read_at;
  return `<a class="card post ${unread ? 'unread' : ''}" href="#/post/${p.id}">
    <div class="post-meta"><span class="chip type-${esc(p.type)}">${esc(typeLabel(p.type))}</span>
      ${p.must_read ? `<span class="chip must">${esc(t('feed.must_read'))}</span>` : ''}
      ${unread ? `<span class="dot" aria-label="${esc(t('feed.unread'))}"></span>` : ''}
      <span class="muted right">${esc(ago(p.sent_at))}</span></div>
    <h2>${esc(p.title || typeLabel(p.type))}</h2>
    ${p.video_id ? `<div class="video-tile"><span class="play" aria-hidden="true">▶</span><span>${esc(p.video_title || t('feed.watch'))}</span></div>` : ''}
    ${p.image_media_id ? `<img class="post-img" src="/media/${p.image_media_id}" alt="" loading="lazy">` : ''}
    ${p.body ? `<p class="clamp">${esc(p.body)}</p>` : ''}
    <div class="muted small">${esc(p.author_name ? t('feed.from', { name: p.author_name }) : t('feed.from_company'))}</div>
  </a>`;
}

export async function feed(el, params, query) {
  const filter = query.get('filter') || '';
  el.innerHTML = header(t('feed.title'), { actions: isRole('manager', 'rm', 'exec', 'admin') ? `<a class="btn small primary" href="#/compose">${esc(t('feed.new_post'))}</a>` : '' }) +
    `<div class="pad">${pushBanner()}
      <div class="chips" role="tablist">
        ${['', 'unread', 'must_read'].map((f) => `<a role="tab" class="chip-btn ${f === filter ? 'on' : ''}" aria-selected="${f === filter}" href="#/${f ? '?filter=' + f : ''}">${esc(t('feed.filter_' + (f || 'all')))}</a>`).join('')}
      </div>
      <div id="list">${loading()}</div>
      <button class="btn wide" id="more" hidden>${esc(t('load_more'))}</button></div>`;
  wirePushBanner(el);
  let last = 0;
  const load = async () => {
    const r = await api(`/api/feed?filter=${encodeURIComponent(filter)}${last ? '&before=' + last : ''}`);
    const html = r.posts.map(postCard).join('');
    const list = $('#list', el);
    if (!last) list.innerHTML = html || `<div class="empty-state"><p>${esc(t('feed.empty'))}</p></div>`;
    else list.insertAdjacentHTML('beforeend', html);
    if (r.posts.length) last = r.posts[r.posts.length - 1].id;
    $('#more', el).hidden = r.posts.length < 30;
  };
  $('#more', el).addEventListener('click', load);
  await load();
}

export async function post(el, { id }) {
  el.innerHTML = loading();
  let r;
  try { r = await api(`/api/posts/${id}`); } catch (e) { el.innerHTML = header(t('not_found'), { back: '#/' }); wireBack(el); return; }
  const p = r.post;
  const needsConfirm = p.must_read && !p.read_at && p.status === 'sent';
  el.innerHTML = header(typeLabel(p.type), { back: '#/' }) + `<article class="pad post-full">
    <div class="post-meta">${p.must_read ? `<span class="chip must">${esc(t('feed.must_read'))}</span>` : ''}<span class="muted">${esc(fmtDate(p.sent_at || p.send_at || p.created_at))}</span></div>
    <h1 class="post-title">${esc(p.title)}</h1>
    <div class="muted">${esc(p.author_name ? t('feed.from', { name: p.author_name }) : t('feed.from_company'))}</div>
    ${p.video_id ? `<a class="video-tile big" href="#/video/${p.video_id}"><span class="play" aria-hidden="true">▶</span><span>${esc(t('feed.watch_video', { title: p.video_title || '' }))}</span></a>` : ''}
    ${p.image_media_id ? `<img class="post-img" src="/media/${p.image_media_id}" alt="">` : ''}
    <div class="body">${richText(p.body)}</div>
    ${p.link_url ? `<p><a class="btn" href="${esc(p.link_url)}" target="_blank" rel="noopener">${esc(t('feed.open_link'))} ↗</a></p>` : ''}
    ${needsConfirm ? `<button class="btn primary big wide" id="ack">${esc(t('feed.ack'))}</button>` : p.must_read && p.read_at ? `<p class="ok-note">✓ ${esc(t('feed.acked', { when: fmtDate(p.read_at) }))}</p>` : ''}
    ${r.post.can_see_receipts && p.status === 'sent' ? `<a class="btn wide" href="#/post/${p.id}/receipts">${esc(t('feed.receipts'))} ›</a>` : ''}
  </article>`;
  wireBack(el);
  if (!p.must_read && !p.read_at) { api(`/api/posts/${id}/read`, { method: 'POST' }).then(refreshBadges).catch(() => {}); }
  const ack = $('#ack', el);
  if (ack) ack.addEventListener('click', async () => { await api(`/api/posts/${id}/read`, { method: 'POST' }); toast(t('feed.ack_done')); refreshBadges(); post(el, { id }); });
}

export async function receipts(el, { id }) {
  el.innerHTML = loading();
  const r = await api(`/api/posts/${id}/receipts`);
  const tot = r.stores.reduce((a, s) => ({ rec: a.rec + s.recipients, rd: a.rd + s.reads }), { rec: 0, rd: 0 });
  el.innerHTML = header(t('receipts.title'), { back: `#/post/${id}` }) + `<div class="pad">
    <p class="lead">${esc(r.post.title)}</p>
    <div class="tiles small"><div class="tile static"><div class="tv">${pct(tot.rec ? (100 * tot.rd) / tot.rec : 0)}</div><div class="tl">${esc(t('receipts.read', { a: tot.rd, b: tot.rec }))}</div></div></div>
    <h2>${esc(t('receipts.by_store'))}</h2>
    ${dataTable([
      { key: 'number', label: t('col.store'), render: (s) => esc(s.number ? t('store_n', { n: s.number }) + ' ' + s.name : t('receipts.no_store')) },
      { key: 'recipients', label: t('col.people'), num: true },
      { key: 'reads', label: t('col.read'), num: true },
      { key: 'unread', label: t('col.not_read'), num: true },
      { key: 'rate', label: t('col.rate'), num: true, render: (s) => pct(s.rate) },
    ], r.stores, { href: (s) => `#/post/${id}/receipts/${s.store_id || 0}` })}
  </div>`;
  wireBack(el); wireRows(el);
}

export async function receiptPeople(el, { id, storeId }) {
  el.innerHTML = loading();
  const r = await api(`/api/posts/${id}/receipts/${storeId}`);
  el.innerHTML = header(t('receipts.people'), { back: `#/post/${id}/receipts` }) + `<div class="pad">
    ${dataTable([
      { key: 'name', label: t('col.name') },
      { key: 'role', label: t('col.role'), render: (p) => esc(S.role[p.role] || p.role) },
      { key: 'via', label: t('col.via') },
      { key: 'read_at', label: t('col.read'), render: (p) => p.read_at ? `<span class="ok">✓ ${esc(fmtDate(p.read_at))}</span>` : `<span class="bad">${esc(t('receipts.not_yet'))}</span>` },
    ], r.people)}</div>`;
  wireBack(el);
}

// ---------------- Composer ----------------
export async function compose(el, params, query) {
  const me = state.me;
  const role = me.user.role;
  const groups = (await api('/api/groups')).groups;
  const regionGroups = groups.filter((g) => g.kind === 'region');
  const storeGroups = groups.filter((g) => g.kind === 'store');
  let allowedStores = storeGroups;
  let allowedRegions = regionGroups;
  if (role === 'manager') { allowedStores = storeGroups.filter((g) => g.store_id === me.user.store_id); allowedRegions = []; }
  if (role === 'rm') {
    const mine = (await api('/api/rm/stores')).stores;
    const ids = new Set(mine.map((s) => s.id)); const regs = new Set(mine.map((s) => s.region_id));
    allowedStores = storeGroups.filter((g) => ids.has(g.store_id));
    allowedRegions = regionGroups.filter((g) => regs.has(g.region_id));
  }
  const leader = isLeader();
  const types = Object.keys(S.post_type).filter((x) => leader || ['announcement', 'note_to_manager'].includes(x));
  el.innerHTML = header(t('compose.title'), { back: '#/' }) + `<form class="pad stack" id="f" novalidate>
    <label for="type">${esc(t('compose.type'))}</label>
    <select id="type">${types.map((x) => `<option value="${x}" ${x === (query.get('type') || 'announcement') ? 'selected' : ''}>${esc(typeLabel(x))}</option>`).join('')}</select>
    <label for="title">${esc(t('compose.headline'))}</label>
    <input id="title" maxlength="200" required>
    <label for="body">${esc(t('compose.message'))}</label>
    <textarea id="body" rows="6" maxlength="5000"></textarea>
    <label for="link">${esc(t('compose.link'))}</label>
    <input id="link" type="url" placeholder="https://">
    <label>${esc(t('compose.photo'))}</label>
    <div class="row"><label class="btn file-btn">📷 ${esc(t('compose.add_photo'))}<input type="file" id="photo" accept="image/*" hidden></label><span id="photo-name" class="muted small"></span></div>

    <fieldset class="box"><legend>${esc(t('compose.audience'))}</legend>
      ${leader ? `<label class="check"><input type="checkbox" name="g" value="all"> <span>${esc(t('compose.all_company'))}</span></label>
      <label class="check"><input type="checkbox" name="g" value="managers"> <span>${esc(t('compose.all_managers'))}</span></label>` : ''}
      ${allowedRegions.length ? `<details ${role === 'rm' ? 'open' : ''}><summary>${esc(t('compose.regions'))}</summary>${allowedRegions.map((g) => `<label class="check"><input type="checkbox" name="g" value="${esc(g.key)}"> <span>${esc(g.name)}</span></label>`).join('')}</details>` : ''}
      ${role === 'manager' ? `<label class="check"><input type="checkbox" name="g" value="store:${me.user.store_id}" checked> <span>${esc(t('compose.my_store'))}</span></label>` : `
      <label for="store-pick">${esc(t('compose.stores'))}</label>
      <div class="row"><select id="store-pick"><option value="">${esc(t('compose.pick_store'))}</option>${allowedStores.map((g) => `<option value="${esc(g.key)}">${esc(g.name)}</option>`).join('')}</select></div>
      <div id="store-chips" class="chips"></div>`}
      <div class="roles"><span class="muted small">${esc(t('compose.only_roles'))}</span>
        ${['staff', 'manager'].concat(leader ? ['rm', 'exec'] : []).map((r) => `<label class="check inline"><input type="checkbox" name="role" value="${r}"> <span>${esc(S.role[r])}</span></label>`).join('')}</div>
      <p class="muted small" id="count"></p>
    </fieldset>

    <fieldset class="box"><legend>${esc(t('compose.delivery'))}</legend>
      <label class="check"><input type="checkbox" id="must"> <span>${esc(t('compose.must_read'))}</span></label>
      <label class="check"><input type="checkbox" id="push" checked> <span>${esc(t('compose.push'))}</span></label>
      <label class="check"><input type="checkbox" id="sms"> <span>${esc(t('compose.sms'))}</span></label>
      <div id="sms-box" hidden><label for="sms-text">${esc(t('compose.sms_text'))}</label><input id="sms-text" maxlength="300" placeholder="${esc(t('compose.sms_placeholder'))}"><p class="muted small">${esc(t('compose.sms_hint'))}</p></div>
      <label for="send-at">${esc(t('compose.send_at'))}</label>
      <input id="send-at" type="datetime-local">
      ${role !== 'manager' && !isRole('admin') && !(role === 'exec' && me.user.is_approver) ? `<label class="check"><input type="checkbox" id="approval"> <span>${esc(t('compose.needs_approval'))}</span></label>` : ''}
    </fieldset>
    <p id="err" class="error" role="alert"></p>
    <button class="btn primary big wide" type="submit">${esc(t('compose.send'))}</button>
  </form>`;
  wireBack(el);
  const stores = new Set();
  let imageId = null;
  const chips = () => {
    const c = $('#store-chips', el); if (!c) return;
    c.innerHTML = [...stores].map((k) => `<button type="button" class="chip-btn on" data-k="${esc(k)}">${esc((allowedStores.find((g) => g.key === k) || {}).name || k)} ✕</button>`).join('');
    $$('[data-k]', c).forEach((b) => b.addEventListener('click', () => { stores.delete(b.dataset.k); chips(); preview(); }));
  };
  const audience = () => {
    const g = $$('input[name=g]:checked', el).map((x) => x.value).concat([...stores]);
    return { all: g.includes('all'), groups: g.filter((x) => x !== 'all'), roles: $$('input[name=role]:checked', el).map((x) => x.value) };
  };
  let pt = null;
  const preview = () => {
    clearTimeout(pt);
    pt = setTimeout(async () => {
      const a = audience(); const c = $('#count', el);
      if (!a.all && !a.groups.length && !a.roles.length) { c.textContent = t('compose.pick_audience'); return; }
      try { const r = await api('/api/posts/preview', { method: 'POST', body: { audience: a } }); c.textContent = t('compose.recipients', { n: r.recipients }); } catch (e) { c.textContent = errText(e); }
    }, 250);
  };
  const sp = $('#store-pick', el);
  if (sp) sp.addEventListener('change', () => { if (sp.value) stores.add(sp.value); sp.value = ''; chips(); preview(); });
  $$('input[name=g], input[name=role]', el).forEach((x) => x.addEventListener('change', preview));
  $('#sms', el).addEventListener('change', () => { $('#sms-box', el).hidden = !$('#sms', el).checked; });
  $('#photo', el).addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    $('#photo-name', el).textContent = t('uploading');
    try { const m = await upload(f, 'image'); imageId = m.id; $('#photo-name', el).textContent = f.name; } catch (ex) { $('#photo-name', el).textContent = errText(ex); }
  });
  preview();
  $('#f', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#err', el); err.textContent = '';
    const sendAt = $('#send-at', el).value ? new Date($('#send-at', el).value).toISOString() : null;
    const btn = $('button[type=submit]', el); btn.disabled = true;
    try {
      const r = await api('/api/posts', { method: 'POST', body: {
        type: $('#type', el).value, title: $('#title', el).value, body: $('#body', el).value, link_url: $('#link', el).value || null,
        image_media_id: imageId, audience: audience(), must_read: $('#must', el).checked, deliver_push: $('#push', el).checked,
        deliver_sms: $('#sms', el).checked, sms_text: $('#sms-text', el).value || null, send_at: sendAt,
        needs_approval: $('#approval', el) ? $('#approval', el).checked : false,
      } });
      toast(t('compose.done_' + r.status));
      location.hash = r.status === 'sent' ? `#/post/${r.id}` : '#/sent';
    } catch (ex) { err.textContent = errText(ex); btn.disabled = false; }
  });
}

export async function sent(el) {
  el.innerHTML = loading();
  const r = await api('/api/posts/sent');
  el.innerHTML = header(t('sent.title'), { back: '#/more', actions: `<a class="btn small primary" href="#/compose">${esc(t('feed.new_post'))}</a>` }) + `<div class="pad">
    ${r.posts.length ? r.posts.map((p) => `<div class="card">
      <div class="post-meta"><span class="chip type-${esc(p.type)}">${esc(typeLabel(p.type))}</span><span class="chip status-${esc(p.status)}">${esc(t('status.' + p.status))}</span>${p.private ? `<span class="chip">${esc(t('sent.private'))}</span>` : ''}<span class="muted right">${esc(fmtDate(p.sent_at || p.send_at || p.created_at))}</span></div>
      <h2><a href="#/post/${p.id}">${esc(p.title || typeLabel(p.type))}</a></h2>
      <div class="row wrap">
        ${p.status === 'sent' ? `<a class="btn small" href="#/post/${p.id}/receipts">${esc(t('sent.reads', { a: p.reads, b: p.recipients }))} ›</a>` : ''}
        ${['scheduled', 'pending_approval'].includes(p.status) ? `<button class="btn small danger" data-cancel="${p.id}">${esc(t('sent.cancel'))}</button>` : ''}
        <span class="muted small">${esc(p.author_name || '')}</span>
      </div></div>`).join('') : `<p class="empty">${esc(t('nothing_here'))}</p>`}
  </div>`;
  wireBack(el);
  $$('[data-cancel]', el).forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(t('sent.cancel_confirm'))) return;
    try { await api(`/api/posts/${b.dataset.cancel}`, { method: 'DELETE' }); toast(t('sent.cancelled')); sent(el); } catch (e) { toast(errText(e), 'bad'); }
  }));
}
