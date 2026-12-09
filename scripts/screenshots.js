'use strict';
// Visual QA: signs in as every demo role, visits every screen at 390px (phone) and 1280px (desktop),
// saves screenshots to ./screenshots, and fails on console errors or sideways scrolling.
// Usage: BASE=http://localhost:3100 node scripts/screenshots.js   (needs `playwright` installed globally or locally)
const path = require('path');
const fs = require('fs');
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(path.join(require('child_process').execSync('npm root -g').toString().trim(), 'playwright')); }

const BASE = process.env.BASE || 'http://localhost:3100';
const OUT = path.join(__dirname, '..', 'screenshots');
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await playwright.chromium.launch({ executablePath: process.env.CHROME || (fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined) });
  const cfg = await (await fetch(BASE + '/api/config')).json();
  const users = Object.fromEntries((cfg.demoUsers || []).map((u) => [u.label, u]));
  // ids we need for deep links
  const problems = [];

  const plans = {
    staff: ['/', '/videos', 'VIDEO', '/chat', 'CHAT', '/store', '/leaderboard', '/playbooks', '/playbook/past_due', '/more', '/profile', '/notifications', 'POST'],
    manager_b10: ['/', 'POST', '/store', 'VIDEO', '/stories/new', '/stories', '/compose', '/leaderboard', '/sent', 'VIEWSTORE'],
    manager: ['/store', '/chat/new'],
    rm: ['/dashboard', '/rm', '/rm/calls', 'STORE', '/reports/bottom10', '/videos/upload', '/compose'],
    exec_tom: ['/approvals', '/dashboard', 'VIEWS', 'VIEWREGION', 'HUDDLES', '/reports/must-read', '/reports/commitments', '/reports/bottom10', '/reports/sms', '/reports/sms/101', '/stories', 'RECEIPTS', 'RECEIPTPEOPLE'],
    exec: ['/dashboard', '/rm'],
    admin: ['/admin', '/admin/users', 'USER', '/admin/import', '/admin/stores', '/admin/tiers', '/admin/automations', '/admin/automation/bottom10_alert', '/admin/settings', '/admin/outbox', '/admin/chats', '/admin/audit', '/sent', 'AUDITCHAT'],
  };

  for (const [label, routes] of Object.entries(plans)) {
    if (ONLY && !ONLY.includes(label)) continue;
    const u = users[label];
    if (!u) { problems.push(`no demo user for ${label}`); continue; }
    for (const vp of [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1280, height: 860 }]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, isMobile: vp.name === 'phone', hasTouch: vp.name === 'phone' });
      const page = await ctx.newPage();
      const errors = [];
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(String(e)));
      const r = await page.request.post(BASE + '/api/auth/demo', { data: { user_id: u.id }, headers: { Origin: BASE } });
      if (!r.ok()) { problems.push(`${label}: demo login failed ${r.status()}`); await ctx.close(); continue; }
      await page.goto(BASE + '/');
      await page.waitForTimeout(400);
      if (await page.$('.consent-text')) {
        await page.screenshot({ path: path.join(OUT, `${label}-${vp.name}-consent.png`), fullPage: true });
        await page.uncheck('#c-push');
        await page.click('#f button[type=submit]');
        await page.waitForSelector('#view .view-root', { timeout: 8000 }).catch(() => problems.push(`${label}: consent did not complete`));
      }
      const api = async (p) => (await page.request.get(BASE + p)).json();
      const feed = await api('/api/feed');
      const videos = await api('/api/videos');
      const chats = await api('/api/chats');
      const monday = (videos.videos || []).find((v) => v.kind === 'monday');
      const resolve = async (x) => {
        switch (x) {
          case 'POST': return feed.posts && feed.posts[0] ? `/post/${feed.posts[0].id}` : null;
          case 'VIDEO': return monday ? `/video/${monday.id}` : null;
          case 'CHAT': return chats.chats && chats.chats[0] ? `/chat/${chats.chats[0].id}` : null;
          case 'VIEWS': return monday ? `/reports/views/${monday.id}` : null;
          case 'VIEWREGION': return monday ? `/reports/views/${monday.id}/region/1` : null;
          case 'HUDDLES': return monday ? `/reports/huddles/${monday.id}` : null;
          case 'VIEWSTORE': { const me = await api('/api/me'); return monday ? `/reports/views/${monday.id}/store/${me.user.store_id}` : null; }
          case 'STORE': { const s = await api('/api/rm/stores'); return s.stores && s.stores[0] ? `/store/${s.stores[0].id}` : null; }
          case 'RECEIPTS': { const s = await api('/api/reports/must-read'); const p = (s.posts || []).find((x) => x.type === 'announcement') || (s.posts || [])[0]; return p ? `/post/${p.id}/receipts` : null; }
          case 'RECEIPTPEOPLE': { const s = await api('/api/reports/must-read'); const p = (s.posts || []).find((x) => x.type === 'announcement') || (s.posts || [])[0]; return p ? `/post/${p.id}/receipts/1` : null; }
          case 'USER': { const s = await api('/api/admin/users?role=manager'); return s.users && s.users[0] ? `/admin/user/${s.users[0].id}` : null; }
          case 'AUDITCHAT': { const s = await api('/api/admin/chats'); const c = (s.chats || []).find((x) => x.kind === 'direct'); return c ? `/chat/${c.id}` : null; }
          default: return x;
        }
      };
      for (const raw of routes) {
        const route = await resolve(raw);
        if (!route) { problems.push(`${label}: could not resolve ${raw}`); continue; }
        await page.goto(`${BASE}/#${route}`);
        await page.waitForTimeout(150);
        await page.waitForFunction(() => !document.querySelector('.loading') && document.querySelector('#view'), null, { timeout: 8000 }).catch(() => problems.push(`${label} ${vp.name} ${route}: still loading`));
        await page.waitForTimeout(250);
        const overflow = await page.evaluate(() => {
          const w = document.documentElement.clientWidth;
          const bad = [];
          if (document.documentElement.scrollWidth > w + 1) bad.push(`doc scrollWidth ${document.documentElement.scrollWidth} > ${w}`);
          for (const el of document.querySelectorAll('#view *')) {
            const r = el.getBoundingClientRect();
            if (r.width && r.right > w + 1 && getComputedStyle(el).position !== 'fixed') { bad.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')} right=${Math.round(r.right)}`); if (bad.length > 4) break; }
          }
          return bad;
        });
        if (overflow.length) problems.push(`${label} ${vp.name} ${route}: overflow ${overflow.join('; ')}`);
        const text = await page.evaluate(() => document.querySelector('#view') ? document.querySelector('#view').innerText : '');
        if (/Something went wrong|no access|You don't have access|Not found/i.test(text.slice(0, 300))) problems.push(`${label} ${vp.name} ${route}: error page: ${text.slice(0, 80).replace(/\n/g, ' ')}`);
        const file = `${label}-${vp.name}-${route.replace(/^\//, '').replace(/[^a-z0-9]+/gi, '_') || 'feed'}.png`;
        await page.screenshot({ path: path.join(OUT, file), fullPage: vp.name === 'phone' });
      }
      if (errors.length) problems.push(`${label} ${vp.name}: console errors: ${[...new Set(errors)].slice(0, 5).join(' | ')}`);
      await ctx.close();
    }
  }
  // Login + public pages
  for (const vp of [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1280, height: 860 }]) {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    const page = await ctx.newPage();
    for (const [p, f] of [['/#/login', 'login'], ['/sms-terms', 'sms-terms'], ['/privacy', 'privacy']]) {
      await page.goto(BASE + p); await page.waitForTimeout(400);
      const sw = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (sw > 1) problems.push(`${f} ${vp.name}: overflow ${sw}`);
      await page.screenshot({ path: path.join(OUT, `public-${vp.name}-${f}.png`), fullPage: true });
    }
    await ctx.close();
  }
  await browser.close();
  console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'OK: no problems found');
  process.exit(problems.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
