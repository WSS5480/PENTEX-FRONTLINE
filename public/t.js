// Thursday tip videographer (phone): camera + teleprompter for the 3 parts of a tip, timer, review/retake, upload with progress.
(function () {
  var me = document.currentScript; var tok = me.getAttribute('data-t'); var left = Number(me.getAttribute('data-left') || 5);
  var $ = function (id) { return document.getElementById(id); };
  var PARTS = [
    ['1 of 3 · The problem', 'What goes wrong in stores? Say it in one or two sentences.'],
    ['2 of 3 · What we do', 'The steps that work at your store. Walk through them.'],
    ['3 of 3 · The result', 'What changed? Give a number if you have one. Then: "Try it this week."']
  ];
  var stream = null, rec = null, chunks = [], blob = null, part = 0, t0 = 0, tick = null, url = null, mime = '';
  function show(el, on) { $(el).hidden = !on; }
  function fmt(s) { s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function setPrompt() { var p = PARTS[part]; $('prompt').innerHTML = '<b>' + p[0] + '</b>' + p[1]; show('prompt', true); }
  function pickMime() {
    var ua = navigator.userAgent; var safari = /Safari/.test(ua) && !/Chrome|CriOS|Android/.test(ua);
    var list = safari ? ['video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'] : ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
    for (var i = 0; i < list.length; i++) if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(list[i])) return list[i];
    return '';
  }
  function msg(t) { $('camMsg').textContent = t || ''; }

  $('start').onclick = function () {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) { msg('This browser can’t film here — use “phone’s camera app” below.'); return; }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1080 }, height: { ideal: 1920 } }, audio: true }).then(function (s) {
      stream = s; $('live').srcObject = s; show('live', true); show('play', false); show('start', false); show('rec', true); part = 0; setPrompt(); msg('Hold the phone up and down. Tap Start when ready.');
    }).catch(function () { msg('Camera or microphone was blocked. Allow them for this page, or use “phone’s camera app” below.'); });
  };
  $('rec').onclick = function () {
    chunks = []; mime = pickMime();
    try { rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream); } catch (e) { rec = new MediaRecorder(stream); }
    rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onstop = function () {
      blob = new Blob(chunks, { type: (rec.mimeType || mime || 'video/webm').split(';')[0] });
      if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(blob);
      $('play').src = url; show('live', false); show('play', true); show('prompt', false);
      show('stop', false); show('next', false); show('retake', true); show('use', true);
      msg('Watch it back. Happy? Tap “Use this take”.');
    };
    rec.start(1000); t0 = Date.now(); part = 0; setPrompt(); $('timer').classList.add('rec');
    show('rec', false); show('stop', true); show('next', true); msg('');
    tick = setInterval(function () {
      var s = (Date.now() - t0) / 1000; $('timer').textContent = fmt(s) + (s < 60 ? ' / aim 1:00–1:30' : s > 90 ? ' · wrap up' : ' ✓');
      if (s >= 120) $('stop').click();
    }, 250);
  };
  $('next').onclick = function () { if (part < PARTS.length - 1) { part++; setPrompt(); } if (part === PARTS.length - 1) show('next', false); };
  $('stop').onclick = function () { clearInterval(tick); $('timer').classList.remove('rec'); if (rec && rec.state !== 'inactive') rec.stop(); };
  $('retake').onclick = function () { blob = null; show('retake', false); show('use', false); show('send', false); show('play', false); show('live', true); show('rec', true); part = 0; setPrompt(); $('timer').textContent = '0:00'; msg(''); };
  $('use').onclick = function () { show('send', true); $('send').scrollIntoView({ behavior: 'smooth' }); };
  $('file').onchange = function () {
    var f = this.files && this.files[0]; if (!f) return;
    blob = f; if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(f);
    if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
    $('play').src = url; show('live', false); show('play', true); show('prompt', false); show('start', false); show('rec', false); show('retake', false); show('use', false);
    show('send', true); msg('Got it — add a title and send it.');
  };
  $('upload').onclick = function () {
    if (!blob) return; if (left <= 0) { $('sendMsg').innerHTML = '<span class="err">You’ve sent the most takes for this request.</span>'; return; }
    var title = $('title').value.trim(); if (!title) { $('sendMsg').innerHTML = '<span class="err">Give your tip a short title.</span>'; $('title').focus(); return; }
    var x = new XMLHttpRequest(); x.open('POST', '/api/w/' + encodeURIComponent(tok) + '/tip');
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.setRequestHeader('X-Tip-Title', encodeURIComponent(title)); x.setRequestHeader('X-Tip-Note', encodeURIComponent($('note').value.trim()));
    x.setRequestHeader('X-Filename', 'tip.' + (/mp4|quicktime/.test(blob.type) ? 'mp4' : 'webm'));
    $('upload').disabled = true; $('upload').textContent = 'Sending…'; show('bar', true); $('sendMsg').textContent = '';
    x.upload.onprogress = function (e) { if (e.lengthComputable) $('barI').style.width = Math.round(e.loaded / e.total * 100) + '%'; };
    x.onload = function () {
      if (x.status >= 200 && x.status < 300) { left--; $('barI').style.width = '100%'; $('upload').textContent = 'Sent ✓'; $('sendMsg').innerHTML = '<span class="ok">✓ Sent to Tom. He’ll review it before it goes to the stores. Thank you!</span>'; if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); }
      else { $('upload').disabled = false; $('upload').textContent = 'Try again'; $('sendMsg').innerHTML = '<span class="err">' + (x.status === 413 ? 'That video is too big — keep it under 2 minutes.' : x.status === 415 ? 'That file isn’t a video we can use.' : x.status === 429 ? 'You’ve sent the most takes for this request.' : 'Didn’t send (' + x.status + '). Check your signal and try again.') + '</span>'; }
    };
    x.onerror = function () { $('upload').disabled = false; $('upload').textContent = 'Try again'; $('sendMsg').innerHTML = '<span class="err">Lost connection. Try again when you have signal.</span>'; };
    x.send(blob);
  };
})();
