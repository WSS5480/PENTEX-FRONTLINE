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
<p><a href="/sms-terms">${escHtml(L.terms_link)}</a> · <a href="/privacy">${escHtml(L.privacy_link)}</a> · <a href="/">Pentex Frontline</a></p></main></body></html>`;
}

async function contact() {
  const c = await db.getSetting('legal_contact', '');
  return escHtml(c || L.default_contact).replace(/\n/g, '<br>');
}

async function smsTerms() {
  return page(L.terms_title, `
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

module.exports = { smsTerms, privacy };
