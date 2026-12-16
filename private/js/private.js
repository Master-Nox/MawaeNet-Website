/* ==========================================================================
   MawaeNet — private.js (home.mawae.net)
   Renders the 5 service cards (Kuma dropped per owner decision) and wires
   the Discord handle copy. Sim runs ambient-only; no focus toggle here.
   ========================================================================== */
(function () {
  'use strict';

  var SERVICES = [
    { title: 'Actual Budget', url: 'https://budget.mawae.net', icon: 'actual.webp',
      desc: 'Privately Manage your Finances' },
    { title: 'Immich', url: 'https://immich.mawae.net', icon: 'immich.webp',
      desc: 'Backup, Organize, and Share Photos' },
    { title: 'Jellyfin', url: 'https://jellyfin.mawae.net', icon: 'jellyfin.webp',
      desc: 'Anime, Movies and TV' },
    { title: 'Karakeep', url: 'https://karakeep.mawae.net', icon: 'karakeep.webp',
      desc: 'Save and Tag Bookmarks for Later' },
    { title: 'OmniTools', url: 'https://omni.mawae.net', icon: 'omnitools.webp',
      desc: 'A Collection of Tools for Images, Videos, PDFs, Text, etc' }
  ];

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  var grid = document.getElementById('svc-grid');
  grid.innerHTML = SERVICES.map(function (s) {
    return '<a class="svc" href="' + esc(s.url) + '" rel="noopener noreferrer" data-sim-wall="static">' +
      '<span class="arrow" aria-hidden="true">↗</span>' +
      '<span class="icon-frame"><img src="/private/assets/images/' + esc(s.icon) + '" alt="" width="48" height="48"></span>' +
      '<h3>' + esc(s.title) + '</h3>' +
      '<p>' + esc(s.desc) + '</p>' +
      '</a>';
  }).join('');

  var handle = document.getElementById('handle');
  function copyHandle() {
    var t = '@masternox';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(function () {
        var orig = handle.textContent;
        handle.textContent = 'Copied';
        handle.style.color = 'var(--status-success)';
        setTimeout(function () { handle.textContent = orig; handle.style.color = ''; }, 1200);
      });
    }
  }
  handle.addEventListener('click', copyHandle);
  handle.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); copyHandle(); }
  });

  /* Ambient wall projection for the service cards (same pattern as the
     public SPA: inset 4px under card edges, only near scroll top, desktop). */
  var frame = document.getElementById('sim-frame');
  var INSET = 4;
  function pushWalls() {
    if (!frame || !frame.contentWindow) return;
    var rects = [];
    var els = document.querySelectorAll('[data-sim-wall="static"]');
    for (var i = 0; i < els.length; i++) {
      var r = els[i].getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      rects.push({ x: r.left + INSET, y: r.top + INSET, w: r.width - INSET * 2, h: r.height - INSET * 2 });
    }
    try { frame.contentWindow.postMessage({ type: 'mawae:walls', rects: rects }, '*'); } catch (e) { /* noop */ }
  }
  function canProject() {
    return window.innerWidth >= 768 && window.scrollY < 24;
  }
  window.addEventListener('scroll', function () {
    if (canProject()) pushWalls();
    else { try { frame.contentWindow.postMessage({ type: 'mawae:walls-clear' }, '*'); } catch (e) { /* noop */ } }
  }, { passive: true });
  window.addEventListener('resize', function () {
    clearTimeout(pushWalls._t);
    pushWalls._t = setTimeout(function () { if (canProject()) pushWalls(); }, 150);
  });
  window.addEventListener('message', function (e) {
    if (e.source !== frame.contentWindow) return;
    if (e.data && e.data.type === 'mawae:ready') setTimeout(pushWalls, 300);
  });
})();