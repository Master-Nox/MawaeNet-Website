/* ==========================================================================
   MawaeNet — private.js (home.mawae.net)
   Renders the 5 service cards (Kuma dropped per owner decision), wires the
   Discord handle copy, the top-bar controls (Public Site / Quality / Focus
   Sim — mirrors the public SPA pattern), and the ambient wall projection.
   The private sim runs ambient-only by default; Focus Sim opts into the same
   full sim exploration as mawae.net (pointer-events, veil fade, chrome fade,
   exit control).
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

  // Shared implementation: assets/js/escape.js (window.MawaeEscape), loaded
  // before this file in private/index.html.
  function esc(s) { return window.MawaeEscape(s); }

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

  /* ---------- private dashboard nest bias ----------
     Starter colony spawns in the open bottom-right slot (fx 0.78 / fy 0.70,
     screen fractions with fy measured from the TOP) instead of the buried
     viewport center. Same protocol constant the public MawaeSimBridge forwards
     (fy from TOP); the iframe bridge applies the bias whenever the spot is
     free, so the colony starts cleanly outside all 5 static service cards.
     NOTE: private/index.html does not load assets/js/sim-bridge.js, so the
     bias is posted directly from the onReady handler below. ---- */
  window.MAWAE_NEST_BIAS = { fx: 0.78, fy: 0.70 };

  /* ---------- focus / quality state ---------- */
  var frame = document.getElementById('sim-frame');
  var focusMode = false;
  var savedQ = 'auto';
  try { savedQ = localStorage.getItem('mawae-quality') || 'auto'; } catch (e) { /* private mode */ }

  function post(msg) {
    if (!frame || !frame.contentWindow) return;
    try { frame.contentWindow.postMessage(msg, '*'); } catch (e) { /* noop */ }
  }

  /* Reduced motion is an explicit user opt-in (localStorage 'mawae-reduced-
     motion'), NOT the OS prefers-reduced-motion media query — some browsers
     (e.g. Firefox on Android/Samsung) report reduce by default, which would
     silently freeze the ambient sim. Mirrors the public SPA's MawaeSimBridge. */
  var RM_KEY = 'mawae-reduced-motion';
  var userOptInRM = false;
  try { userOptInRM = localStorage.getItem(RM_KEY) === '1'; } catch (e) { /* private mode */ }
  function isReducedMotionOptIn() { return userOptInRM; }
  function toggleReducedMotion() {
    userOptInRM = !userOptInRM;
    try { localStorage.setItem(RM_KEY, userOptInRM ? '1' : '0'); } catch (e) { /* noop */ }
    post({ type: 'mawae:hello', reducedMotion: userOptInRM });
    return userOptInRM;
  }

  function setFocus(on) {
    focusMode = !!on;
    document.body.classList.toggle('focus-mode', focusMode);
    post({ type: 'mawae:mode', focus: focusMode });
    var label = document.getElementById('focus-label');
    var btn = document.getElementById('focus-toggle');
    if (label) label.textContent = focusMode ? 'Exit Focus' : 'Focus Sim';
    if (btn) btn.setAttribute('aria-pressed', focusMode ? 'true' : 'false');
    if (focusMode) post({ type: 'mawae:walls-clear' }); // explore: UI walls cleared
  }

  var focusBtn = document.getElementById('focus-toggle');
  if (focusBtn) focusBtn.addEventListener('click', function () { setFocus(!focusMode); });

  var exitBtn = document.getElementById('exit-focus');
  if (exitBtn) exitBtn.addEventListener('click', function () { setFocus(false); });

  // Esc exits focus (both parent-level and iframe Esc → mawae:exit-focus below).
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && focusMode) setFocus(false);
  });

  // Quality popover — same persisted choice as the public SPA ('mawae-quality').
  var qBtn = document.getElementById('quality-btn');
  var qPop = document.getElementById('quality-pop');
  var qValue = document.getElementById('quality-value');
  qValue.textContent = savedQ === 'low' ? 'Low' : savedQ === 'high' ? 'High' : 'Auto';
  qBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    var open = qPop.hidden;
    qPop.hidden = !open;
    qBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  qPop.addEventListener('click', function (e) {
    var opt = e.target.closest('.q-opt');
    if (!opt || opt.id === 'reduce-motion-opt') return; // handled separately
    savedQ = opt.getAttribute('data-q');
    qValue.textContent = opt.textContent;
    try { localStorage.setItem('mawae-quality', savedQ); } catch (err) { /* noop */ }
    qPop.hidden = true;
    qBtn.setAttribute('aria-expanded', 'false');
    post({ type: 'mawae:quality', q: savedQ, mobile: window.innerWidth < 768 });
  });

  // Reduce-motion opt-in menu item (explicit user choice; mirrors public SPA).
  var rmOpt = document.getElementById('reduce-motion-opt');
  function syncRmLabel(on) {
    if (!rmOpt) return;
    rmOpt.textContent = 'Reduce motion: ' + (on ? 'On' : 'Off');
    rmOpt.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  syncRmLabel(isReducedMotionOptIn());
  if (rmOpt) rmOpt.addEventListener('click', function (e) {
    e.stopPropagation();
    syncRmLabel(toggleReducedMotion());
  });
  document.addEventListener('click', function (e) {
    if (!qPop.hidden && !qPop.contains(e.target)) {
      qPop.hidden = true;
      qBtn.setAttribute('aria-expanded', 'false');
    }
  });

  /* ---------- ambient wall projection ---------- */
  var INSET = 4;
  function collectRects() {
    var rects = [];
    var els = document.querySelectorAll('[data-sim-wall="static"]');
    for (var i = 0; i < els.length; i++) {
      var r = els[i].getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      rects.push({ x: r.left + INSET, y: r.top + INSET, w: r.width - INSET * 2, h: r.height - INSET * 2 });
    }
    return rects;
  }
  function canProject() {
    return window.innerWidth >= 768 && window.scrollY < 24 && !focusMode;
  }
  function pushWalls() {
    if (canProject()) post({ type: 'mawae:walls', rects: collectRects() });
    else post({ type: 'mawae:walls-clear' });
  }
  window.addEventListener('scroll', function () {
    if (canProject()) pushWalls();
    else post({ type: 'mawae:walls-clear' });
  }, { passive: true });
  window.addEventListener('resize', function () {
    clearTimeout(pushWalls._t);
    pushWalls._t = setTimeout(function () { if (canProject()) pushWalls(); }, 150);
  });

  window.addEventListener('message', function (e) {
    if (e.source !== frame.contentWindow) return;
    var d = e.data;
    if (!d || typeof d.type !== 'string') return;
    if (d.type === 'mawae:ready') {
      // Bias first, then mode/quality, then walls — mirrors the public bridge.
      post({ type: 'mawae:nest-bias', fx: window.MAWAE_NEST_BIAS.fx, fy: window.MAWAE_NEST_BIAS.fy });
      post({ type: 'mawae:hello', reducedMotion: isReducedMotionOptIn() });
      post({ type: 'mawae:mode', focus: focusMode });
      post({ type: 'mawae:quality', q: savedQ, mobile: window.innerWidth < 768 });
      setTimeout(pushWalls, 300);
    } else if (d.type === 'mawae:exit-focus') {
      setFocus(false); // Esc pressed inside the iframe
    }
  });

  // Forward the persisted quality choice as soon as the pump is wired; the
  // sim sends mawae:ready shortly after load, which re-asserts everything.
  post({ type: 'mawae:quality', q: savedQ, mobile: window.innerWidth < 768 });
})();