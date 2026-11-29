// Startup splash: five bees fly into the hive at sunrise, "Hive5" pours in as honey, then the app fades in.
// Desktop (Tauri) only, once per launch; `?splash=1` forces it in a browser. The decision is made by
// the inline script in index.html's <head> (it sets <html data-splash> before the first paint), so the
// very first frame is already the meadow.
// Window order (PLQ-469, apps/desktop/src-tauri/src/startup.rs): the Tauri window is built hidden
// (macOS: on screen at alpha 0, so WebKit renders this page without showing it). Once the meadow has
// been painted, this script asks Rust to reveal the window (`app_window_reveal`), so its first visible
// frame is the splash, never the bare window, a blank webview or the app underneath. The animation
// starts after the reveal. Without a splash the app reveals the window itself (src/lib/boot.ts).
// The app signals readiness with a `hive:app-ready` event (src/main.tsx); the splash leaves once both
// the animation and the app are done.
(function () {
  var root = document.getElementById('hive-splash');
  if (!root) return;
  var html = document.documentElement;
  if (!html.hasAttribute('data-splash')) {
    root.remove();
    return;
  }
  mark('hive:splash-mounted');

  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var soundOn = true;
  try {
    soundOn = localStorage.getItem('hive.splash.sound') !== 'off';
  } catch (e) {}
  var appReady = false,
    animDone = false,
    leaving = false;
  var SAFETY_MS = 9000;
  var buzz = null;

  function leave() {
    if (leaving) return;
    leaving = true;
    animDone = true;
    if (buzz) buzz.stop(0.25);
    root.classList.add('out');
    setTimeout(function () {
      root.remove();
      html.removeAttribute('data-splash');
    }, 500);
  }
  function maybeLeave() {
    if (appReady && animDone) leave();
  }
  document.addEventListener('hive:app-ready', function () {
    appReady = true;
    maybeLeave();
  });
  root.addEventListener('click', function () {
    appReady = true;
    leave();
  });
  setTimeout(leave, SAFETY_MS);

  // ---- layout: the hive stands on the glowing spot of the meadow (63% down the plate) ----
  var W = window.innerWidth,
    H = window.innerHeight;
  var m = Math.min(W, H);
  var hiveSize = Math.max(170, Math.min(320, m * 0.4));
  var beeSize = hiveSize * 0.34;
  var BEE_RATIO = 540 / 480; // bee.webp height / width
  var hiveX = W / 2 - hiveSize / 2,
    hiveY = H * 0.64 - hiveSize;
  var hole = { x: hiveX + hiveSize * 0.484, y: hiveY + hiveSize * 0.775 };

  var shadow = el('div', 'hive-shadow');
  shadow.style.cssText = 'width:' + hiveSize * 1.2 + 'px;height:' + hiveSize * 0.22 + 'px;left:' + (W / 2 - hiveSize * 0.6) + 'px;top:' + (hiveY + hiveSize * 0.89) + 'px';
  root.appendChild(shadow);

  for (var d = 0; d < 7; d++) {
    var s = 4 + Math.random() * 7;
    var mote = el('div', 'mote');
    mote.style.cssText = 'width:' + s + 'px;height:' + s + 'px;left:' + (8 + Math.random() * 84) + '%;top:' + (12 + Math.random() * 70) + '%;animation-delay:-' + (Math.random() * 7).toFixed(2) + 's';
    root.appendChild(mote);
  }

  var hive = el('div', 'hive');
  hive.style.cssText = 'width:' + hiveSize + 'px;height:' + hiveSize + 'px;left:' + hiveX + 'px;top:' + hiveY + 'px' + (reduce ? '' : ';opacity:0');
  hive.appendChild(el('div', 'hive-glow'));
  hive.appendChild(img(root.dataset.hive));
  root.appendChild(hive);

  var honey = honeyWordmark();
  var wordW = Math.max(220, Math.min(W * 0.4, 380));
  honey.wrap.style.width = wordW + 'px';
  honey.wrap.style.left = (W - wordW) / 2 + 'px';
  honey.wrap.style.top = Math.min(H - wordW * 0.3, hiveY + hiveSize + hiveSize * 0.02) + 'px';
  var shade = el('div', 'honey-shade');
  shade.style.cssText = 'width:' + wordW * 1.5 + 'px;height:' + wordW * 0.62 + 'px;left:' + (W - wordW * 1.5) / 2 + 'px;top:' + honey.wrap.style.top;
  root.appendChild(shade);
  root.appendChild(honey.wrap);

  // reveal the (hidden / invisible) desktop window only once the meadow is decoded, in the DOM and
  // painted, so its first visible frame is the splash — never the bare window, a blank webview or
  // the app underneath
  var bgReady = new Promise(function (resolve) {
    var probe = new Image();
    probe.onload = probe.onerror = function () {
      resolve();
    };
    probe.src = root.dataset.bg;
    if (probe.decode) probe.decode().then(resolve, resolve);
  });
  var capped = function (p, ms) {
    return Promise.race([
      p,
      new Promise(function (r) {
        setTimeout(r, ms);
      }),
    ]);
  };
  var revealed = capped(bgReady, 500).then(function () {
    return new Promise(function (resolve) {
      afterNextPaint(function () {
        mark('hive:splash-painted');
        // capped: a stuck IPC must not hold the animation back
        capped(revealWindow(), 300).then(resolve);
      });
    });
  });

  if (reduce) {
    // the finished scene, no movement: it is what the first visible frame shows
    root.classList.add('run', 'lit');
    honey.settle();
    revealed.then(function () {
      setTimeout(function () {
        animDone = true;
        maybeLeave();
      }, 1600);
    });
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
    b.style.height = beeSize * BEE_RATIO + 'px';
    if (root.dataset.wings) {
      var w = img(root.dataset.wings);
      w.className = 'wings';
      w.style.animationDelay = (i * 0.013).toFixed(3) + 's';
      b.appendChild(w);
    }
    var body = img(root.dataset.bee);
    body.className = 'body';
    b.appendChild(body);
    b.style.opacity = '0';
    root.appendChild(b);
    return { el: b, f: f, done: false, started: false, lastSpark: 0, phase: Math.random() * 6 };
  });

  var t0 = 0;
  var arrived = 0;

  function bez(a, b, c, d, t) {
    var u = 1 - t;
    return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
  }
  function dbez(a, b, c, d, t) {
    var u = 1 - t;
    return 3 * u * u * (b - a) + 6 * u * t * (c - b) + 3 * t * t * (d - c);
  }
  function ease(t) {
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  }

  function frame(now) {
    if (leaving) return;
    if (!t0) {
      t0 = now;
      root.classList.add('run');
      if (soundOn) buzz = beeBuzz(bees.length);
    }
    var el0 = now - t0;
    // hive drops in with a squash
    if (el0 < 600) {
      var p = el0 / 600;
      var y = (1 - ease(Math.min(1, p * 1.4))) * -H * 0.25;
      var sq = p > 0.7 ? 1 + Math.sin(((p - 0.7) / 0.3) * Math.PI) * 0.08 : 1;
      hive.style.transform = 'translateY(' + y + 'px) scale(' + (2 - sq) + ',' + sq + ')';
      hive.style.opacity = String(Math.min(1, p * 2.5));
    } else if (!hive.dataset.settled) {
      hive.dataset.settled = '1';
      hive.style.transform = '';
      hive.style.opacity = '1';
    }

    bees.forEach(function (bee, i) {
      if (bee.done) return;
      var t = (el0 - bee.f.delay) / FLY_MS;
      if (t < 0) return;
      if (t >= 1) {
        bee.done = true;
        bee.el.remove();
        if (buzz) buzz.end(i);
        arrived++;
        bump();
        if (arrived === bees.length - 1) honey.pour();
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
      var scale = t > 0.78 ? 1 - ((t - 0.78) / 0.22) * 0.7 : 1;
      bee.el.style.opacity = t > 0.9 ? String((1 - t) / 0.1) : String(Math.min(1, t * 8));
      bee.el.style.transform = 'translate(' + (x - beeSize / 2) + 'px,' + (y - beeSize * BEE_RATIO * 0.6) + 'px) rotate(' + tilt * flip + 'deg) scale(' + scale * flip + ',' + scale + ')';
      if (buzz) buzz.move(i, x / W, y / H, scale, now);
      if (now - bee.lastSpark > 45 && t < 0.85) {
        bee.lastSpark = now;
        spark(x - flip * beeSize * 0.35, y + beeSize * 0.1);
      }
    });

    if (!animDone) requestAnimationFrame(frame);
  }
  // start once the artwork is decoded (capped, so a slow disk never stalls startup) and the window is
  // on screen, so the hive's drop is not played to an invisible window
  var imgs = Array.prototype.slice.call(root.querySelectorAll('img'));
  var decoded = imgs.map(function (i) {
    return i.decode ? i.decode().catch(function () {}) : null;
  });
  Promise.all([capped(Promise.all(decoded.concat([bgReady])), 500), revealed]).then(function () {
    requestAnimationFrame(frame);
  });

  function bump() {
    if (!hive.animate) return;
    hive.animate([{ transform: 'scale(1,1)' }, { transform: 'scale(1.07,0.93)' }, { transform: 'scale(0.97,1.04)' }, { transform: 'scale(1,1)' }], { duration: 380, easing: 'ease-out' });
  }

  function finale() {
    root.classList.add('lit');
    if (buzz) buzz.stop(0.6);
    setTimeout(function () {
      animDone = true;
      maybeLeave();
    }, 2700);
  }

  function spark(x, y) {
    var s = el('div', 'spark');
    s.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    s.style.setProperty('--p', 'translate(' + x + 'px,' + (y + 14) + 'px)');
    s.addEventListener('animationend', function () {
      s.remove();
    });
    root.appendChild(s);
  }

  // ---- "Hive5" in honey: outlines of Fredoka Bold (© The Fredoka Project Authors, SIL OFL 1.1) + drips, melted together by a goo filter
  // and lit by a specular pass, so letters and drips read as one glossy, translucent body ----
  function honeyWordmark() {
    var NS = 'http://www.w3.org/2000/svg';
    var GLYPHS =
      'M530 8Q485 8 466 -5.5Q447 -19 443 -40.5Q439 -62 439 -84V-600Q439 -622 443 -643Q447 -664 466 -677.5Q485 -691 531 -691Q577 -691 595.5 -677.5Q614 -664 618 -643Q622 -622 622 -599V-83Q622 -61 618 -40Q614 -19 595 -5.5Q576 8 530 8ZM119 8Q74 8 55 -5.5Q36 -19 32 -40.5Q28 -62 28 -84V-600Q28 -622 32 -643Q36 -664 55 -677.5Q74 -691 120 -691Q166 -691 184.5 -677.5Q203 -664 207 -643Q211 -622 211 -599V-83Q211 -61 207 -40Q203 -19 184 -5.5Q165 8 119 8ZM195 -263V-419H455V-263ZM795 9Q750 9 731 -4.5Q712 -18 708.5 -39Q705 -60 705 -82V-408Q705 -430 709 -450.5Q713 -471 732 -484.5Q751 -498 796 -498Q841 -498 859.5 -484.5Q878 -471 882 -450Q886 -429 886 -406V-81Q886 -59 882 -38Q878 -17 859.5 -4Q841 9 795 9ZM795 -547Q750 -547 731 -560.5Q712 -574 708.5 -595Q705 -616 705 -638Q705 -661 709 -681.5Q713 -702 732 -715Q751 -728 796 -728Q841 -728 859.5 -714.5Q878 -701 882 -680Q886 -659 886 -637Q886 -615 882 -594Q878 -573 859.5 -560Q841 -547 795 -547ZM1229 14Q1201 14 1180.5 3Q1160 -8 1149 -30L972 -367Q950 -410 958 -439Q966 -468 1012 -490Q1059 -513 1086 -506Q1113 -499 1135 -449L1229 -235L1323 -449Q1346 -501 1373 -507Q1400 -513 1446 -490Q1493 -467 1500 -437.5Q1507 -408 1486 -367L1309 -30Q1298 -8 1278 3Q1258 14 1229 14ZM1826 20Q1751 20 1699 -4.5Q1647 -29 1615 -68.5Q1583 -108 1568 -154Q1553 -200 1553 -243Q1553 -322 1588 -382Q1623 -442 1685 -476Q1747 -510 1827 -510Q1889 -510 1933 -490Q1977 -470 2004.5 -439Q2032 -408 2045 -373Q2058 -338 2058 -308Q2058 -251 2030 -221Q2002 -191 1958 -191H1745Q1749 -175 1761.5 -163.5Q1774 -152 1793 -145.5Q1812 -139 1834 -139Q1856 -139 1873 -141.5Q1890 -144 1902.5 -148Q1915 -152 1925.5 -156Q1936 -160 1944.5 -162.5Q1953 -165 1961 -165Q1979 -165 1994 -153Q2009 -141 2021 -117Q2028 -104 2031 -92.5Q2034 -81 2034 -71Q2034 -41 2009.5 -21Q1985 -1 1939 9.5Q1893 20 1826 20ZM1745 -285H1857Q1871 -285 1877.5 -291Q1884 -297 1884 -309Q1884 -322 1876.5 -331Q1869 -340 1856 -344.5Q1843 -349 1825 -349Q1801 -349 1783 -339.5Q1765 -330 1755.5 -315.5Q1746 -301 1745 -285ZM2329 22Q2282 22 2246 11.5Q2210 1 2185.5 -13Q2161 -27 2148.5 -37.5Q2136 -48 2136 -48Q2121 -61 2109.5 -75.5Q2098 -90 2098 -109Q2098 -125 2107 -141.5Q2116 -158 2135 -177Q2150 -194 2165.5 -202.5Q2181 -211 2197 -211Q2212 -211 2227.5 -203.5Q2243 -196 2265 -178Q2265 -178 2270.5 -174Q2276 -170 2288.5 -166Q2301 -162 2323 -162Q2344 -162 2358.5 -169Q2373 -176 2380.5 -188.5Q2388 -201 2388 -219Q2388 -236 2380 -249Q2372 -262 2358 -269.5Q2344 -277 2326 -277Q2314 -277 2305.5 -274Q2297 -271 2292.5 -267.5Q2288 -264 2287 -263Q2277 -254 2264 -246.5Q2251 -239 2231 -239Q2216 -239 2200 -244Q2184 -249 2166 -259Q2134 -276 2121.5 -289Q2109 -302 2109 -318L2146 -602Q2148 -617 2154 -638.5Q2160 -660 2179 -676.5Q2198 -693 2238 -693L2467 -692Q2490 -692 2510.5 -688Q2531 -684 2544.5 -664.5Q2558 -645 2558 -598Q2558 -555 2545.5 -536.5Q2533 -518 2513 -514.5Q2493 -511 2472 -511H2318L2311 -458Q2314 -459 2317 -459Q2320 -459 2322.5 -459.5Q2325 -460 2328 -460H2333Q2380 -460 2423 -441.5Q2466 -423 2499.5 -390Q2533 -357 2552.5 -315Q2572 -273 2572 -226Q2572 -156 2540 -100Q2508 -44 2453 -11Q2398 22 2329 22Z';
    // [x, bottom of the letter there, width, final length, start delay ms, grow ms]
    var DRIPS = [
      [119, 8, 74, 120, 900, 2000],
      [530, 8, 92, 330, 350, 2500],
      [795, 9, 80, 200, 700, 2200],
      [1229, 14, 96, 400, 150, 1750],
      [1826, 20, 70, 150, 1000, 1900],
      [2329, 22, 84, 260, 550, 2300],
    ];
    var FALL = 3; // the drip under "v" lets go of a drop
    var VB = [-80, -800, 2730, 1450];
    var wrap = document.createElement('div');
    wrap.className = 'honey';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', VB.join(' '));
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Hive5');
    svg.innerHTML =
      '<defs>' +
      '<linearGradient id="hs-amber" gradientUnits="userSpaceOnUse" x1="0" y1="-730" x2="0" y2="430">' +
      '<stop offset="0" stop-color="#ffd24a"/><stop offset=".33" stop-color="#f7a414"/>' +
      '<stop offset=".6" stop-color="#d26c04"/><stop offset="1" stop-color="#8e3c02"/>' +
      '</linearGradient>' +
      '<filter id="hs-honey" x="-6%" y="-12%" width="112%" height="124%" color-interpolation-filters="sRGB">' +
      // melt letters + drips into one body
      '<feGaussianBlur in="SourceGraphic" stdDeviation="14" result="soft"/>' +
      '<feColorMatrix in="soft" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 26 -12" result="goo"/>' +
      // thickness: deep amber where the body is thin (the rim)
      '<feMorphology in="goo" operator="erode" radius="14" result="core0"/>' +
      '<feGaussianBlur in="core0" stdDeviation="14" result="core"/>' +
      '<feFlood flood-color="#5a2200" flood-opacity=".6"/><feComposite in2="goo" operator="in" result="rimc"/>' +
      '<feComposite in="rimc" in2="core" operator="out" result="rim"/>' +
      // and the low sun shining through it, pooling in the lower half of each letter
      '<feOffset in="core" dy="26" result="lit0"/>' +
      '<feFlood flood-color="#ffc83d" flood-opacity=".32"/><feComposite in2="lit0" operator="in"/>' +
      '<feComposite in2="goo" operator="in" result="lit"/>' +
      // wet glint: a thin crescent along the upper-left inner edge
      '<feMorphology in="goo" operator="erode" radius="20" result="g1"/>' +
      '<feOffset in="g1" dx="9" dy="15" result="g2"/>' +
      '<feComposite in="g1" in2="g2" operator="out"/><feGaussianBlur stdDeviation="3.5" result="g3"/>' +
      '<feFlood flood-color="#fffbea" flood-opacity=".92"/><feComposite in2="g3" operator="in" result="glint"/>' +
      // soft sheen over the rounded top
      '<feGaussianBlur in="goo" stdDeviation="12" result="height"/>' +
      '<feSpecularLighting in="height" surfaceScale="7" specularConstant="1.1" specularExponent="70" lighting-color="#fff6d8" result="spec">' +
      '<feDistantLight azimuth="235" elevation="40"/></feSpecularLighting>' +
      '<feComposite in="spec" in2="goo" operator="in" result="gloss"/>' +
      // grounding shadow on the meadow
      '<feGaussianBlur in="goo" stdDeviation="18" result="sb"/><feOffset in="sb" dy="26" result="so"/>' +
      '<feFlood flood-color="#2e1200" flood-opacity=".7"/><feComposite in2="so" operator="in" result="shadow"/>' +
      '<feMerge><feMergeNode in="shadow"/><feMergeNode in="goo"/><feMergeNode in="lit"/><feMergeNode in="rim"/>' +
      '<feMergeNode in="gloss"/><feMergeNode in="glint"/></feMerge>' +
      '</filter>' +
      '</defs>' +
      '<g filter="url(#hs-honey)" fill="url(#hs-amber)"><path d="' +
      GLYPHS +
      '"/><g class="drips"></g></g>';
    wrap.appendChild(svg);
    var g = svg.querySelector('.drips');
    var parts = DRIPS.map(function (dp) {
      var x = dp[0],
        top = dp[1] - 90,
        w = dp[2],
        L = dp[3];
      var neck = document.createElementNS(NS, 'path');
      // tapered neck, from the full width under the letter to a thin thread
      neck.setAttribute(
        'd',
        'M' +
          (x - w * 0.62) +
          ' ' +
          top +
          'C' +
          (x - w * 0.5) +
          ' ' +
          (top + 70) +
          ' ' +
          (x - w * 0.24) +
          ' ' +
          (top + L * 0.45) +
          ' ' +
          (x - w * 0.3) +
          ' ' +
          (top + L + 90) +
          'H' +
          (x + w * 0.3) +
          'C' +
          (x + w * 0.24) +
          ' ' +
          (top + L * 0.45) +
          ' ' +
          (x + w * 0.5) +
          ' ' +
          (top + 70) +
          ' ' +
          (x + w * 0.62) +
          ' ' +
          top +
          'Z',
      );
      neck.setAttribute('class', 'neck');
      var bulb = document.createElementNS(NS, 'circle');
      bulb.setAttribute('cx', x);
      bulb.setAttribute('cy', top + 60);
      bulb.setAttribute('r', w * 0.56);
      g.appendChild(neck);
      g.appendChild(bulb);
      return { neck: neck, bulb: bulb, x: x, top: top, w: w, L: L, delay: dp[4], dur: dp[5] };
    });
    var drop = document.createElementNS(NS, 'circle');
    drop.setAttribute('r', parts[FALL].w * 0.42);
    drop.setAttribute('cx', parts[FALL].x);
    drop.setAttribute('cy', parts[FALL].top + 60);
    drop.style.opacity = '0';
    g.appendChild(drop);

    function lengthOf(p, k) {
      return [{ transform: 'scale(1,' + k + ')' }, { transform: 'translate(0,' + p.L * k + 'px)' }];
    }
    function hold(p, k) {
      var v = lengthOf(p, k);
      p.neck.style.transform = v[0].transform;
      p.bulb.style.transform = v[1].transform;
    }
    parts.forEach(function (p) {
      hold(p, 0.08);
    });

    return {
      wrap: wrap,
      // reduced motion: the finished, gently dripping word, no movement
      settle: function () {
        parts.forEach(function (p) {
          hold(p, 1);
        });
        wrap.classList.add('in');
        root.classList.add('pour');
      },
      pour: function () {
        wrap.classList.add('in', 'pouring');
        root.classList.add('pour');
        if (!wrap.animate) {
          parts.forEach(function (p) {
            hold(p, 1);
          });
          return;
        }
        var slow = 'cubic-bezier(.55,0,.3,1)';
        parts.forEach(function (p) {
          var a = lengthOf(p, 0.08),
            b = lengthOf(p, 1);
          var opt = { duration: p.dur, delay: p.delay, easing: slow, fill: 'both' };
          p.neck.animate([a[0], b[0]], opt);
          p.bulb.animate([a[1], b[1]], opt);
        });
        // the heaviest drip lets go: the drop falls under gravity, the thread springs back up
        var f = parts[FALL];
        var at = f.delay + f.dur - 80;
        drop.animate(
          [
            { opacity: 1, transform: 'translate(0,' + f.L + 'px) scale(1)' },
            { opacity: 1, transform: 'translate(0,' + (f.L + 320) + 'px) scale(.92,1.08)', offset: 0.7 },
            { opacity: 0, transform: 'translate(0,' + (f.L + 520) + 'px) scale(.85,1.15)' },
          ],
          { duration: 620, delay: at, easing: 'cubic-bezier(.5,0,.9,.6)', fill: 'forwards' },
        );
        var back = lengthOf(f, 0.62);
        var rec = { duration: 900, delay: at, easing: 'cubic-bezier(.2,1.25,.4,1)', fill: 'forwards' };
        f.neck.animate([lengthOf(f, 1)[0], back[0]], rec);
        f.bulb.animate([lengthOf(f, 1)[1], back[1]], rec);
      },
    };
  }

  // ---- bee buzz: procedural WebAudio, one voice per bee, panned and Doppler-shifted by its flight ----
  // Desktop webviews let it start on its own (WKWebView: wry turns off the user-action requirement;
  // WebView2: --autoplay-policy=no-user-gesture-required). If the context stays suspended anyway,
  // nothing is scheduled and the splash is simply silent.
  function beeBuzz(n) {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    var ctx;
    try {
      ctx = new AC();
    } catch (e) {
      return null;
    }
    var live = null,
      dead = false,
      gone = [];
    function noop() {}
    function start() {
      if (live || dead) return;
      if (ctx.state !== 'running') {
        dead = true;
        ctx.close().catch(noop);
        return;
      }
      live = buzzGraph(ctx, n);
      if (!live) {
        dead = true;
        return;
      }
      gone.forEach(function (i) {
        live.end(i);
      });
    }
    if (ctx.state === 'running') start();
    else
      Promise.race([
        ctx.resume ? ctx.resume() : null,
        new Promise(function (r) {
          setTimeout(r, 250);
        }),
      ]).then(start, start);
    return {
      move: function (i, x, y, s, now) {
        if (live) live.move(i, x, y, s, now);
      },
      end: function (i) {
        if (live) live.end(i);
        else gone.push(i);
      },
      stop: function (fade) {
        if (live) live.stop(fade);
        else if (!dead) {
          dead = true;
          ctx.close().catch(noop);
        }
      },
    };
  }

  function buzzGraph(ctx, n) {
    try {
      var master = ctx.createGain();
      master.gain.setValueAtTime(0, ctx.currentTime);
      master.gain.linearRampToValueAtTime(0.16, ctx.currentTime + 0.25);
      var tone = ctx.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.value = 2600;
      master.connect(tone);
      tone.connect(ctx.destination);

      var noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      var ch = noise.getChannelData(0);
      for (var k = 0; k < ch.length; k++) ch[k] = Math.random() * 2 - 1;

      var voices = [],
        stopped = false;
      for (var i = 0; i < n; i++) voices.push(voice(190 + Math.random() * 70));

      function voice(f0) {
        var out = ctx.createGain();
        out.gain.value = 0;
        var pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
        if (pan) {
          out.connect(pan);
          pan.connect(master);
        } else out.connect(master);
        // wing tone: two slightly detuned saws through a body resonance
        var body = ctx.createBiquadFilter();
        body.type = 'bandpass';
        body.frequency.value = f0 * 3.2;
        body.Q.value = 0.8;
        var flutter = ctx.createGain(); // wingbeat irregularity (amplitude)
        flutter.gain.value = 0.75;
        body.connect(flutter);
        flutter.connect(out);
        var a = ctx.createOscillator(),
          b = ctx.createOscillator();
        a.type = b.type = 'sawtooth';
        a.frequency.value = f0;
        b.frequency.value = f0 * 1.007;
        var mix = ctx.createGain();
        mix.gain.value = 0.5;
        a.connect(mix);
        b.connect(mix);
        mix.connect(body);
        // airy hiss of the wings
        var hiss = ctx.createBufferSource();
        hiss.buffer = noise;
        hiss.loop = true;
        var hf = ctx.createBiquadFilter();
        hf.type = 'bandpass';
        hf.frequency.value = 1700;
        hf.Q.value = 0.7;
        var hg = ctx.createGain();
        hg.gain.value = 0.12;
        hiss.connect(hf);
        hf.connect(hg);
        hg.connect(flutter);
        // slow wobble of pitch and loudness, like a bee correcting its course
        var lfo = ctx.createOscillator();
        lfo.frequency.value = 6 + Math.random() * 5;
        var lfoAmp = ctx.createGain();
        lfoAmp.gain.value = 0.25;
        lfo.connect(lfoAmp);
        lfoAmp.connect(flutter.gain);
        var vib = ctx.createGain();
        vib.gain.value = f0 * 0.025;
        lfo.connect(vib);
        vib.connect(a.frequency);
        vib.connect(b.frequency);
        var srcs = [a, b, hiss, lfo];
        srcs.forEach(function (s) {
          s.start();
        });
        return { out: out, pan: pan, a: a, b: b, f0: f0, srcs: srcs, last: null, dist: null, ended: false };
      }

      return {
        // x, y: position as a fraction of the screen; s: bee scale (shrinks into the hole)
        move: function (i, x, y, s, now) {
          var v = voices[i];
          if (!v || v.ended) return;
          var t = ctx.currentTime;
          var dx = x - 0.5,
            dy = (y - 0.55) * 0.8;
          var dist = Math.sqrt(dx * dx + dy * dy);
          var gain = (0.55 / (0.35 + dist * 2.2)) * (0.3 + 0.7 * s);
          v.out.gain.setTargetAtTime(Math.min(1, gain), t, 0.04);
          if (v.pan) v.pan.pan.setTargetAtTime(Math.max(-0.9, Math.min(0.9, dx * 1.7)), t, 0.04);
          if (v.last !== null && now > v.last) {
            // closing in on the listener raises the pitch, flying away lowers it
            var radial = (dist - v.dist) / ((now - v.last) / 1000);
            var ratio = Math.max(0.86, Math.min(1.16, 1 - radial * 0.12));
            v.a.frequency.setTargetAtTime(v.f0 * ratio, t, 0.06);
            v.b.frequency.setTargetAtTime(v.f0 * 1.007 * ratio, t, 0.06);
          }
          v.last = now;
          v.dist = dist;
        },
        end: function (i) {
          var v = voices[i];
          if (!v || v.ended) return;
          v.ended = true;
          v.out.gain.setTargetAtTime(0, ctx.currentTime, 0.08);
          setTimeout(function () {
            v.srcs.forEach(function (s) {
              try {
                s.stop();
              } catch (e) {}
            });
          }, 600);
        },
        stop: function (fade) {
          if (stopped) return;
          stopped = true;
          var t = ctx.currentTime;
          master.gain.cancelScheduledValues(t);
          master.gain.setValueAtTime(master.gain.value, t);
          master.gain.linearRampToValueAtTime(0, t + fade);
          setTimeout(
            function () {
              ctx.close().catch(function () {});
            },
            fade * 1000 + 100,
          );
        },
      };
    } catch (e) {
      return null; // e.g. no audio device: the splash stays silent
    }
  }

  function el(tag, cls) {
    var n = document.createElement(tag);
    n.className = cls;
    return n;
  }
  function img(src) {
    var i = document.createElement('img');
    i.src = src;
    i.alt = '';
    i.draggable = false;
    return i;
  }

  // a frame has been painted: two animation frames (the first runs before that frame is drawn).
  // Capped like src/lib/boot.ts: a hidden window (Windows / Linux) may never run animation frames.
  function afterNextPaint(fn) {
    var done = false;
    function run() {
      if (done) return;
      done = true;
      fn();
    }
    requestAnimationFrame(function () {
      requestAnimationFrame(run);
    });
    setTimeout(run, 300);
  }

  // Rust shows the window (src-tauri/src/startup.rs; idempotent). Resolves when the call returns.
  function revealWindow() {
    var tauri = window.__TAURI_INTERNALS__;
    if (!tauri || !tauri.invoke) return Promise.resolve();
    try {
      return Promise.resolve(tauri.invoke('app_window_reveal', { source: 'splash' })).then(
        function () {
          mark('hive:splash-revealed');
        },
        function () {},
      );
    } catch (e) {
      return Promise.resolve();
    }
  }

  // startup timeline in the Web Inspector (Timelines / performance.getEntriesByType('mark'))
  function mark(name) {
    try {
      performance.mark(name);
    } catch (e) {}
  }
})();
