/* ==========================================================================
   MawaeNet — additive page bridge (appended to sim/sim.html before </body>)
   Never modifies the sim above. Talks to the parent page via postMessage and
   reuses existing internals only:
   - paintWallStroke/eraseWallStroke (screen-px strokes into wallGrid)
   - screenToSim (camera inverse) for rect containment checks
   - deleteColony/placeColony to relocate the starter nest out of a projected
     card rect (ADVICE pitfall #2 — relocation happens when wall rects arrive,
     because the colony is created during the sim's synchronous init)
   - additive rAF gate for the ambient ~30fps cap (DESIGN-SPEC §5.4)
   - togglePause for prefers-reduced-motion freeze
   ========================================================================== */
(function () {
  'use strict';
  var W = window.smokeWorld;
  var isFallback = !!(W && W.fallback);
  var hasWalls = !isFallback && !!(W && W.paintWallStroke);
  // Canonical default smoke drift speed, read once from the sim config (S.CFG)
  // so freeze()/unfreeze() never drift from config.js's own default.
  var defaultWaveSpeed = (W && W.cfg && typeof W.cfg.waveSpeed === 'number') ? W.cfg.waveSpeed : 0;
  var focus = false;
  var frozen = false;
  var lastWalls = [];        // parent screen-space rects [{x,y,w,h}]
  var nestMoved = false;
  var nestBias = null;       // parent-supplied preferred spawn {fx, fy}
                             // (screen fractions, fy measured from the TOP)

  /* ---------- starter-nest relocation (ADVICE pitfall #2) ---------- */
  function homeScreenPx() {
    var col = W.colonies && W.colonies[0];
    if (!col || !W.simToScreen) return null;
    return W.simToScreen(col.home.x, col.home.y);
  }
  function rectHitsSimPt(rect, sx, sy) {
    if (!W.screenToSim) return false;
    var tl = W.screenToSim(rect.x, rect.y);
    var br = W.screenToSim(rect.x + rect.w, rect.y + rect.h);
    var x0 = Math.min(tl[0], br[0]), x1 = Math.max(tl[0], br[0]);
    var y0 = Math.min(tl[1], br[1]), y1 = Math.max(tl[1], br[1]);
    return sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1;
  }
  function spotFree(px, py, rects) {
    for (var r = 0; r < rects.length; r++) {
      var rc = rects[r];
      if (px >= rc.x && px <= rc.x + rc.w && py >= rc.y && py <= rc.y + rc.h) return false;
    }
    return true;
  }
  function relocateNestIfNeeded(rects) {
    if (nestMoved || !hasWalls) return;
    var home = homeScreenPx();
    if (!home) return;
    var vw = window.innerWidth, vh = window.innerHeight;
    // Parent-supplied bias (private dashboard open slot 6): apply it whenever
    // the bias spot is free, even when the default center spawn is not buried
    // (the private grid leaves the center in the card gutter).
    if (nestBias) {
      var bpx = nestBias.fx * vw, bpy = nestBias.fy * vh;
      if (spotFree(bpx, bpy, rects || []) && W.deleteColony(home[0], home[1]) && W.placeColony(bpx, bpy)) {
        nestMoved = true;
        return;
      }
    }
    var simPt = W.screenToSim(home[0], home[1]);
    var buried = false;
    for (var i = 0; i < rects.length; i++) {
      if (rectHitsSimPt(rects[i], simPt[0], simPt[1])) { buried = true; break; }
    }
    if (!buried) return;
    // Move the colony to the first candidate spot outside every rect.
    // Spot fractions are measured from the TOP (fy), same convention as the
    // parent-supplied nest bias and private.js — do not flip the y axis here.
    var spots = [[0.16, 0.22], [0.84, 0.24], [0.16, 0.80], [0.84, 0.80], [0.5, 0.10], [0.5, 0.92]];
    for (var s = 0; s < spots.length; s++) {
      var px = spots[s][0] * vw, py = spots[s][1] * vh;
      if (!spotFree(px, py, rects || [])) continue;
      if (W.deleteColony(home[0], home[1]) && W.placeColony(px, py)) { nestMoved = true; return; }
    }
  }

  /* ---------- wall projection (hollow 1-cell border ring, §4.3 rule 4) ---------- */
  function strokeRing(rect, fn) {
    var x0 = rect.x, y0 = rect.y, x1 = rect.x + rect.w, y1 = rect.y + rect.h;
    // Overshoot each edge 4px past the corner so adjacent strokes overlap and
    // no gap is left at the corners (thin brush ≈ 4px radius).
    var o = 4;
    fn(x0 - o, y0, x1 + o, y0);   // top edge
    fn(x0 - o, y1, x1 + o, y1);   // bottom edge
    fn(x0, y0 - o, x0, y1 + o);   // left edge
    fn(x1, y0 - o, x1, y1 + o);   // right edge
    // Fill the interior so the wall reads as a solid block, not a thin ring.
    // Horizontal strokes every ~6px; the 4px brush radius covers the gaps.
    for (var fy = y0 + 3; fy < y1; fy += 6) {
      fn(x0 + 2, fy, x1 - 2, fy);
    }
  }
  // UI walls use a ~1-cell-thin brush (spec §4.3 rule 4): the default brush is
  // 18px wide, which would fuse adjacent card rings across the 24px grid gap.
  // brushRadiusCells is read live by paintWallStroke/eraseWallStroke from CFG,
  // so we thin it for the duration of a stroke and restore it immediately.
  function withThinBrush(fn) {
    var saved = W.cfg.sim.brushRadiusCells;
    W.cfg.sim.brushRadiusCells = 0.67; // 0.67 * cellSize(8) * 0.75 ≈ 4px ≈ 1 wall cell
    try { fn(); } finally { W.cfg.sim.brushRadiusCells = saved; }
  }
  function clearWalls() {
    if (!hasWalls || !lastWalls.length) { lastWalls = []; return; }
    withThinBrush(function () {
      for (var i = 0; i < lastWalls.length; i++) strokeRing(lastWalls[i], W.eraseWallStroke);
    });
    lastWalls = [];
  }
  function paintWalls(rects) {
    if (!hasWalls) return;
    relocateNestIfNeeded(rects || []);
    clearWalls();
    if (!rects || !rects.length) return;
    lastWalls = rects.slice();
    withThinBrush(function () {
      for (var i = 0; i < rects.length; i++) strokeRing(rects[i], W.paintWallStroke);
    });
  }

  /* ---------- ambient fps cap: additive rAF gate (reschedules, never drops) ---------- */
  var rafWrapped = false;
  var ambientMs = 1000 / 30;
  function wrapRaf() {
    if (rafWrapped || typeof window.requestAnimationFrame !== 'function') return;
    rafWrapped = true;
    var orig = window.requestAnimationFrame.bind(window);
    var last = 0;
    window.requestAnimationFrame = function (cb) {
      return orig(function tick(t) {
        if (focus || frozen || (t - last) >= ambientMs) { last = t; cb(t); }
        else orig(tick); // keep the loop alive at capped rate
      });
    };
  }

  /* ---------- focus / ambient ---------- */
  function setFocus(on) {
    focus = !!on;
    document.body.classList.toggle('mawae-focus', focus);
    if (focus) clearWalls(); // UI walls cleared while exploring the sim
    else if (W && W.resetCamera) W.resetCamera(); // snap back to default view on exit
  }

  /* ---------- reduced motion: one static frame, stepping paused ---------- */
  function freeze() {
    if (frozen) return;
    frozen = true;
    if (W && W.togglePause) W.togglePause(true);
    if (W && W.cfg) W.cfg.waveSpeed = 0;
  }
  /* Unfreeze: resume stepping and restore the canonical drift speed captured
     from config.js at load. Called when the parent posts mawae:hello with
     reducedMotion:false, so the "Reduce motion" opt-in toggle is reversible. */
  function unfreeze() {
    if (!frozen) return;
    frozen = false;
    if (W && W.togglePause) W.togglePause(false);
    if (W && W.cfg) W.cfg.waveSpeed = defaultWaveSpeed;
  }

  /* ---------- message pump ----------
     The sim is embedded ONLY same-origin (mawae.net / home.mawae.net parent),
     so reject any message whose origin differs — a hostile embed otherwise
     drives walls/focus/quality from any origin. */
  window.addEventListener('message', function (e) {
    if (e.origin !== window.location.origin) return;
    var d = e.data;
    if (!d || typeof d.type !== 'string') return;
    switch (d.type) {
      case 'mawae:hello':
        if (d.reducedMotion) freeze();
        else unfreeze(); // reversible: reduced-motion opt-in turned off
        break;
      case 'mawae:mode':
        setFocus(d.focus);
        break;
      case 'mawae:walls':
        if (!focus && !frozen) paintWalls(d.rects);
        break;
      case 'mawae:walls-clear':
        clearWalls();
        break;
      case 'mawae:quality':
        applyQuality(d.q, d.mobile);
        break;
      case 'mawae:nest-bias':
        if (typeof d.fx === 'number' && typeof d.fy === 'number') {
          nestBias = { fx: d.fx, fy: d.fy };
        }
        break;
    }
  });

  /* ---------- quality (DESIGN-SPEC §5.3): pixel density + fps ----------
     auto  = desktop 30fps cap @ pixelSize 6; mobile (<768px) auto-reduced
             (pixelSize 9, 20–24fps cap) unless user picked low/high.
     low   = pixelSize 10, 30fps cap.  high = pixelSize 6, full rAF rate. */
  function applyQuality(q, mobile) {
    var ps, cap;
    if (q === 'low') { ps = 10; cap = 30; }
    else if (q === 'high') { ps = 6; cap = 0; }
    else if (mobile) { ps = 9; cap = 22; }
    else { ps = 6; cap = 30; }
    if (W.cfg) {
      if (W.cfg.pixelSize !== ps) {
        W.cfg.pixelSize = ps;
        if (typeof W.resize === 'function') W.resize();
        else window.dispatchEvent(new Event('resize'));
      }
    }
    ambientMs = cap > 0 ? 1000 / cap : 0;
  }

  /* Esc while the iframe holds focus (focus mode) → ask parent to exit. */
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && focus) {
      try { window.parent.postMessage({ type: 'mawae:exit-focus' }, '*'); } catch (err) { /* noop */ }
    }
  });

  /* ---------- boot ---------- */
  function boot() {
    wrapRaf();
    try { window.parent.postMessage({ type: 'mawae:ready', fallback: isFallback }, '*'); }
    catch (e) { /* noop */ }
  }
  if (document.readyState === 'complete') setTimeout(boot, 80);
  else window.addEventListener('load', function () { setTimeout(boot, 80); });

  /* ---------- CSS: hide demo overlay + chrome; reveal chrome in focus ---------- */
  var style = document.createElement('style');
  style.textContent =
    '.overlay { display: none !important; }' +
    '#toolbar, #inspector, #perf-tracker, #events-toggle, #events-panel, #draw-bar { display: none !important; }' +
    'body.mawae-focus #toolbar { display: flex !important; }' +
    'body.mawae-focus #draw-bar:not(.collapsed) { display: flex !important; }' +
    'body.mawae-focus #inspector { display: flex !important; }' +
    'body.mawae-focus #perf-tracker { display: flex !important; }' +
    'body.mawae-focus #events-toggle { display: inline-flex !important; }' +
    'body.mawae-focus #events-panel:not(.collapsed) { display: flex !important; }';
  document.head.appendChild(style);
})();
