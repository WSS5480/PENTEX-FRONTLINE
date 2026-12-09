import { api, state, t, esc, $, $$, errText, toast } from '../core.js';
import { resetSession, rerender } from '../app.js';
import { enablePush } from './me.js';

function frame(inner) {
  document.body.innerHTML = `
    ${state.config && state.config.demo ? `<div class="demo-banner" role="note">${esc(t('demo_banner'))}</div>` : ''}
    <main class="auth" id="auth-view">
      <div class="auth-card">
        <div class="brand big"><span class="logo">B</span><div><strong>${esc(t('app_name'))}</strong><br><small>${esc(t('company'))}</small></div></div>
        ${inner}
        <footer class="legal-links"><a href="/sms-terms" target="_blank" rel="noopener">${esc(t('legal_footer.terms'))}</a> · <a href="/privacy" target="_blank" rel="noopener">${esc(t('legal_footer.privacy'))}</a></footer>
      </div>
    </main>`;
}

export function login() {
  resetSession();
  const demoUsers = (state.config && state.config.demoUsers) || [];
  frame(`
    <h1>${esc(t('login.title'))}</h1>
    <form id="f-phone" class="stack" novalidate>
      <label for="phone">${esc(t('login.phone'))}</label>
      <input id="phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="(555) 555-5555" required>
      <button class="btn primary big" type="submit">${esc(t('login.send_code'))}</button>
      <p class="hint">${esc(t('login.hint'))}</p>
    </form>
    <form id="f-code" class="stack" hidden novalidate>
      <p id="sent-to" class="hint"></p>
      <p id="demo-code" class="demo-code" hidden></p>
      <label for="code">${esc(t('login.code'))}</label>
      <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="123456" required>
      <button class="btn primary big" type="submit">${esc(t('login.sign_in'))}</button>
      <button class="btn link" type="button" id="change">${esc(t('login.change_number'))}</button>
    </form>
    <p id="err" class="error" role="alert"></p>
    ${demoUsers.length ? `<section class="demo-users"><h2>${esc(t('login.demo_title'))}</h2><p class="hint">${esc(t('login.demo_hint'))}</p>
      <div class="demo-grid">${demoUsers.map((u) => `<button class="btn" data-demo="${u.id}"><strong>${esc(t('login.demo_role.' + u.label))}</strong><small>${esc(u.name)}${u.store_number ? ' · ' + esc(t('store_n', { n: u.store_number })) : ''}</small></button>`).join('')}</div></section>` : ''}
  `);
  const err = $('#err');
  let phone = '';
  $('#f-phone').addEventListener('submit', async (e) => {
    e.preventDefault(); err.textContent = '';
    phone = $('#phone').value;
    const btn = e.submitter || $('#f-phone button'); btn.disabled = true;
    try {
      const r = await api('/api/auth/request', { method: 'POST', body: { phone } });
      $('#f-phone').hidden = true; $('#f-code').hidden = false;
      $('#sent-to').textContent = t('login.sent_to', { phone });
      if (r.demoCode) { const d = $('#demo-code'); d.hidden = false; d.textContent = t('login.demo_code', { code: r.demoCode }); $('#code').value = r.demoCode; }
      $('#code').focus();
    } catch (ex) { err.textContent = errText(ex); } finally { btn.disabled = false; }
  });
  $('#f-code').addEventListener('submit', async (e) => {
    e.preventDefault(); err.textContent = '';
    try {
      await api('/api/auth/verify', { method: 'POST', body: { phone, code: $('#code').value } });
      document.body.innerHTML = ''; location.hash = '#/'; rerender();
    } catch (ex) { err.textContent = errText(ex); }
  });
  $('#change').addEventListener('click', () => { $('#f-code').hidden = true; $('#f-phone').hidden = false; });
  $$('[data-demo]').forEach((b) => b.addEventListener('click', async () => {
    try { await api('/api/auth/demo', { method: 'POST', body: { user_id: Number(b.dataset.demo) } }); document.body.innerHTML = ''; location.hash = '#/'; rerender(); } catch (ex) { err.textContent = errText(ex); }
  }));
}

export function consent() {
  const me = state.me;
  frame(`
    <h1>${esc(t('consent.title', { name: me.user.name.split(' ')[0] }))}</h1>
    <p>${esc(t('consent.intro'))}</p>
    <div class="consent-text" tabindex="0">${esc(me.consentText)}</div>
    <form id="f" class="stack">
      <label class="check"><input type="checkbox" id="c-sms" ${me.user.consent_sms === true ? 'checked' : ''}> <span>${esc(t('consent.sms'))}</span></label>
      <label class="check"><input type="checkbox" id="c-push" checked> <span>${esc(t('consent.push'))}</span></label>
      <button class="btn primary big" type="submit">${esc(t('consent.agree'))}</button>
      <button class="btn link" type="button" id="logout">${esc(t('logout'))}</button>
    </form>`);
  $('#f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const sms = $('#c-sms').checked; const pushOk = $('#c-push').checked;
    try {
      await api('/api/me/consent', { method: 'POST', body: { sms, push: pushOk } });
      if (pushOk) { try { await enablePush(true); } catch {} }
      state.me = null; document.body.innerHTML = ''; location.hash = '#/'; rerender();
    } catch (ex) { toast(errText(ex), 'bad'); }
  });
  $('#logout').addEventListener('click', async () => { await api('/api/auth/logout', { method: 'POST' }); location.hash = '#/login'; });
}
