/* ==========================================================================
   MawaeNet Sim — fallback.js
   Canvas-2D dithered smoke fallback when WebGL2 is unavailable.
   ========================================================================== */
(() => {
  'use strict';
  // probe again: harmless (returns the same live context if WebGL2 works).
  // When __noGl is set (shader-compile failure), the canvas was just replaced and
  // must stay context-free so startFallback can obtain a 2d context — probing here
  // would grab a webgl2 context and lock out the 2d fallback.
  let _probe = null;
  if (!window.__noGl) {
    const _smokeEl = document.getElementById('smoke');
    const _smokeCanvas = _smokeEl && _smokeEl.querySelector('canvas');
    if (_smokeCanvas) {
      _probe = _smokeCanvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false });
    }
  }
  // helpers published by the main block (pure math/color — no GPU state)
  const { CFG, parseColor, clampNum, smoothstep, patternCpu } = window.__fb;
  let raf = 0, visible = true;
  const size = { w: 1, h: 1 };
  // ================================================================ FALLBACK =
  // Canvas-2D renderer for browsers without WebGL2 (older phones / WebViews).
  // Same look: CPU fBm field -> scalar-mix Bayer dither between the background
  // and wave colors. No ants — just the drifting razzmatazz sky.
  const BAYER = new Uint8Array([
      0, 48, 12, 60,  3, 51, 15, 63,
     32, 16, 44, 28, 35, 19, 47, 31,
      8, 56,  4, 52, 11, 59,  7, 55,
     40, 24, 36, 20, 43, 27, 39, 23,
      2, 50, 14, 62,  1, 49, 13, 61,
     34, 18, 46, 30, 33, 17, 45, 29,
     10, 58,  6, 54,  9, 57,  5, 53,
     42, 26, 38, 22, 41, 25, 37, 21
  ]);

  function startFallback() {
    const host = document.getElementById('smoke');
    if (!host) return;
    const canvas = host.querySelector('canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) { host.style.background = CFG.waveColor; return; }
    const linToSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
    const bg255 = [0, 1, 2].map((i) => Math.round(parseColor(CFG.backgroundColor)[i] * 255));
    const wave255 = [0, 1, 2].map((i) => Math.round(parseColor(CFG.waveColor)[i] * 255));

    let cols = 0, rows = 0, fb = null, img = null;
    const FB_MIN_ZOOM = 0.5, FB_MAX_ZOOM = 8.0;
    const fbCam = { x: 0, y: 0, zoom: 1.0, initialized: false };

    function sizeFb() {
      const dpr = canvas.width / Math.max(1, host.clientWidth);
      const cellDev = Math.max(1, Math.round(CFG.pixelSize * dpr));
      cols = Math.max(4, Math.ceil(canvas.width / cellDev));
      rows = Math.max(4, Math.ceil(canvas.height / cellDev));
      fb = document.createElement('canvas');
      fb.width = cols; fb.height = rows;
      img = new ImageData(cols, rows);
    }

    function render(time) {
      const aspect = canvas.width / canvas.height;
      const levels = Math.max(CFG.colorNum, 1.01) - 1.0;
      const baseL = (bg255[0] + bg255[1] + bg255[2]) / 3 / 255;
      const waveL = (wave255[0] + wave255[1] + wave255[2]) / 3 / 255;
      const invZoom = 1 / Math.max(FB_MIN_ZOOM, fbCam.zoom);
      const invW = 1 / Math.max(1, size.w);
      const invH = 1 / Math.max(1, size.h);
      const d = img.data;
      let i = 0;
      for (let gy = 0; gy < rows; gy++) {
        const wy = ((gy + 0.5) / rows - 0.5) * size.h * invZoom + fbCam.y;
        const vUv = wy * invH - 0.5;
        for (let gx = 0; gx < cols; gx++) {
          const wx = ((gx + 0.5) / cols - 0.5) * size.w * invZoom + fbCam.x;
          const u = (wx * invW - 0.5) * aspect;
          let f = patternCpu(u / CFG.scale, vUv / CFG.scale, time);
          f = (f - 0.5) * CFG.contrast + 0.5 + CFG.brightness;
          f = clampNum(f, 0, 1);
          // scalar-mix Bayer dither — approximates DITHER_FS (same 8x8 matrix,
          // same -0.25 bias, and the same lum-dependent smoothstep dither weight
          // as the shader's mix(0.2, 1.0, smoothstep(0.45, 0.8, lum))); not
          // bit-identical — the quantization differs (round vs floor)
          const t = BAYER[(gy & 7) * 8 + (gx & 7)] / 64.0 - 0.25;
          const lum = baseL + (waveL - baseL) * f;
          const s = clampNum((lum - 0.45) / 0.35, 0, 1);
          const dith = (t / levels) * (s * s * (3 - 2 * s));
          const m = Math.round(clampNum((f + dith - baseL) / Math.max(waveL - baseL, 1e-4), 0, 1) * levels) / levels;
          d[i++] = Math.round(linToSrgb((bg255[0] + (wave255[0] - bg255[0]) * m) / 255) * 255);
          d[i++] = Math.round(linToSrgb((bg255[1] + (wave255[1] - bg255[1]) * m) / 255) * 255);
          d[i++] = Math.round(linToSrgb((bg255[2] + (wave255[2] - bg255[2]) * m) / 255) * 255);
          d[i++] = 255;
        }
      }
      fb.getContext('2d').putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(fb, 0, 0, cols, rows, 0, 0, canvas.width, canvas.height);
    }

    let last = 0, t = 0;
    function fbFrame(nowMs) {
      raf = 0;
      if (!visible || document.hidden) return;
      try { if (window.__mawaeDiag) window.__mawaeDiag._fbBeat = nowMs; } catch (_) {}
      const dt = last ? clampNum((nowMs - last) / 1000, 0.0005, 0.05) : 1 / 60;
      last = nowMs;
      t += dt * CFG.sim.simSpeed;
      render(t);
      raf = requestAnimationFrame(fbFrame);
    }
    function fbWake() { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(fbFrame); }

    function fbResize() {
      const prevW = size.w, prevH = size.h;
      size.w = Math.max(1, host.clientWidth);
      size.h = Math.max(1, host.clientHeight);
      if (!fbCam.initialized) {
        fbCam.x = size.w * 0.5; fbCam.y = size.h * 0.5; fbCam.zoom = 1.0; fbCam.initialized = true;
      } else if (Math.abs(fbCam.zoom - 1.0) < 1e-4 && Math.abs(fbCam.x - prevW * 0.5) < 1 && Math.abs(fbCam.y - prevH * 0.5) < 1) {
        fbCam.x = size.w * 0.5; fbCam.y = size.h * 0.5;
      }
      const dpr = Math.min(window.devicePixelRatio || 1, CFG.maxDpr);
      canvas.width = Math.max(1, Math.round(size.w * dpr));
      canvas.height = Math.max(1, Math.round(size.h * dpr));
      sizeFb();
    }

    function fbSetCamera(x, y, zoom) {
      if (Number.isFinite(x)) fbCam.x = x;
      if (Number.isFinite(y)) fbCam.y = y;
      if (Number.isFinite(zoom)) fbCam.zoom = clampNum(zoom, FB_MIN_ZOOM, FB_MAX_ZOOM);
      fbCam.initialized = true;
      render(t);
      return { x: fbCam.x, y: fbCam.y, zoom: fbCam.zoom };
    }
    function fbResetCamera() {
      fbCam.x = size.w * 0.5; fbCam.y = size.h * 0.5; fbCam.zoom = 1.0; fbCam.initialized = true;
      render(t);
      return { x: fbCam.x, y: fbCam.y, zoom: fbCam.zoom };
    }
    function fbZoomAt(sx, sy, factor) {
      const oldZ = fbCam.zoom;
      const newZ = clampNum(oldZ * factor, FB_MIN_ZOOM, FB_MAX_ZOOM);
      if (Math.abs(newZ - oldZ) < 1e-6) return fbCam.zoom;
      const wx = (sx - size.w * 0.5) / oldZ + fbCam.x;
      const wy = (sy - size.h * 0.5) / oldZ + fbCam.y;
      fbCam.zoom = newZ;
      fbCam.x = wx - (sx - size.w * 0.5) / newZ;
      fbCam.y = wy - (sy - size.h * 0.5) / newZ;
      render(t);
      return fbCam.zoom;
    }

    let fbPanning = false, fbPanX = 0, fbPanY = 0, fbStartCamX = 0, fbStartCamY = 0;
    const fbPointers = new Map();
    let fbPinching = false, fbPinchStartDist = 0, fbPinchStartZoom = 1;
    window.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
      const rect = host.getBoundingClientRect();
      const px = e.clientX - rect.left, py = e.clientY - rect.top;
      fbPointers.set(e.pointerId, { x: px, y: py });
      if (fbPointers.size === 2 && e.pointerType !== 'mouse') {
        const pts = [...fbPointers.values()];
        fbPinching = true;
        fbPanning = false;
        fbPinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
        fbPinchStartZoom = fbCam.zoom;
        return;
      }
      fbPanning = true;
      fbPanX = px;
      fbPanY = py;
      fbStartCamX = fbCam.x;
      fbStartCamY = fbCam.y;
    }, { passive: true });
    window.addEventListener('pointermove', (e) => {
      if (fbPointers.has(e.pointerId)) {
        const rect = host.getBoundingClientRect();
        fbPointers.set(e.pointerId, { x: e.clientX - rect.left, y: e.clientY - rect.top });
      }
      if (fbPinching && fbPointers.size >= 2) {
        const pts = [...fbPointers.values()];
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
        const midX = (pts[0].x + pts[1].x) * 0.5, midY = (pts[0].y + pts[1].y) * 0.5;
        const targetZoom = clampNum(fbPinchStartZoom * (dist / fbPinchStartDist), FB_MIN_ZOOM, FB_MAX_ZOOM);
        if (Math.abs(targetZoom - fbCam.zoom) > 1e-6) {
          const wx = (midX - size.w * 0.5) / fbCam.zoom + fbCam.x;
          const wy = (midY - size.h * 0.5) / fbCam.zoom + fbCam.y;
          fbCam.zoom = targetZoom;
          fbCam.x = wx - (midX - size.w * 0.5) / fbCam.zoom;
          fbCam.y = wy - (midY - size.h * 0.5) / fbCam.zoom;
          render(t);
        }
        return;
      }
      if (!fbPanning) return;
      const rect = host.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      fbCam.x = fbStartCamX - (px - fbPanX) / fbCam.zoom;
      fbCam.y = fbStartCamY - (py - fbPanY) / fbCam.zoom;
      render(t);
    }, { passive: true });
    window.addEventListener('pointerup', (e) => {
      fbPointers.delete(e.pointerId);
      if (fbPointers.size < 2) fbPinching = false;
      if (fbPointers.size === 0) fbPanning = false;
    }, { passive: true });
    window.addEventListener('pointercancel', (e) => {
      fbPointers.delete(e.pointerId);
      if (fbPointers.size < 2) fbPinching = false;
      if (fbPointers.size === 0) fbPanning = false;
    }, { passive: true });
    window.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = host.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.008 : 0.0015));
      fbZoomAt(sx, sy, factor);
    }, { passive: false });
    window.addEventListener('dblclick', () => { fbResetCamera(); });

    const fbToastEl = document.getElementById('ui-toast');
    let fbToastTimer = 0;
    function showFbToast(msg, durationMs = 2000) {
      if (!fbToastEl) return;
      fbToastEl.textContent = msg;
      fbToastEl.classList.add('visible');
      if (fbToastTimer) clearTimeout(fbToastTimer);
      fbToastTimer = setTimeout(() => {
        fbToastEl.classList.remove('visible');
        fbToastTimer = 0;
      }, durationMs);
    }
    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if ((e.key === 'b' || e.key === 'B') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        showFbToast('SPIDER UNAVAILABLE (2D FALLBACK)');
      }
    });

    fbResize();
    window.addEventListener('resize', fbResize);
    document.addEventListener('visibilitychange', () => { last = 0; fbWake(); });
    new IntersectionObserver((entries) => {
      visible = entries.some((en) => en.isIntersecting);
      if (visible) { last = 0; fbWake(); }
    }).observe(host);

    window.smokeWorld = {
      fallback: true,
      cfg: CFG,
      get cam() { return { x: fbCam.x, y: fbCam.y, zoom: fbCam.zoom }; },
      getCamera: () => ({ x: fbCam.x, y: fbCam.y, zoom: fbCam.zoom }),
      setCamera: fbSetCamera,
      resetCamera: fbResetCamera,
      zoomAt: fbZoomAt,
      setTool: (name) => {
        if (name === 'spider') showFbToast('SPIDER UNAVAILABLE (2D FALLBACK)');
        return false;
      },
      spawnBossSpider: () => {
        showFbToast('SPIDER UNAVAILABLE (2D FALLBACK)');
        return null;
      }
    };
    // DIAG: fallback path has no events panel; record the failing shader name / reason we're here.
    try {
      if (window.__mawaeDiag) {
        const failProgs = window.__mawaeDiag.failedProgs;
        const failName = (failProgs && failProgs.length) ? failProgs.join(',') : null;
        window.__mawaeDiag.shaderFail = window.__mawaeDiag.shaderFail || failName || window.__noGlReason || (window.__noGl ? 'no-webgl2-or-shader-fail' : 'unknown');
        window.__mawaeDiag.fallbackReason = window.__mawaeDiag.shaderFail;
        window.__mawaeDiag._fb = true;
      }
    } catch (_) {}
    fbWake();
  }


if (!_probe || window.__noGl) startFallback();   // no WebGL2 anywhere (or shaders failed): canvas-2D dithered smoke
})();
