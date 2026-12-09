'use strict';
const crypto = require('crypto');

function normalizePhone(input) {
  if (!input) return null;
  const s = String(input).trim();
  const digits = s.replace(/\D/g, '');
  if (s.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? '+' + digits : null;
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits[0] === '1') return '+' + digits;
  return null;
}

function maskPhone(p) {
  if (!p) return '';
  return p.slice(0, -4).replace(/\d/g, '•') + p.slice(-4);
}

function randomId(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function hmac(secret, value, algo = 'sha256', enc = 'base64url') {
  return crypto.createHmac(algo, secret).update(value).digest(enc);
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function sha256(v) {
  return crypto.createHash('sha256').update(String(v)).digest('hex');
}

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** RFC-4180-ish CSV parser (quotes, escaped quotes, CRLF, BOM). Returns array of arrays. */
function parseCsv(text) {
  text = String(text || '').replace(/^﻿/, '');
  const rows = []; let row = []; let field = ''; let i = 0; let inQ = false;
  while (i < text.length) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQ = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"') { inQ = true; i++; continue; }
    if (c === ',') { row.push(field); field = ''; i++; continue; }
    if (c === '\r') { i++; continue; }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
    field += c; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => String(f).trim() !== ''));
}

/** Parse CSV into objects keyed by normalized header (lowercase, non-alnum -> _). */
function csvObjects(text) {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const headers = rows[0].map(normHeader);
  return rows.slice(1).map((r, idx) => {
    const o = { _line: idx + 2 };
    headers.forEach((h, i) => { o[h] = (r[i] ?? '').trim(); });
    return o;
  });
}
function normHeader(h) {
  return String(h || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}
/** First non-empty value among candidate header names. */
function pick(o, names) {
  for (const n of names) { if (o[n] !== undefined && o[n] !== '') return o[n]; }
  return '';
}

function csvEscape(v) {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  // Guard against spreadsheet formula injection.
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(columns, rows) {
  const lines = [columns.join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvEscape(r[c])).join(','));
  return lines.join('\n') + '\n';
}

function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || '';
}

/** Merge {fields} in a template. Unknown fields stay as-is. */
function merge(tpl, vars) {
  return String(tpl || '').replace(/\{([a-z_0-9]+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));
}

module.exports = {
  normalizePhone, maskPhone, randomId, hmac, safeEqual, sha256, escHtml,
  parseCsv, csvObjects, normHeader, pick, toCsv, csvEscape, firstName, merge,
};
