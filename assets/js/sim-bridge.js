/* ==========================================================================
   MawaeNet — sim-bridge.js (parent side)
   Controls the persistent sim iframe:
   - focus/ambient mode switching (pointer-events, veil, chrome, wall clear)
   - ambient ~30fps cap is enforced inside the iframe bridge (additive rAF gate)
   - reduced-motion freeze (single static frame + paused stepping)
   - wall projection: observes [data-sim-wall="static"] rects (ResizeObserver +
     route mount + scroll + resize) and postMessages viewport-px rect arrays to
     the iframe. Only on the landing route, viewport ≥768px, scrollY < 24.
   Exposes window.MawaeSimBridge.
   ========================================================================== */
(function () {
  'use strict';

  var frame = document.getElementById('sim-frame');
  var focusMode = false;

  /* ---- reduced motion: explicit user opt-in only ----
     The ambient sim must NOT freeze just because a browser/OS reports
     prefers-reduced-motion (e.g. Firefox on Android/Samsung defaults to
     reduce). Freezing is reserved for users who explicitly opt in via the
     'mawae-reduced-motion' localStorage flag (toggled from the topbar menu). */
  var RM_KEY = 'mawae-reduced-motion';
  var userOptInRM = false;
  try { userOptInRM = localStorage.getItem(RM_KEY) === '1'; }
  catch (e) { /* private mode — keep default false */ }
  var reducedMotion = userOptInRM;
  if (window.matchMedia) {
    var rmQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    var onRM = function (e) {
      // OS-level change alone does not freeze the ambient sim; only the
      // explicit localStorage opt-in does.
      post({ type: 'mawae:hello', reducedMotion: reducedMotion });
    };
    if (rmQuery.addEventListener) rmQuery.addEventListener('change', onRM);
    else if (rmQuery.addListener) rmQuery.addListener(onRM);
  }

  // Carry-over fix c: project walls INSET 4px under the card edge (not 6px
  // outside), so the sim's gray wall ring hides beneath the card instead of
  // forming a visible "gray crust" around it. Physics still blocks ants at
  // the card perimeter.
  var WALL_INSET = 4;
  var currentRoute = '/';
  // Private dashboard bias: when the parent page opts in via
  // window.MAWAE_NEST_BIAS = {fx, fy} (screen fractions, fy measured from the
  // TOP — e.g. {fx: 0.78, fy: 0.70} for the open bottom-right slot),
  // relocateNestIfNeeded in the iframe bridge applies it whenever the spot is
  // free, even when the default center spawn is not buried by a card.
  // Read at load and forwarded to the iframe on ready.
  var nestBias = (window.MAWAE_NEST_BIAS &&
    typeof window.MAWAE_NEST_BIAS.fx === 'number' &&
    typeof window.MAWAE_NEST_BIAS.fy === 'number')
    ? { fx: window.MAWAE_NEST_BIAS.fx, fy: window.MAWAE_NEST_BIAS.fy } : null;

  function post(msg) {
    if (!frame || !frame.contentWindow) return;
    try { frame.contentWindow.postMessage(msg, '*'); } catch (e) { /* noop */ }
  }

  /* ---- focus / ambient ---- */
  function setFocus(on) {
    focusMode = !!on;
    document.body.classList.toggle('focus-mode', focusMode);
    post({ type: 'mawae:mode', focus: focusMode });
    document.dispatchEvent(new CustomEvent('mawae:focus-change', {
      detail: { focus: focusMode }
    }));
    if (focusMode) {
      post({ type: 'mawae:walls-clear' }); // UI walls cleared while exploring
    } else {
      pushWalls(); // re-project landing cards when returning to ambient
    }
  }

  function toggleFocus() { setFocus(!focusMode); }

  /* ---- wall projection ---- */
  // Guarded per ADVICE pitfall #3: only the landing route, viewport ≥768px,
  // scrollY < 24, and never in focus mode. Scrolling content is not a wall.
  function canProject() {
    return currentRoute === '/' &&
      window.innerWidth >= 768 &&
      window.scrollY < 24 &&
      !focusMode &&
      !reducedMotion;
  }

  function collectWallRects() {
    var els = document.querySelectorAll('[data-sim-wall="static"]');
    var rects = [];
    for (var i = 0; i < els.length; i++) {
      var r = els[i].getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      rects.push({
        x: r.left + WALL_INSET,
        y: r.top + WALL_INSET,
        w: r.width - WALL_INSET * 2,
        h: r.height - WALL_INSET * 2
      });
    }
    return rects;
  }

  function pushWalls() {
    if (canProject()) {
      post({ type: 'mawae:walls', rects: collectWallRects() });
    } else {
      post({ type: 'mawae:walls-clear' }); // no ghost walls off-route
    }
  }

  // ResizeObserver on every static card so layout changes re-project.
  // Re-attached on every route change (cards are replaced per route).
  var wallObserver = null;
  function attachWallObserver() {
    if (!wallObserver) return;
    var els = document.querySelectorAll('[data-sim-wall="static"]');
    for (var i = 0; i < els.length; i++) wallObserver.observe(els[i]);
  }
  if (typeof ResizeObserver !== 'undefined') {
    wallObserver = new ResizeObserver(function () {
      clearTimeout(pushWalls._t);
      pushWalls._t = setTimeout(pushWalls, 60);
    });
    attachWallObserver();
  }

  /* ---- iframe readiness + message pump ---- */
  function onReady() {
    post({ type: 'mawae:hello', reducedMotion: reducedMotion });
    post({ type: 'mawae:mode', focus: focusMode });
    if (nestBias) post({ type: 'mawae:nest-bias', fx: nestBias.fx, fy: nestBias.fy });
    // The sim just (re)loaded — re-project landing-card walls after settle.
    setTimeout(pushWalls, 300);
  }

  window.addEventListener('message', function (e) {
    if (!frame || e.source !== frame.contentWindow) return;
    var d = e.data;
    if (!d || typeof d.type !== 'string') return;
    if (d.type === 'mawae:ready') { onReady(); return; }
    if (d.type === 'mawae:exit-focus') { setFocus(false); return; } // Esc inside iframe
    // NOTE: quality is parent→iframe only (mawae:quality); no sim→parent flow needed.
  });

  function setQuality(q) {
    post({ type: 'mawae:quality', q: q, mobile: window.innerWidth < 768 });
  }

  /* ---- resize / scroll → re-project walls ---- */
  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(pushWalls, 150);
  });
  window.addEventListener('scroll', function () {
    // Only project when near top (ADVICE pitfall #3: scrollY < 24).
    if (window.scrollY < 24) pushWalls();
    else post({ type: 'mawae:walls-clear' });
  }, { passive: true });

  window.MawaeSimBridge = {
    setFocus: setFocus,
    toggleFocus: toggleFocus,
    isFocus: function () { return focusMode; },
    pushWalls: pushWalls,
    setRoute: function (p) {
      currentRoute = p;
      attachWallObserver(); // cards are replaced per route
      pushWalls();
    },
    setQuality: setQuality,
    /* Reduced motion is an explicit user opt-in (localStorage), NOT the OS
       media query. toggleReducedMotion flips the flag, re-sends hello and
       returns the new state so the UI can update its label. Read the current
       state via isReducedMotionOptIn() — a plain property would be frozen at
       load time. */
    toggleReducedMotion: function () {
      userOptInRM = !userOptInRM;
      reducedMotion = userOptInRM;
      try {
        localStorage.setItem(RM_KEY, userOptInRM ? '1' : '0');
      } catch (e) { /* private mode — flag is not persisted */ }
      post({ type: 'mawae:hello', reducedMotion: reducedMotion });
      return reducedMotion;
    },
    isReducedMotionOptIn: function () { return reducedMotion; }
  };
})();