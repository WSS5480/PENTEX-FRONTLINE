# HANDOFF - Pentex Frontline

Read this first. It is the start-here file for the next AI session (or developer). **Update it in the same
commit as every change** (change log, decisions, open items).

## 1. Start here: how Steve works (his standing rules)

- Steve Smith owns Pentex, LLC dba Buddy's Home Furnishings (62 stores, 4 states). He talks terse and informal,
  often by voice dictation. Answer short and practical, with the reasoning included.
- **End every reply with the links** (live app, Render dashboard, repo) once they exist.
- **To-do lists for Steve: numbered items** (so he can reply by number), each with step-by-step instructions
  and a clickable link to the exact page (Render, Twilio, Domo).
- **Render env vars: always give the exact variable name** (e.g. `TWILIO_AUTH_TOKEN`), never a description.
  Spaces and dashes don't work in Render keys.
- **Values to copy go in their own copy box** (code block), one value per box, no stray spaces.
- UI rules (every app he builds):
  - **No sideways-scrolling tables.** Phones get wrapped cards / dropdown pickers.
  - Desktop tables: **headers align with their column data** (numbers right, text left).
  - **Every summary number / tile drills down** to the detail behind it, with a **Back** button.
  - All user-facing strings live in one i18n object (`src/i18n.js`), English now, Spanish later.
- **HANDOFF.md is updated in the same commit as every change.**
- **Session rule:** the session holder is the manager. The manager hires the coder(s) and reviewers (sub-agents)
  and swaps them out itself so a session lasts longer. Reviewers report; they don't push. If a reviewer changes
  code, the manager verifies before it ships and tells Steve if a reviewer broke that protocol.
- **All agents (managers, coders, reviewers) run on Opus 5.5.**
- When Steve interjects mid-work, keep working unless he says "stop".
- Don't put a Bash `rm -rf` on wildcards in this sandbox; use `find ... -delete` for screenshots.

## 2. What this app is

The phone app (installable PWA) that delivers the **2027 Weekly Store Communication Plan**
(`docs/communication-plan.md`) to every employee. Contract: `SPEC.md` (follow it exactly).
Pentex Huddle (Domo pro-code app) stays the Domo side; Frontline is delivery + tracking.

Links (fill in when deployed):
- Live app: _not deployed yet_ (planned Render service `pentex-frontline`)
- Render dashboard: https://dashboard.render.com
- Repo: _no remote yet_ (local git only)
- Public pages for Twilio A2P review: `/sms-terms`, `/privacy`

## 3. Build / run / seed / test / deploy

```bash
npm install
export DATABASE_URL=postgres://postgres@localhost:5432/frontline
export DEMO_MODE=1       # local/demo only - never on the real Render service
npm run seed:demo        # wipes + loads fake org; refuses unless DEMO mode (or FORCE_SEED=1)
npm start                # PORT default 3000
TEST_DATABASE_URL=postgres://postgres@localhost:5432/frontline_test npm test   # node:test, 63 tests
BASE=http://localhost:3000 node scripts/screenshots.js                          # Playwright visual QA
```

Sandbox Postgres used during the build (not part of the app): `initdb` under `/tmp/pg/data`, port 5433,
databases `frontline` and `frontline_test`.

DEMO mode = **`DEMO_MODE=1` set explicitly** AND Twilio not fully configured (`TWILIO_ACCOUNT_SID` +
`TWILIO_AUTH_TOKEN` + from number or messaging service). In DEMO: login code shown on screen, yellow DEMO banner,
every SMS goes to Admin > Dev outbox (`sms_outbox` table, status `demo`).
**No Twilio and no `DEMO_MODE=1`** ("texting not set up"): the login page answers "Texting not set up yet" for every
number; the only exception is `ADMIN_PHONE`, whose code is printed to the server log (Render > Logs) and never shown
on screen. Texts are skipped (outbox status `skipped`). The Twilio webhook refuses requests (no auth token to verify).
Login codes are never stored in the outbox (redacted to `******`). Demo role shortcuts on the login page appear only in DEMO
mode **and** on a database loaded by `npm run seed:demo` (setting `demo_seeded=true`).

Deploy: Render Blueprint `render.yaml` (web service Node starter, 10 GB disk at `/var/data`, Postgres
`basic-256mb`). Schema is created on boot (`src/schema.sql`, all `IF NOT EXISTS`).

### Environment variables (exact names)

| Name | Secret | Notes |
|---|---|---|
| `DATABASE_URL` | yes | From the Render database (Blueprint wires it). Only required var. |
| `SESSION_SECRET` | yes | Blueprint generates it. If missing, one is generated and stored in the DB. |
| `PUBLIC_URL` | no | e.g. the onrender.com URL. Used in text links and Twilio signature checks. If missing, Render's own `RENDER_EXTERNAL_URL` is used. |
| `MEDIA_DIR` | no | `/var/data/media` on Render (persistent disk). |
| `TZ` | no | `America/Chicago` |
| `TWILIO_ACCOUNT_SID` | yes | Twilio console. |
| `TWILIO_AUTH_TOKEN` | yes | Also turns on inbound webhook signature validation. |
| `TWILIO_FROM_NUMBER` | no | **+18483214675** (confirmed by Steve 2026-12-09; set in render.yaml). |
| `TWILIO_MESSAGING_SERVICE_SID` | yes | Optional; used instead of the from number if set. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | yes (private) | Web Push keys. If missing, keys are generated, stored in the DB and logged at boot. Copy them into env for production. |
| `VAPID_SUBJECT` | no | e.g. `mailto:someone@buddys...` |
| `API_KEY` | yes | Bearer key for `POST /api/drafts` (Claude scheduled task drops personal-note drafts). |
| `EXPORT_KEY` | yes | Key for `GET /api/export/{views,reads,commitments,huddles}.csv?key=` (Domo pulls). |
| `ADMIN_PHONE` | no | Steve's mobile; on boot this phone is made an admin (bootstrap for a real DB). Before Twilio is set, this is the only phone that can sign in (code in the server log). |
| `DEMO_MODE` | no | `1` = DEMO mode (code on screen, texts to Dev outbox). Only for local/demo installs; ignored when Twilio is set. **Do not set on the real service.** |
| `DOMO_CLIENT_ID` / `DOMO_CLIENT_SECRET` | yes | Domo API client credentials (scope `data`). |
| `DOMO_ROSTER_DATASET_ID` | no | Dataset "District to Store Mapping Vs 3". |
| `DOMO_TIER_DATASET_ID` | no | Weekly tier dataset. |

Twilio from number (copy):

```
+18483214675
```

Twilio inbound webhook URL (Messaging > "A message comes in", HTTP POST):

```
https://YOUR-RENDER-URL/api/twilio/inbound
```

## 4. Architecture

- Node 22, no framework. Deps: `pg`, `web-push`. No front-end build step.
- `src/server.js` - HTTP server, security headers (CSP `script-src 'self'`), CSRF same-origin check on every
  non-GET (except Twilio webhook + bearer drafts API), static files, SPA fallback, `/sms-terms`, `/privacy`.
- `src/http.js` tiny router · `src/auth.js` phone + code login, signed session cookie (`pf_sid`, HttpOnly,
  SameSite=Lax, Secure on https), rate limits (3/10 min + 6/hr per phone, 30/hr per IP, 5 attempts per code),
  codes hashed (sha256 with secret), 10-min expiry, max 10 wrong codes per phone per 24 h (admin saving the
  person unlocks) · `src/perm.js` roles + store scope + bottom-10 rule.
- `src/org.js` auto groups (All Company, Store Managers, each region, each store), group chats, audience resolution.
- `src/delivery.js` sends a post: materializes `post_recipients`, Web Push, SMS fallback for anyone without push
  (or SMS to all when "also text"), `{first_name}` merged per recipient.
- `src/automations.js` the 9 plan automations (+ Thursday call list, tier import). `src/scheduler.js` minute tick,
  America/Chicago, idempotent via `job_runs (job_key, period_key)` claimed with `INSERT ... ON CONFLICT DO NOTHING`.
  "No tier data yet" releases the claim so later ticks that day retry.
- `src/media.js` uploads (raw body streamed to disk, type sniffed from magic bytes, 10 MB images / 600 MB video),
  Range streaming. Aborted uploads delete their partial file; partial files older than 1 h are removed at boot.
- `src/reports.js` view rate, huddles, must-read, commitments, SMS opt-in, bottom 10, call list.
- `src/routes/*` API. `src/i18n.js` ALL strings (server + client; browser gets it at `/i18n.js`).
- `public/` SPA: `js/app.js` (router, shell, SSE, badges), `js/core.js` (api, escaping, `dataTable` = desktop
  table + phone cards), `js/views/*`. `sw.js` push + offline shell. Every view renders into a fresh container.
- `scripts/seed-demo.js` fake org (62 stores TX/PA/WA/NM, 6 regions incl. San Antonio, ~5 staff/store, Tom,
  Patrick, Randi, Tommy Jr., Steve). Generates test MP4s with ffmpeg.
- `scripts/screenshots.js` Playwright QA at 390px + 1280px for every role.

### Scheduler (America/Chicago)

| Job | When | Automation key(s) | Default mode |
|---|---|---|---|
| tier_import | Mon 5:30 | tier_import | - (Domo dataset, else saved CSV URL) |
| personal_notes | Mon 6:00 | personal_notes | always approval |
| bottom10_alert | Mon 8:00 | bottom10_alert | auto, private |
| day7_recheck | Mon 8:15 | day7_progress / day7_visit | auto |
| week3_escalation | Mon 8:30 | week3_escalation | auto, to Tom, sets 90-day plan |
| middle_nudge | Wed 12:00 | middle_nudge | auto |
| midweek_pulse | Wed 12:00 | midweek_pulse + call_list | auto |
| view_rate_report | Fri 9:00 | view_rate_report | auto, Tom + RMs |
| friday_wins | Fri 15:00 | friday_wins | approval |
| saturday_rally | Sat 9:30 | saturday_rally | auto |

A job runs if today is its day and the time has passed (catch-up after a restart the same day).
Admin > Automations: on/off, mode, templates, Run now (force re-run asks first), pilot region.
Run now claims the same day key as the scheduler, so a manual run and the scheduled run never both send.
Tier import (Mon 5:30) keeps retrying every 10 min (also on fetch errors) until THIS week's rows are in;
the Monday jobs retry each minute until then. On boot, posts left in `sending` by a crash are re-queued.

### Privacy rules enforced on the server
- Bottom-10 status is visible only to that store's manager, its RM, and exec/admin. Staff never get the
  `bottom10` label, rank or red metric, even for their own store, and middle stores look identical to them
  (no tier, no rank). Public leaderboard = top 10 + most improved.
- Bottom-10 alerts, call lists, escalations, personal notes are `private` posts to named users only.
- Domo `reads` export excludes private posts.
- Admin chat audit is read-only and every audit read is logged.

## 5. Decisions log (date - decision - reason)

From SPEC.md:
- 2026-12-09 - Render web app (installable PWA), not Domo - staff have no Domo seats; push works on installed PWAs; resellable via My Apps.
- 2026-12-09 - No time clock / no scheduling in v1 (Steve).
- 2026-12-09 - v1 scope = only what the communication plan needs.
- 2026-12-09 - Login = phone + text code (Twilio); SMS is also a delivery channel.
- 2026-12-09 - Name: Pentex Frontline.
- 2026-12-09 - Stack: Node, minimal deps, pg, vanilla JS, no build step; videos on Render disk (`MEDIA_DIR`).
- 2026-12-09 - Bottom-10 stores never named publicly; leaderboards show top 10, most improved, viewer's own store.

Added during the build:
- 2026-12-09 - **Twilio number +18483214675 confirmed by Steve** (manager relayed). Put in render.yaml as a plain value (not a secret).
- 2026-12-09 - Public `/sms-terms` and `/privacy` pages (no login), linked from the login and consent screens - required for Twilio A2P campaign review. Contact line is editable in Admin > Settings.
- 2026-12-09 - Login codes are generated and hashed by the app and sent with Twilio Messaging (not Twilio Verify) - one provider, one bill; rate limits + 10-min expiry + 5 attempts in-app.
- 2026-12-09 - SMS only goes to people with text consent (`consent_sms`) and not opted out. Roster CSV column `sms_opt_in=yes` records the RM-collected written opt-in, so people who never opened the app can still get the Monday text. Login codes are transactional and always sent.
- 2026-12-09 - SMS fallback: a push post is texted to anyone with no push subscription. Chat never texts (push only) to avoid noise.
- 2026-12-09 - Staff of a bottom-10 store see their own gap / past due / streak but not the "Bottom 10" label, rank or red metric (manager + RM + execs do). Reason: plan says never name them publicly; the support is private to manager + RM.
- 2026-12-09 - Personal notes are always drafts (forced approval) even if someone switches the mode - plan says nothing sends without Tom.
- 2026-12-09 - Week-3 escalation alerts once and sets `turnaround_since`; no repeat alert while the 90-day plan runs.
- 2026-12-09 - "Moved" for Day-7: tier left bottom 10, or red_value improved (lower is better for past due, charge-offs, idle inventory; higher for new agreements), else rank improved.
- 2026-12-09 - Approver = exec with `is_approver` (Tom). Admin can also approve. Other execs cannot.
- 2026-12-09 - Pilot region setting (Phase 5 of the plan: San Antonio pilot) limits every automation to one region.
- 2026-12-09 - Tier week = the Monday (Chicago) of the week the file is for. Monday alerts need this week's file; Wed/Fri jobs use the latest file.
- 2026-12-09 - Domo roster pull maps stores/districts only (that dataset is a store mapping); people come from the CSV import or manual add.
- 2026-12-09 - Demo login shortcuts require DEMO mode + a demo-seeded DB, so a real deploy that forgot Twilio vars doesn't expose one-click logins. (Codes are still shown on screen in DEMO mode per SPEC - see open item 1.)
- 2026-12-09 - Domo `reads.csv` export excludes private posts (bottom-10 privacy).
- 2026-12-09 - QA screenshots (`screenshots/*.png`, ~36 MB) are regenerated by `scripts/screenshots.js` and not committed (gitignored) to keep the repo small.
- 2026-12-09 - (review) **DEMO mode requires explicit `DEMO_MODE=1`.** Without Twilio and without DEMO_MODE the login refuses to send codes ("Texting not set up yet"); only `ADMIN_PHONE` gets a code, printed to the server log. Reason: the app was going to be deployed before Twilio creds exist, and DEMO showed codes on screen to anyone who typed a roster phone (account takeover). Manager directive.
- 2026-12-09 - (review) Login codes are never stored in `sms_outbox` (redacted). Reason: admin/DB readers could otherwise use a live code.
- 2026-12-09 - (review) Twilio webhook refuses requests when `TWILIO_AUTH_TOKEN` is not set (outside DEMO). Reason: unsigned requests could forge START (consent) or STOP for any employee.
- 2026-12-09 - (review) Viewers without bottom-10 rights (staff) see NO tier label and NO rank for middle stores either. Reason: hiding them only for bottom-10 stores made "no tier, no rank" itself reveal bottom 10. Staff still see gap, past due %, streak; top 10 / most improved labels stay public.
- 2026-12-09 - (review) `stores.manager_user_id` / `regions.rm_user_id` are kept in step with role/store/region/active on every admin edit and roster import (`roster.applyLeadership`), automations only address an active user who still holds the manager/RM role, and a region's RM must be an active RM. Reason: a demoted manager or moved RM kept receiving private bottom-10 alerts.
- 2026-12-09 - (review) Posts/videos may only attach media the author uploaded (leaders excepted). Reason: a manager could attach another person's chat photo id to their own post and then open it.
- 2026-12-09 - (review) Approving a draft without picking a new time keeps the author's scheduled send time (was: sent immediately).
- 2026-12-09 - (review) Run now uses the scheduler's own day key (was `manual:<date>`). Reason: Run now at 7 AM + the 8 AM scheduled run sent every bottom-10 alert twice.
- 2026-12-09 - (review) Tier import retries until this week's file is in. Reason: plan has Domo writing the file Mon 6 AM but the import ran once at 5:30, so every Monday automation would silently wait all day.
- 2026-12-09 - (review) Max 10 wrong login codes per phone per 24 h. Reason: per-code (5) and per-request limits still allowed ~720 guesses/day/phone; the per-IP limit trusts X-Forwarded-For, which a client can forge.
- 2026-12-09 - (review) First-login SMS consent box is NOT pre-checked, unless the roster already has the person's written opt-in (`consent_sms=true`). Reason: carriers/TCPA practice do not accept a pre-checked box as opt-in. Counsel should still confirm wording (open item 2).
- 2026-12-09 - (review) Phone tap targets: small buttons, chips, checkbox rows, dropdown summaries, link rows and toggles are at least 44 px (was 40). Steve's big-tap-target rule.
- 2026-12-09 - (review) Blueprint database is internal-only (`ipAllowList: []`). Reason: employee phone numbers should not be reachable from the internet; the web service uses the internal connection string.
- 2026-12-09 - Video completion = furthest position >= 90% of duration; seconds watched only counts real playback (seeks ignored, max 30 s per beacon). Duration from ffprobe, else learned from the player.
- 2026-12-09 - (manager) Friday Wins is drafted Fri 12:00 with send time 15:00 Chicago; it waits for Tom's approval and approval keeps the 3 PM send time. Reason: the plan says Friday Wins goes out at 3 PM and Tom approves it; drafting at 3 PM meant it could never go out on time (reviewer finding).
- 2026-12-10 - Deployed in its own Render workspace PENTEX (billed to Steve's card ending 8138), not MY APPS. Reason: Steve chose a separate workspace; MY APPS is also at Render's 25-resource limit.
- 2026-12-10 - VAPID push keys generated by the app on first boot were saved into Render env (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT) so subscriptions survive restarts. Do not change them or every phone must re-subscribe.
- 2026-12-10 - Public pages match Twilio A2P checklist: /terms (titled "Terms & Conditions" with an "SMS Terms" section; /sms-terms still works), /privacy (titled "Privacy Policy", carries Twilio's exact do-not-sell sentence), /sms-optin (public sign-up flow: in-app consent screen + paper form) and /sms-optin-form.png (paper form image, source docs/sms-optin-form.html, printable for RMs). Campaign opt-in type chosen by Steve: paper form. Reason: carriers reject campaigns whose sign-up flow and policy pages they can't see.
- 2026-12-10 - App consent wording = the campaign disclosure ("I agree to receive work text messages from Pentex Frontline ..."); the old default with a visible [DRAFT] tag is replaced at boot if unchanged. Counsel should still confirm it (Admin > Settings).
- 2026-12-10 - ADMIN_CODE_IN_LOG=1 (Render env) also writes the ADMIN_PHONE login code to Render > Logs while texts may be dropped during A2P carrier review. Admin phone only (tested). Remove the variable once the campaign is approved.

## 6. Change log

- 2026-12-09 - v1 built: all 15 SPEC features, public SMS terms/privacy pages, demo seed, render.yaml, 63 tests, Playwright QA screenshots (`screenshots/`).
- 2026-12-09 - Review fix: DEMO mode only with `DEMO_MODE=1`; no-Twilio mode refuses codes except ADMIN_PHONE (server log); login codes redacted in outbox; Twilio webhook refuses unsigned requests; admin status shows "Texting not set up yet". Tests: `test/no_sms_mode.test.js`.
- 2026-12-09 - Review fix: media IDOR via post image id; bottom-10 inference by staff (middle tier/rank hidden too); stale manager/RM pointers leaking private alerts; approval kept author's send time; bad `week`/`since`/`before` query values return 400 not 500. Tests: `test/review_security.test.js`.
- 2026-12-09 - Review fix: Run now / scheduled double-send; tier import retry until this week lands; posts stuck in `sending` re-queued on boot; DST tests. Tests: `test/review_scheduler.test.js`.
- 2026-12-09 - Review fix: per-phone daily wrong-code cap; aborted uploads no longer leave partial files (plus boot cleanup); SMS consent box not pre-checked. Tests: `test/review_upload.test.js`, auth test.
- 2026-12-09 - Review fix: junk JSON / non-numeric ids return 400 (Postgres 22xxx mapped centrally) instead of 500; file streams can't crash the process; unhandled rejections are logged not fatal; max 5 SSE streams per person; deactivating a person closes their live streams.
- 2026-12-09 - Review fix (UI/deploy): 44 px tap targets; non-approver exec on Approvals gets the no-access page (was an error page); text links fall back to `RENDER_EXTERNAL_URL` (were `http://localhost:3000` without PUBLIC_URL); DB internal-only. Review screenshots go to `review-screenshots/` (gitignored).
- 2026-12-09 - QA fixes: app shell missing after phone login (login screen reused `#view`); chat composer hidden behind tab bar; `[hidden]` overridden by flex; progress beacon SQL type error; stale async views overwriting newer screens (each route now renders into a fresh container); personal-note texts kept `{first_name}`.
- 2026-12-09 - Manager verified the review branch (92/92 tests rerun independently; reviewer followed protocol: own branch, no master commits, no push) and merged it. Friday Wins now drafts at noon for a 3 PM send (`test/friday_wins.test.js`).
- 2026-12-10 - LIVE: https://pentex-frontline.onrender.com - Render workspace PENTEX (tea-dcdeltc0916s73986an0), Blueprint pentex-frontline-app (exs-dcdemimtlv9c73evj2ag), web service srv-dcden1p42hec73br6ub0, database pentex-frontline-db, 10 GB disk at /var/data. Boots in locked mode (no Twilio): only ADMIN_PHONE gets a code, in Render logs. /sms-terms and /privacy verified public. An unused, never-applied Blueprint named pentex-frontline (exs-dcdemfrncjis73frknb0) exists in PENTEX and can be deleted.
- 2026-12-10 - Added /terms, /sms-optin, paper form image; aligned consent wording; approvals test no longer depends on the time of day (Friday Wins 3 PM send). 93/93 tests.
- 2026-12-10 - Added ADMIN_CODE_IN_LOG switch so Steve can sign in during A2P review. 94/94 tests.

## 7. Open items

1. Set the Twilio vars (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`) so employees can sign in. Until then only `ADMIN_PHONE` can sign in (code in Render > Logs); everyone else sees "Texting not set up yet". Never set `DEMO_MODE` on the real service.
2. Consent wording + SMS terms wording must be confirmed by counsel (Admin > Settings). Add a real contact (email/address) for the public pages (Admin > Settings > Contact).
3. Domo dataset column names are matched loosely (store / store number, district / region, tier, gap to top 10 ...). Confirm against the real datasets on first pull.
4. Twilio A2P 10DLC brand + campaign registration (uses `/sms-terms` and `/privacy`).
5. Tuesday call-summary brief for Tom (plan Phase 4) is a Claude scheduled task, not in SPEC v1. RM notes are in the app and could feed it via a future export.
6. Spanish strings (`es`) - structure is ready in `src/i18n.js`.
7. Videos live on the Render disk (single instance). Moving to S3-compatible storage is an option later (SPEC).
8. Monday 7 AM manager email is Domo's job (plan), not this app.
9. (review, not fixed) Monday jobs need tier rows dated this Monday. Check the first real Domo file's week column; if Domo labels rows with last week's date, map it on import.
10. (review, not fixed) Per-IP rate limit trusts the first X-Forwarded-For value; confirm Render's proxy header format after deploy. Per-phone daily cap covers brute force meanwhile.
11. (review, not fixed) A company-wide post is delivered inside the request, one person at a time; move delivery to a background queue before all 62 stores are live on Twilio.
12. (review, not fixed) A job interrupted by a crash stays marked running for that day (no double send); use Run now to finish it.
14. Remove ADMIN_CODE_IN_LOG from Render env once the A2P campaign is approved.
13. (review, nit) Midweek pulse lacks 'how many 15+ day accounts to work' - needs that count in the tier file.

## 8. Steve's to-do to go live (numbered)

1. Create the services: Render > New > Blueprint > pick this repo (after a GitHub remote exists): https://dashboard.render.com/select-repo?type=blueprint
2. When Render asks for values, enter these exact keys: `PUBLIC_URL`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `API_KEY`, `EXPORT_KEY`, `ADMIN_PHONE`, `VAPID_SUBJECT` (and the Domo keys when ready). Leave `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` blank on first deploy, copy the generated ones from the first boot log into env, redeploy.
3. Twilio console > Phone Numbers > +18483214675 > Messaging > "A message comes in": `https://YOUR-RENDER-URL/api/twilio/inbound` (POST): https://console.twilio.com/us1/develop/phone-numbers/manage/incoming
4. Sign in with your phone (`ADMIN_PHONE`), Admin > Roster import > upload the people CSV.
5. Admin > Tiers: upload this week's tier CSV (or set the Domo/CSV URL).
6. Admin > Automations: set Pilot region = San Antonio for the 2-week pilot.

## 2026-12-11 — Push first, text second
- Decision (Steve, Dec 11 2026, to cut Twilio cost): a post sent by push AND text pushes right away; people whose push got through are texted only if they haven't opened the post (must-read = acknowledged) or started its video after N minutes.
- N = posts.sms_fallback_min (Huddle sends its Settings value, default 60) → else setting `sms_fallback_min` → else 60 for Domo posts, 0 (old push+text together) for everything else.
- Quiet hours: a delayed text never goes 9pm–8am Chicago; it waits for 8am.
- post_recipients: sms_due_at, sms_sent_at (claim = never double-text), sms_tries (Twilio failures retried every 10 min, max 3). sendDueTexts runs every scheduler tick, 500 per tick.
- sendDuePosts: one failing post no longer blocks the rest; tick steps wrapped. sms.sendSms reports 'sent' once Twilio accepts even if logging fails.
- Independent review (2 passes): 8 + 2 findings, all fixed; reviewer made no changes. Tests 115/115 (test/push_first.test.js).
- Demo seed: scripts/demo-video.mp4 (Bella sample) used for demo videos when present.

## 2026-12-11 — Frontline moved into Domo; this server shrinks to watch links
- Decision (Steve, Dec 11 2026): "build Frontline in Domo; a much smaller app can launch the notifications". Staff mostly have no email, so: managers/RMs on Domo, staff get texts with a personal link. **Pentex Huddle (Domo) does roster, opt-ins, writing, approving, sending and tracking.** Texts go out from Domo: Code Engine package 956019d4… v1.0.3 `sendTexts` (Twilio REST, Domo account alias `twilio`) — this server no longer texts in Domo mode.
- This server's job now: `/w/<code>` watch page (video or message, progress, must-read ack; no login — the link is the pass) + APIs for Huddle: `POST /api/domo/items` (what a link shows, idempotent on ref), `POST /api/domo/claim` (claims each person once per item → short 10-char code; failed sends re-claimable up to 3 tries), `POST /api/domo/sent` (Twilio result per person), `GET /api/domo/item-status`, `GET /api/domo/watch-events` (newest first; no phone numbers). Opens are reported by public/w.js (`POST /api/w/<code>/open`) so link previews don't count.
- Signed long tokens (`watch.sign`, key = HMAC(DOMO_LINK_KEY,'watch-link-v1')) still verify; Code Engine `watchLinks` can mint them, but Huddle uses short codes.
- Independent review: 8 important + 4 minor; fixed: private notes only to the named manager, server-side per-person claim (no double texts on retry/race), no shifted links, no silent skips, short plain-text SMS (~95 chars), opt-in date required, START clear button, newest-first events, preview opens not counted, malformed link = 404. Known limit: scheduled sends go out when an Admin/Exec/RM opens Huddle (Domo Workflow schedule is the next step).
- The old feed/login/push PWA still runs but isn't used in Domo mode (Huddle Settings → "How texts go out" can switch back).

## 2026-12-17 — Text-alert sign-up link (/join) + /api/domo/optins
- DECISION (Steve, Dec 17): add an opt-in link that collects name + phone; when someone signs up, their phone and opt-in update in Pentex Huddle's Team tab in Domo.
- `src/join.js` is the public `/join` page (no login), routed in server.js. Fields: name, mobile, store (from `stores`), role, and the consent checkbox (wording in `i18n.en.join.consent`, saved with each sign-up).
- Flow: a 4-digit code is texted (transactional; the code is never stored, only sha256(id:code), and the outbox gets `****`), the person enters it, then status='confirmed'. On confirm, an existing Frontline user with that phone gets consent_sms=true. A STOP is never cleared. A welcome text is sent.
- Limits: 8 sign-ups per IP per hour, 3 per phone per hour, 15-minute code, 5 attempts. A cross-origin POST is refused.
- `?s=<store #>` pre-picks the store. `?r=<ref>` is saved (who sent the link).
- Table `sms_signups` (schema.sql). `GET /api/domo/optins?since=ISO` (Domo bearer token) returns confirmed sign-ups with the consent text.
- Tests: test/join.test.js. Full suite 125/125.

## 2026-12-17 — Huddle videos stored on Frontline (Domo upload dropped: "lost connection to Domo")
- Tom's 3–4 minute take (~60–80 MB) could not upload through Domo's app proxy ("lost connection to Domo"). Huddle now uploads videos to Frontline's existing POST /api/domo/upload (streams to the 10 GB disk) and saves fileId 'fl:<media id>' in Domo.
- POST /api/domo/media-urls {ids} (Domo token) returns 7-day signed playback links: /m/<id>?e=<exp>&k=<hmac(DOMO_LINK_KEY, m:id:exp)>.
- server.js serves /m/<id> publicly when the signature is valid, with Range support for video seeking. A bad or expired link gets a 404.
- Test added in domolink.test.js. 126/126.
- 2026-12-17: /m/<id> also sends Access-Control-Allow-Origin: * (the signed link is the permission) so Huddle's in-app editor can draw Library videos into a combined video.

## 2026-12-18 — Thursday tip videos filmed from the text link
- Steve: "requests for stores to film a short Thursday tip video. can you add a link on the text to film the vid and run through the videographer and send to Tom for approval?"
- watch_items.tip_request (Huddle sets it on POST /api/domo/items). The /w/<code> page then shows "🎬 Film your Thursday tip" → /t/<code> (src/tips.js + public/t.js): phone videographer — front camera + mic (own Permissions-Policy), teleprompter for the 3 parts (problem / what we do / result), 60–90 s timer (auto-stop 2:00), review/retake, or the phone's camera app; title + note; XHR upload with progress to POST /api/w/:token/tip (raw body, media.saveUpload 'video', max 5 per person per request).
- tip_submissions table; GET /api/domo/tips?since=<id> (Domo token) → Huddle pulls them into Tom's approval queue with 7-day /m playback links.
- Tests: test/tips.test.js (4) — 130/130 pass.

## 2026-12-18 — Videos play at once (faststart)
- Tom's Mac (Safari) records fragmented MP4 (ftyp/moov/moof…): browsers must read the whole file before they know its length, so an 86 MB video "would not load" in Domo.
- media.saveUpload now rewrites every uploaded MP4/MOV with its index first (`ffmpeg -c copy -movflags +faststart`, streams copied, no quality loss); WebM is left alone; any ffmpeg failure keeps the original. ffmpeg comes from the ffmpeg-static npm package (system ffmpeg as fallback).
- POST /api/domo/media/:id/faststart (Domo link key) re-saves an existing upload; used for media 6 (Tom's "Monday Video — week of Dec 21").
- test/faststart.test.js. 133/133 tests pass.

## 2026-12-18 — /join requires a store for store people
- 22 of 54 sign-ups came in with no store and weren't matched to the Huddle roster. Store managers / staff must now pick a store (err_store); Regional Managers and Executives may leave it blank. test/join.test.js covers it. 134/134 tests pass.

## 2026-12-20 — Hold / re-target a scheduled Domo post
- POST /api/domo/posts/:id/target (Domo link key): {hold:true} → draft (nothing sends), {audience:{ext_ids|stores|regions|roles|all}} → new recipients (resolved at send time), {release:true} → scheduled again. Only source='domo' posts in scheduled/draft. Used to hold post 5 (Tom's Monday Dec 21 video) until Steve's test group is set.
- 2026-12-20: POST /api/domo/stores — Huddle pushes every active store so the /join store picker lists stores with no sign-ups yet (#87 was missing).

## Dec 21 2026 — Tuesday calls by desktop link (src/calls.js, public/c.js)
Steve: store managers don't need Huddle/Domo; "i would not want this to work on their cell phones. they would get the text alert,
passcode. telling them to go to their desktop and click the link in their email to join the call."
- Huddle (DM side) POSTs /api/domo/calls {store, store_name, to_name, code, video, offer, ice} → {id, path:/c/<id>}; polls
  GET /api/domo/calls/:id {status, answer, answered_by, lines}; POST /api/domo/calls/:id/end. Signed Domo token on each.
- /c/<id>: desktop-only page (phones/tablets by user agent on the server; iPads posing as Macs in c.js). Name + 4-digit passcode
  → POST /api/call/:id/join → offer + per-room token; answer, lines (Chrome speech-to-text), state, end with that token.
  5 wrong passcodes lock the room; one computer only; rooms in memory, 30 min to join, 3 h max. A deploy drops open rooms.
- Nothing is recorded here; the DM's Huddle records and files the call. Email (link) + text (passcode) go from Domo Code Engine.
- Tests: test/calls.test.js. 140/140.

## Dec 21 2026 — Weekly goals after the Monday huddle (store_goals)
Steve: "add post-huddle goals for the week where stores can type in their goals, alert RM, Me and Tom if a store has not completed
their goals by 3pm on mondays". Any watch item whose ref is huddle:monday[-text|-test]:<YYYY-MM-DD> shows "🎯 This week's goals"
(3 lines, up to 5 saved) under the video/message. POST /api/w/:token/goals → store_goals(week, person) upsert. Domo reads
GET /api/domo/goals?week=<Monday>. Huddle rolls people up to stores; Code Engine sendGoalAlerts alerts at 3 PM store time.
- Dec 21 2026 ("Keep results to plan weekly. add to monday huddle"): the Monday form first shows the person's goals from the previous Monday with Hit / Partly / Missed; saved into that row's results (store_goals.results, results_at). /api/domo/goals returns results.

## 2026-12-27 — Videographer cleanup (dead air, um/uh, bleep)
- Steve: "Run video through the videographer to ensure the spaces the uhs, and profanity bleeped. We built this." It had NOT been built (Dec 17 checklist: "bleep not in app"); built now.
- src/clean.js + src/asr-worker.mjs: Whisper base.en (onnx-community/whisper-base.en_timestamped, q8, @huggingface/transformers, CPU) in a forked process for word timestamps; ffmpeg silencedetect (-34 dB, 0.4 s). Keep = words ± pad, edges snapped to real quiet points (Whisper ends run early), long pauses taken out (keeps ~0.18 s), untranscribed voice > 1.0 s kept (missed words, not fillers). Swear list → 1 kHz bleep. Plan cutting > 60% → left as filmed. Audio transcribed in ≤25 s pieces split at pauses (Whisper's own 30 s chunking lost ~60% of words on a 4-min test).
- Model downloads once to /var/data/models (MODELS_DIR) on first job; ASR_MODEL_DIR = offline model folder for tests.
- API: POST /api/domo/media/:id/clean {silence,fillers,bleep} → {job}; GET /api/domo/clean/:job → status/result {before, after, cut, cuts, bleeped[], skipped, transcript}, out_media_id. Original media untouched. Jobs run one at a time; restart re-queues.
- When a job finishes with a cleaned file, Frontline `videos` rows using the original media switch to the cleaned one; POST /api/domo/clean/:job/use {version:"original"|"cleaned"} switches back and forth.
- Timing: 4-min 1080p clip = 150 s on one full core → expect ~5 min on Render starter (0.5 CPU).
- Phone tip videos (/t/): cleanup queued on upload; when done, tip_submissions.media_id switches to the cleaned file.
- Teleprompter on /t/ moved to the TOP of the camera (Steve Dec 27: "Move the prompts for the video to the top"); timer moved to the bottom.
- **Memory (Dec 27 2026):** first live run crashed the 512 MB starter server in a loop (job re-queued at each boot). Measured on a 4-min 1080p clip: Whisper base.en default ~1,030 MB peak; lean ONNX options (no mem arena, 1 thread, sequential) ~590 MB; tiny.en lean ~480 MB; ffmpeg x264 re-encode 250–330 MB; web app ~120 MB. Fixes: a job cut off by a restart is marked failed (never retried); cleanup refuses to run unless the container has ≥ CLEAN_MIN_MEMORY_MB (default 1500) → 503 clean_needs_memory. Needs Render **Standard** (2 GB, 1 CPU) for pentex-frontline — Steve's call (cost).
- 2026-12-29 — Gabe: "camera is not connected to domo" on his laptop. Domo's app iframe allows camera+mic, so it's the laptop. /c/ desktop join page: no camera / camera busy → joins voice-only; clear fix text per error.
