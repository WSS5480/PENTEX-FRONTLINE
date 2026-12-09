# Pentex Frontline — v1 spec

Owner: Steve Smith (Pentex, LLC dba Buddy's Home Furnishings). Decided Dec 9 2026.

## What it is
The phone app that delivers the **2027 Weekly Store Communication Plan** (docs/communication-plan.md) to every employee in 62 stores across 4 states. It replaces buying Connecteam/Blink/Beekeeper. Hourly store staff do NOT have Domo seats — this app is how they get Tom's video, texts and pushes. Pentex Huddle (Domo pro-code app) stays the Domo side: scorecard, tiers, Tom's results stats. Frontline is the delivery + tracking side.

Read the plan before building. Every feature below traces to it.

## Decisions (date, reason)
- 2026-12-09 — Render web app (installable PWA), not Domo: staff have no Domo seats; push works on installed PWAs; resellable later via My Apps.
- 2026-12-09 — **No time clock / no scheduling in v1** (Steve). Do not build clock-in, GPS, timesheets, shift schedules.
- 2026-12-09 — v1 scope = "for this program": only what the communication plan needs.
- 2026-12-09 — Login = phone number + text code (Twilio). Employees must be able to receive texts; SMS is also a delivery channel.
- 2026-12-09 — Name: **Pentex Frontline**.
- 2026-12-09 — Stack matches Steve's other apps: Node 20+, plain `http`/Express-free or minimal deps, `pg` on Render Postgres, server-rendered or vanilla JS front end (no build step). Videos on a Render persistent disk (`MEDIA_DIR`, default `/var/data/media`), with optional S3-compatible storage later.
- 2026-12-09 — Bottom-10 stores are NEVER named publicly anywhere in the app (plan rule). Leaderboards show top 10, most improved, and the viewer's own store.

## Roles
- `staff` — store employee. Feed, videos, chat, their store.
- `manager` — store manager. + huddle "played" check-off, weekly commitment reply, story submission, sees store view rate, private bottom-10 alerts for own store.
- `rm` — regional manager (6). + region view rates, region stores, bottom-10 alerts for region, RM notes, booking link on profile.
- `exec` — Tom, Patrick, Randi, Tommy Jr. + approval queue (Tom), all reports.
- `admin` — Steve. Everything + roster import, settings, automations, templates.
Org: store (number, name, state, region, manager), region (name, RM). 4 states incl. TX, PA, WA.

## Features (v1)
1. **Login & consent.** Phone + 6-digit code by SMS (Twilio Verify or Messaging). First login shows SMS/push opt-in consent with stored wording, timestamp, IP. Handle STOP/START/HELP via Twilio inbound webhook (sets sms_opt_out). Consent wording is editable by admin (counsel must confirm). If Twilio env vars are missing, DEMO mode: code is shown on screen and a banner says DEMO.
2. **Roster.** Admin imports CSV (name, phone, store, role, region) and/or pulls from Domo dataset "District to Store Mapping Vs 3" via Domo API (DOMO_CLIENT_ID / DOMO_CLIENT_SECRET / DOMO_ROSTER_DATASET_ID). Manual add/edit/deactivate. Groups auto-built: All Company, Store Managers, each region, each store.
3. **Feed.** Posts with text, photo, video, link; audience = any mix of groups/roles/stores; optional **must-read** with read receipts (who hasn't read, by store, drill down); scheduled send time; delivery by push and/or SMS (SMS = short text + link). Post types: Monday Video, Thursday Tip, Wednesday Pulse, Friday Wins, Saturday Rally, Announcement, Note to Manager.
4. **Video.** Upload from phone or desktop (input capture allowed), stream with range requests, archive by week. Track per-user: opened, seconds watched, % watched, completed (≥90%). Manager **"Played in huddle"** check-off for Monday video (store-level, timestamp). **View-rate report** by store/region (drill down to people), auto-sent Fri 9 AM CT to Tom + RMs.
5. **Approval queue (Tom).** Drafts (from templates, automations, or the API) land here; Tom approves / edits / rejects on his phone. Nothing marked `needs_approval` sends without approval. API endpoint (`POST /api/drafts`, bearer API_KEY) so a Claude scheduled task can drop personal-note drafts in.
6. **Chat.** 1:1 and group chats (store, region, managers). Live via Server-Sent Events, unread badges, push on new message (muted per chat option). Photos allowed. Admin can read-only audit.
7. **Story bank.** Managers/RMs submit stories (text + optional photo, category: customer / team / own / quote). Tom's list: mark "used on camera" → submitter gets a credit notification.
8. **Tiers & scorecard data.** Weekly tier file per store: store, week, tier (top10 / most_improved / middle / bottom10), focus metric, red metric, gap to top 10 (agreements), 15+ day past-due %, weeks-at-target streak, rank. Sources: (a) Domo dataset via API (DOMO_TIER_DATASET_ID), (b) CSV upload, (c) Google/SharePoint CSV URL. Stored per week. Shown privately: a store sees its own tier/gap; public leaderboard = top 10 + most improved only.
9. **Automations** (each toggle on/off, auto-send or needs-approval, template editable with merge fields {first_name} {store} {red_metric} {gap} {pastdue_pct} {streak} {playbook_link} {clip_link} {booking_link}). All times America/Chicago:
   - Mon 8:00 bottom-10 alert → store manager + RM (red metric, playbook, clip, RM booking link). Private.
   - Next Mon Day-7 recheck → "Nice progress" from Tom if metric moved, else RM alert to visit.
   - Week-3 escalation → alert Tom to call the manager, flag 90-day plan.
   - Wed 12:00 middle-store nudge ("You're X agreements from the top 10").
   - Wed 12:00 midweek pulse to all stores incl. own 15+ day past-due % vs 6% target, streak, leaderboard; store over 6% two weeks running → RM Thursday call list.
   - Fri 15:00 Friday Wins (needs approval).
   - Sat 9:30 rally one-liner to all store staff.
   - Mon 6:00 personal-note drafts for top 10 + most improved managers → approval queue.
   - Fri 9:00 view-rate report.
   Scheduler runs in-process (minute tick, idempotent per job+week in a `job_runs` table) — safe across restarts.
10. **Manager weekly commitment.** Monday: manager replies with one commitment for the week (in app). Report for Tom/RMs: who replied.
11. **Playbooks.** Library of one-page playbooks + 90-sec clips keyed to red metrics (past due, charge-offs, new agreements, idle inventory).
12. **RM tools.** RM notes per store per week (2–3 lines); Thursday call list (stores >6% two weeks); booking link field.
13. **Dashboards** (exec/admin/rm): tiles = view rate this week, huddle played %, must-read completion, commitments in, bottom-10 count (private), SMS opt-in %. **Every tile drills down to the detail behind it with a Back button** (Steve's standing rule).
14. **Data out to Domo.** `GET /api/export/{views|reads|commitments|huddles}.csv?key=EXPORT_KEY` so Domo can pull view/read data back in.
15. **Push.** Web Push (VAPID keys env: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT). Install-to-home-screen prompt with iPhone instructions (push on iPhone requires home-screen install). SMS fallback for anyone without push.

## UI rules (Steve's standing rules — mandatory)
- Phone-first. **No sideways-scrolling tables.** Wrap info in cards / dropdown pickers.
- Where a table is used on desktop, **headers align with their column data** (numbers right, text left).
- Summary numbers/tiles drill down, with a Back button.
- Bilingual-ready: keep user-facing strings in one object (English now; Spanish later).
- Buddy's look: clean, high contrast, big tap targets.

## Env vars (exact names)
DATABASE_URL, SESSION_SECRET, PUBLIC_URL, MEDIA_DIR, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER (or TWILIO_MESSAGING_SERVICE_SID), VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, API_KEY, EXPORT_KEY, ADMIN_PHONE, DOMO_CLIENT_ID, DOMO_CLIENT_SECRET, DOMO_ROSTER_DATASET_ID, DOMO_TIER_DATASET_ID, TZ=America/Chicago.
App must boot and be usable (DEMO mode) with only DATABASE_URL set. `npm run seed:demo` loads a fake org (62 stores, 4 states, 6 RMs) for testing.

## Not in v1
Time clock, GPS, scheduling, shift swaps, generic forms builder, AI note-taker (RMs use Teams/Zoom), Power Automate/Zapier (automations live in this app instead).
