'use strict';
// Server-Sent Events hub (single instance). Used for chat + live badges.
const clients = new Map(); // userId -> Set<res>
const MAX_PER_USER = 5;

function subscribe(userId, req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 4000\n\n');
  if (!clients.has(userId)) clients.set(userId, new Set());
  const set = clients.get(userId);
  // Cap open streams per person (each tab/phone holds one); close the oldest beyond the cap.
  while (set.size >= MAX_PER_USER) { const oldest = set.values().next().value; set.delete(oldest); try { oldest.end(); } catch {} }
  set.add(res);
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
  const done = () => {
    clearInterval(ping);
    const set = clients.get(userId);
    if (set) { set.delete(res); if (!set.size) clients.delete(userId); }
  };
  req.on('close', done);
  res.on('error', done);
}

function publish(userIds, event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const id of userIds) {
    const set = clients.get(Number(id));
    if (!set) continue;
    for (const res of set) { try { res.write(msg); } catch {} }
  }
}

function isOnline(userId) { return clients.has(Number(userId)); }

/** Close every live stream of a user (deactivated). */
function disconnect(userId) {
  const set = clients.get(Number(userId));
  if (!set) return;
  for (const res of set) { try { res.end(); } catch {} }
  clients.delete(Number(userId));
}

function closeAll() {
  for (const set of clients.values()) for (const res of set) { try { res.end(); } catch {} }
  clients.clear();
}

module.exports = { subscribe, publish, isOnline, closeAll, disconnect };
