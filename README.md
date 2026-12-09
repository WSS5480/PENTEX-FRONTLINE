# Pentex Frontline

Phone app (installable PWA) that delivers the 2027 Weekly Store Communication Plan to every employee of
Buddy's Home Furnishings: Tom's Monday video, texts and push, chat, story bank, tiers, automations, approval queue.

- Spec: [SPEC.md](SPEC.md) · Business plan: [docs/communication-plan.md](docs/communication-plan.md)
- **Next AI session / developer: start with [HANDOFF.md](HANDOFF.md).**

## Run locally

```bash
npm install
export DATABASE_URL=postgres://postgres@localhost:5432/frontline   # only required variable
export DEMO_MODE=1      # DEMO mode must be explicit (never set it on the real Render service)
npm run seed:demo      # wipes the DB and loads a fake 62-store org (refuses unless DEMO mode)
npm start              # http://localhost:3000  (DEMO mode: code shown on screen, texts go to Admin > Dev outbox)
```

Tests (needs a Postgres database for tests; it is wiped on every run):

```bash
TEST_DATABASE_URL=postgres://postgres@localhost:5432/frontline_test npm test
```

Visual QA (Playwright + Chrome; signs in as every role at 390px and 1280px, fails on sideways scroll or console errors):

```bash
BASE=http://localhost:3000 node scripts/screenshots.js   # writes screenshots/*.png
```

## Deploy

Render Blueprint in [render.yaml](render.yaml): web service (Node, starter) + 10 GB disk at `/var/data` + Postgres.
Environment variable names are listed in SPEC.md and HANDOFF.md.

Public pages for Twilio A2P review (no login): `/sms-terms`, `/privacy`.
