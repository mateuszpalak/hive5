// Hero loop playback: plays only while the hero is on screen, the tab is visible and motion is allowed.
(function () {
  var box = document.querySelector('.hero-media');
  var video = box && box.querySelector('video');
  if (!video) return;
  var motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var onScreen = true;

  function update() {
    var play = onScreen && !document.hidden && !motion.matches;
    if (play) {
      var p = video.play();
      if (p && p.catch) p.catch(function () {}); // autoplay refused (e.g. power saving): the poster stays
    } else {
      video.pause();
    }
  }

  video.addEventListener('playing', function () {
    box.classList.add('is-playing');
  });
  // the sources are attached after page load (hero-video.html): decide again once they start loading
  video.addEventListener('loadstart', update);
  document.addEventListener('visibilitychange', update);
  if (motion.addEventListener)
    motion.addEventListener('change', function () {
      if (motion.matches) box.classList.remove('is-playing');
      else if (video.querySelector('source[data-src]')) {
        video.querySelectorAll('source[data-src]').forEach(function (s) {
          s.setAttribute('src', s.getAttribute('data-src'));
          s.removeAttribute('data-src');
        });
        video.load();
      }
      update();
    });
  if (window.IntersectionObserver) {
    new window.IntersectionObserver(function (entries) {
      onScreen = entries[0].isIntersecting;
      update();
    }).observe(box);
  }
  update();
})();
