'use strict';
// Domo public API (client credentials). Used for the tier dataset and the store/district mapping.
const config = require('./config');

let token = null; let tokenExp = 0;

function configured() { return !!(config.domo.clientId && config.domo.clientSecret); }

async function getToken() {
  if (token && Date.now() < tokenExp - 60000) return token;
  if (!configured()) throw new Error('Domo is not configured (DOMO_CLIENT_ID / DOMO_CLIENT_SECRET)');
  const r = await fetch('https://api.domo.com/oauth/token?grant_type=client_credentials&scope=data', {
    headers: { Authorization: 'Basic ' + Buffer.from(`${config.domo.clientId}:${config.domo.clientSecret}`).toString('base64') },
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) throw new Error(`Domo auth failed (${r.status})`);
  token = data.access_token; tokenExp = Date.now() + (data.expires_in || 3600) * 1000;
  return token;
}

/** Export a dataset as CSV text with header row. */
async function datasetCsv(datasetId) {
  if (!datasetId) throw new Error('Domo dataset id is not set');
  const t = await getToken();
  const r = await fetch(`https://api.domo.com/v1/datasets/${encodeURIComponent(datasetId)}/data?includeHeader=true&fileName=export.csv`, {
    headers: { Authorization: `Bearer ${t}`, Accept: 'text/csv' },
  });
  if (!r.ok) throw new Error(`Domo export failed (${r.status})`);
  return r.text();
}

module.exports = { configured, datasetCsv };
