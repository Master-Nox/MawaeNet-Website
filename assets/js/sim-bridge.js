/* ==========================================================================
   MawaeNet — sim-bridge.js
   Parent-side controller for the persistent sim iframe:
   - focus/ambient mode switching (pointer-events, veil, chrome)
   - ambient frame cap (~30fps) vs full rate in focus
   - reduced-motion freeze (single static frame + paused stepping)
   - wall projection postMessage channel (rects → iframe bridge script)
   Exposes window.MawaeSimBridge.
   ========================================================================== */
(function () {
  'use strict';

  var frame = document.getElementById('sim-frame');
  var ready = false;
  var focusMode = false;
  var reducedMotion = window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var AMBIENT_FPS = 30;
  var lastSend = 0;

  function post(msg) {
    if (!frame || !frame.contentWindow) return;
    try { frame.contentWindow.postMessage(msg, '*'); } catch (e) { /* noop */ }
  }

  /* ---- focus / ambient ---- */
  function setFocus(on) {
    focusMode = !!on;
    document.body.classList.toggle('focus-mode', focusMode);
    // Let the iframe know: input gating + fps cap + chrome.
    post({ type: 'mawae:mode', focus: focusMode });
    // Announce to the page (app.js updates toggle label/dot).
    document.dispatchEvent(new CustomEvent('mawae:focus-change', {
      detail: { focus: focusMode }
    }));
    if (focusMode) {
      // Walls are hidden/cleared in focus mode per spec.
      post({ type: 'mawae:walls-clear' });
    } else {
      pushWalls(); // re-project landing cards when returning to ambient
    }
  }

  function toggleFocus() { setFocus(!focusMode); }

  /* ---- wall projection ---- */
  // Collect DOM rects of [data-sim-wall="static"], expand by margin, post them.
  var WALL_MARGIN = 8; // px (spec: 6–8px ≈ 1 sim cell)

  function collectWallRects() {
    var els = document.querySelectorAll('[data-sim-wall="static"]');
    var rects = [];
    for (var i = 0; i < els.length; i++) {
      var r = els[i].getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      rects.push({
        x: r.left - WALL_MARGIN,
        y: r.top - WALL_MARGIN,
        w: r.width + WALL_MARGIN * 2,
        h: r.height + WALL_MARGIN * 2
      });
    }
    return rects;
  }

  function pushWalls() {
    if (focusMode) return; // focus mode keeps sim clean
    var rects = collectWallRects();
    post({ type: 'mawae:walls', rects: rects });
  }

  /* ---- ambient fps cap ---- */
  // The sim's own rAF loop runs inside the iframe. We throttle by telling the
  // sim to step at ≤30fps: it exposes togglePause + a frame-skip hook via the
  // additive bridge (sim/sim.html). Here we simply relay mode changes; the
  // iframe bridge handles actual frame pacing.
  setInterval(function () {
    if (!ready || focusMode || reducedMotion) return;
    // Heartbeat keeps the sim awake; the iframe bridge does the actual skip.
    post({ type: 'mawae:tick', t: Date.now() });
  }, 1000 / AMBIENT_FPS);

  /* ---- iframe readiness + message pump ---- */
  function onReady() {
    ready = true;
    post({ type: 'mawae:hello', reducedMotion: reducedMotion });
    post({ type: 'mawae:mode', focus: focusMode });
  }

  window.addEventListener('message', function (e) {
    if (!frame || e.source !== frame.contentWindow) return;
    var d = e.data;
    if (!d || d.type !== 'mawae:ready') return;
    onReady();
  });

  /* ---- resize / scroll → re-project walls ---- */
  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(pushWalls, 150);
  });
  window.addEventListener('scroll', function () {
    // Only project when near top (ADVICE pitfall #3: scrollY < 24).
    if (window.scrollY < 24) pushWalls();
  }, { passive: true });

  window.MawaeSimBridge = {
    setFocus: setFocus,
    toggleFocus: toggleFocus,
    isFocus: function () { return focusMode; },
    pushWalls: pushWalls,
    reducedMotion: reducedMotion
  };
})();