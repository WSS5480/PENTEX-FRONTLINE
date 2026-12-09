import { api, state, t, esc, richText, $, $$, header, wireBack, toast, errText, ago, fmtDate, badge, initials, upload, loading, S } from '../core.js';
import { refreshBadges } from '../app.js';

export async function list(el) {
  el.innerHTML = loading();
  const r = await api('/api/chats');
  el.innerHTML = header(t('chat.title'), { actions: `<a class="btn small primary" href="#/chat/new">${esc(t('chat.new'))}</a>` }) + `<div class="pad">
    ${r.chats.map((c) => `<a class="card chat-row" href="#/chat/${c.id}">
      <span class="avatar ${c.kind}">${c.kind === 'group' ? '👥' : esc(initials(c.name))}</span>
      <div class="grow"><div class="row"><strong class="grow">${esc(c.name)}</strong>${c.muted ? `<span class="muted small">🔕</span>` : ''}<span class="muted small">${esc(ago(c.last_at))}</span></div>
        <div class="muted small clamp1">${c.last_id ? esc((c.last_name ? c.last_name + ': ' : '') + (c.last_body || '📷')) : esc(t('chat.no_messages'))}</div></div>
      ${badge(c.unread)}</a>`).join('') || `<p class="empty">${esc(t('chat.none'))}</p>`}
  </div>`;
  const onMsg = () => list(el);
  window.addEventListener('pf:message', onMsg);
  return () => window.removeEventListener('pf:message', onMsg);
}

export async function newChat(el) {
  el.innerHTML = header(t('chat.new'), { back: '#/chat' }) + `<div class="pad stack">
    <label for="q">${esc(t('chat.search'))}</label><input id="q" type="search" placeholder="${esc(t('chat.search_ph'))}" autocomplete="off">
    <div id="res">${loading()}</div></div>`;
  wireBack(el);
  let tm = null;
  const search = async () => {
    const r = await api('/api/directory?q=' + encodeURIComponent($('#q', el).value));
    $('#res', el).innerHTML = r.users.map((u) => `<button class="card person" data-u="${u.id}"><span class="avatar">${esc(initials(u.name))}</span><span class="grow"><strong>${esc(u.name)}</strong><br><small class="muted">${esc(S.role[u.role])}${u.store_number ? ' · ' + esc(t('store_n', { n: u.store_number })) : ''}</small></span></button>`).join('') || `<p class="empty">${esc(t('nothing_here'))}</p>`;
    $$('[data-u]', el).forEach((b) => b.addEventListener('click', async () => {
      try { const c = await api('/api/chats/direct', { method: 'POST', body: { user_id: Number(b.dataset.u) } }); location.hash = `#/chat/${c.id}`; } catch (e) { toast(errText(e), 'bad'); }
    }));
  };
  $('#q', el).addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(search, 250); });
  search();
}

function msgHtml(m) {
  const mine = m.user_id === state.me.user.id;
  return `<div class="msg ${mine ? 'mine' : ''}" data-id="${m.id}">
    ${mine ? '' : `<div class="who">${esc(m.user_name || '')}</div>`}
    ${m.image_media_id ? `<img src="/media/${m.image_media_id}" alt="" loading="lazy">` : ''}
    ${m.body ? `<div class="bubble">${richText(m.body)}</div>` : ''}
    <div class="when">${esc(fmtDate(m.created_at))}</div></div>`;
}

export async function thread(el, { id }) {
  el.innerHTML = loading();
  let info;
  try { info = await api(`/api/chats/${id}`); } catch { el.innerHTML = header(t('not_found'), { back: '#/chat' }); wireBack(el); return; }
  const audit = info.audit;
  el.innerHTML = `<div class="chat-view">` + header(info.chat.name, { back: '#/chat', actions: audit ? '' : `<button class="btn small" id="mute" aria-pressed="${info.muted}">${info.muted ? '🔕 ' + esc(t('chat.muted')) : '🔔 ' + esc(t('chat.mute'))}</button>` }) + `
    ${audit ? `<div class="audit-note">${esc(t('chat.audit'))}</div>` : ''}
    <p class="muted small pad-x">${esc(info.chat.kind === 'group' ? t('chat.members', { n: info.member_count }) : '')}</p>
    <div class="msgs" id="msgs" aria-live="polite"></div>
    ${audit ? '' : `<form class="composer" id="f">
      <label class="icon-btn" title="${esc(t('chat.photo'))}">📷<input type="file" id="ph" accept="image/*" hidden></label>
      <textarea id="txt" rows="1" maxlength="4000" placeholder="${esc(t('chat.type'))}" aria-label="${esc(t('chat.type'))}"></textarea>
      <button class="btn primary" type="submit">${esc(t('chat.send'))}</button></form>`}</div>`;
  wireBack(el);
  const box = $('#msgs', el);
  const r = await api(`/api/chats/${id}/messages`);
  box.innerHTML = r.messages.map(msgHtml).join('') || `<p class="empty">${esc(t('chat.say_hi'))}</p>`;
  const toBottom = () => window.scrollTo(0, document.documentElement.scrollHeight);
  toBottom();
  const markRead = (lastId) => { if (!audit && lastId) api(`/api/chats/${id}/read`, { method: 'POST', body: { last_id: lastId } }).then(refreshBadges).catch(() => {}); };
  if (r.messages.length) markRead(r.messages[r.messages.length - 1].id);
  const onMsg = (e) => {
    const m = e.detail;
    if (Number(m.chat_id) !== Number(id) || $(`[data-id="${m.id}"]`, box)) return;
    const empty = $('.empty', box); if (empty) empty.remove();
    box.insertAdjacentHTML('beforeend', msgHtml(m));
    toBottom();
    markRead(m.id);
  };
  window.addEventListener('pf:message', onMsg);
  if (!audit) {
    const txt = $('#txt', el);
    const send = async (payload) => {
      try { const res = await api(`/api/chats/${id}/messages`, { method: 'POST', body: payload }); onMsg({ detail: { ...res.message, chat_id: Number(id) } }); } catch (e) { toast(errText(e), 'bad'); }
    };
    $('#f', el).addEventListener('submit', (e) => { e.preventDefault(); const v = txt.value.trim(); if (!v) return; txt.value = ''; send({ body: v }); });
    txt.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(min-width: 900px)').matches) { e.preventDefault(); $('#f', el).requestSubmit(); } });
    $('#ph', el).addEventListener('change', async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { const m = await upload(f, 'image'); await send({ image_media_id: m.id, body: txt.value.trim() }); txt.value = ''; } catch (ex) { toast(errText(ex), 'bad'); }
    });
    $('#mute', el).addEventListener('click', async () => {
      const res = await api(`/api/chats/${id}/mute`, { method: 'POST', body: { muted: !info.muted } });
      info.muted = res.muted; const b = $('#mute', el); b.setAttribute('aria-pressed', res.muted); b.textContent = res.muted ? '🔕 ' + t('chat.muted') : '🔔 ' + t('chat.mute');
      toast(res.muted ? t('chat.muted_toast') : t('chat.unmuted_toast'));
    });
  }
  return () => window.removeEventListener('pf:message', onMsg);
}
