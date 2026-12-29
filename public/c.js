/* Buddy's Tuesday call — store manager's desktop page (/c/<id>). See src/calls.js. No login: the 4-digit passcode from the
   text unlocks the call. Desktop only (phones/tablets are turned away on the server, iPads that claim to be Macs here). */
(function () {
  'use strict';
  var root = document.getElementById('cj'); if (!root) return;
  var app = document.getElementById('app');
  var ID = root.getAttribute('data-id'), FROM = root.getAttribute('data-from') || 'your district manager', STORE = root.getAttribute('data-store') || '';
  var S = { token: '', pc: null, local: null, remote: new MediaStream(), lines: [], sr: null, poll: null, name: '', ended: false, t0: 0 };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function card(h) { app.innerHTML = '<div style="max-width:520px;margin:60px auto;background:#13233d;border-radius:16px;padding:28px;font:500 17px system-ui;line-height:1.45">' + h + '</div>'; }
  function api(action, body, method) {
    return fetch('/api/call/' + ID + '/' + action, { method: method || 'POST', headers: { 'Content-Type': 'application/json', 'X-Call-Token': S.token },
      body: method === 'GET' ? undefined : JSON.stringify(Object.assign({ token: S.token }, body || {})) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.error || ('error ' + r.status)); e.code = j.error; throw e; } return j; }); });
  }
  var ipadAsMac = /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
  if (ipadAsMac || /iphone|ipad|android|mobile/i.test(navigator.userAgent)) {
    return card('<h1 style="margin-top:0">🖥️ Join on the store computer</h1><p>This call only works on the store\'s desktop computer. Open the email there and click the link.</p>');
  }
  if (!window.RTCPeerConnection || !navigator.mediaDevices) return card('<h1 style="margin-top:0">This browser can\'t do video calls</h1><p>Open the link in Google Chrome or Microsoft Edge on the store computer.</p>');

  function codeForm(err) {
    card('<h1 style="margin-top:0">📹 Tuesday call</h1><p><b>' + esc(FROM) + '</b> is calling' + (STORE ? ' about <b>' + esc(STORE) + '</b>' : '') + '.</p>' +
      '<label><b>Your name</b><br><input id="nm" autocomplete="name" value="' + esc(S.name) + '" style="width:100%;padding:10px;font-size:17px;border-radius:8px;border:1px solid #889;margin:4px 0 12px"></label>' +
      '<label><b>4-digit passcode from your text</b><br><input id="pc" inputmode="numeric" maxlength="4" autocomplete="one-time-code" style="width:160px;padding:10px;font-size:28px;letter-spacing:8px;text-align:center;border-radius:8px;border:1px solid #889;margin:4px 0 12px"></label>' +
      (err ? '<p style="color:#ff8a80"><b>' + esc(err) + '</b></p>' : '') +
      '<p style="font-size:14px;opacity:.8">Your browser will ask to use the camera and microphone — click <b>Allow</b>. ' + 'This call may be recorded by your district manager for notes.</p>' +
      '<button id="go" style="background:#f2a900;color:#0f2340;border:0;border-radius:10px;padding:12px 22px;font:700 17px system-ui;cursor:pointer">Join the call</button>');
    var go = document.getElementById('go'), pcI = document.getElementById('pc');
    go.onclick = join; pcI.onkeydown = function (e) { if (e.key === 'Enter') join(); }; pcI.focus();
  }
  function join() {
    var code = (document.getElementById('pc').value || '').trim(); S.name = (document.getElementById('nm').value || '').trim();
    if (!/^\d{4}$/.test(code)) return codeForm('Type the 4-digit passcode from your text.');
    document.getElementById('go').disabled = true;
    api('join', { code: code }).then(function (j) {
      S.token = j.token; S.name = S.name || j.to_name || 'Store manager';
      return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: j.video ? { width: { ideal: 640 }, height: { ideal: 480 } } : false })
        .then(function (m) { S.local = m; return connect(j); }, function (e) {
          // Dec 29 2026: no camera / camera busy → join with voice only; blocked → say how to allow it
          var n = e && e.name || '';
          if (j.video && n !== 'NotAllowedError' && n !== 'SecurityError') {
            return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false })
              .then(function (m) { S.local = m; return connect(j); }, function () { codeForm('No working microphone was found. Plug in a headset or check your sound settings, then try again.'); });
          }
          codeForm(n === 'NotFoundError' ? 'No camera or microphone was found on this computer. Plug one in, then try again.'
            : n === 'NotReadableError' ? 'Your camera is busy. Close Teams, Zoom or the Camera app, then try again.'
            : 'The camera or microphone is blocked. Click the camera icon (or the lock) in the address bar, set Camera and Microphone to Allow, refresh, then try again.');
        });
    }).catch(function (e) {
      codeForm(e.code === 'wrong_code' ? 'That passcode isn\'t right — check your text.' : e.code === 'locked' ? 'Too many wrong passcodes. Ask your district manager to call again.' :
        e.code === 'already_joined' ? 'This call is already joined from another computer.' : e.code === 'ended' || e.code === 'not_found' ? 'This call has ended. Ask your district manager to call again.' : 'Couldn\'t join: ' + e.message);
    });
  }
  function waitIce(pc) { return new Promise(function (ok) { if (pc.iceGatheringState === 'complete') return ok(); var t = setTimeout(ok, 4000); pc.addEventListener('icegatheringstatechange', function () { if (pc.iceGatheringState === 'complete') { clearTimeout(t); ok(); } }); }); }
  function connect(j) {
    var ice = [{ urls: ['stun:stun.l.google.com:19302', 'stun:global.stun.twilio.com:3478'] }].concat(j.ice || []);
    var pc = S.pc = new RTCPeerConnection({ iceServers: ice });
    S.local.getTracks().forEach(function (t) { pc.addTrack(t, S.local); });
    pc.ontrack = function (e) { (e.streams[0] ? e.streams[0].getTracks() : [e.track]).forEach(function (t) { if (S.remote.getTracks().indexOf(t) < 0) S.remote.addTrack(t); }); var v = document.getElementById('rv'); if (v && v.srcObject !== S.remote) v.srcObject = S.remote; };
    pc.onconnectionstatechange = function () { var el = document.getElementById('st'); if (el) el.textContent = pc.connectionState === 'connected' ? '● Connected' : pc.connectionState === 'failed' ? 'Couldn\'t connect on this network' : pc.connectionState; };
    return pc.setRemoteDescription(JSON.parse(j.offer)).then(function () { return pc.createAnswer(); }).then(function (a) { return pc.setLocalDescription(a); })
      .then(function () { return waitIce(pc); }).then(function () { return api('answer', { sdp: JSON.stringify(pc.localDescription), name: S.name }); })
      .then(function () { screen(j); notes(); S.poll = setInterval(tick, 2000); });
  }
  function screen(j) {
    S.t0 = Date.now();
    app.innerHTML = '<div style="position:fixed;inset:0;display:flex;flex-direction:column;font:500 15px system-ui">' +
      '<div style="display:flex;gap:10px;align-items:center;padding:10px 14px;background:#0f2340"><b>📹 Tuesday call</b><span style="opacity:.85">with ' + esc(j.from) + (j.store ? ' · ' + esc(j.store) : '') + '</span><span style="flex:1"></span><span id="st" style="opacity:.8">connecting…</span><span id="ck" style="opacity:.8"></span></div>' +
      '<div style="flex:1;position:relative;background:#000"><video id="rv" autoplay playsinline style="width:100%;height:100%;object-fit:contain"></video>' +
      '<video id="lv" autoplay playsinline muted style="position:absolute;right:12px;bottom:12px;width:24%;max-width:220px;border-radius:10px;border:2px solid rgba(255,255,255,.4);background:#222"></video></div>' +
      '<div style="display:flex;gap:10px;justify-content:center;padding:12px;background:#0f2340">' +
      '<button id="mu" style="background:#fff;color:#0f2340;border:0;border-radius:10px;padding:10px 16px;font:600 15px system-ui;cursor:pointer">🎙 Mute</button>' +
      (S.local.getVideoTracks().length ? '<button id="ca" style="background:#fff;color:#0f2340;border:0;border-radius:10px;padding:10px 16px;font:600 15px system-ui;cursor:pointer">📷 Camera off</button>' : '') +
      '<button id="hu" style="background:#c8372d;color:#fff;border:0;border-radius:10px;padding:10px 16px;font:700 15px system-ui;cursor:pointer">✕ Hang up</button></div></div>';
    document.getElementById('rv').srcObject = S.remote; var lv = document.getElementById('lv'); lv.srcObject = S.local; if (!S.local.getVideoTracks().length) lv.style.display = 'none';
    document.getElementById('mu').onclick = function () { var t = S.local.getAudioTracks()[0]; if (!t) return; t.enabled = !t.enabled; this.textContent = t.enabled ? '🎙 Mute' : '🔇 Unmute'; };
    var ca = document.getElementById('ca'); if (ca) ca.onclick = function () { var t = S.local.getVideoTracks()[0]; if (!t) return; t.enabled = !t.enabled; this.textContent = t.enabled ? '📷 Camera off' : '📷 Camera on'; };
    document.getElementById('hu').onclick = function () { done(true); };
    window.addEventListener('beforeunload', function () { if (!S.ended) navigator.sendBeacon && navigator.sendBeacon('/api/call/' + ID + '/end', new Blob([JSON.stringify({ token: S.token })], { type: 'application/json' })); });
  }
  // this side's words → text (Chrome/Edge), sent to Huddle for the DM's AI notes
  function notes() {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition; if (!SR) return;
    try { var sr = new SR(); sr.continuous = true; sr.interimResults = false; sr.lang = 'en-US';
      sr.onresult = function (e) { for (var i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) { var t = e.results[i][0].transcript.trim(); if (t) S.lines.push({ t: Date.now(), name: S.name, text: t }); } };
      sr.onend = function () { if (S.sr === sr && !S.ended) { try { sr.start(); } catch (x) {} } };
      sr.onerror = function (e) { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') S.sr = null; };
      S.sr = sr; sr.start(); } catch (x) { S.sr = null; }
  }
  var sent = 0;
  function tick() {
    var ck = document.getElementById('ck'); if (ck) { var s = Math.round((Date.now() - S.t0) / 1000); ck.textContent = Math.floor(s / 60) + ':' + ('0' + s % 60).slice(-2); }
    var p = S.lines.length !== sent ? (sent = S.lines.length, api('lines', { lines: S.lines })) : api('state', null, 'GET');
    p.then(function (j) { if (j.status === 'ended') done(false); }).catch(function (e) { if (e.code === 'not_found') done(false); });
  }
  function done(mine) {
    if (S.ended) return; S.ended = true; clearInterval(S.poll); var sr = S.sr; S.sr = null; if (sr) { try { sr.stop(); } catch (x) {} }
    var fin = function () { try { S.pc && S.pc.close(); } catch (x) {} if (S.local) S.local.getTracks().forEach(function (t) { t.stop(); });
      card('<h1 style="margin-top:0">Call ended</h1><p>Thanks — your district manager has the notes. You can close this window.</p>'); };
    (S.lines.length ? api('lines', { lines: S.lines }) : Promise.resolve()).catch(function () {}).then(function () { return mine ? api('end', {}).catch(function () {}) : null; }).then(fin, fin);
  }
  codeForm('');
})();
