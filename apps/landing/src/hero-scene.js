(function () {
  'use strict';

  var scene = document.querySelector('.scene');
  if (!scene) return;

  var hive = scene.querySelector('.scene-hive');
  var sparks = scene.querySelector('.scene-sparks');
  var dots = sparks.querySelectorAll('i');
  var bees = scene.querySelectorAll('.scene-bee');
  var motion = window.matchMedia('(prefers-reduced-motion: reduce)');

  var CYCLE = 14600;
  var FLIGHT = 0.82;
  var SETTLE = 300;
  var TAU = 2 * Math.PI;
  // Direction, width, lift, drift across the far side, and hover strength.
  var routes = [
    [-1, 0.94, 0.77, 0.2, 0.62],
    [1, 0.88, 0.96, 0.16, 0.48],
    [1, 0.71, 0.53, -0.29, 0.68],
    [-1, 0.77, 0.92, -0.28, 0.4],
    [1, 0.99, 0.67, 0.24, 0.54],
  ];
  var scatter = [
    [-15, -7],
    [-5, -16],
    [9, -13],
    [16, -3],
  ];

  var onScreen = !window.IntersectionObserver;
  var frameId = null;
  var lastTime = null;
  var clock = 0;
  var lastArrival = -Infinity;
  var width, height, count, holeX, holeY, beeWidth, beeHeight, reach, lift;
  var settling = false;

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function smooth(value) {
    value = clamp(value, 0, 1);
    return value * value * (3 - 2 * value);
  }

  function measure() {
    width = scene.clientWidth;
    height = scene.clientHeight;
    count = width <= 640 ? 3 : 5;

    // Read the layout boxes, which stay fixed while the hive and bees transform.
    holeX = width / 2 - hive.offsetWidth * 0.016;
    holeY = hive.offsetTop + hive.offsetHeight * 0.775;
    beeWidth = bees[0].offsetWidth;
    beeHeight = bees[0].offsetHeight;
    reach = Math.min(width * (count === 3 ? 0.29 : 0.24), hive.offsetWidth * 1.9);
    lift = Math.max(0, Math.min(hive.offsetHeight * 1.06, holeY - height * 0.45 - beeHeight * 0.65));

    // Match the cover crop and 50% / 63% object position in the stylesheet.
    var cover = Math.max(width / 1536, height / 1024);
    var plateWidth = 1536 * cover;
    var plateHeight = 1024 * cover;
    scene.style.setProperty('--sun-x', (width - plateWidth) * 0.5 + plateWidth * 0.475 + 'px');
    scene.style.setProperty('--sun-y', (height - plateHeight) * 0.63 + plateHeight * 0.44 + 'px');

    if (!motion.matches && width && height) draw();
    updatePlayback();
  }

  var faces = [];
  function draw() {
    for (var i = 0; i < count; i++) {
      var bee = bees[i];
      var phase = (clock / CYCLE + (i + 0.5) / count) % 1;
      var progress = Math.min(phase / FLIGHT, 1);
      var envelope = smooth(progress / 0.11) * smooth((1 - progress) / 0.13);
      var route = routes[i];
      // Ease into a hover on the outbound turn and use the orbit tangent to steer.
      var angle = TAU * progress - route[4] * (1 - Math.cos(TAU * progress));
      var sine = Math.sin(angle);
      var cosine = Math.cos(angle);
      var farSide = (1 - cosine) / 2;
      var span = route[0] * route[1];
      var rise = lift * route[2];
      var x = holeX + reach * (span * sine + route[3] * farSide);
      var y = holeY - rise * farSide;
      var turn = span * cosine + (route[3] * sine) / 2;
      // Flip facing at once (with hysteresis) instead of squeezing scaleX through 0: a 2D sprite seen
      // edge-on looks like paper. A short squash-and-stretch hides the flip.
      var st = faces[i] || (faces[i] = { dir: turn < 0 ? -1 : 1, at: -1e9 });
      if (turn * st.dir < -0.06) {
        st.dir = -st.dir;
        st.at = clock;
      }
      var since = (clock - st.at) / 180;
      var pop = since < 1 ? Math.sin(since * Math.PI) * 0.14 : 0;
      var yaw = st.dir * (1 - pop);
      var bank = clamp(Math.atan2((-rise * sine) / 2, Math.abs(reach * turn)) * 27, -12, 12) * yaw;
      var depth = 1.1 - 0.4 * farSide;
      var scale = (0.08 + 0.92 * envelope) * depth;
      var bob = Math.sin(clock / 245 + i * 2.1) * beeHeight * 0.035 * envelope;

      bee.style.opacity = clamp(envelope * 2, 0, 1);
      bee.style.zIndex = cosine < 0 ? 1 : 3;
      bee.style.transform = 'translate3d(' + (x - beeWidth / 2) + 'px,' + (y + bob - beeHeight / 2) + 'px,0) rotate(' + bank + 'deg) scale(' + scale * yaw + ',' + scale * (1 + pop * 0.5) + ')';
    }
    drawArrival();
  }

  function drawArrival() {
    var progress = (clock - lastArrival) / SETTLE;
    if (progress >= 1) {
      if (settling) {
        hive.style.transform = '';
        sparks.style.opacity = '';
        settling = false;
      }
      return;
    }

    settling = true;
    var squash = 0.03 * Math.sin(Math.PI * progress) * Math.cos(Math.PI * progress) * 2;
    hive.style.transform = 'scale(' + (1 + squash) + ',' + (1 - squash) + ')';
    sparks.style.opacity = smooth(progress / 0.13) * (1 - smooth(progress));
    var spread = smooth(progress);
    for (var i = 0; i < dots.length; i++) {
      dots[i].style.transform = 'translate3d(' + scatter[i][0] * spread + 'px,' + scatter[i][1] * spread + 'px,0) scale(' + (1 - spread * 0.65) + ')';
    }
  }

  function frame(now) {
    if (lastTime !== null) {
      var previous = clock;
      clock += Math.min(now - lastTime, 50);
      for (var i = 0; i < count; i++) {
        var offset = (i + 0.5) / count - FLIGHT;
        if (Math.floor(clock / CYCLE + offset) > Math.floor(previous / CYCLE + offset)) {
          lastArrival = clock;
        }
      }
    }
    lastTime = now;
    draw();
    frameId = window.requestAnimationFrame(frame);
  }

  function updatePlayback() {
    var run = onScreen && !document.hidden && !motion.matches && width > 0 && height > 0;
    scene.classList.toggle('scene-running', run);

    if (run && frameId === null) {
      frameId = window.requestAnimationFrame(frame);
    } else if (!run && frameId !== null) {
      window.cancelAnimationFrame(frameId);
      frameId = null;
      lastTime = null;
    }
  }

  function updateMotion() {
    scene.classList.toggle('scene-flight', !motion.matches);
    if (motion.matches) {
      for (var i = 0; i < bees.length; i++) {
        bees[i].style.transform = '';
        bees[i].style.opacity = '';
        bees[i].style.zIndex = '';
      }
      lastArrival = -Infinity;
      drawArrival();
    }
    measure();
  }

  document.addEventListener('visibilitychange', updatePlayback);
  if (motion.addEventListener) motion.addEventListener('change', updateMotion);
  else if (motion.addListener) motion.addListener(updateMotion);

  if (window.ResizeObserver) {
    new window.ResizeObserver(measure).observe(scene);
  } else {
    window.addEventListener('resize', measure);
  }

  if (window.IntersectionObserver) {
    new window.IntersectionObserver(function (entries) {
      onScreen = entries[0].isIntersecting;
      updatePlayback();
    }).observe(scene);
  }
  updateMotion();
})();
