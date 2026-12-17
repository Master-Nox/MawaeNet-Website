/* ==========================================================================
   MawaeNet — DIAG watchdog + visible self-report overlay
   Independent of the main sim IIFE. If the main loop dies (exception in
   init or frame()), the in-frame diag stops updating __mawaeDiag._lastReport
   (WebGL path) or __mawaeDiag._fbBeat (fallback path). This block notices
   the stale heartbeat and appends a diagnostic row into the events panel
   AND paints a small fixed overlay so the state is visible on ANY render
   path — including the 2D fallback where the events panel is hidden.
   ========================================================================== */
(function () {
  'use strict';
  var overlay = null, lastLine = '';
  function clearOverlay() {
    if (overlay) { try { overlay.remove(); } catch (_) {} overlay = null; }
  }
  function ensureOverlay() {
    if (overlay && document.body.contains(overlay)) return overlay;
    overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;left:10px;bottom:10px;z-index:99999;' +
      'max-width:520px;padding:8px 12px;background:rgba(10,2,8,0.85);color:#ffb020;' +
      'font:12px/1.5 monospace;border:1px solid #ffb020;border-radius:6px;' +
      'pointer-events:none;white-space:pre-wrap;word-break:break-word;';
    document.body.appendChild(overlay);
    return overlay;
  }
  setInterval(function () {
    try {
      if (document.hidden) return;
      var d = window.__mawaeDiag;
      var nowMs = performance.now();
      var line = null;
      if (!d) {
        line = 'DIAG watchdog: init died before diag setup';
      } else if (d._fb) {
        if (d._fbBeat && nowMs - d._fbBeat < 6000) { clearOverlay(); return; } // fallback healthy
        line = 'DIAG watchdog: FALLBACK loop silent' +
          (d.errs && d.errs.length ? ' errs:' + d.errs.length : '') +
          ' shaderFail:' + (d.shaderFail || '?');
      } else if (d._lastReport && nowMs - d._lastReport < 6000) {
        clearOverlay(); // WebGL path healthy
        return;
      } else {
        var W = window.smokeWorld;
        line = 'DIAG watchdog: loop silent' +
          (d.errs && d.errs.length ? ' errs:' + d.errs.length : '') +
          ' lost:' + (d.lost || 0) +
          ' world:' + (W ? (W.fallback ? 'fb' : 'gl') : 'none');
      }
      if (line === lastLine) return;
      lastLine = line;
      var body = document.getElementById('events-body');
      if (body) {
        var row = document.createElement('div');
        row.className = 'ev-row';
        var dot = document.createElement('span');
        dot.className = 'insp-chip ev-dot';
        dot.style.background = '#ffb020';
        var txt = document.createElement('span');
        txt.className = 'ev-text';
        txt.textContent = line;
        row.appendChild(dot);
        row.appendChild(txt);
        body.insertBefore(row, body.firstChild);
        while (body.children.length > 12) body.removeChild(body.lastChild);
      }
      ensureOverlay().textContent = line;
    } catch (_) { /* never throw from the watchdog */ }
  }, 4000);
})();
