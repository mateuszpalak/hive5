(function () {
  var root = document.getElementById('hive-splash');
  if (!root) return;
  var html = document.documentElement;
  if (!html.hasAttribute('data-splash')) {
    root.remove();
    return;
  }
  mark('hive:splash-mounted');

  var EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
  var EASE_IN = 'cubic-bezier(0.5, 0, 0.9, 0.55)';
  var SAFETY_MS = 9000;
  var OUT_MS = 260;
  var CONNECTING_TEXT_MS = 700;
  var STILL_MS = 450;
  var MARK_MS = 640;
  var CROWD_MS = 420;
  var FLIGHT_MS = 620;
  var FLIGHT_SPREAD_MS = 320;
  var MIDDLE_CLEAR_MS = CROWD_MS + 260;
  var SWARM_MS = CROWD_MS + FLIGHT_SPREAD_MS + FLIGHT_MS;
  var BUZZING_BEES = 4;
  var NAME_IN_INTER =
    'M117 0L117 -1490L404 -1490L404 -884L1063 -884L1063 -1490L1350 -1490L1350 0L1063 0L1063 -637L404 -637L404 0ZM1534 0L1534 -1056L1808 -1056L1808 0ZM1670 -1201Q1601 -1201 1556 -1244Q1511 -1287 1511 -1351Q1511 -1416 1556 -1458Q1601 -1501 1670 -1501Q1739 -1501 1785 -1458Q1830 -1416 1830 -1351Q1830 -1287 1785 -1244Q1739 -1201 1670 -1201ZM2284 0L1890 -1056L2178 -1056L2362 -520Q2391 -430 2419 -339Q2446 -249 2472 -158L2407 -158Q2433 -249 2460 -339Q2486 -430 2515 -520L2695 -1056L2980 -1056L2586 0ZM3536 24Q3377 24 3260 -47Q3142 -118 3078 -242Q3014 -367 3014 -527Q3014 -688 3080 -813Q3145 -938 3261 -1009Q3376 -1080 3526 -1080Q3641 -1080 3736 -1040Q3830 -1000 3898 -927Q3966 -854 4003 -753Q4039 -653 4039 -532L4039 -458L3117 -458L3117 -639L3905 -639L3782 -593Q3782 -678 3752 -739Q3721 -801 3665 -834Q3608 -868 3531 -868Q3455 -868 3399 -834Q3343 -801 3312 -739Q3281 -678 3281 -593L3281 -474Q3281 -388 3312 -323Q3343 -258 3402 -222Q3460 -186 3543 -186Q3604 -186 3651 -204Q3698 -222 3730 -254Q3761 -286 3774 -329L4027 -329Q4008 -225 3939 -145Q3870 -66 3766 -21Q3662 24 3536 24ZM4665 22Q4509 22 4388 -38Q4267 -98 4196 -205Q4124 -312 4116 -454L4388 -454Q4393 -382 4430 -325Q4466 -269 4528 -236Q4589 -204 4666 -204Q4747 -204 4808 -241Q4868 -278 4902 -343Q4936 -409 4936 -493Q4936 -579 4903 -644Q4870 -710 4811 -747Q4751 -784 4673 -784Q4571 -784 4499 -741Q4426 -699 4399 -622L4136 -622L4183 -1490L5121 -1490L5121 -1256L4436 -1256L4408 -882L4410 -882Q4470 -944 4549 -974Q4627 -1005 4721 -1005Q4822 -1005 4911 -967Q4999 -930 5066 -861Q5132 -793 5170 -701Q5208 -609 5208 -500Q5208 -347 5140 -229Q5072 -112 4950 -45Q4828 22 4665 22Z';

  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var moving = !reduce && !!root.animate;
  var swarming = moving && html.getAttribute('data-splash') === 'swarm';
  var soundOn = true;
  try {
    soundOn = localStorage.getItem('hive.splash.sound') !== 'off';
  } catch (e) {}
  var appReady = false,
    animDone = false,
    connecting = false,
    leaving = false;
  var buzz = null;

  function leave() {
    if (leaving) return;
    leaving = true;
    if (buzz) buzz.stop(0.25);
    root.classList.add('out');
    setTimeout(function () {
      root.remove();
      html.removeAttribute('data-splash');
    }, OUT_MS + 20);
  }
  function maybeLeave() {
    if (appReady && animDone && !connecting) leave();
  }
  function finishAfter(ms) {
    setTimeout(function () {
      animDone = true;
      maybeLeave();
    }, ms);
  }

  var brand = markAndName();
  var status = el('p', 'status');
  brand.appendChild(status);
  root.appendChild(brand);

  document.addEventListener('hive:app-ready', function () {
    appReady = true;
    maybeLeave();
  });
  document.addEventListener('hive:app-connecting', function (e) {
    connecting = true;
    status.textContent = e.detail;
    setTimeout(function () {
      if (connecting) status.classList.add('in');
    }, CONNECTING_TEXT_MS);
  });
  document.addEventListener('hive:app-connected', function () {
    connecting = false;
    afterNextPaint(maybeLeave);
  });
  root.addEventListener('click', leave);
  setTimeout(leave, SAFETY_MS);

  var bees = swarming ? crowd() : [];
  var decoded = bees.map(function (bee) {
    return bee.img.decode ? bee.img.decode().catch(function () {}) : null;
  });
  if (moving) root.classList.add('waiting');

  capped(Promise.all(decoded), 500)
    .then(function () {
      return new Promise(afterNextPaint);
    })
    .then(function () {
      mark('hive:splash-painted');
      return capped(revealWindow(), 300);
    })
    .then(function () {
      requestAnimationFrame(start);
    });

  function start() {
    if (leaving) return;
    root.classList.remove('waiting');
    if (!moving) finishAfter(STILL_MS);
    else if (swarming) scatter();
    else {
      finishAfter(MARK_MS);
      assemble(0);
    }
  }

  function assemble(wait) {
    Array.prototype.forEach.call(root.querySelectorAll('.side'), function (side, i) {
      var angle = ((-54 + i * 72) * Math.PI) / 180;
      side.animate(
        [
          { opacity: 0, transform: 'translate(' + Math.cos(angle) * 9 + 'px,' + Math.sin(angle) * 9 + 'px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 380, delay: wait + i * 45, easing: EASE, fill: 'backwards' },
      );
    });
    root.querySelector('.word').animate(
      [
        { opacity: 0, transform: 'translateY(6px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 380, delay: wait + 220, easing: EASE, fill: 'backwards' },
    );
  }

  function crowd() {
    var W = window.innerWidth,
      H = window.innerHeight;
    var pitch = Math.max(64, Math.sqrt((W * H) / 90));
    var row = pitch * 0.82;
    var size = pitch * 2;
    var swarm = el('div', 'swarm');
    var out = [];
    for (var y = 0, r = 0; y < H + row; y += row, r++) {
      for (var x = r % 2 ? pitch / 2 : 0; x < W + pitch; x += pitch) {
        var cx = x + (Math.random() - 0.5) * pitch * 0.3;
        var cy = y + (Math.random() - 0.5) * row * 0.3;
        var bee = el('div', 'bee');
        var flip = Math.random() < 0.5 ? -1 : 1;
        bee.style.cssText = 'left:' + (cx - size / 2) + 'px;top:' + (cy - size * 0.45) + 'px;width:' + size + 'px';
        var body = img(Math.random() < 0.5 ? root.dataset.beeA : root.dataset.beeB);
        body.style.transform = 'scaleX(' + flip + ')';
        bee.appendChild(body);
        out.push({ el: bee, img: body, x: cx, y: cy, rot: (Math.random() - 0.5) * 70 });
      }
    }
    out
      .slice()
      .sort(function () {
        return Math.random() - 0.5;
      })
      .forEach(function (bee) {
        bee.el.style.transform = 'rotate(' + bee.rot + 'deg)';
        swarm.appendChild(bee.el);
      });
    root.appendChild(swarm);
    return out;
  }

  function scatter() {
    var midX = window.innerWidth / 2,
      midY = window.innerHeight / 2;
    var reach = Math.hypot(midX, midY);
    finishAfter(SWARM_MS);
    assemble(MIDDLE_CLEAR_MS);
    bees.forEach(function (bee) {
      var dx = bee.x - midX,
        dy = bee.y - midY;
      var near = Math.min(1, Math.hypot(dx, dy) / reach);
      var angle = Math.atan2(dy, dx) + (Math.random() - 0.5) * 0.5;
      var far = reach * 1.45;
      var at = function (x, y, rot, scale) {
        return 'translate(' + x + 'px,' + y + 'px) rotate(' + rot + 'deg) scale(' + scale + ')';
      };
      var wiggle = Math.random() < 0.5 ? -9 : 9;
      bee.el.animate(
        [
          { transform: at(0, 0, bee.rot, 1) },
          { transform: at(0, -3, bee.rot + wiggle, 1.03), offset: 0.35 },
          { transform: at(0, 2, bee.rot - wiggle, 1), offset: 0.7 },
          { transform: at(0, 0, bee.rot, 1) },
        ],
        { duration: CROWD_MS, easing: 'ease-in-out' },
      );
      bee.el.animate([{ transform: at(0, 0, bee.rot, 1) }, { transform: at(Math.cos(angle) * far, Math.sin(angle) * far, bee.rot + wiggle * 4, 1.25) }], {
        duration: FLIGHT_MS,
        delay: CROWD_MS + near * FLIGHT_SPREAD_MS,
        easing: EASE_IN,
        fill: 'forwards',
      });
    });
    if (soundOn) {
      buzz = beeBuzz(BUZZING_BEES);
      if (buzz) follow(performance.now());
    }
  }

  function follow(t0) {
    var W = window.innerWidth,
      H = window.innerHeight;
    var step = Math.floor(bees.length / BUZZING_BEES);
    requestAnimationFrame(function tick(now) {
      if (leaving) return;
      for (var i = 0; i < BUZZING_BEES; i++) {
        var r = bees[i * step].el.getBoundingClientRect();
        buzz.move(i, (r.left + r.width / 2) / W, (r.top + r.height / 2) / H, 1, now);
      }
      if (now - t0 < SWARM_MS - 300) requestAnimationFrame(tick);
      else buzz.stop(0.3);
    });
  }

  function markAndName() {
    var OUTER = pentagon(50);
    var INNER = pentagon(23.5);
    var box = el('div', 'brand');
    var pent = svg('0 0 100 96', 'mark');
    OUTER.forEach(function (point, i) {
      var next = (i + 1) % 5;
      var side = svgNode('path');
      side.setAttribute('class', 'side');
      side.setAttribute('d', 'M' + [point, OUTER[next], INNER[next], INNER[i]].join('L') + 'Z');
      pent.appendChild(side);
    });
    box.appendChild(pent);
    var word = svg('117 -1501 5091 1525', 'word');
    var path = svgNode('path');
    path.setAttribute('d', NAME_IN_INTER);
    word.appendChild(path);
    box.appendChild(word);
    return box;
  }
  function pentagon(radius) {
    return [0, 1, 2, 3, 4].map(function (i) {
      var a = ((-90 + i * 72) * Math.PI) / 180;
      return (50 + Math.cos(a) * radius).toFixed(2) + ' ' + (51 + Math.sin(a) * radius).toFixed(2);
    });
  }
  function svgNode(tag) {
    return document.createElementNS('http://www.w3.org/2000/svg', tag);
  }
  function svg(viewBox, cls) {
    var node = svgNode('svg');
    node.setAttribute('viewBox', viewBox);
    node.setAttribute('class', cls);
    return node;
  }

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
      return null;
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

  function capped(promise, ms) {
    return Promise.race([
      promise,
      new Promise(function (resolve) {
        setTimeout(resolve, ms);
      }),
    ]);
  }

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

  function mark(name) {
    try {
      performance.mark(name);
    } catch (e) {}
  }
})();
