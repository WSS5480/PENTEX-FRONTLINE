import { api, t, esc, richText, $, $$, header, wireBack, toast, errText, fmtDate, isLeader, upload, loading, S } from '../core.js';

export async function list(el, params, query) {
  const status = query.get('status') || (isLeader() ? 'new' : 'all');
  el.innerHTML = loading();
  const r = await api('/api/stories?status=' + status);
  el.innerHTML = header(isLeader() ? t('stories.tom_list') : t('stories.mine'), { back: '#/more', actions: `<a class="btn small primary" href="#/stories/new">${esc(t('stories.submit'))}</a>` }) + `<div class="pad">
    ${isLeader() ? `<p class="muted">${esc(t('stories.intro'))}</p>` : ''}
    <div class="chips">${['new', 'used', 'all'].map((s) => `<a class="chip-btn ${s === status ? 'on' : ''}" href="#/stories?status=${s}">${esc(t('stories.f_' + s))}</a>`).join('')}</div>
    ${r.stories.map((s) => `<article class="card story">
      <div class="post-meta"><span class="chip cat-${esc(s.category)}">${esc(S.story_cat[s.category])}</span>${s.used_at ? `<span class="chip ok">🎬 ${esc(t('stories.used_on', { when: fmtDate(s.used_at, false) }))}</span>` : ''}<span class="muted right small">${esc(fmtDate(s.created_at))}</span></div>
      ${s.image_media_id ? `<img class="post-img" src="/media/${s.image_media_id}" alt="" loading="lazy">` : ''}
      <div class="body">${richText(s.body)}</div>
      <div class="muted small">${esc(t('stories.by', { name: s.submitted_by_name || '' }))}${s.store_number ? ' · ' + esc(t('store_n', { n: s.store_number })) + ' ' + esc(s.store_name) : ''}</div>
      ${isLeader() && !s.used_at ? `<button class="btn primary" data-used="${s.id}">🎬 ${esc(t('stories.mark_used'))}</button>` : ''}
    </article>`).join('') || `<p class="empty">${esc(t('nothing_here'))}</p>`}
  </div>`;
  wireBack(el);
  $$('[data-used]', el).forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/api/stories/${b.dataset.used}/used`, { method: 'POST' }); toast(t('stories.credited')); list(el, params, query); } catch (e) { toast(errText(e), 'bad'); }
  }));
}

export function submit(el) {
  el.innerHTML = header(t('stories.submit'), { back: '#/stories' }) + `<form class="pad stack" id="f">
    <p class="muted">${esc(t('stories.why'))}</p>
    <fieldset class="box"><legend>${esc(t('stories.category'))}</legend>
      ${Object.keys(S.story_cat).map((c, i) => `<label class="check"><input type="radio" name="cat" value="${c}" ${i === 0 ? 'checked' : ''}> <span>${esc(S.story_cat[c])}</span></label>`).join('')}
    </fieldset>
    <label for="body">${esc(t('stories.story'))}</label>
    <textarea id="body" rows="6" maxlength="4000" placeholder="${esc(t('stories.placeholder'))}" required></textarea>
    <div class="row"><label class="btn file-btn">📷 ${esc(t('compose.add_photo'))}<input type="file" id="ph" accept="image/*" hidden></label><span id="phn" class="muted small"></span></div>
    <p id="err" class="error" role="alert"></p>
    <button class="btn primary big wide">${esc(t('stories.send'))}</button></form>`;
  wireBack(el);
  let img = null;
  $('#ph', el).addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return; $('#phn', el).textContent = t('uploading');
    try { img = (await upload(f, 'image')).id; $('#phn', el).textContent = f.name; } catch (ex) { $('#phn', el).textContent = errText(ex); }
  });
  $('#f', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/stories', { method: 'POST', body: { category: $('input[name=cat]:checked', el).value, body: $('#body', el).value, image_media_id: img } });
      toast(t('stories.thanks')); location.hash = '#/stories';
    } catch (ex) { $('#err', el).textContent = errText(ex); }
  });
}
