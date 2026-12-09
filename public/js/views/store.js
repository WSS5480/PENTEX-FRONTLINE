import { api, state, t, esc, richText, $, $$, header, wireBack, dataTable, wireRows, toast, errText, fmtDate, fmtWeek, pct, n, tierLabel, metricLabel, isRole, isLeader, loading, S } from '../core.js';

export async function myStore(el) {
  if (!state.me.user.store_id) { el.innerHTML = header(t('store.title')) + `<p class="pad empty">${esc(t('store.no_store'))}</p>`; return; }
  return store(el, { id: state.me.user.store_id }, null, true);
}

function tierCard(tr, target) {
  if (!tr) return `<div class="card"><p class="muted">${esc(t('store.no_tier'))}</p></div>`;
  const over = tr.pastdue_pct != null && tr.pastdue_pct > target;
  return `<div class="card tier-card ${tr.tier ? 'tier-' + esc(tr.tier) : ''}">
    <div class="post-meta"><span class="muted">${esc(fmtWeek(tr.week))}</span>${tr.tier ? `<span class="chip tier-${esc(tr.tier)}">${esc(tierLabel(tr.tier))}</span>` : ''}${tr.rank ? `<span class="chip">#${esc(tr.rank)}</span>` : ''}</div>
    <div class="kpis">
      ${tr.tier !== 'top10' && tr.gap != null ? `<div class="kpi"><div class="kv">${esc(n(tr.gap))}</div><div class="kl">${esc(t('store.gap'))}</div></div>` : ''}
      <div class="kpi ${over ? 'bad' : 'good'}"><div class="kv">${tr.pastdue_pct != null ? esc(tr.pastdue_pct) + '%' : '-'}</div><div class="kl">${esc(t('store.pastdue', { target }))}</div></div>
      <div class="kpi"><div class="kv">${esc(n(tr.streak))}</div><div class="kl">${esc(t('store.streak'))}</div></div>
    </div>
    ${tr.focus_metric ? `<p>${esc(t('store.focus'))}: <strong>${esc(metricLabel(tr.focus_metric))}</strong></p>` : ''}
    ${tr.red_metric ? `<p class="red-metric">${esc(t('store.red'))}: <strong>${esc(metricLabel(tr.red_metric))}</strong> · <a href="#/playbook/${esc(tr.red_metric)}">${esc(t('store.open_playbook'))} ›</a></p>` : ''}
  </div>`;
}

export async function store(el, { id }, query, isMine = false) {
  el.innerHTML = loading();
  let r;
  try { r = await api(`/api/stores/${id}`); } catch (e) { el.innerHTML = header(t('no_access'), { back: '#/' }); wireBack(el); return; }
  const s = r.store; const target = state.config.pastDueTarget || 6;
  const mgr = isRole('manager') && state.me.user.store_id === s.id;
  const lead = isRole('rm', 'exec', 'admin');
  el.innerHTML = header(t('store_n', { n: s.number }) + ' · ' + s.name, isMine ? {} : { back: lead ? '#/rm' : '#/' }) + `<div class="pad">
    <p class="muted">${esc(s.state)} · ${esc(s.region || '')} ${s.manager_name ? '· ' + esc(t('store.manager', { name: s.manager_name })) : ''}</p>
    ${s.turnaround_since ? `<p class="chip bad">${esc(t('store.turnaround', { date: fmtDate(s.turnaround_since, false) }))}</p>` : ''}
    ${tierCard(r.tier, target)}

    ${mgr ? `<section class="card" id="commit-card"><h2>${esc(t('commit.title'))}</h2><div id="commit">${loading()}</div></section>` : ''}

    ${r.video ? `<section class="card"><h2>${esc(t('store.this_week_video'))}</h2>
      <p><a href="#/video/${r.video.id}">${esc(r.video.title)} ›</a></p>
      <p>${r.video.huddle_played_at ? `<span class="chip ok">✓ ${esc(t('video.huddle_marked', { when: fmtDate(r.video.huddle_played_at) }))}</span>` : `<span class="chip warn">${esc(t('video.huddle_todo'))}</span>`}</p>
      ${r.video.rate !== undefined ? `<a class="tile" href="#/reports/views/${r.video.id}/store/${s.id}"><div class="tv">${pct(r.video.rate)}</div><div class="tl">${esc(t('store.view_rate', { a: r.video.completed, b: r.video.people }))}</div><span class="chev">›</span></a>` : ''}
    </section>` : ''}

    ${r.history.length ? `<section><h2>${esc(t('store.history'))}</h2>${dataTable([
      { key: 'week', label: t('col.week'), render: (h) => esc(fmtWeek(h.week)) },
      { key: 'tier', label: t('col.tier'), render: (h) => esc(h.tier ? tierLabel(h.tier) : '-') },
      { key: 'rank', label: t('col.rank'), num: true },
      { key: 'pastdue_pct', label: t('col.pastdue'), num: true, render: (h) => h.pastdue_pct != null ? esc(h.pastdue_pct) + '%' : '-' },
      { key: 'streak', label: t('col.streak'), num: true },
    ], r.history)}</section>` : ''}

    ${s.rm_booking && (mgr || lead) ? `<a class="btn wide" href="${esc(s.rm_booking)}" target="_blank" rel="noopener">📅 ${esc(t('store.book_rm', { name: s.rm_name || '' }))} ↗</a>` : ''}
    ${mgr ? `<a class="btn wide" href="#/stories/new">✍ ${esc(t('stories.submit'))}</a>` : ''}
    <a class="btn wide" href="#/leaderboard">🏆 ${esc(t('nav.leaderboard'))} ›</a>

    ${r.rm_notes ? `<section class="card"><h2>${esc(t('rm.notes'))}</h2>
      ${isRole('rm') ? `<form id="note-f" class="stack"><label for="note">${esc(t('rm.note_this_week'))}</label><textarea id="note" rows="3" maxlength="600"></textarea><button class="btn primary">${esc(t('save'))}</button></form>` : ''}
      ${r.rm_notes.map((x) => `<div class="note"><div class="muted small">${esc(fmtWeek(x.week))} · ${esc(x.author || '')}</div><div>${richText(x.body)}</div></div>`).join('') || `<p class="muted">${esc(t('rm.no_notes'))}</p>`}
    </section>` : ''}
  </div>`;
  wireBack(el); wireRows(el);
  if (mgr) loadCommitment(el);
  const nf = $('#note-f', el);
  if (nf) {
    const mine = r.rm_notes.find((x) => x.author === state.me.user.name && x.week === r.week);
    if (mine) $('#note', el).value = mine.body;
    nf.addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/api/rm/notes', { method: 'POST', body: { store_id: s.id, body: $('#note', el).value } }); toast(t('saved')); store(el, { id }, query, isMine); } catch (ex) { toast(errText(ex), 'bad'); } });
  }
}

async function loadCommitment(el) {
  const box = $('#commit', el);
  const r = await api('/api/commitments/mine');
  const c = r.commitment;
  box.innerHTML = `${c ? `<p class="ok-note">✓ ${esc(t('commit.sent', { when: fmtDate(c.updated_at || c.created_at) }))}</p>` : `<p>${esc(t('commit.ask'))}</p>`}
    <form id="cf" class="stack"><label for="ctext" class="sr-only">${esc(t('commit.title'))}</label>
    <textarea id="ctext" rows="2" maxlength="500" placeholder="${esc(t('commit.placeholder'))}">${esc(c ? c.body : '')}</textarea>
    <button class="btn primary">${esc(c ? t('commit.update') : t('commit.send'))}</button></form>`;
  $('#cf', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/commitments', { method: 'POST', body: { body: $('#ctext', el).value } }); toast(t('commit.thanks')); loadCommitment(el); } catch (ex) { toast(errText(ex), 'bad'); }
  });
}

export async function leaderboard(el) {
  el.innerHTML = loading();
  const r = await api('/api/leaderboard');
  const row = (s, i) => `<div class="lb-row"><span class="lb-rank">${s.rank ? '#' + esc(s.rank) : '↑'}</span><span class="grow"><strong>${esc(t('store_n', { n: s.number }))}</strong> ${esc(s.name)} <span class="muted small">${esc(s.state)}</span></span></div>`;
  const mine = r.mine;
  el.innerHTML = header(t('nav.leaderboard'), { back: '#/more' }) + `<div class="pad">
    <p class="muted">${esc(fmtWeek(r.week))}</p>
    ${mine ? `<section class="card mine"><h2>${esc(t('lb.your_store', { n: mine.number }))}</h2>
      <p>${mine.tier ? `<span class="chip tier-${esc(mine.tier)}">${esc(tierLabel(mine.tier))}</span> ` : ''}${mine.rank && mine.tier !== 'bottom10' ? esc(t('lb.rank', { n: mine.rank })) : ''}</p>
      ${mine.tier !== 'top10' && mine.gap != null ? `<p class="big-num">${esc(t('lb.gap', { n: mine.gap }))}</p>` : ''}</section>` : ''}
    <section class="card"><h2>🏆 ${esc(t('lb.top10'))}</h2>${r.top10.map(row).join('') || `<p class="muted">${esc(t('nothing_here'))}</p>`}</section>
    <section class="card"><h2>📈 ${esc(t('lb.most_improved'))}</h2><p class="muted small">${esc(t('lb.mi_note'))}</p>${r.most_improved.map(row).join('') || `<p class="muted">${esc(t('nothing_here'))}</p>`}</section>
  </div>`;
  wireBack(el);
}

export async function playbooks(el) {
  el.innerHTML = loading();
  const r = await api('/api/playbooks');
  el.innerHTML = header(t('nav.playbooks'), { back: '#/more' }) + `<div class="pad">
    <p class="muted">${esc(t('pb.intro'))}</p>
    ${r.playbooks.map((p) => `<a class="card link-card" href="#/playbook/${esc(p.metric)}"><div class="grow"><span class="chip">${esc(metricLabel(p.metric))}</span><h3>${esc(p.title)}</h3>${p.clip_video_id ? `<span class="muted small">▶ ${esc(t('pb.has_clip'))}</span>` : ''}</div><span class="chev">›</span></a>`).join('') || `<p class="empty">${esc(t('nothing_here'))}</p>`}
    ${isRole('admin', 'exec', 'rm') ? `<a class="btn wide" href="#/playbook/new">${esc(t('pb.new'))}</a>` : ''}
  </div>`;
  wireBack(el);
}

export async function playbook(el, { metric }) {
  const canEdit = isRole('admin', 'exec', 'rm');
  let p = null;
  if (metric !== 'new') { try { p = (await api(`/api/playbooks/${encodeURIComponent(metric)}`)).playbook; } catch { p = null; } }
  if (!p && !canEdit) { el.innerHTML = header(t('not_found'), { back: '#/playbooks' }) + `<p class="pad empty">${esc(t('pb.missing'))}</p>`; wireBack(el); return; }
  const view = () => `
    <span class="chip">${esc(metricLabel(p.metric))}</span>
    <h1 class="post-title">${esc(p.title)}</h1>
    ${p.clip_video_id ? `<a class="video-tile big" href="#/video/${p.clip_video_id}"><span class="play">▶</span><span>${esc(p.clip_title || t('pb.watch_clip'))}</span></a>` : ''}
    <div class="body playbook-body">${richText(p.body)}</div>
    ${canEdit ? `<button class="btn" id="edit">${esc(t('edit'))}</button>` : ''}`;
  const form = async () => {
    const vids = (await api('/api/videos')).videos;
    return `<form id="pf" class="stack">
      <label for="metric">${esc(t('pb.metric'))}</label>
      <select id="metric" ${p ? 'disabled' : ''}>${Object.keys(S.metric).map((m) => `<option value="${m}" ${p && p.metric === m ? 'selected' : ''}>${esc(S.metric[m])}</option>`).join('')}</select>
      <label for="ptitle">${esc(t('pb.title'))}</label><input id="ptitle" value="${esc(p ? p.title : '')}" maxlength="200">
      <label for="pbody">${esc(t('pb.body'))}</label><textarea id="pbody" rows="14">${esc(p ? p.body : '')}</textarea>
      <label for="clip">${esc(t('pb.clip'))}</label>
      <select id="clip"><option value="">${esc(t('none'))}</option>${vids.map((v) => `<option value="${v.id}" ${p && p.clip_video_id === v.id ? 'selected' : ''}>${esc(v.title)}</option>`).join('')}</select>
      <button class="btn primary big">${esc(t('save'))}</button></form>`;
  };
  el.innerHTML = header(t('pb.one'), { back: '#/playbooks' }) + `<div class="pad" id="pb">${p ? view() : await form()}</div>`;
  wireBack(el);
  const wireForm = () => $('#pf', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const m = p ? p.metric : $('#metric', el).value;
    try {
      const res = await api(`/api/playbooks/${encodeURIComponent(m)}`, { method: 'PUT', body: { title: $('#ptitle', el).value, body: $('#pbody', el).value, clip_video_id: $('#clip', el).value || null } });
      toast(t('saved')); location.hash = `#/playbook/${res.playbook.metric}`; if (p) playbook(el, { metric: m });
    } catch (ex) { toast(errText(ex), 'bad'); }
  });
  if (!p) wireForm();
  const eb = $('#edit', el);
  if (eb) eb.addEventListener('click', async () => { $('#pb', el).innerHTML = await form(); wireForm(); });
}
