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
  Array.prototype.forEach.call(document.querySelectorAll('.res'), function (d) { d.addEventListener('change', function () {
    Array.prototype.forEach.call(d.querySelectorAll('label'), function (l) { l.style.background = l.querySelector('input').checked ? '#fff4d6' : '#fff'; }); }); });
  var gs = document.getElementById('goalsave');
  if (gs) gs.addEventListener('click', function () {
    var goals = Array.prototype.map.call(document.querySelectorAll('.goal'), function (i) { return { text: i.value }; }).filter(function (g) { return g.text.trim(); });
    var ok = document.getElementById('goalok');
    if (!goals.length) { ok.hidden = false; ok.style.color = '#b42318'; ok.textContent = 'Type at least one goal.'; return; }
    var results = Array.prototype.map.call(document.querySelectorAll('.res'), function (d) { var c = d.querySelector('input:checked'); return { status: c ? c.value : null }; });
    gs.disabled = true; gs.textContent = 'Saving…';
    fetch(base + '/goals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goals: goals, results: results }) })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function () { ok.hidden = false; ok.style.color = ''; ok.textContent = '✓ Goals saved — thanks!'; gs.textContent = 'Update goals'; })
      .catch(function () { ok.hidden = false; ok.style.color = '#b42318'; ok.textContent = 'Couldn’t save — check your signal and try again.'; gs.textContent = 'Save goals'; })
      .then(function () { gs.disabled = false; });
  });
  var a = document.getElementById('ack');
  if (a) a.addEventListener('click', function () { a.disabled = true; post('/ack').then(function () { a.hidden = true; document.getElementById('ackok').hidden = false; }); });
})();
