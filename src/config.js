'use strict';
// All configuration comes from environment variables (exact names in SPEC.md).
const path = require('path');

const env = process.env;
if (!env.TZ) process.env.TZ = 'America/Chicago';

const config = {
  port: Number(env.PORT || 3000),
  databaseUrl: env.DATABASE_URL || '',
  sessionSecret: env.SESSION_SECRET || '', // generated + stored in settings if missing (demo)
  // Links in texts/pushes. Render sets RENDER_EXTERNAL_URL itself, so links still work if PUBLIC_URL was missed.
  publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, ''),
  mediaDir: env.MEDIA_DIR || (env.RENDER ? '/var/data/media' : path.join(__dirname, '..', 'media')),
  twilio: {
    accountSid: env.TWILIO_ACCOUNT_SID || '',
    authToken: env.TWILIO_AUTH_TOKEN || '',
    from: env.TWILIO_FROM_NUMBER || '',
    messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID || '',
  },
  vapid: {
    publicKey: env.VAPID_PUBLIC_KEY || '',
    privateKey: env.VAPID_PRIVATE_KEY || '',
    subject: env.VAPID_SUBJECT || 'mailto:admin@example.com',
  },
  apiKey: env.API_KEY || '',
  // Shared secret with the Domo Code Engine package "Pentex Frontline Link" (signs short-lived tokens for Pentex Huddle).
  domoLinkKey: env.DOMO_LINK_KEY || '',
  exportKey: env.EXPORT_KEY || '',
  adminPhone: env.ADMIN_PHONE || '',
  domo: {
    clientId: env.DOMO_CLIENT_ID || '',
    clientSecret: env.DOMO_CLIENT_SECRET || '',
    rosterDatasetId: env.DOMO_ROSTER_DATASET_ID || '',
    tierDatasetId: env.DOMO_TIER_DATASET_ID || '',
  },
  tz: 'America/Chicago',
  // Upload limits
  maxImageBytes: 10 * 1024 * 1024,
  maxVideoBytes: 600 * 1024 * 1024,
  codeTtlMs: 10 * 60 * 1000,
  sessionDays: 60,
  pastDueTarget: 6, // percent, from the communication plan
};

// Texting is set up when Twilio is fully configured.
config.twilioConfigured = !!(config.twilio.accountSid && config.twilio.authToken && (config.twilio.from || config.twilio.messagingServiceSid));
// DEMO mode needs an explicit DEMO_MODE=1 AND no Twilio. In DEMO: codes shown on screen, SMS go to the dev outbox.
// Without Twilio and without DEMO_MODE the app refuses to send login codes ("Texting not set up yet"),
// except a code for ADMIN_PHONE, which is printed to the server log only (bootstrap).
config.demo = !config.twilioConfigured && env.DEMO_MODE === '1';
config.smsReady = config.twilioConfigured || config.demo;

module.exports = config;
