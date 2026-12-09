'use strict';
// All configuration comes from environment variables (exact names in SPEC.md).
const path = require('path');

const env = process.env;
if (!env.TZ) process.env.TZ = 'America/Chicago';

const config = {
  port: Number(env.PORT || 3000),
  databaseUrl: env.DATABASE_URL || '',
  sessionSecret: env.SESSION_SECRET || '', // generated + stored in settings if missing (demo)
  publicUrl: (env.PUBLIC_URL || '').replace(/\/+$/, ''),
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

// DEMO mode = Twilio not configured. Codes shown on screen, SMS go to the dev outbox.
config.demo = !(config.twilio.accountSid && config.twilio.authToken && (config.twilio.from || config.twilio.messagingServiceSid));

module.exports = config;
