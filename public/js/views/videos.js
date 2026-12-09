import { api, state, t, esc, $, $$, header, wireBack, toast, errText, fmtDate, fmtWeek, pct, isRole, loading, S, ApiError } from '../core.js';

function dur(s) { if (!s) return ''; s = Math.round(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

export async function list(el) {
  el.innerHTML = loading();
  const r = await api('/api/videos');
  const byWeek = new Map();
  for (const v of r.videos) { if (!byWeek.has(v.week)) byWeek.set(v.week, []); byWeek.get(v.week).push(v); }
  const status = (v) => v.completed_at ? `<span class="chip ok">✓ ${esc(t('video.watched'))}</span>` : v.opened_at ? `<span class="chip warn">${esc(pct(v.pct))}</span>` : `<span class="chip new">${esc(t('video.new'))}</span>`;
  el.innerHTML = header(t('video.title'), { actions: isRole('rm', 'exec', 'admin') ? `<a class="btn small primary" href="#/videos/upload">${esc(t('video.upload'))}</a>` : '' }) + `<div class="pad">
    ${[...byWeek.entries()].map(([wk, vids]) => `<h2 class="week-h">${esc(fmtWeek(wk))}</h2>
      ${vids.map((v) => `<a class="card video-card" href="#/video/${v.id}">
        <span class="play big" aria-hidden="true">▶</span>
        <div class="grow"><div class="post-meta"><span class="chip">${esc(S.video_kind[v.kind] || v.kind)}</span>${status(v)}
          ${isRole('manager') && v.kind === 'monday' ? (v.huddle_played_at ? `<span class="chip ok">${esc(t('video.huddle_done'))}</span>` : `<span class="chip warn">${esc(t('video.huddle_todo'))}</span>`) : ''}</div>
          <h3>${esc(v.title)}</h3><span class="muted small">${esc(dur(v.duration_sec))}</span></div>
      </a>`).join('')}`).join('') || `<p class="empty">${esc(t('video.none'))}</p>`}
  </div>`;
}

/** Player with progress beacons (~10s), completion at >= 90%. */
export async function player(el, { id }) {
  el.innerHTML = loading();
  let r;
  try { r = await api(`/api/videos/${id}`); } catch { el.innerHTML = header(t('not_found'), { back: '#/videos' }); wireBack(el); return; }
  const v = r.video;
  const isLead = isRole('rm', 'exec', 'admin');
  el.innerHTML = header(S.video_kind[v.kind] || t('video.title'), { back: '#/videos' }) + `<div class="pad">
    <div class="player"><video id="vid" controls playsinline preload="metadata" src="/media/${v.media_id}"></video></div>
    <h1 class="post-title">${esc(v.title)}</h1>
    <p class="muted">${esc(fmtWeek(v.week))}</p>
    <div class="progress" aria-label="${esc(t('video.your_progress'))}"><div class="bar" id="bar" style="width:${Math.min(100, v.pct || 0)}%"></div></div>
    <p class="muted small" id="prog">${esc(v.completed_at ? t('video.completed') : t('video.progress', { p: pct(v.pct || 0) }))}</p>
    ${r.can_mark_huddle ? `<div class="huddle box">
      <p><strong>${esc(t('video.huddle_q'))}</strong></p>
      <button class="btn big wide ${v.huddle_played_at ? 'ok' : 'primary'}" id="huddle">${esc(v.huddle_played_at ? t('video.huddle_marked', { when: fmtDate(v.huddle_played_at) }) : t('video.mark_huddle'))}</button>
      <a class="btn wide" href="#/reports/views/${v.id}/store/${state.me.user.store_id}">${esc(t('video.who_watched'))} ›</a></div>` : ''}
    ${isLead ? `<a class="btn wide" href="#/reports/views/${v.id}">${esc(t('video.view_report'))} ›</a>` : ''}
  </div>`;
  wireBack(el);
  const vid = $('#vid', el);
  let last = null; let delta = 0; let opened = false; let sentAt = Date.now();
  const send = (final) => {
    if (!vid.duration || (delta < 0.5 && !final)) return;
    const body = { position: vid.currentTime, duration: vid.duration, delta: Math.round(delta * 10) / 10 };
    delta = 0; sentAt = Date.now();
    api(`/api/videos/${id}/progress`, { method: 'POST', body, keepalive: !!final }).then((res) => {
      const bar = $('#bar', el); const pr = $('#prog', el);
      if (bar) bar.style.width = Math.min(100, res.pct) + '%';
      if (pr) pr.textContent = res.completed ? t('video.completed') : t('video.progress', { p: pct(res.pct) });
    }).catch(() => {});
  };
  vid.addEventListener('play', () => { if (!opened) { opened = true; api(`/api/videos/${id}/open`, { method: 'POST' }).catch(() => {}); } last = vid.currentTime; });
  vid.addEventListener('timeupdate', () => {
    if (vid.paused || vid.seeking) { last = vid.currentTime; return; }
    const d = vid.currentTime - (last ?? vid.currentTime);
    if (d > 0 && d < 2) delta += d; // ignore seeks
    last = vid.currentTime;
    if (Date.now() - sentAt > 10000) send(false);
  });
  vid.addEventListener('seeked', () => { last = vid.currentTime; });
  vid.addEventListener('pause', () => send(true));
  vid.addEventListener('ended', () => send(true));
  const onHide = () => { if (document.hidden) send(true); };
  document.addEventListener('visibilitychange', onHide);
  const hb = $('#huddle', el);
  if (hb) hb.addEventListener('click', async () => {
    const played = !v.huddle_played_at;
    if (!played && !confirm(t('video.unmark_confirm'))) return;
    try { await api(`/api/videos/${id}/huddle`, { method: 'POST', body: { played } }); toast(played ? t('video.huddle_saved') : t('video.huddle_removed')); player(el, { id }); } catch (e) { toast(errText(e), 'bad'); }
  });
  return () => { send(true); document.removeEventListener('visibilitychange', onHide); vid.pause(); vid.removeAttribute('src'); vid.load(); };
}

function uploadWithProgress(file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/media?kind=video');
    x.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    x.setRequestHeader('X-Filename', encodeURIComponent(file.name || 'video').slice(0, 120));
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch {} x.status < 300 ? resolve(d.media) : reject(new ApiError(x.status, d.error || 'error')); };
    x.onerror = () => reject(new ApiError(0, 'network'));
    x.send(file);
  });
}

export async function upload(el) {
  const today = new Date(); const local = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const kinds = isRole('rm') ? ['thursday', 'clip', 'other'] : ['monday', 'thursday', 'clip', 'other'];
  el.innerHTML = header(t('video.upload'), { back: '#/videos' }) + `<form class="pad stack" id="f" novalidate>
    <div class="row wrap">
      <label class="btn big file-btn">🎥 ${esc(t('video.record'))}<input type="file" id="rec" accept="video/*" capture="environment" hidden></label>
      <label class="btn big file-btn">📁 ${esc(t('video.choose'))}<input type="file" id="pick" accept="video/mp4,video/quicktime,video/webm,video/*" hidden></label>
    </div>
    <p id="fname" class="muted"></p>
    <div class="progress" hidden id="up"><div class="bar" id="upbar" style="width:0%"></div></div>
    <label for="title">${esc(t('video.title_label'))}</label><input id="title" maxlength="200" required>
    <label for="kind">${esc(t('video.kind'))}</label>
    <select id="kind">${kinds.map((k) => `<option value="${k}">${esc(S.video_kind[k])}</option>`).join('')}</select>
    <label for="week">${esc(t('video.week'))}</label><input id="week" type="date" value="${local}">
    <fieldset class="box"><legend>${esc(t('video.publish_box'))}</legend>
      <label class="check"><input type="checkbox" id="publish" checked> <span>${esc(t('video.publish'))}</span></label>
      <label for="body">${esc(t('compose.message'))}</label><textarea id="body" rows="3" maxlength="2000" placeholder="${esc(t('video.body_placeholder'))}"></textarea>
      <label class="check"><input type="checkbox" id="must" checked> <span>${esc(t('compose.must_read'))}</span></label>
      <label class="check"><input type="checkbox" id="sms" checked> <span>${esc(t('compose.sms'))}</span></label>
      <label for="send-at">${esc(t('compose.send_at'))}</label><input id="send-at" type="datetime-local">
      ${isRole('rm') || (isRole('exec') && !state.me.user.is_approver) ? `<label class="check"><input type="checkbox" id="approval"> <span>${esc(t('compose.needs_approval'))}</span></label>` : ''}
    </fieldset>
    <p id="err" class="error" role="alert"></p>
    <button class="btn primary big wide" type="submit">${esc(t('video.save'))}</button>
  </form>`;
  wireBack(el);
  let file = null;
  const choose = (e) => { file = e.target.files[0] || null; $('#fname', el).textContent = file ? `${file.name} (${Math.round(file.size / 1e6)} MB)` : ''; if (file && !$('#title', el).value) $('#title', el).value = file.name.replace(/\.[^.]+$/, ''); };
  $('#rec', el).addEventListener('change', choose); $('#pick', el).addEventListener('change', choose);
  $('#kind', el).addEventListener('change', () => { const k = $('#kind', el).value; $('#publish', el).checked = k === 'monday' || k === 'thursday'; });
  $('#f', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#err', el); err.textContent = '';
    if (!file) { err.textContent = t('video.pick_first'); return; }
    if (!$('#title', el).value.trim()) { err.textContent = t('errors.title_required'); return; }
    const btn = $('button[type=submit]', el); btn.disabled = true;
    $('#up', el).hidden = false;
    try {
      const m = await uploadWithProgress(file, (p) => { $('#upbar', el).style.width = Math.round(p * 100) + '%'; });
      const sendAt = $('#send-at', el).value ? new Date($('#send-at', el).value).toISOString() : null;
      const r = await api('/api/videos', { method: 'POST', body: {
        title: $('#title', el).value, kind: $('#kind', el).value, week: $('#week', el).value, media_id: m.id,
        publish: $('#publish', el).checked, body: $('#body', el).value, must_read: $('#must', el).checked, deliver_sms: $('#sms', el).checked,
        send_at: sendAt, needs_approval: $('#approval', el) ? $('#approval', el).checked : false,
      } });
      toast(t('video.saved'));
      location.hash = `#/video/${r.video.id}`;
    } catch (ex) { err.textContent = errText(ex); btn.disabled = false; }
  });
}
