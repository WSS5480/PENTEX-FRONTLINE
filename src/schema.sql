-- Pentex Frontline schema. Runs on every boot; every statement is idempotent.

CREATE TABLE IF NOT EXISTS settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS regions (
  id serial PRIMARY KEY,
  name text NOT NULL UNIQUE,
  rm_user_id int,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stores (
  id serial PRIMARY KEY,
  number int NOT NULL UNIQUE,
  name text NOT NULL,
  state text NOT NULL DEFAULT '',
  region_id int REFERENCES regions(id) ON DELETE SET NULL,
  manager_user_id int,
  turnaround_since date,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY,
  name text NOT NULL,
  phone text NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('staff','manager','rm','exec','admin')),
  store_id int REFERENCES stores(id) ON DELETE SET NULL,
  region_id int REFERENCES regions(id) ON DELETE SET NULL,
  is_approver boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  sms_opt_out boolean NOT NULL DEFAULT false,
  consent_at timestamptz,
  consent_ip text,
  consent_text text,
  consent_sms boolean,
  consent_push boolean,
  booking_link text,
  lang text NOT NULL DEFAULT 'en',
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS users_store_idx ON users(store_id);
CREATE INDEX IF NOT EXISTS users_region_idx ON users(region_id);

CREATE TABLE IF NOT EXISTS groups (
  id serial PRIMARY KEY,
  key text NOT NULL UNIQUE,         -- all | managers | region:<id> | store:<id>
  name text NOT NULL,
  kind text NOT NULL,
  region_id int REFERENCES regions(id) ON DELETE CASCADE,
  store_id int REFERENCES stores(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS login_codes (
  id serial PRIMARY KEY,
  phone text NOT NULL,
  code_hash text NOT NULL,
  ip text,
  attempts int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_codes_phone_idx ON login_codes(phone, created_at);
CREATE INDEX IF NOT EXISTS login_codes_ip_idx ON login_codes(ip, created_at);

CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  user_agent text
);

CREATE TABLE IF NOT EXISTS media (
  id serial PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('image','video')),
  filename text NOT NULL,
  mime text NOT NULL,
  size bigint NOT NULL,
  path text NOT NULL,
  uploaded_by int REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS videos (
  id serial PRIMARY KEY,
  title text NOT NULL,
  kind text NOT NULL DEFAULT 'monday' CHECK (kind IN ('monday','thursday','clip','other')),
  week date NOT NULL,
  media_id int NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  duration_sec numeric,
  created_by int REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS videos_week_idx ON videos(week);

CREATE TABLE IF NOT EXISTS video_views (
  video_id int NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  opened_at timestamptz NOT NULL DEFAULT now(),
  seconds_watched numeric NOT NULL DEFAULT 0,
  max_position numeric NOT NULL DEFAULT 0,
  pct numeric NOT NULL DEFAULT 0,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (video_id, user_id)
);

CREATE TABLE IF NOT EXISTS huddle_plays (
  video_id int NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  store_id int NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  played_at timestamptz NOT NULL DEFAULT now(),
  marked_by int REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (video_id, store_id)
);

CREATE TABLE IF NOT EXISTS posts (
  id serial PRIMARY KEY,
  type text NOT NULL,
  title text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  link_url text,
  image_media_id int REFERENCES media(id) ON DELETE SET NULL,
  video_id int REFERENCES videos(id) ON DELETE SET NULL,
  author_id int REFERENCES users(id) ON DELETE SET NULL,
  audience jsonb NOT NULL DEFAULT '{}'::jsonb,
  must_read boolean NOT NULL DEFAULT false,
  private boolean NOT NULL DEFAULT false,
  deliver_push boolean NOT NULL DEFAULT true,
  deliver_sms boolean NOT NULL DEFAULT false,
  sms_text text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','scheduled','sending','sent','rejected')),
  send_at timestamptz,
  sent_at timestamptz,
  source text NOT NULL DEFAULT 'manual',
  automation_key text,
  approved_by int REFERENCES users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  rejected_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS posts_status_idx ON posts(status, send_at);

CREATE TABLE IF NOT EXISTS post_recipients (
  post_id int NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delivered_at timestamptz NOT NULL DEFAULT now(),
  via text NOT NULL DEFAULT 'app',
  read_at timestamptz,
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS post_recipients_user_idx ON post_recipients(user_id, post_id);

CREATE TABLE IF NOT EXISTS chats (
  id serial PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('direct','group')),
  name text NOT NULL DEFAULT '',
  group_key text UNIQUE,
  direct_key text UNIQUE,
  created_by int REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chat_members (
  chat_id int NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_id int NOT NULL DEFAULT 0,
  muted boolean NOT NULL DEFAULT false,
  PRIMARY KEY (chat_id, user_id)
);
CREATE INDEX IF NOT EXISTS chat_members_user_idx ON chat_members(user_id);

CREATE TABLE IF NOT EXISTS messages (
  id serial PRIMARY KEY,
  chat_id int NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id int REFERENCES users(id) ON DELETE SET NULL,
  body text NOT NULL DEFAULT '',
  image_media_id int REFERENCES media(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_chat_idx ON messages(chat_id, id);

CREATE TABLE IF NOT EXISTS stories (
  id serial PRIMARY KEY,
  submitted_by int REFERENCES users(id) ON DELETE SET NULL,
  store_id int REFERENCES stores(id) ON DELETE SET NULL,
  category text NOT NULL CHECK (category IN ('customer','team','own','quote')),
  body text NOT NULL,
  image_media_id int REFERENCES media(id) ON DELETE SET NULL,
  used_at timestamptz,
  used_by int REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id serial PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  url text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications(user_id, id);

CREATE TABLE IF NOT EXISTS tiers (
  week date NOT NULL,
  store_id int NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  tier text NOT NULL CHECK (tier IN ('top10','most_improved','middle','bottom10')),
  focus_metric text,
  red_metric text,
  red_value numeric,
  gap int,
  pastdue_pct numeric,
  streak int,
  rank int,
  source text NOT NULL DEFAULT 'csv',
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (week, store_id)
);

CREATE TABLE IF NOT EXISTS automations (
  key text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT true,
  mode text NOT NULL DEFAULT 'auto' CHECK (mode IN ('auto','approval')),
  title_template text NOT NULL DEFAULT '',
  template text NOT NULL DEFAULT '',
  sms_template text NOT NULL DEFAULT '',
  deliver_sms boolean NOT NULL DEFAULT true,
  updated_by int REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS job_runs (
  job_key text NOT NULL,
  period_key text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL DEFAULT 'running',
  detail text,
  PRIMARY KEY (job_key, period_key)
);

CREATE TABLE IF NOT EXISTS commitments (
  id serial PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  store_id int REFERENCES stores(id) ON DELETE SET NULL,
  week date NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, week)
);

CREATE TABLE IF NOT EXISTS playbooks (
  id serial PRIMARY KEY,
  metric text NOT NULL UNIQUE,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  clip_video_id int REFERENCES videos(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rm_notes (
  id serial PRIMARY KEY,
  store_id int NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  week date NOT NULL,
  author_id int REFERENCES users(id) ON DELETE SET NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, week, author_id)
);

CREATE TABLE IF NOT EXISTS push_subs (
  id serial PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sms_outbox (
  id serial PRIMARY KEY,
  user_id int REFERENCES users(id) ON DELETE SET NULL,
  to_phone text NOT NULL,
  body text NOT NULL,
  status text NOT NULL,          -- demo | sent | failed | skipped
  provider_id text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (
  id serial PRIMARY KEY,
  user_id int REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- Domo link (Pentex Huddle creates and sends; Frontline delivers) ----------
ALTER TABLE users  ADD COLUMN IF NOT EXISTS ext_id text;
ALTER TABLE users  ADD COLUMN IF NOT EXISTS title text;
CREATE UNIQUE INDEX IF NOT EXISTS users_ext_id_uq ON users(ext_id) WHERE ext_id IS NOT NULL;
ALTER TABLE posts  ADD COLUMN IF NOT EXISTS ext_ref text;
CREATE UNIQUE INDEX IF NOT EXISTS posts_ext_ref_uq ON posts(ext_ref) WHERE ext_ref IS NOT NULL;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS ext_ref text;
CREATE UNIQUE INDEX IF NOT EXISTS videos_ext_ref_uq ON videos(ext_ref) WHERE ext_ref IS NOT NULL;

-- Push first, text second (Dec 11 2026): a push that got through schedules the text for later; it is sent only if the person hasn't opened the post/video.
ALTER TABLE post_recipients ADD COLUMN IF NOT EXISTS sms_due_at timestamptz;
ALTER TABLE post_recipients ADD COLUMN IF NOT EXISTS sms_sent_at timestamptz;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS sms_fallback_min int;
ALTER TABLE post_recipients ADD COLUMN IF NOT EXISTS sms_tries int NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS post_recipients_sms_due_idx ON post_recipients(sms_due_at) WHERE sms_due_at IS NOT NULL AND sms_sent_at IS NULL;

-- Watch links (Dec 11 2026): Domo (Huddle) does the sending; each text carries a signed personal link to /w/<token>.
CREATE TABLE IF NOT EXISTS watch_items (
  id serial PRIMARY KEY,
  ref text NOT NULL UNIQUE,                 -- Huddle's id, e.g. huddle:video:<id> / huddle:msg:<id>
  kind text NOT NULL CHECK (kind IN ('video','message')),
  title text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  media_id int REFERENCES media(id) ON DELETE SET NULL,
  must_read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS watch_events (
  item_id int NOT NULL REFERENCES watch_items(id) ON DELETE CASCADE,
  person text NOT NULL,                     -- Huddle person id (token sub)
  opened_at timestamptz NOT NULL DEFAULT now(),
  seconds int NOT NULL DEFAULT 0,
  duration int NOT NULL DEFAULT 0,
  completed boolean NOT NULL DEFAULT false,
  acked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, person)
);
CREATE INDEX IF NOT EXISTS watch_events_updated_idx ON watch_events(updated_at);
-- Per-person send log + short link codes (review fixes, Dec 11 2026): a person is claimed once per item, so a retry
-- or two admins sending at once can never text anyone twice; links are /w/<10-char code> instead of a long token.
CREATE TABLE IF NOT EXISTS watch_links (
  code text PRIMARY KEY,
  item_id int NOT NULL REFERENCES watch_items(id) ON DELETE CASCADE,
  person text NOT NULL,
  name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed','sent','stopped','failed','bad_number')),
  tries int NOT NULL DEFAULT 1,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, person)
);
-- Text-alert sign-ups from the public /join page (Dec 17 2026). Pentex Huddle (Domo) reads confirmed ones from
-- /api/domo/optins and saves the name, mobile, store and opt-in date on the person in its Team tab.
-- The phone is proven by a 4-digit code texted to it; the exact consent wording shown is stored with each sign-up.
CREATE TABLE IF NOT EXISTS sms_signups (
  id serial PRIMARY KEY,
  name text NOT NULL,
  phone text NOT NULL,
  store int,
  role text NOT NULL DEFAULT 'Store staff',
  ref text NOT NULL DEFAULT '',
  consent_text text NOT NULL,
  ip text NOT NULL DEFAULT '',
  user_agent text NOT NULL DEFAULT '',
  token text NOT NULL,
  code_hash text NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','expired')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz
);
CREATE INDEX IF NOT EXISTS sms_signups_confirmed_idx ON sms_signups(confirmed_at);

-- Thursday tip videos filmed from a text link (Dec 18 2026): the request item carries tip_request; each upload is a submission Huddle pulls for Tom's approval.
ALTER TABLE watch_items ADD COLUMN IF NOT EXISTS tip_request boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS tip_submissions (
  id serial PRIMARY KEY,
  item_id int NOT NULL REFERENCES watch_items(id) ON DELETE CASCADE,
  person text NOT NULL,
  name text NOT NULL DEFAULT '',
  media_id int NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tip_submissions_item ON tip_submissions(item_id, person);

-- Weekly goals after the Monday huddle (Dec 21 2026, Steve: "add post-huddle goals for the week where stores can type in their goals").
-- Entered on the Monday huddle watch link (/w/<code>); keyed by the Monday date + Huddle person id. Huddle rolls people up to stores.
CREATE TABLE IF NOT EXISTS store_goals (
  week date NOT NULL,
  person text NOT NULL,
  name text NOT NULL DEFAULT '',
  goals jsonb NOT NULL DEFAULT '[]',
  item_id int REFERENCES watch_items(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (week, person)
);
CREATE INDEX IF NOT EXISTS store_goals_updated_idx ON store_goals(updated_at);

-- Last week's goals vs results (Dec 21 2026, Steve: "Keep results to plan weekly. add to monday huddle"): [{status:'hit'|'partial'|'missed'}]
ALTER TABLE store_goals ADD COLUMN IF NOT EXISTS results jsonb;
ALTER TABLE store_goals ADD COLUMN IF NOT EXISTS results_at timestamptz;

-- Video cleanup jobs ("videographer": cut dead air and um/uh, bleep swearing) — Dec 27 2026
CREATE TABLE IF NOT EXISTS clean_jobs (
  id serial PRIMARY KEY,
  media_id int NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  opts jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','working','done','failed')),
  out_media_id int REFERENCES media(id) ON DELETE SET NULL,
  result jsonb,
  error text,
  requested_by text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
