'use strict';
// Public pages for Twilio A2P 10DLC campaign review: /sms-terms and /privacy (no login).
const db = require('./db');
const { escHtml } = require('./util');
const L = require('./i18n').en.legal;

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(title)}</title><link rel="stylesheet" href="/styles.css"></head>
<body class="legal"><main class="legal-page"><h1>${escHtml(title)}</h1>${body}
<p class="muted small">${escHtml(L.updated)}</p>
<p><a href="/sms-optin">${escHtml(L.optin_link)}</a> · <a href="/terms">${escHtml(L.terms_link)}</a> · <a href="/privacy">${escHtml(L.privacy_link)}</a> · <a href="/">Pentex Frontline</a></p></main></body></html>`;
}

async function contact() {
  const c = await db.getSetting('legal_contact', '');
  return escHtml(c || L.default_contact).replace(/\n/g, '<br>');
}

async function smsTerms() {
  return page(L.terms_title, `
<p>${escHtml(L.terms_intro)}</p>
<h2>${escHtml(L.sms_terms_heading)}</h2>
<p><strong>${escHtml(L.program)}</strong><br>${escHtml(L.sender)}</p>
<h2>${escHtml(L.what_title)}</h2><ul>${L.what.map((x) => `<li>${escHtml(x)}</li>`).join('')}</ul>
<p>${escHtml(L.who)}</p>
<p>${escHtml(L.freq)} ${escHtml(L.rates)}</p>
<p><strong>${escHtml(L.stop)}</strong> ${escHtml(L.help)}</p>
<p>${escHtml(L.carriers)}</p>
<p><a href="/privacy">${escHtml(L.privacy_link)}</a></p>
<h2>${escHtml(L.contact_title)}</h2><p>${await contact()}</p>`);
}

async function privacy() {
  return page(L.privacy_title, `
<p>${escHtml(L.privacy_intro)}</p>
<ul>${L.privacy_points.map((x) => `<li>${escHtml(x)}</li>`).join('')}</ul>
<p>${escHtml(L.stop)} ${escHtml(L.help)} ${escHtml(L.rates)}</p>
<h2>${escHtml(L.contact_title)}</h2><p>${await contact()}</p>`);
}

async function smsOptin() {
  const box = (checked) => `<label style="display:flex;gap:10px;align-items:flex-start;min-height:44px"><input type="checkbox" disabled ${checked ? 'checked' : ''} style="width:22px;height:22px;margin-top:2px"> <span>${escHtml(L.optin_box)}</span></label>`;
  return page(L.optin_title, `
<p>${escHtml(L.optin_intro)}</p>
<h2>${escHtml(L.optin_app_title)}</h2>
<ol>${L.optin_app_steps.map((x) => `<li>${escHtml(x)}</li>`).join('')}</ol>
<h3>${escHtml(L.optin_screen_title)}</h3>
<div style="border:2px solid #333;border-radius:14px;padding:16px;max-width:380px;background:#fff">
<p><strong>Pentex Frontline</strong></p>
<p>${escHtml(L.optin_disclosure)}</p>
${box(false)}
<p class="small"><a href="/terms">${escHtml(L.terms_link)}</a> · <a href="/privacy">${escHtml(L.privacy_link)}</a></p>
<p><span style="display:inline-block;background:#b5121b;color:#fff;border-radius:10px;padding:12px 22px;font-weight:700">${escHtml(L.optin_agree)}</span></p>
</div>
<h2>${escHtml(L.optin_paper_title)}</h2>
<p>${escHtml(L.optin_paper_intro)}</p>
<p><a href="/sms-optin-form.png">${escHtml(L.optin_image)}</a></p>
<p><img src="/sms-optin-form.png" alt="${escHtml(L.optin_image)}" style="max-width:100%;border:1px solid #ccc"></p>
<div style="border:1px dashed #333;padding:16px;max-width:560px;background:#fff">
<p><strong>Pentex Frontline - Work Text Message Consent</strong></p>
<p>${escHtml(L.optin_disclosure)} Consent is optional and not a condition of employment.</p>
${L.optin_paper_fields.map((x) => `<p>${escHtml(x)}</p>`).join('')}
</div>
<h2>After opt-in</h2><p>${escHtml(L.optin_after)}</p>
<p><strong>${escHtml(L.stop)}</strong> ${escHtml(L.help)} ${escHtml(L.rates)}</p>
<h2>${escHtml(L.contact_title)}</h2><p>${await contact()}</p>`);
}

module.exports = { smsTerms, privacy, smsOptin };
