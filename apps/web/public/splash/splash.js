// Startup splash: five bees fly into the hive, then the app fades in.
// Desktop (Tauri) only, once per launch; `?splash=1` forces it in a browser.
// The app signals readiness with a `hive:app-ready` event (src/main.tsx);
// the splash leaves once both the animation and the app are done.
(function () {
  var root = document.getElementById('hive-splash');
  if (!root) return;

  var force = /[?&]splash=1(&|$)/.test(location.search);
  var seen = false;
  try { seen = sessionStorage.getItem('hive.splash') === '1'; } catch (e) {}
  if (!force && (!window.__TAURI_INTERNALS__ || seen)) { root.remove(); return; }
  try { sessionStorage.setItem('hive.splash', '1'); } catch (e) {}
  root.hidden = false;

  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var appReady = false, animDone = false, leaving = false;
  var SAFETY_MS = 9000;

  function leave() {
    if (leaving) return;
    leaving = true;
    root.classList.add('out');
    setTimeout(function () { root.remove(); }, 500);
  }
  function maybeLeave() { if (appReady && animDone) leave(); }
  document.addEventListener('hive:app-ready', function () { appReady = true; maybeLeave(); });
  root.addEventListener('click', function () { animDone = true; appReady = true; leave(); });
  setTimeout(leave, SAFETY_MS);

  // ---- layout ----
  var W = window.innerWidth, H = window.innerHeight;
  var m = Math.min(W, H);
  var hiveSize = Math.max(170, Math.min(300, m * 0.36));
  var beeSize = hiveSize * 0.34;
  var hiveX = W / 2 - hiveSize / 2, hiveY = H / 2 - hiveSize * 0.62;
  var hole = { x: W / 2, y: hiveY + hiveSize * 0.82 };

  for (var d = 0; d < 9; d++) {
    var s = 30 + Math.random() * 70;
    var dust = el('div', 'dust');
    dust.style.cssText = 'width:' + s + 'px;height:' + s + 'px;left:' + (Math.random() * 100) + '%;top:' +
      (Math.random() * 100) + '%;animation-delay:-' + (Math.random() * 6).toFixed(2) + 's';
    root.appendChild(dust);
  }

  var hive = el('div', 'hive');
  hive.style.cssText = 'width:' + hiveSize + 'px;height:' + hiveSize + 'px;left:' + hiveX + 'px;top:' + hiveY + 'px';
  hive.appendChild(el('div', 'hive-glow'));
  hive.appendChild(img(root.dataset.hive));
  root.appendChild(hive);

  var word = el('div', 'wordmark');
  word.textContent = 'Hive5';
  word.style.top = hiveY + hiveSize + 22 + 'px';
  root.appendChild(word);

  if (reduce) {
    root.classList.add('lit');
    setTimeout(function () { animDone = true; maybeLeave(); }, 900);
    return;
  }

  // ---- bees: cubic bezier flights from off-screen into the hole ----
  var off = beeSize * 1.5;
  var flights = [
    { from: [-off, H * 0.22], c1: [W * 0.25, -H * 0.05], c2: [W * 0.15, H * 0.75], delay: 250 },
    { from: [W + off, H * 0.35], c1: [W * 0.7, H * 0.95], c2: [W * 0.9, H * 0.15], delay: 520 },
    { from: [W * 0.3, -off], c1: [W * 0.05, H * 0.45], c2: [W * 0.6, H * 0.35], delay: 800 },
    { from: [W + off, H * 0.85], c1: [W * 0.55, H * 0.55], c2: [W * 0.85, H * 0.55], delay: 1050 },
    { from: [-off, H * 0.95], c1: [W * 0.45, H * 0.6], c2: [W * 0.1, H * 0.35], delay: 1300 },
  ];
  var FLY_MS = 1500;
  var bees = flights.map(function (f, i) {
    var b = el('div', 'bee');
    b.style.width = beeSize + 'px';
    b.style.height = beeSize * (100 / 120) + 'px';
    if (root.dataset.wings) {
      var w = img(root.dataset.wings);
      w.className = 'wings';
      w.style.animationDelay = (i * 0.013).toFixed(3) + 's';
      b.appendChild(w);
    }
    b.appendChild(img(root.dataset.bee));
    b.style.opacity = '0';
    root.appendChild(b);
    return { el: b, f: f, done: false, lastSpark: 0, phase: Math.random() * 6 };
  });

  var t0 = performance.now();
  var arrived = 0;

  function bez(a, b, c, d, t) {
    var u = 1 - t;
    return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
  }
  function dbez(a, b, c, d, t) {
    var u = 1 - t;
    return 3 * u * u * (b - a) + 6 * u * t * (c - b) + 3 * t * t * (d - c);
  }
  function ease(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }

  function frame(now) {
    var el0 = now - t0;
    // hive drops in with a squash
    if (el0 < 600) {
      var p = el0 / 600;
      var y = (1 - ease(Math.min(1, p * 1.4))) * -H * 0.25;
      var sq = p > 0.7 ? 1 + Math.sin((p - 0.7) / 0.3 * Math.PI) * 0.08 : 1;
      hive.style.transform = 'translateY(' + y + 'px) scale(' + (2 - sq) + ',' + sq + ')';
      hive.style.opacity = String(Math.min(1, p * 2.5));
    } else if (!hive.dataset.settled) {
      hive.dataset.settled = '1';
      hive.style.transform = '';
      hive.style.opacity = '1';
    }

    bees.forEach(function (bee) {
      if (bee.done) return;
      var t = (el0 - bee.f.delay) / FLY_MS;
      if (t < 0) return;
      if (t >= 1) {
        bee.done = true;
        bee.el.remove();
        arrived++;
        bump();
        if (arrived === bees.length) finale();
        return;
      }
      var e = ease(t);
      var f = bee.f;
      var x = bez(f.from[0], f.c1[0], f.c2[0], hole.x, e);
      var y = bez(f.from[1], f.c1[1], f.c2[1], hole.y, e);
      var dx = dbez(f.from[0], f.c1[0], f.c2[0], hole.x, e);
      var dy = dbez(f.from[1], f.c1[1], f.c2[1], hole.y, e);
      y += Math.sin(now / 90 + bee.phase) * beeSize * 0.06 * (1 - t);
      var flip = dx < 0 ? -1 : 1;
      var tilt = Math.max(-25, Math.min(25, Math.atan2(dy, Math.abs(dx)) * 57.3 * 0.5));
      var scale = t > 0.78 ? 1 - (t - 0.78) / 0.22 * 0.7 : 1;
      bee.el.style.opacity = t > 0.9 ? String((1 - t) / 0.1) : String(Math.min(1, t * 8));
      bee.el.style.transform = 'translate(' + (x - beeSize / 2) + 'px,' + (y - beeSize * 0.42) + 'px) rotate(' +
        tilt * flip + 'deg) scale(' + scale * flip + ',' + scale + ')';
      if (now - bee.lastSpark > 45 && t < 0.85) {
        bee.lastSpark = now;
        spark(x - flip * beeSize * 0.35, y + beeSize * 0.1);
      }
    });

    if (!animDone) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  function bump() {
    if (!hive.animate) return;
    hive.animate(
      [
        { transform: 'scale(1,1)' },
        { transform: 'scale(1.07,0.93)' },
        { transform: 'scale(0.97,1.04)' },
        { transform: 'scale(1,1)' },
      ],
      { duration: 380, easing: 'ease-out' },
    );
  }

  function finale() {
    root.classList.add('lit');
    setTimeout(function () { animDone = true; maybeLeave(); }, 900);
  }

  function spark(x, y) {
    var s = el('div', 'spark');
    var tr = 'translate(' + x + 'px,' + y + 'px)';
    s.style.transform = tr;
    s.style.setProperty('--p', 'translate(' + x + 'px,' + (y + 14) + 'px)');
    s.addEventListener('animationend', function () { s.remove(); });
    root.appendChild(s);
  }

  function el(tag, cls) { var n = document.createElement(tag); n.className = cls; return n; }
  function img(src) { var i = document.createElement('img'); i.src = src; i.alt = ''; i.draggable = false; return i; }
})();
