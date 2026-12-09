'use strict';
// Time helpers. All business times are America/Chicago.
const TZ = 'America/Chicago';

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short', hourCycle: 'h23',
});
const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Local Chicago parts for a Date. dow: 0=Sun..6=Sat */
function chicagoParts(d = new Date()) {
  const p = {};
  for (const x of fmt.formatToParts(d)) p[x.type] = x.value;
  return {
    year: +p.year, month: +p.month, day: +p.day,
    hour: +p.hour, minute: +p.minute, second: +p.second,
    dow: DOW[p.weekday],
    date: `${p.year}-${p.month}-${p.day}`,
  };
}

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** Monday (YYYY-MM-DD) of the Chicago-local week containing d. */
function weekStart(d = new Date()) {
  const p = chicagoParts(d);
  const back = (p.dow + 6) % 7; // Mon->0, Sun->6
  return addDays(p.date, -back);
}

/** Convert a Chicago local date + time to a UTC Date. */
function chicagoToUtc(dateStr, hour = 0, minute = 0) {
  const [y, m, d] = dateStr.split('-').map(Number);
  // Start from the UTC guess, then correct by the observed offset (handles DST).
  let guess = Date.UTC(y, m - 1, d, hour, minute);
  for (let i = 0; i < 2; i++) {
    const p = chicagoParts(new Date(guess));
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += Date.UTC(y, m - 1, d, hour, minute) - asUtc;
  }
  return new Date(guess);
}

function toDateStr(v) {
  if (!v) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  // pg returns DATE as a JS Date at local midnight; format in local (TZ=America/Chicago) terms.
  const y = v.getFullYear(), m = String(v.getMonth() + 1).padStart(2, '0'), d = String(v.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

module.exports = { TZ, chicagoParts, weekStart, addDays, chicagoToUtc, toDateStr };
