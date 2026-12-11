// Watch-link page: report video progress (every 10s + on pause/end) and the must-read acknowledgement.
(function () {
  var t = document.currentScript.getAttribute('data-t'); var base = '/api/w/' + encodeURIComponent(t);
  function post(path, body) { return fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).catch(function () {}); }
  post('/open');
  var v = document.getElementById('v'); var last = 0;
  if (v) {
    var report = function () { if (!v.duration || !isFinite(v.duration)) return; post('/progress', { seconds: v.currentTime, duration: v.duration }); last = Date.now(); };
    v.addEventListener('timeupdate', function () { if (Date.now() - last > 10000) report(); });
    v.addEventListener('pause', report); v.addEventListener('ended', function () { post('/progress', { seconds: v.duration, duration: v.duration }); });
  }
  var a = document.getElementById('ack');
  if (a) a.addEventListener('click', function () { a.disabled = true; post('/ack').then(function () { a.hidden = true; document.getElementById('ackok').hidden = false; }); });
})();
