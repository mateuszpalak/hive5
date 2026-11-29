// Startup splash (PLQ-481): the gold Hive5 pentagon assembles from honeycomb cells while two plush bees
// fly in and high-five over it, the wordmark settles under it, then the scene idles calmly until the
// app is ready and fades out. About 1.6 s of motion; dusk or daylight plate by the theme the <head>
// script has already applied.
// Desktop (Tauri) only, once per launch; `?splash=1` forces it in a browser. The decision is made by
// the inline script in index.html's <head> (it sets <html data-splash> before the first paint), so the
// very first frame is already the meadow.
// Window order (PLQ-469, apps/desktop/src-tauri/src/startup.rs): the Tauri window is built hidden
// (macOS: on screen at alpha 0, so WebKit renders this page without showing it). Once the meadow has
// been painted, this script asks Rust to reveal the window (`app_window_reveal`), so its first visible
// frame is the splash, never the bare window, a blank webview or the app underneath. The animation
// starts after the reveal. Without a splash the app reveals the window itself (src/lib/boot.ts).
// The app signals readiness with a `hive:app-ready` event (src/main.tsx); the splash leaves once both
// the short minimum display time and the app are done.
// Motion runs on WAAPI / CSS (compositor), so the app bundle parsing underneath does not stutter it.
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
  var dark = html.classList.contains('dark');
  var soundOn = true;
  try {
    soundOn = localStorage.getItem('hive.splash.sound') !== 'off';
  } catch (e) {}
  var appReady = false,
    animDone = false,
    leaving = false;
  var MOTION_MS = 1600; // the whole authored moment
  var MIN_MS = 1250; // shortest stay after the reveal: the high five has landed, the word is in
  var SAFETY_MS = 9000;
  var OUT_MS = 480;
  var EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'; // weighted, decelerating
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
    }, OUT_MS + 20);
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

  // ---- art: sizes of the layers in public/splash (px of the webp files) ----
  var PENT = { w: 520, h: 508 }; // pentagon.webp, cropped to the emblem
  // bees face right; `paw` is the raised paw, `wing` the box of wings.svg (left, top, width), in fractions of the image
  var BEES = [
    { src: root.dataset.beeA, w: 280, h: 249, paw: [0.9, 0.33], wing: [0.155, -0.083, 0.75] },
    { src: root.dataset.beeB, w: 280, h: 261, paw: [0.89, 0.37], wing: [0.165, -0.048, 0.75], flip: true },
  ];

  // ---- layout ----
  var W = window.innerWidth,
    H = window.innerHeight;
  // pentagon width: a third of a short window, most of a narrow one (the bees need room beside it)
  var P = Math.round(Math.max(120, Math.min(250, W * 0.44, H * 0.3)));
  var PH = (P * PENT.h) / PENT.w;
  var cx = W / 2;
  var pTop = Math.round(H * 0.47 - PH / 2);
  var beeW = Math.round(P * 0.56);

  // pollen / fireflies drifting in the plate
  for (var d = 0; d < 7; d++) {
    var s = 3 + Math.random() * 4;
    var mote = el('div', 'mote');
    mote.style.cssText = 'width:' + s + 'px;height:' + s + 'px;left:' + (6 + Math.random() * 88) + '%;top:' + (14 + Math.random() * 66) + '%;animation-delay:-' + (Math.random() * 8).toFixed(2) + 's';
    root.appendChild(mote);
  }

  var stage = el('div', 'stage');
  root.appendChild(stage);

  // the emblem: a glow, the finished pentagon, and the honeycomb cells it is built from
  var hive = el('div', 'hive');
  hive.style.cssText = 'width:' + P + 'px;height:' + PH + 'px;left:' + (cx - P / 2) + 'px;top:' + pTop + 'px';
  var glow = el('div', 'glow');
  hive.appendChild(glow);
  var whole = img(root.dataset.pentagon);
  whole.className = 'whole';
  hive.appendChild(whole);
  stage.appendChild(hive);

  // wordmark under the emblem
  var word = wordmark();
  var wordW = Math.round(P * 0.92);
  word.style.cssText = 'width:' + wordW + 'px;left:' + (cx - wordW / 2) + 'px;top:' + Math.round(pTop + PH + P * 0.16) + 'px';
  stage.appendChild(word);

  // the bees: .bee carries the flight, .bob the idle hover, .flip the mirror
  var beeEls = BEES.map(function (b, i) {
    var bh = (beeW * b.h) / b.w;
    var outer = el('div', 'bee');
    outer.style.width = beeW + 'px';
    outer.style.height = bh + 'px';
    var bob = el('div', 'bob');
    bob.style.animationDelay = (-i * 1.3).toFixed(2) + 's';
    var flip = el('div', 'flip' + (b.flip ? ' mirrored' : ''));
    var wings = img(root.dataset.wings);
    wings.className = 'wings';
    wings.style.cssText = 'left:' + b.wing[0] * 100 + '%;top:' + b.wing[1] * 100 + '%;width:' + b.wing[2] * 100 + '%;animation-delay:' + (i * 0.021).toFixed(3) + 's';
    var body = img(b.src);
    body.className = 'body';
    flip.appendChild(wings);
    flip.appendChild(body);
    bob.appendChild(flip);
    outer.appendChild(bob);
    stage.appendChild(outer);
    return { el: outer, h: bh, b: b };
  });

  // where the bees are: the paws meet over the pentagon's tip, then each settles beside the emblem
  var contact = { x: cx, y: pTop - P * 0.24 };
  function at(bee, px, py) {
    // top-left of a bee whose raised paw sits on (px, py); a mirrored bee's paw is on its left
    var fx = bee.b.flip ? 1 - bee.b.paw[0] : bee.b.paw[0];
    return [px - fx * beeW, py - bee.b.paw[1] * bee.h];
  }
  var plan = beeEls.map(function (bee, i) {
    var side = i === 0 ? -1 : 1;
    var hit = at(bee, contact.x, contact.y);
    var idle = [cx + side * (P * 0.7) - beeW / 2, pTop - bee.h * 0.08 + (i === 0 ? 0 : P * 0.04)];
    return {
      side: side,
      start: [side < 0 ? -beeW * 1.6 : W + beeW * 0.6, H * (i === 0 ? 0.66 : 0.3)],
      mid: [cx + side * P * 0.95 - beeW / 2, pTop - P * (i === 0 ? 0.05 : 0.32)],
      hit: hit,
      recoil: [hit[0] + side * beeW * 0.22, hit[1] - bee.h * 0.06],
      idle: idle,
    };
  });

  function place(bee, xy, rot) {
    bee.el.style.transform = 'translate(' + xy[0] + 'px,' + xy[1] + 'px) rotate(' + (rot || 0) + 'deg)';
  }

  // reveal the (hidden / invisible) desktop window only once the meadow is decoded, in the DOM and
  // painted, so its first visible frame is the splash — never the bare window, a blank webview or
  // the app underneath
  var bgSrc = dark ? root.dataset.bgDark : root.dataset.bgLight;
  var bgReady = new Promise(function (resolve) {
    var probe = new Image();
    probe.onload = probe.onerror = function () {
      resolve();
    };
    probe.src = bgSrc;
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

  // the finished scene, no movement (reduced motion, or a webview without WAAPI)
  function still() {
    root.classList.add('run', 'still');
    beeEls.forEach(function (bee, i) {
      place(bee, plan[i].idle);
    });
    word.classList.add('in');
  }

  if (reduce) {
    // it is what the first visible frame shows
    still();
    revealed.then(function () {
      setTimeout(function () {
        animDone = true;
        maybeLeave();
      }, MIN_MS);
    });
    return;
  }

  // before the start: plate only; the emblem, bees and word wait out of sight
  hive.classList.add('building');
  beeEls.forEach(function (bee, i) {
    place(bee, plan[i].start);
  });
  var cells = honeycomb();

  // start once the artwork is decoded (capped, so a slow disk never stalls startup) and the window is
  // on screen, so the assembly is not played to an invisible window
  var imgs = Array.prototype.slice.call(root.querySelectorAll('img'));
  var decoded = imgs.map(function (i) {
    return i.decode ? i.decode().catch(function () {}) : null;
  });
  Promise.all([capped(Promise.all(decoded.concat([bgReady])), 500), revealed]).then(function () {
    requestAnimationFrame(start);
  });

  function start() {
    if (leaving) return;
    setTimeout(function () {
      animDone = true;
      maybeLeave();
    }, MIN_MS);
    if (!root.animate) {
      cells.forEach(function (c) {
        c.el.remove();
      });
      hive.classList.remove('building');
      still();
      return;
    }
    root.classList.add('run');

    // 0–1000 ms: the cells fly in from around the emblem, centre first, and lock into a pentagon
    cells.forEach(function (c) {
      c.el.animate(
        [
          { opacity: 0, transform: 'translate(' + c.dx + 'px,' + c.dy + 'px) rotate(' + c.rot + 'deg) scale(0.35)' },
          { opacity: 1, offset: 0.45 },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 560, delay: c.delay, easing: EASE, fill: 'both' },
      );
    });
    // 960 ms: the seams vanish into the whole felt piece, which gives a soft squash and glows
    whole.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay: 960, easing: EASE, fill: 'both' }).onfinish = function () {
      hive.classList.remove('building');
      cells.forEach(function (c) {
        c.el.remove();
      });
    };
    hive.animate([{ transform: 'none' }, { transform: 'scale(1.045, 0.965)', offset: 0.35 }, { transform: 'scale(0.985, 1.02)', offset: 0.7 }, { transform: 'none' }], {
      duration: 460,
      delay: 960,
      easing: EASE,
    });
    glow.animate(
      [
        { opacity: 0, transform: 'scale(0.6)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 640, delay: 900, easing: EASE, fill: 'both' },
    );

    // 0–1600 ms: the bees swoop in, meet paw to paw at 1000 ms, bounce apart and settle beside the emblem
    beeEls.forEach(function (bee, i) {
      var p = plan[i],
        lean = p.side * -1;
      var kf = function (xy, rot, offset, easing) {
        var k = { transform: 'translate(' + xy[0] + 'px,' + xy[1] + 'px) rotate(' + rot + 'deg)', offset: offset };
        if (easing) k.easing = easing;
        return k;
      };
      bee.el.animate(
        [
          kf(p.start, lean * 6, 0, 'cubic-bezier(0.3, 0, 0.4, 1)'),
          kf(p.mid, lean * -4, 0.38, 'cubic-bezier(0.5, 0, 0.75, 0.6)'),
          kf(p.hit, lean * 12, 0.625, EASE),
          kf(p.recoil, lean * -8, 0.74, EASE),
          kf(p.idle, 0, 1),
        ],
        { duration: MOTION_MS, fill: 'both' },
      );
    });
    burst(contact.x, contact.y, 1000);

    // 900–1500 ms: the wordmark rises into place
    word.animate(
      [
        { opacity: 0, transform: 'translateY(10px)', clipPath: 'inset(0 100% 0 0)' },
        { opacity: 1, transform: 'none', clipPath: 'inset(0 0 0 0)' },
      ],
      { duration: 600, delay: 900, easing: EASE, fill: 'both' },
    );

    if (soundOn) {
      buzz = beeBuzz(beeEls.length);
      if (buzz) follow(performance.now());
    }
  }

  // the high five: a ring and a handful of honey sparks from the paws
  function burst(x, y, delay) {
    var ring = el('div', 'ring');
    ring.style.left = x + 'px';
    ring.style.top = y + 'px';
    stage.appendChild(ring);
    ring.animate(
      [
        { opacity: 0.9, transform: 'translate(-50%,-50%) scale(0.2)' },
        { opacity: 0, transform: 'translate(-50%,-50%) scale(1)' },
      ],
      {
        duration: 520,
        delay: delay,
        easing: EASE,
        fill: 'forwards',
      },
    );
    for (var k = 0; k < 9; k++) {
      var a = -Math.PI / 2 + ((k - 4) / 4) * Math.PI * 0.62 + (Math.random() - 0.5) * 0.25;
      var r = P * (0.2 + Math.random() * 0.14);
      var sp = el('div', 'spark');
      sp.style.left = x + 'px';
      sp.style.top = y + 'px';
      stage.appendChild(sp);
      sp.animate(
        [
          { opacity: 0, transform: 'translate(-50%,-50%) scale(0.4)' },
          { opacity: 1, offset: 0.15 },
          { opacity: 0, transform: 'translate(' + (Math.cos(a) * r - 3) + 'px,' + (Math.sin(a) * r - 3) + 'px) scale(0.3)' },
        ],
        { duration: 560 + Math.random() * 160, delay: delay, easing: EASE, fill: 'both' },
      );
    }
  }

  // honeycomb cells cut from the finished pentagon (each shows its own patch of the same image), so the
  // emblem the cells build is pixel for pixel the one that replaces them
  function honeycomb() {
    var r = P / 9.5; // cell circumradius
    var cw = Math.sqrt(3) * r;
    // regular pentagon, point up, in the emblem box (slightly grown so the rim is covered)
    var poly = [
      [0.5, -0.03],
      [1.03, 0.375],
      [0.83, 1.03],
      [0.17, 1.03],
      [-0.03, 0.375],
    ].map(function (v) {
      return [v[0] * P, v[1] * PH];
    });
    var out = [];
    var maxD = Math.hypot(P / 2, PH / 2);
    for (var row = 0, y = r * 0.6; y < PH + r; row++, y += r * 1.5) {
      for (var x = row % 2 ? cw / 2 : 0; x < P + cw; x += cw) {
        if (!touches(x, y, r * 0.85, poly)) continue;
        var c = el('div', 'cell');
        // 3% oversize: neighbours overlap a hair, so no seams show while they sit side by side
        var w = cw * 1.03,
          h = 2 * r * 1.03;
        var left = x - w / 2,
          top = y - h / 2;
        c.style.cssText = 'left:' + left + 'px;top:' + top + 'px;width:' + w + 'px;height:' + h + 'px;background-size:' + P + 'px ' + PH + 'px;background-position:' + -left + 'px ' + -top + 'px';
        var vx = x - P / 2,
          vy = y - PH * 0.55;
        var dist = Math.hypot(vx, vy);
        var ang = Math.atan2(vy, vx) + (Math.random() - 0.5) * 0.6;
        var fly = P * (0.45 + Math.random() * 0.35);
        hive.appendChild(c);
        out.push({
          el: c,
          dx: Math.cos(ang) * fly,
          dy: Math.sin(ang) * fly,
          rot: (Math.random() - 0.5) * 120,
          delay: Math.round(40 + (dist / maxD) * 340 + Math.random() * 60),
        });
      }
    }
    return out;
  }
  function touches(x, y, r, poly) {
    if (inside(x, y, poly)) return true;
    for (var k = 0; k < 6; k++) {
      var a = Math.PI / 6 + (k * Math.PI) / 3;
      if (inside(x + Math.cos(a) * r, y + Math.sin(a) * r, poly)) return true;
    }
    return false;
  }
  function inside(x, y, poly) {
    var hit = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var a = poly[i],
        b = poly[j];
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) hit = !hit;
    }
    return hit;
  }

  // the buzz follows the bees on screen for as long as they fly
  function follow(t0) {
    requestAnimationFrame(function tick(now) {
      if (leaving) return;
      var t = now - t0;
      beeEls.forEach(function (bee, i) {
        var r = bee.el.getBoundingClientRect();
        buzz.move(i, (r.left + r.width / 2) / W, (r.top + r.height / 2) / H, 1, now);
      });
      if (t < MOTION_MS) requestAnimationFrame(tick);
      else buzz.stop(0.9);
    });
  }

  // ---- "Hive5": outlines of Fredoka Bold (© The Fredoka Project Authors, SIL OFL 1.1) ----
  function wordmark() {
    var NS = 'http://www.w3.org/2000/svg';
    var GLYPHS =
      'M530 8Q485 8 466 -5.5Q447 -19 443 -40.5Q439 -62 439 -84V-600Q439 -622 443 -643Q447 -664 466 -677.5Q485 -691 531 -691Q577 -691 595.5 -677.5Q614 -664 618 -643Q622 -622 622 -599V-83Q622 -61 618 -40Q614 -19 595 -5.5Q576 8 530 8ZM119 8Q74 8 55 -5.5Q36 -19 32 -40.5Q28 -62 28 -84V-600Q28 -622 32 -643Q36 -664 55 -677.5Q74 -691 120 -691Q166 -691 184.5 -677.5Q203 -664 207 -643Q211 -622 211 -599V-83Q211 -61 207 -40Q203 -19 184 -5.5Q165 8 119 8ZM195 -263V-419H455V-263ZM795 9Q750 9 731 -4.5Q712 -18 708.5 -39Q705 -60 705 -82V-408Q705 -430 709 -450.5Q713 -471 732 -484.5Q751 -498 796 -498Q841 -498 859.5 -484.5Q878 -471 882 -450Q886 -429 886 -406V-81Q886 -59 882 -38Q878 -17 859.5 -4Q841 9 795 9ZM795 -547Q750 -547 731 -560.5Q712 -574 708.5 -595Q705 -616 705 -638Q705 -661 709 -681.5Q713 -702 732 -715Q751 -728 796 -728Q841 -728 859.5 -714.5Q878 -701 882 -680Q886 -659 886 -637Q886 -615 882 -594Q878 -573 859.5 -560Q841 -547 795 -547ZM1229 14Q1201 14 1180.5 3Q1160 -8 1149 -30L972 -367Q950 -410 958 -439Q966 -468 1012 -490Q1059 -513 1086 -506Q1113 -499 1135 -449L1229 -235L1323 -449Q1346 -501 1373 -507Q1400 -513 1446 -490Q1493 -467 1500 -437.5Q1507 -408 1486 -367L1309 -30Q1298 -8 1278 3Q1258 14 1229 14ZM1826 20Q1751 20 1699 -4.5Q1647 -29 1615 -68.5Q1583 -108 1568 -154Q1553 -200 1553 -243Q1553 -322 1588 -382Q1623 -442 1685 -476Q1747 -510 1827 -510Q1889 -510 1933 -490Q1977 -470 2004.5 -439Q2032 -408 2045 -373Q2058 -338 2058 -308Q2058 -251 2030 -221Q2002 -191 1958 -191H1745Q1749 -175 1761.5 -163.5Q1774 -152 1793 -145.5Q1812 -139 1834 -139Q1856 -139 1873 -141.5Q1890 -144 1902.5 -148Q1915 -152 1925.5 -156Q1936 -160 1944.5 -162.5Q1953 -165 1961 -165Q1979 -165 1994 -153Q2009 -141 2021 -117Q2028 -104 2031 -92.5Q2034 -81 2034 -71Q2034 -41 2009.5 -21Q1985 -1 1939 9.5Q1893 20 1826 20ZM1745 -285H1857Q1871 -285 1877.5 -291Q1884 -297 1884 -309Q1884 -322 1876.5 -331Q1869 -340 1856 -344.5Q1843 -349 1825 -349Q1801 -349 1783 -339.5Q1765 -330 1755.5 -315.5Q1746 -301 1745 -285ZM2329 22Q2282 22 2246 11.5Q2210 1 2185.5 -13Q2161 -27 2148.5 -37.5Q2136 -48 2136 -48Q2121 -61 2109.5 -75.5Q2098 -90 2098 -109Q2098 -125 2107 -141.5Q2116 -158 2135 -177Q2150 -194 2165.5 -202.5Q2181 -211 2197 -211Q2212 -211 2227.5 -203.5Q2243 -196 2265 -178Q2265 -178 2270.5 -174Q2276 -170 2288.5 -166Q2301 -162 2323 -162Q2344 -162 2358.5 -169Q2373 -176 2380.5 -188.5Q2388 -201 2388 -219Q2388 -236 2380 -249Q2372 -262 2358 -269.5Q2344 -277 2326 -277Q2314 -277 2305.5 -274Q2297 -271 2292.5 -267.5Q2288 -264 2287 -263Q2277 -254 2264 -246.5Q2251 -239 2231 -239Q2216 -239 2200 -244Q2184 -249 2166 -259Q2134 -276 2121.5 -289Q2109 -302 2109 -318L2146 -602Q2148 -617 2154 -638.5Q2160 -660 2179 -676.5Q2198 -693 2238 -693L2467 -692Q2490 -692 2510.5 -688Q2531 -684 2544.5 -664.5Q2558 -645 2558 -598Q2558 -555 2545.5 -536.5Q2533 -518 2513 -514.5Q2493 -511 2472 -511H2318L2311 -458Q2314 -459 2317 -459Q2320 -459 2322.5 -459.5Q2325 -460 2328 -460H2333Q2380 -460 2423 -441.5Q2466 -423 2499.5 -390Q2533 -357 2552.5 -315Q2572 -273 2572 -226Q2572 -156 2540 -100Q2508 -44 2453 -11Q2398 22 2329 22Z';
    var wrap = el('div', 'word');
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 -740 2600 780');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Hive5');
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('d', GLYPHS);
    svg.appendChild(path);
    wrap.appendChild(svg);
    return wrap;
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
      dead = false;
    function noop() {}
    function begin() {
      if (live || dead) return;
      if (ctx.state !== 'running') {
        dead = true;
        ctx.close().catch(noop);
        return;
      }
      live = buzzGraph(ctx, n);
      if (!live) dead = true;
    }
    if (ctx.state === 'running') begin();
    else
      Promise.race([
        ctx.resume ? ctx.resume() : null,
        new Promise(function (r) {
          setTimeout(r, 250);
        }),
      ]).then(begin, begin);
    return {
      move: function (i, x, y, s, now) {
        if (live) live.move(i, x, y, s, now);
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
      master.gain.linearRampToValueAtTime(0.14, ctx.currentTime + 0.2);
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
      for (var i = 0; i < n; i++) voices.push(voice(200 + i * 34 + Math.random() * 20));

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
        var flutter = ctx.createGain();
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
        // wobble of pitch and loudness, like a bee correcting its course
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
        [a, b, hiss, lfo].forEach(function (s) {
          s.start();
        });
        return { out: out, pan: pan, a: a, b: b, f0: f0, last: null, dist: null };
      }

      return {
        // x, y: position as a fraction of the screen
        move: function (i, x, y, s, now) {
          var v = voices[i];
          if (!v || stopped) return;
          var t = ctx.currentTime;
          var dx = x - 0.5,
            dy = (y - 0.5) * 0.8;
          var dist = Math.sqrt(dx * dx + dy * dy);
          var gain = (0.55 / (0.35 + dist * 2.2)) * s;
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
