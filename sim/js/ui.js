/* ==========================================================================
   MawaeNet Sim — ui.js
   Pointer brush/stroke tools, toolbar & HSV color picker, inspector & live events DOM, and input event listeners.
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;
  if (!S || !S.glOk) return;
  let lastPaintX = 0, lastPaintY = 0;

  // ---------------------------------------------------------------- input
  function trackPointer(e) {
    const rect = S.host.getBoundingClientRect();
    S.pointer.x = e.clientX - rect.left;
    S.pointer.y = e.clientY - rect.top;
    S.pointer.inside = S.pointer.x >= 0 && S.pointer.y >= 0 &&
                     S.pointer.x <= rect.width && S.pointer.y <= rect.height;
    if (S.pointer.inside && !S.pointer.seen) {
      const [ux, uy] = S.toUv(S.pointer.x, S.pointer.y);
      S.anim.hx = ux; S.anim.hy = uy;
      S.pointer.seen = true;
    }
  }

  function spawnRipple(x, y, strength = 1) {
    const [ux, uy] = S.toUv(x, y);
    S.ripples.push({ x: ux, y: uy, age: 0, strength });
    if (S.ripples.length > S.MAX_RIPPLES) S.ripples.shift();
    S.wake();
  }
  S.spawnRipple = spawnRipple;

  // Compact brush: click paints a puff, dragging continuously draws smoke.
  function paintStroke(fromX, fromY, toX, toY) {
    const r = S.CFG.sim.brushRadiusCells * S.world.cellSize;
    const dist = Math.hypot(toX - fromX, toY - fromY);
    const steps = Math.max(1, Math.ceil(dist / (r * 0.35)));   // dense dabs = continuous stroke
    const dabStrength = S.CFG.drawSmokeGain * 0.7;
    for (let s = 0; s <= steps; s++) {
      S.paintInkPx(fromX + (toX - fromX) * (s / steps),
                 fromY + (toY - fromY) * (s / steps), r, dabStrength);
    }
    S.inkDirty = true;
    S.wake();
  }
  S.paintStroke = paintStroke;

  function eraseStroke(fromX, fromY, toX, toY) {
    const r = S.CFG.sim.brushRadiusCells * S.world.cellSize;
    const dist = Math.hypot(toX - fromX, toY - fromY);
    const steps = dist > 0 ? Math.max(1, Math.ceil(dist / (r * 0.35))) : 0;
    for (let s = 0; s <= steps; s++) {
      const t = steps > 0 ? s / steps : 0;
      S.eraseInkPx(fromX + (toX - fromX) * t,
                 fromY + (toY - fromY) * t, r, 1.0);
    }
    S.inkDirty = true;
    S.wake();
  }
  S.eraseStroke = eraseStroke;

  function paintWallStroke(fromX, fromY, toX, toY, kind = 0) {
    const r = S.CFG.sim.brushRadiusCells * S.world.cellSize * 0.75;
    const dist = Math.hypot(toX - fromX, toY - fromY);
    const steps = Math.max(1, Math.ceil(dist / Math.max(2, r * 0.35)));
    for (let s = 0; s <= steps; s++) {
      S.paintWallPx(fromX + (toX - fromX) * (s / steps),
                  fromY + (toY - fromY) * (s / steps), r, kind);
    }
    S.wake();
  }
  S.paintWallStroke = paintWallStroke;

  // Bedrock tool: paints indestructible bedrock cells (kind 1) through the same stroke path.
  function paintBedrockStroke(fromX, fromY, toX, toY) {
    paintWallStroke(fromX, fromY, toX, toY, 1);
  }
  S.paintBedrockStroke = paintBedrockStroke;

  function eraseWallStroke(fromX, fromY, toX, toY) {
    const r = S.CFG.sim.brushRadiusCells * S.world.cellSize * 0.75;
    const dist = Math.hypot(toX - fromX, toY - fromY);
    const steps = Math.max(1, Math.ceil(dist / Math.max(2, r * 0.35)));
    for (let s = 0; s <= steps; s++) {
      S.eraseWallPx(fromX + (toX - fromX) * (s / steps),
                  fromY + (toY - fromY) * (s / steps), r);
    }
    S.wake();
  }
  S.eraseWallStroke = eraseWallStroke;

  // Erase-bedrock tool: removes indestructible bedrock cells (the mirror of paintBedrockStroke).
  function eraseBedrockPx(px, py, radiusCss) {
    if (!S.hasWalls) return;
    const r = Math.max(3, radiusCss);
    const i0x = Math.max(0, Math.floor((px - r) / S.size.w * S.WALL_COLS));
    const i1x = Math.min(S.WALL_COLS - 1, Math.ceil((px + r) / S.size.w * S.WALL_COLS));
    const i0y = Math.max(0, Math.floor((1 - (py + r) / S.size.h) * S.WALL_ROWS));
    const i1y = Math.min(S.WALL_ROWS - 1, Math.ceil((1 - (py - r) / S.size.h) * S.WALL_ROWS));
    const r2 = r * r;
    let changed = false;
    for (let iy = i0y; iy <= i1y; iy++) {
      const pyCss = (1 - (iy + 0.5) / S.WALL_ROWS) * S.size.h;
      const dy = pyCss - py;
      for (let ix = i0x; ix <= i1x; ix++) {
        const pxCss = (ix + 0.5) / S.WALL_COLS * S.size.w;
        const dx = pxCss - px;
        if (dx * dx + dy * dy <= r2) {
          const idx = iy * S.WALL_COLS + ix;
          if (S.bedrockGrid[idx]) {
            S.bedrockGrid[idx] = 0;
            S.wallGrid[idx] = 0;
            S.wallCount--;
            S.wallOwner[idx] = 0;
            S.wallHp[idx] = 0;
            S._claimedWalls.delete(idx);
            changed = true;
          }
        }
      }
    }
    if (changed) {
      S.hasWalls = S.wallCount > 0;
      S.wallDirty = true;
      S.wallFlowDirty = true;
      S._unclaimedWallDirty = true;
      S._wallBboxDirty = true;
      S._solidCoarseDirty = true;
      S.updateWallSimBounds();
    }
  }

  function eraseBedrockStroke(fromX, fromY, toX, toY) {
    const r = S.CFG.sim.brushRadiusCells * S.world.cellSize * 0.75;
    const dist = Math.hypot(toX - fromX, toY - fromY);
    const steps = Math.max(1, Math.ceil(dist / Math.max(2, r * 0.35)));
    for (let s = 0; s <= steps; s++) {
      eraseBedrockPx(fromX + (toX - fromX) * (s / steps),
                     fromY + (toY - fromY) * (s / steps), r);
    }
    S.wake();
  }
  S.eraseBedrockStroke = eraseBedrockStroke;

  let foodStrokeActive = false;
  let lastFoodPxX = 0, lastFoodPxY = 0;

  function placeFoodAtPx(px, py) {
    const sx = px / S.world.cellSize;
    const sy = (S.size.h - py) / S.world.cellSize;
    let nearest = null, bestDist = 4.0;
    for (const fd of S.world.foods) {
      const d = Math.hypot(fd.x - sx, fd.y - sy);
      if (d <= bestDist) { bestDist = d; nearest = fd; }
    }
    if (nearest) {
      nearest.amount = Math.min(nearest.maxAmount, nearest.amount + Math.round(S.CFG.sim.foodAmount * 0.5));
      return false;
    }
    S.spawnFood(sx, sy);
    return true;
  }
  S.placeFoodAtPx = placeFoodAtPx;

  function paintFoodStroke(fromX, fromY, toX, toY) {
    if (!foodStrokeActive) {
      foodStrokeActive = true;
      lastFoodPxX = toX; lastFoodPxY = toY;
      placeFoodAtPx(toX, toY);
      return;
    }
    const dist = Math.hypot(toX - lastFoodPxX, toY - lastFoodPxY);
    if (dist < 25) return;
    lastFoodPxX = toX; lastFoodPxY = toY;
    placeFoodAtPx(toX, toY);
  }
  S.paintFoodStroke = paintFoodStroke;

  // ---------------------------------------------------------------- toolbar
  S.activeTool = 'inspect';
  const toolbarEl = document.getElementById('toolbar');
  const toolbarToggleBtn = document.getElementById('toolbar-toggle');
  const drawBarEl = document.getElementById('draw-bar');
  const resetViewBtn = document.getElementById('btn-reset-view');
  const pauseBtn = document.getElementById('btn-pause');
  const placeBtn = document.getElementById('btn-place-colony');
  const colorSwatchBtn = document.getElementById('colony-color');
  const cpPopover = document.getElementById('color-popover');
  const cpSvWrap = document.getElementById('cp-sv-wrap');
  const cpSvCanvas = document.getElementById('cp-sv');
  const cpSvThumb = document.getElementById('cp-sv-thumb');
  const cpHueInput = document.getElementById('cp-hue');
  const cpPreview = document.getElementById('cp-preview');
  const cpHexInput = document.getElementById('cp-hex');
  const cpSvCtx = cpSvCanvas ? cpSvCanvas.getContext('2d') : null;

  S.colonyColor = '#42d4f5';
  let cpHue = 191, cpSat = 0.73, cpVal = 0.96;
  let cpDraggingSv = false;

  function hsvToRgb(h, s, v) {
    const hh = ((h % 360) + 360) % 360 / 60;
    const c = v * s, x = c * (1 - Math.abs((hh % 2) - 1)), m = v - c;
    let r = 0, g = 0, b = 0;
    if (hh < 1) { r = c; g = x; }
    else if (hh < 2) { r = x; g = c; }
    else if (hh < 3) { g = c; b = x; }
    else if (hh < 4) { g = x; b = c; }
    else if (hh < 5) { r = x; b = c; }
    else { r = c; b = x; }
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  }
  S.hsvToRgb = hsvToRgb;
  function rgbToHsv(r, g, b) {
    const rn = r / 255, gn = g / 255, bn = b / 255;
    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;
    let h = 0;
    if (d > 0) {
      if (max === rn) h = 60 * (((gn - bn) / d) % 6);
      else if (max === gn) h = 60 * ((bn - rn) / d + 2);
      else h = 60 * ((rn - gn) / d + 4);
      if (h < 0) h += 360;
    }
    return [h, max === 0 ? 0 : d / max, max];
  }
  S.rgbToHsv = rgbToHsv;
  function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('');
  }
  S.rgbToHex = rgbToHex;
  function hexToRgb(str) {
    if (typeof str !== 'string') return null;
    const s = str.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(s)) {
      return [parseInt(s[0] + s[0], 16), parseInt(s[1] + s[1], 16), parseInt(s[2] + s[2], 16)];
    }
    if (/^[0-9a-fA-F]{6}$/.test(s)) {
      return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
    }
    return null;
  }
  S.hexToRgb = hexToRgb;
  function drawSvField(h) {
    if (!cpSvCtx || !cpSvCanvas) return;
    const w = cpSvCanvas.width, ht = cpSvCanvas.height;
    const [r, g, b] = hsvToRgb(h, 1, 1);
    cpSvCtx.fillStyle = `rgb(${r},${g},${b})`;
    cpSvCtx.fillRect(0, 0, w, ht);
    const wg = cpSvCtx.createLinearGradient(0, 0, w, 0);
    wg.addColorStop(0, '#fff');
    wg.addColorStop(1, 'rgba(255,255,255,0)');
    cpSvCtx.fillStyle = wg;
    cpSvCtx.fillRect(0, 0, w, ht);
    const bg = cpSvCtx.createLinearGradient(0, 0, 0, ht);
    bg.addColorStop(0, 'rgba(0,0,0,0)');
    bg.addColorStop(1, '#000');
    cpSvCtx.fillStyle = bg;
    cpSvCtx.fillRect(0, 0, w, ht);
  }
  function syncColorUi(redrawSv) {
    S.colonyColor = rgbToHex(...hsvToRgb(cpHue, cpSat, cpVal));
    if (colorSwatchBtn) colorSwatchBtn.style.background = S.colonyColor;
    if (cpPreview) cpPreview.style.background = S.colonyColor;
    if (cpHexInput && document.activeElement !== cpHexInput) cpHexInput.value = S.colonyColor;
    if (cpHueInput) cpHueInput.value = String(Math.round(cpHue));
    if (cpSvThumb) {
      cpSvThumb.style.left = (cpSat * 100).toFixed(2) + '%';
      cpSvThumb.style.top = ((1 - cpVal) * 100).toFixed(2) + '%';
    }
    if (redrawSv) drawSvField(cpHue);
  }
  function setColonyColor(hex) {
    const rgb = hexToRgb(hex);
    if (!rgb) return false;
    const [h, s, v] = rgbToHsv(rgb[0], rgb[1], rgb[2]);
    if (s > 0) cpHue = h;
    cpSat = s; cpVal = v;
    syncColorUi(true);
    return true;
  }
  S.setColonyColor = setColonyColor;
  function setColorPopoverOpen(open) {
    if (!cpPopover) return;
    cpPopover.hidden = !open;
    if (colorSwatchBtn) colorSwatchBtn.setAttribute('aria-expanded', String(open));
    if (open) drawSvField(cpHue);
  }

  const PAUSE_ICON_SVG = '<svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true"><rect x="3" y="2" width="3.5" height="12" rx="1"/><rect x="9.5" y="2" width="3.5" height="12" rx="1"/></svg><span>Pause</span>';
  const PLAY_ICON_SVG = '<svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true"><polygon points="4,2 14,8 4,14"/></svg><span>Play</span>';

  function togglePause(force) {
    const prevPaused = S.simPaused;
    S.simPaused = (typeof force === 'boolean') ? force : !S.simPaused;
    if (pauseBtn) {
      pauseBtn.innerHTML = S.simPaused ? PLAY_ICON_SVG : PAUSE_ICON_SVG;
      pauseBtn.classList.toggle('active', S.simPaused);
    }
    if (S.simPaused !== prevPaused) {
      if (S.simPaused) {
        if (!S.perfSnap.hasData && S.ptWin.active && S.ptWin.frames >= 1) {
          S.flushPerfTrackerWindow(performance.now());
        }
        S.ptWin.active = false;
      } else {
        S.ptWin.active = false;
      }
      if (S.perfUi.open) S.renderPerfTrackerDom();
    }
    S.wake();
    return S.simPaused;
  }
  S.togglePause = togglePause;

  function updateColonyCapUi() {
    if (!placeBtn) return;
    placeBtn.disabled = false;
    placeBtn.title = 'Click canvas to place colony';
  }
  S.updateColonyCapUi = updateColonyCapUi;

  // Draw-mode state (unified "Draw" tool): mode = paint | erase, mat = the
  // material the stroke applies to. Persisted in localStorage so the owner's
  // last choice survives reloads.
  const DRAW_STATE_PREFIX = 'mawae-draw-';
  function readDrawState(key, fallback) {
    try {
      const v = localStorage.getItem(DRAW_STATE_PREFIX + key);
      return (v === 'paint' || v === 'erase' || v === 'wall' || v === 'bedrock' || v === 'food' || v === 'smoke') ? v : fallback;
    } catch (_) { return fallback; }
  }
  function writeDrawState(key, val) {
    try { localStorage.setItem(DRAW_STATE_PREFIX + key, val); } catch (_) { /* ignore */ }
  }
  S.drawMode = readDrawState('mode', 'paint');
  S.drawMat = readDrawState('mat', 'wall');

  function setTool(name) {
    if (name === 'place' && S.colonies.length >= S.MAX_ACTIVE_COLONIES) {
      if (placeBtn) {
        placeBtn.classList.add('flash');
        setTimeout(() => placeBtn.classList.remove('flash'), 350);
      }
      return;
    }
    S.activeTool = name;
    if (toolbarEl) {
      toolbarEl.querySelectorAll('button.tb-btn[data-tool]').forEach((b) => {
        b.classList.toggle('active', b.dataset.tool === name);
      });
    }
    if (toolbarToggleBtn) {
      toolbarToggleBtn.classList.toggle('tool-active', S.activeTool !== 'inspect');
    }
    document.body.classList.toggle('tool-spider', S.activeTool === 'spider');
    // Draw bar visibility: shown only while the Draw tool is active.
    if (drawBarEl) drawBarEl.classList.toggle('collapsed', S.activeTool !== 'draw');
    if (S.activeTool !== 'draw' && S.painting) {
      S.painting = false;
      foodStrokeActive = false;
    }
  }
  S.setTool = setTool;

  // Draw-bar mode/material selection: updates state + button visuals, and
  // re-derives the effective stroke tool for applyToolStroke.
  function setDrawMode(mode) {
    S.drawMode = mode;
    writeDrawState('mode', mode);
    if (drawBarEl) {
      drawBarEl.querySelectorAll('button.db-btn[data-mode]').forEach((b) => {
        b.classList.toggle('active', b.dataset.mode === mode);
      });
    }
    S.wake();
  }
  function setDrawMat(mat) {
    S.drawMat = mat;
    writeDrawState('mat', mat);
    if (drawBarEl) {
      drawBarEl.querySelectorAll('button.db-btn[data-mat]').forEach((b) => {
        b.classList.toggle('active', b.dataset.mat === mat);
      });
    }
    S.wake();
  }
  S.setDrawMode = setDrawMode;
  S.setDrawMat = setDrawMat;

  const uiToastEl = document.getElementById('ui-toast');
  let uiToastTimer = 0;
  function showUiToast(msg, durationMs = 1700) {
    if (!uiToastEl) return;
    uiToastEl.textContent = msg;
    uiToastEl.classList.add('visible');
    if (uiToastTimer) clearTimeout(uiToastTimer);
    uiToastTimer = setTimeout(() => {
      uiToastEl.classList.remove('visible');
      uiToastTimer = 0;
    }, durationMs);
  }

  function placeSpiderAtScreenPx(sx, sy) {
    const [rawX, rawY] = S.screenToSim(sx, sy);
    const simX = S.clampNum(rawX, 2, Math.max(2, S.world.cols - 2));
    const simY = S.clampNum(rawY, 2, Math.max(2, S.world.rows - 2));
    const b = S.spawnBossSpider({ x: simX, y: simY, forceReplace: true });
    if (b) {
      b.glitchBoost = 1.0;
      spawnRipple(sx, sy, 1.4);
      showUiToast('SPIDER SUMMONED');
      S.draw();
    }
    S.wake();
    return b;
  }
  S.placeSpiderAtScreenPx = placeSpiderAtScreenPx;

  function placeColonyAtPx(px, py, colorHex) {
    if (S.colonies.length >= S.MAX_ACTIVE_COLONIES) {
      if (placeBtn) {
        placeBtn.classList.add('flash');
        setTimeout(() => placeBtn.classList.remove('flash'), 350);
      }
      updateColonyCapUi();
      return false;
    }
    const baseSpec = S.CFG.colonies[0];
    const pickedColor = colorHex || S.colonyColor;
    const spec = Object.assign({}, baseSpec, {
      name: S.uniqueColonyName(pickedColor),
      color: pickedColor,
      nest: {
        fx: S.clampNum(px / Math.max(1, S.size.w), 0.03, 0.97),
        fy: S.clampNum(1 - py / Math.max(1, S.size.h), 0.03, 0.97)
      }
    });
    S.colonies.push(S.createColony(spec, S.colonies.length));
    S.uploadPherAtlas();
    updateColonyCapUi();
    if (inspector.open && inspector.view === 'leaderboard') refreshInspectorDom(false);
    S.wake();
    return true;
  }
  S.placeColonyAtPx = placeColonyAtPx;

  function deleteColonyAtPx(px, py) {
    const sx = px / S.world.cellSize;
    const sy = (S.size.h - py) / S.world.cellSize;
    let hitIdx = -1, bestDist = 15;
    for (let i = 0; i < S.colonies.length; i++) {
      const d = Math.hypot(S.colonies[i].home.x - sx, S.colonies[i].home.y - sy);
      if (d <= bestDist) { bestDist = d; hitIdx = i; }
    }
    if (hitIdx < 0) return false;
    for (let ai = 0; ai < S.colonies[hitIdx].ants.length; ai++) S.colonies[hitIdx].ants[ai]._dead = true;
    S.clearColonyBlocks(S.colonies[hitIdx]);
    S.clearColonyAggro(S.colonies[hitIdx].id);
    // Release user-wall claims held by this colony before reindexing (indices shift below it).
    const delOwner = hitIdx + 1;
    let releasedWall = false;
    for (let i = 0; i < S.wallOwner.length; i++) {
      if (S.wallOwner[i] === delOwner) { S.wallOwner[i] = 0; S.wallHp[i] = 0; S._claimedWalls.delete(i); releasedWall = true; }
    }
    if (releasedWall) { S.wallDirty = true; S._unclaimedWallDirty = true; }
    S.colonies.splice(hitIdx, 1);
    S.reindexColonyBlocks();
    S.uploadPherAtlas();
    updateColonyCapUi();
    if (inspector.open) refreshInspectorDom(false);
    S.wake();
    return true;
  }
  S.deleteColonyAtPx = deleteColonyAtPx;

  if (toolbarEl) {
    if (resetViewBtn) {
      resetViewBtn.addEventListener('click', () => S.resetCamera());
    }
    if (toolbarToggleBtn) {
      toolbarToggleBtn.addEventListener('click', () => {
        const collapsed = toolbarEl.classList.toggle('collapsed');
        toolbarToggleBtn.setAttribute('aria-expanded', String(!collapsed));
        if (collapsed) setColorPopoverOpen(false);
      });
    }
    if (colorSwatchBtn && cpPopover) {
      setColonyColor(S.colonyColor);
      colorSwatchBtn.addEventListener('click', () => setColorPopoverOpen(cpPopover.hidden));
      const pickSvFromEvent = (e) => {
        const rect = cpSvWrap.getBoundingClientRect();
        cpSat = S.clampNum((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
        cpVal = S.clampNum(1 - (e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
        syncColorUi(false);
      };
      if (cpSvWrap) {
        cpSvWrap.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          cpSvWrap.setPointerCapture(e.pointerId);
          cpDraggingSv = true;
          pickSvFromEvent(e);
        });
        cpSvWrap.addEventListener('pointermove', (e) => { if (cpDraggingSv) pickSvFromEvent(e); });
        cpSvWrap.addEventListener('pointerup', () => { cpDraggingSv = false; });
        cpSvWrap.addEventListener('pointercancel', () => { cpDraggingSv = false; });
      }
      if (cpHueInput) {
        cpHueInput.addEventListener('input', () => {
          cpHue = S.clampNum(Number(cpHueInput.value), 0, 360);
          syncColorUi(true);
        });
      }
      if (cpHexInput) {
        cpHexInput.addEventListener('input', () => {
          if (/^#?[0-9a-fA-F]{6}$/.test(cpHexInput.value.trim())) setColonyColor(cpHexInput.value.trim());
        });
        const commitHex = () => {
          setColonyColor(cpHexInput.value.trim());
          cpHexInput.value = S.colonyColor;
        };
        cpHexInput.addEventListener('change', commitHex);
        cpHexInput.addEventListener('blur', commitHex);
      }
      cpPopover.querySelectorAll('.cp-preset').forEach((btn) => {
        btn.addEventListener('click', () => setColonyColor(btn.dataset.color));
      });
      window.addEventListener('pointerdown', (e) => {
        if (!cpPopover.hidden && (!e.target || !e.target.closest || (!e.target.closest('#color-popover') && !e.target.closest('#colony-color')))) {
          setColorPopoverOpen(false);
        }
      }, { passive: true });
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !cpPopover.hidden) setColorPopoverOpen(false);
      });
    }
    if (pauseBtn) {
      pauseBtn.addEventListener('click', () => togglePause());
    }
    toolbarEl.querySelectorAll('button.tb-btn[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => setTool(btn.dataset.tool));
    });
    // Draw-bar mode + material buttons.
    if (drawBarEl) {
      drawBarEl.querySelectorAll('button.db-btn[data-mode]').forEach((btn) => {
        btn.addEventListener('click', () => setDrawMode(btn.dataset.mode));
      });
      drawBarEl.querySelectorAll('button.db-btn[data-mat]').forEach((btn) => {
        btn.addEventListener('click', () => setDrawMat(btn.dataset.mat));
      });
      // Sync initial active visuals from persisted state.
      drawBarEl.querySelectorAll('button.db-btn[data-mode]').forEach((b) => {
        b.classList.toggle('active', b.dataset.mode === S.drawMode);
      });
      drawBarEl.querySelectorAll('button.db-btn[data-mat]').forEach((b) => {
        b.classList.toggle('active', b.dataset.mat === S.drawMat);
      });
    }
    const slToggle = document.getElementById('sliders-toggle');
    const slPanel = document.getElementById('sliders-panel');
    if (slToggle && slPanel) {
      slToggle.addEventListener('click', () => {
        const collapsed = slPanel.classList.toggle('collapsed');
        slToggle.textContent = collapsed ? '▸' : '▾';
      });
    }
    const bindSlider = (id, valId, fmt, onChange) => {
      const el = document.getElementById(id);
      const out = document.getElementById(valId);
      if (!el) return;
      el.addEventListener('input', () => {
        const v = Number(el.value);
        if (out) out.textContent = fmt(v);
        onChange(v);
        S.wake();
      });
    };
    bindSlider('slider-simSpeed', 'val-simSpeed', (v) => v.toFixed(2), (v) => {
      S.CFG.sim.simSpeed = v;
    });
    bindSlider('slider-pixelSize', 'val-pixelSize', (v) => String(Math.round(v)), (v) => {
      S.CFG.pixelSize = Math.round(v);
      S.resizeFieldTexture();
      S.draw();
    });
    bindSlider('slider-antOpacity', 'val-antOpacity', (v) => v.toFixed(2), (v) => {
      S.CFG.sim.antOpacity = v;
      S.draw();
    });
    bindSlider('slider-waveSpeed', 'val-waveSpeed', (v) => v.toFixed(3), (v) => {
      S.CFG.waveSpeed = v;
    });
    bindSlider('slider-brushSize', 'val-brushSize', (v) => String(Math.round(v)), (v) => {
      S.CFG.sim.brushRadiusCells = Math.round(v);
    });
    bindSlider('slider-foodPerAnt', 'val-foodPerAnt', (v) => String(Math.round(v)), (v) => {
      S.CFG.sim.foodPerAnt = Math.round(v);
    });
  }

  // Unified draw stroke: dispatches on (drawMode, drawMat) when the Draw tool
  // is active. Erase mode maps material -> erase stroke; paint mode maps
  // material -> paint stroke.
  function applyToolStroke(fromX, fromY, toX, toY) {
    if (S.activeTool !== 'draw') return;
    const mat = S.drawMat;
    if (S.drawMode === 'erase') {
      if (mat === 'smoke') eraseStroke(fromX, fromY, toX, toY);
      else if (mat === 'wall') eraseWallStroke(fromX, fromY, toX, toY);
      else if (mat === 'bedrock') eraseBedrockStroke(fromX, fromY, toX, toY);
      // food has no erase stroke (food is a node, not a painted layer)
      return;
    }
    if (mat === 'smoke') paintStroke(fromX, fromY, toX, toY);
    else if (mat === 'food') paintFoodStroke(fromX, fromY, toX, toY);
    else if (mat === 'wall') paintWallStroke(fromX, fromY, toX, toY);
    else if (mat === 'bedrock') paintBedrockStroke(fromX, fromY, toX, toY);
  }

  // ============================================================== INSPECTOR =
  // Tech tree panel CSS — injected at runtime so sim.html stays untouched.
  (function injectTechTreeCss() {
    try {
      const el = document.createElement('style');
      el.id = 'tech-tree-css';
      el.textContent = `
  .tech-panel { margin-top: 6px; border: 1px solid rgba(227, 37, 107, 0.28); border-radius: 4px; padding: 6px 7px; background: rgba(255, 217, 229, 0.03); }
  .tech-head { display: flex; align-items: center; gap: 6px; font-size: 10px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; padding-bottom: 4px; border-bottom: 1px solid rgba(227, 37, 107, 0.28); }
  .tech-pts { font-size: 9px; letter-spacing: 0.04em; }
  .tech-research { display: flex; justify-content: space-between; gap: 6px; font-size: 9px; margin: 5px 0 3px; }
  .tech-research-name { opacity: 0.9; }
  .tech-research-meta { opacity: 0.66; }
  .insp-bar-fill.tech { background: #42d4f5; }
  .tech-branches { display: flex; flex-direction: column; gap: 5px; margin-top: 6px; }
  .tech-branch { border-left: 2px solid rgba(227, 37, 107, 0.4); padding-left: 6px; }
  .tech-branch-head { font-size: 8px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; opacity: 0.72; margin-bottom: 2px; }
  .tech-node { display: flex; justify-content: space-between; gap: 6px; font-size: 9px; padding: 1px 4px; border-radius: 2px; margin-left: 4px; position: relative; }
  /* Tree nesting: .tech-kids indents children under their parent and draws the
     vertical trunk; each child gets a horizontal connector from the trunk. */
  .tech-kids { margin-left: 12px; padding-left: 7px; border-left: 1px solid rgba(227, 37, 107, 0.35); }
  .tech-kids > .tech-node::before { content: ''; position: absolute; left: -11px; top: 50%; width: 10px; height: 1px; background: rgba(227, 37, 107, 0.35); }
  .tech-node.locked { opacity: 0.42; }
  .tech-node.available { background: rgba(255, 217, 229, 0.06); }
  .tech-node.unlocked { background: rgba(82, 224, 124, 0.14); color: #9df5b8; }
  .tech-node.researching { background: rgba(66, 212, 245, 0.16); color: #bdeffb; }
  .tech-node-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tech-node-state { flex: 0 0 auto; font-size: 8px; opacity: 0.85; }
  .tech-node-click { cursor: pointer; }
  .tech-node-click:hover { background: rgba(66, 212, 245, 0.14); }
  .tech-pop { position: fixed; z-index: 40; max-width: 240px; padding: 7px 9px; background: rgba(21, 4, 17, 0.96); border: 1px solid rgba(66, 212, 245, 0.55); border-radius: 5px; color: #ffd9e5; font: 500 10px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; box-shadow: 0 6px 24px rgba(0,0,0,0.6); pointer-events: auto; }
  .tech-pop-title { font-weight: 700; font-size: 10px; letter-spacing: 0.06em; text-transform: uppercase; color: #bdeffb; margin-bottom: 3px; }
  .tech-pop-close { position: absolute; top: 3px; right: 5px; cursor: pointer; opacity: 0.6; font-size: 11px; }
  .tech-pop-close:hover { opacity: 1; }
  /* Collapse headers (Brain / Tech Tree) */
  .tech-collapse-head, .brain-collapse-head { cursor: pointer; width: 100%; text-align: left; background: none; border: none; color: inherit; font: inherit; padding: 0; }
  .tech-collapse-arrow, .brain-collapse-arrow { flex: 0 0 auto; font-size: 9px; opacity: 0.75; width: 10px; }
  .tech-panel.collapsed .tech-head { padding-bottom: 0; border-bottom: none; }
  .brain-panel.collapsed { padding-bottom: 4px; }
  .brain-panel.collapsed .brain-head { padding-bottom: 0; border-bottom: none; }
  .brain-head { border-bottom: 1px solid rgba(66, 212, 245, 0.25); padding-bottom: 3px; }
  .brain-body { display: flex; flex-direction: column; gap: 4px; margin-top: 4px; }
  /* Tech depth chain */
  .tech-node-depth { flex: 0 0 auto; font-size: 8px; opacity: 0.6; min-width: 8px; text-align: right; }
  /* Unit + building lists */
  .insp-sub { margin-top: 6px; display: flex; flex-direction: column; gap: 4px; }
  .insp-sub-head { display: flex; align-items: center; gap: 6px; font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; opacity: 0.88; }
  .unit-list, .bld-list { display: flex; flex-direction: column; gap: 2px; max-height: 132px; overflow-y: auto; }
  .unit-row, .bld-row { display: flex; justify-content: space-between; gap: 6px; width: 100%; box-sizing: border-box; padding: 2px 6px; cursor: pointer; text-align: left; background: rgba(255, 217, 229, 0.04); border: 1px solid rgba(227, 37, 107, 0.22); border-radius: 3px; color: #ffd9e5; font: inherit; font-size: 10px; }
  .unit-row:hover, .bld-row:hover { background: rgba(227, 37, 107, 0.22); border-color: rgba(227, 37, 107, 0.7); color: #fff; }
  .unit-row-count, .bld-row-pos { opacity: 0.66; font-size: 9px; flex: 0 0 auto; }
  .bld-chips { display: flex; flex-wrap: wrap; gap: 3px; }
  .bld-chip { font-size: 8px; padding: 1px 5px; border-radius: 3px; background: rgba(255, 217, 229, 0.07); border: 1px solid rgba(227, 37, 107, 0.3); opacity: 0.9; }
  .bld-chip b { color: #fff; }
  /* Unit highlight overlay canvas (drawn by ui.js over the WebGL canvas) */
  #smoke canvas.unit-overlay { position: absolute; inset: 0; z-index: 2; pointer-events: none; touch-action: auto; }
`;
      document.head.appendChild(el);
    } catch (_) { /* CSS injection must never break the UI */ }
  })();

  const inspectorEl = document.getElementById('inspector');
  const inspectorToggleBtn = document.getElementById('inspector-toggle');
  const inspectorBodyEl = document.getElementById('inspector-body');
  const eventsToggleBtn = document.getElementById('events-toggle');
  const eventsPanelEl = document.getElementById('events-panel');
  const eventsBodyEl = document.getElementById('events-body');
  const events = { open: false };
  S.events = events;
  // Navigation state machine:
  //   'leaderboard' (default) <-> 'colony' <-> 'ant'
  //   - Leaderboard row click / showColonyInspector(i) / world colony click -> 'colony'
  //   - World ant click / showAntInspector(id) -> 'ant' (shows ant + its colony)
  //   - World wall/structure click -> 'structure' (compact "what is this?" view)
  //   - Back arrow (<-) from 'colony' -> 'leaderboard'
  //   - Back arrow (<-) from 'ant' -> 'colony' (if ant's colony alive) else 'leaderboard'
  //   - Back arrow (<-) from 'structure' -> 'colony' (if owner alive) else 'leaderboard'
  //   - Empty-space click / Escape / clearSelection() / showLeaderboard() -> 'leaderboard'
  const inspector = {
    open: false,
    view: 'leaderboard', // 'leaderboard' | 'colony' | 'ant' | 'structure'
    following: false,
    antId: null,
    colonyId: null,
    // Structure selection (view 'structure'): { kind, ownerColId, cellIdx, farmId,
    // structKey, cellX, cellY } — cellIdx indexes blockGrid/blockKind/blockHp,
    // farmId indexes world.farms, structKey identifies fieldMortars/lab entities.
    structSel: null,
    // In-memory collapse state for the Brain / Tech panels. This is the single
    // source of truth for the ~2 Hz live rebuild (refreshInspectorDom reads it),
    // so a rebuild never clobbers a panel the user just opened. localStorage is
    // only the persistence layer (survives reloads).
    brainCollapsed: true,
    techCollapsed: true,
    lastLbUiSim: -1,
    lastAntUiSim: -1,
    lastColUiSim: -1,
    lastUiSim: -1,
    lastUiWallMs: 0,
    lastDeadAnt: null
  };
  S.inspector = inspector;

  // === Collapsible section prefs (Brain / Tech Tree), persisted per-section ===
  const INSPECT_COLLAPSE_PREFIX = 'mawae-inspect-';
  function readCollapsedPref(section) {
    try {
      const v = localStorage.getItem(INSPECT_COLLAPSE_PREFIX + section + '-collapsed');
      return v === null ? true : v === '1'; // no stored pref -> collapsed by default
    } catch (_) { return true; } // storage unavailable (private mode etc): default collapsed
  }
  function writeCollapsedPref(section, collapsed) {
    try { localStorage.setItem(INSPECT_COLLAPSE_PREFIX + section + '-collapsed', collapsed ? '1' : '0'); }
    catch (_) { /* storage unavailable: prefs simply do not persist */ }
  }
  const collapsePrefs = {
    brain: readCollapsedPref('brain'),
    tech: readCollapsedPref('tech')
  };
  S.inspectCollapsePrefs = collapsePrefs;
  // Seed the in-memory inspector state from the persisted prefs (single source
  // of truth for rebuilds is inspector.brainCollapsed / inspector.techCollapsed).
  inspector.brainCollapsed = collapsePrefs.brain;
  inspector.techCollapsed = collapsePrefs.tech;

  // Unit-list cycling: per-role index of the NEXT unit to center on.
  const unitCycle = { key: null, idx: -1 };
  // Unit hover/cycle highlight: S.hoveredUnitIds is the set of ant ids of the
  // role row currently hovered (all highlighted); cycledUnitId is the last unit
  // centered via a unit-list click. Both are drawn as pulsing rings on a 2D
  // overlay canvas (ui.js-only; no shader changes).
  S.hoveredUnitIds = null;
  S._hoverUnitRole = null;
  let cycledUnitId = null;
  let unitOverlayCanvas = null, unitOverlayCtx = null, unitOverlayDpr = 1;
  let unitOverlayRunning = false;

  function syncPanelLayout() {
    document.body.classList.toggle('colonies-open', inspector.open);
    document.body.classList.toggle('events-open', events.open);
  }

  // === Unit highlight overlay (FEATURE 1) ===
  // A thin 2D canvas on top of the WebGL canvas draws pulsing rings around the
  // hovered / cycled unit. Kept entirely in ui.js (no shader changes). It rides
  // the sim's rAF via S.wake() + a self-rescheduling loop while a ring is active.
  function ensureUnitOverlay() {
    if (unitOverlayCanvas) return unitOverlayCanvas;
    const host = S.host;
    if (!host) return null;
    const c = document.createElement('canvas');
    c.className = 'unit-overlay';
    c.setAttribute('aria-hidden', 'true');
    host.appendChild(c);
    unitOverlayCanvas = c;
    unitOverlayCtx = c.getContext('2d');
    return c;
  }

  function sizeUnitOverlay() {
    const c = unitOverlayCanvas;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, S.size.w), h = Math.max(1, S.size.h);
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      c.style.width = w + 'px';
      c.style.height = h + 'px';
    }
    unitOverlayDpr = dpr;
  }

  function findAntById(id) {
    if (id === null || id === undefined) return null;
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const ants = S.colonies[ci].ants;
      for (let ai = 0; ai < ants.length; ai++) {
        if (ants[ai].id === id) return ants[ai];
      }
    }
    return null;
  }

  function drawUnitRing(ctx, ant, color, t, strong) {
    const [sx, sy] = S.simToScreen(ant.x, ant.y);
    if (sx < -40 || sy < -40 || sx > S.size.w + 40 || sy > S.size.h + 40) return;
    const pulse = 0.5 + 0.5 * Math.sin(t * 6.0);
    const baseR = Math.max(9, 6.5 * Math.min(1.6, S.cam.zoom));
    const r = baseR + (strong ? 3.2 : 1.8) * pulse;
    ctx.lineWidth = strong ? 2.4 : 1.8;
    ctx.strokeStyle = color;
    ctx.globalAlpha = strong ? (0.75 + 0.25 * pulse) : (0.55 + 0.3 * pulse);
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.stroke();
    if (strong) {
      ctx.globalAlpha = 0.35 + 0.2 * pulse;
      ctx.beginPath();
      ctx.arc(sx, sy, r + 5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function drawUnitOverlay() {
    const c = unitOverlayCanvas;
    if (!c || !unitOverlayCtx) { unitOverlayRunning = false; return; }
    sizeUnitOverlay();
    const ctx = unitOverlayCtx;
    ctx.setTransform(unitOverlayDpr, 0, 0, unitOverlayDpr, 0, 0);
    ctx.clearRect(0, 0, S.size.w, S.size.h);
    const t = performance.now() / 1000;
    let drew = false;
    // Hovered role row: every unit of that type gets a soft ring.
    const hoverIds = S.hoveredUnitIds;
    if (hoverIds && hoverIds.length) {
      for (let i = 0; i < hoverIds.length; i++) {
        const a = findAntById(hoverIds[i]);
        if (a && !a._dead) {
          drawUnitRing(ctx, a, 'rgba(157, 245, 184, 0.9)', t, false);
          drew = true;
        }
      }
    }
    if (cycledUnitId !== null) {
      const a = findAntById(cycledUnitId);
      if (a && !a._dead) {
        drawUnitRing(ctx, a, 'rgba(66, 212, 245, 0.95)', t, true);
        drew = true;
      } else {
        cycledUnitId = null;
      }
    }
    unitOverlayRunning = drew;
    if (drew) requestAnimationFrame(drawUnitOverlay);
    else { ctx.clearRect(0, 0, S.size.w, S.size.h); }
  }

  function startUnitOverlay() {
    if (unitOverlayRunning) return;
    const c = ensureUnitOverlay();
    if (!c) return;
    unitOverlayRunning = true;
    requestAnimationFrame(drawUnitOverlay);
  }

  // Center the camera on a sim-space point (cell units, y-up).
  function centerOnSimPoint(x, y) {
    inspector.following = false;
    S.setCamera(x * S.world.cellSize, S.size.h - y * S.world.cellSize, S.cam.zoom);
  }

  // Unit-list click (FEATURE 1): advance to the NEXT living unit of the same
  // type within the colony, in col.ants list order, wrapping around. Cycle only
  // — never selects/inspects.
  function cycleUnitOfRole(col, role) {
    if (!col || !role) return;
    const ants = col.ants;
    const n = ants.length;
    if (n === 0) return;
    const key = col.id + ':' + role;
    if (unitCycle.key !== key) { unitCycle.key = key; unitCycle.idx = -1; }
    // Advance until we find a living ant of the same role (wrap around).
    for (let step = 1; step <= n; step++) {
      unitCycle.idx = (unitCycle.idx + 1) % n;
      const a = ants[unitCycle.idx];
      if (a && !a._dead && a.hp > 0 && getAntRoleLabel(a) === role) {
        cycledUnitId = a.id;
        centerOnSimPoint(a.x, a.y);
        startUnitOverlay();
        return;
      }
    }
  }

  // Building-list click (FEATURE 2): center the view on a building entity.
  function centerOnBuilding(kind, x, y) {
    centerOnSimPoint(x, y);
  }

  // Grouped building-row click: center on the NEXT instance of that kind
  // (list order, wrapping) — mirrors the unit-row cycle.
  const bldCycle = { kind: null, idx: -1 };
  function cycleBuildingOfKind(col, kind) {
    if (!col || !kind) return;
    const b = buildBuildingSnapshot(col);
    if (!b) return;
    const items = b.groups.find((g) => g.kind === kind);
    if (!items || items.items.length === 0) return;
    if (bldCycle.kind !== kind) { bldCycle.kind = kind; bldCycle.idx = -1; }
    const n = items.items.length;
    for (let step = 1; step <= n; step++) {
      bldCycle.idx = (bldCycle.idx + 1) % n;
      const e = items.items[bldCycle.idx];
      if (e) { centerOnSimPoint(e.x, e.y); return; }
    }
  }

  function setInspectorOpen(open) {
    inspector.open = !!open;
    if (!inspector.open && S.hoveredColonyId !== null) {
      S.hoveredColonyId = null;
      S.wake();
    }
    if (inspectorEl) inspectorEl.classList.toggle('collapsed', !inspector.open);
    if (inspectorToggleBtn) inspectorToggleBtn.setAttribute('aria-expanded', String(inspector.open));
    syncPanelLayout();
    if (inspector.open) {
      S.updateCamReadout();
      refreshInspectorDom(true);
    }
  }
  S.setInspectorOpen = setInspectorOpen;

  function setEventsOpen(open) {
    events.open = !!open;
    if (eventsPanelEl) eventsPanelEl.classList.toggle('collapsed', !events.open);
    if (eventsToggleBtn) eventsToggleBtn.setAttribute('aria-expanded', String(events.open));
    syncPanelLayout();
    if (events.open) refreshEventsDom(true);
  }

  function getSelectedAntRef() {
    if (inspector.antId === null) return null;
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const col = S.colonies[ci];
      for (let ai = 0; ai < col.ants.length; ai++) {
        if (col.ants[ai].id === inspector.antId) return { ant: col.ants[ai], col };
      }
    }
    return null;
  }
  S.getSelectedAntRef = getSelectedAntRef;

  function getSelectedColonyRef() {
    if (inspector.colonyId === null) return null;
    for (let ci = 0; ci < S.colonies.length; ci++) {
      if (S.colonies[ci].id === inspector.colonyId) return S.colonies[ci];
    }
    return null;
  }

  // Tech-unit role names (units.js Workstream C). The inspector must never fall
  // through to 'worker' for these: aAnt.w packs UF_IS_TECH (32768) + a role
  // flag, and the shader (ANT_FS) decodes by stripping flags in descending
  // order — the label side mirrors that mapping on the role string instead.
  const ROLE_NAME_MAP = {
    worker: 'Worker', soldier: 'Soldier', healer: 'Healer', archer: 'Archer',
    scout: 'Scout', leader: 'Leader', shieldguard: 'Shieldguard',
    broodmother: 'Broodmother', hatchery: 'Hatchery', saboteur: 'Saboteur'
  };

  function getAntRoleLabel(ant) {
    if (ant.role === 'archer') return 'Archer';
    if (ant.role === 'healer') return 'Healer';
    if (ant.raiding) return 'Raider';
    if (ant.role === 'soldier' && ant.guardRole) return 'Guard';
    if (ant.role === 'soldier') return 'Soldier';
    if (ant.role in ROLE_NAME_MAP) return ROLE_NAME_MAP[ant.role];
    return 'Worker';
  }

  function getAntStateLabel(ant) {
    if (ant.role === 'archer') {
      if (ant.archerKiting) return 'kiting';
      if (ant.archerTarget) return 'firing';
      return ant.helpTimer > 0 ? 'responding' : 'patrolling';
    }
    if (ant.role === 'healer') {
      if (ant.healerFleeing) return 'fleeing';
      if (ant.healBeam) return 'healing';
      return ant.carrying ? 'returning' : 'idle';
    }
    if (ant.leashRetreatTimer > 0 || ant.guardState === 'retreat') return 'fleeing';
    if (ant.combatTarget && !ant.combatTarget._dead && ant.combatTarget.hp > 0) return 'fighting';
    if (ant.raiding) return 'raiding';
    if (ant.building) return 'building';
    if (ant.role === 'soldier' && ant.guardRole) return 'guarding';
    if (ant.carrying) return 'returning';
    if (ant.role === 'soldier') return ant.helpTimer > 0 ? 'responding' : 'patrolling';
    return 'foraging';
  }

  function getAntLifespan(ant) {
    const lifeMean = Math.max(1, S.CFG.sim.antLifeMean || 120);
    const lifeSpread = S.clampNum(S.CFG.sim.antLifeSpread ?? 0.5, 0, 0.95);
    const lifeMult = ant.lifeMult || 1; // cost-proportional lifespan (units.js stamps at spawn)
    const total = Math.max(0.5, lifeMean * lifeMult * (1 + (ant.lifeJitter || 0) * lifeSpread));
    const age = Math.max(0, ant.age || 0);
    return { age, total, remaining: Math.max(0, total - age) };
  }
  S.getAntLifespan = getAntLifespan;

  function getColonyRecentDeliveryRate(col) {
    const arr = col._recentDeliveries;
    if (!arr || arr.length === 0) return 0;
    const win = 15.0;
    const cutoff = S.worldSimTime - win;
    let prune = 0;
    let sum = 0;
    for (let i = 0; i < arr.length; i += 2) {
      if (arr[i] < cutoff) prune = i + 2;
      else sum += arr[i + 1];
    }
    if (prune > 0) arr.splice(0, prune);
    const denom = Math.max(1.0, Math.min(win, Math.max(1.0, col.simTime || win)));
    return sum / denom;
  }

  function buildAntSnapshot(ant, col) {
    const maxHp = Math.max(1, ant._maxHp || S.CFG.sim.antMaxHp || 100);
    const life = getAntLifespan(ant);
    const snap = {
      id: ant.id,
      colonyId: col ? col.id : null,
      colonyIndex: col ? col.index : -1,
      colonyName: col ? col.name : 'unknown',
      colonyColor: col ? col.spec.color : '#ffd9e5',
      role: getAntRoleLabel(ant),
      hp: +Math.max(0, ant.hp).toFixed(1),
      maxHp,
      age: +life.age.toFixed(1),
      lifespanTotal: +life.total.toFixed(1),
      lifespanRemaining: +life.remaining.toFixed(1),
      damageDealt: +(ant.damageDealt || 0).toFixed(1),
      damageTaken: +(ant.damageTaken || 0).toFixed(1),
      kills: ant.kills || 0,
      carrying: !!ant.carrying,
      foodDelivered: +(ant.foodDelivered || 0).toFixed(1),
      state: getAntStateLabel(ant),
      x: +ant.x.toFixed(1),
      y: +ant.y.toFixed(1),
      alive: !ant._dead && ant.hp > 0
    };
    inspector.lastDeadAnt = Object.assign({}, snap, { alive: false, hp: 0 });
    return snap;
  }
  S.buildAntSnapshot = buildAntSnapshot;

  // === Building inventory for the colony inspect panel (FEATURE 2) ===
  // blockKind table (structures.js): 0 tendril, 1 wall, 2 gate, 3 hub,
  // 4 reinforced wall, 5 trap, 6 turret, 7 watchtower, 8 one-way gate, 9 decoy.
  // Farms / mortars / labs are entity lists, not blockGrid cells.
  function buildBuildingSnapshot(col) {
    const cols = S.world.cols;
    const bk = S.world.blockKind;
    const bg = S.world.blockGrid;
    const counts = { walls: 0, gates: 0, farms: 0, mortars: 0, labs: 0, turrets: 0, watchtowers: 0, decoys: 0, oneways: 0, traps: 0, tendrils: 0, hubs: 0, smokestacks: 0, sporeEmitters: 0, hatcheries: 0 };
    const list = [];
    if (bk && bg && col.blockCells && col.blockCells.size) {
      for (const idx of col.blockCells) {
        const k = bk[idx] | 0;
        const x = (idx % cols) + 0.5;
        const y = ((idx / cols) | 0) + 0.5;
        if (k === 1) { counts.walls++; list.push({ kind: 'wall', label: 'Wall', x, y }); }
        else if (k === 2) { counts.gates++; list.push({ kind: 'gate', label: 'Gate', x, y }); }
        else if (k === 3) { counts.hubs++; list.push({ kind: 'hub', label: 'Hub', x, y }); }
        else if (k === 4) { counts.walls++; list.push({ kind: 'wall', label: 'Reinforced wall', x, y }); }
        else if (k === 5) { counts.traps++; list.push({ kind: 'trap', label: 'Trap', x, y }); }
        else if (k === 6) { counts.turrets++; list.push({ kind: 'turret', label: 'Turret', x, y }); }
        else if (k === 7) { counts.watchtowers++; list.push({ kind: 'watchtower', label: 'Watchtower', x, y }); }
        else if (k === 8) { counts.oneways++; list.push({ kind: 'oneway', label: 'One-way gate', x, y }); }
        else if (k === 9) { counts.decoys++; list.push({ kind: 'decoy', label: 'Decoy', x, y }); }
        else if (k === 10) { counts.smokestacks++; list.push({ kind: 'smokestack', label: 'Smokestack', x, y }); }
        else if (k === 11) { counts.sporeEmitters++; list.push({ kind: 'sporeEmitter', label: 'Spore emitter', x, y }); }
        else if (k === 12) { counts.hatcheries++; list.push({ kind: 'hatchery', label: 'Field hatchery', x, y }); }
        else { counts.tendrils++; list.push({ kind: 'tendril', label: 'Tendril', x, y }); }
      }
    }
    for (const f of (S.world.farms || [])) {
      if (f.ownerColId === col.id) { counts.farms++; list.push({ kind: 'farm', label: f.isBlack ? 'Black farm' : 'Farm', x: f.x, y: f.y }); }
    }
    for (const m of (S.world.fieldMortars || [])) {
      if (m.kind === 'mortar' && m.ownerColId === col.id) { counts.mortars++; list.push({ kind: 'mortar', label: 'Acid mortar', x: m.x, y: m.y }); }
    }
    const ts = col._tech;
    if (ts && ts.labs) {
      for (const lab of ts.labs) { counts.labs++; list.push({ kind: 'lab', label: lab.isVat ? 'Myco vat lab' : 'Lab', x: lab.x, y: lab.y }); }
    }
    // Stable order: walls/gates/farms first (the interesting ones), tendrils last.
    const rank = { wall: 0, gate: 1, oneway: 1, farm: 2, mortar: 3, lab: 4, turret: 5, watchtower: 6, decoy: 7, trap: 8, smokestack: 8.5, sporeEmitter: 8.6, hatchery: 8.7, hub: 9, tendril: 10 };
    list.sort((a, b) => (rank[a.kind] - rank[b.kind]) || (a.x - b.x) || (a.y - b.y));
    // Group non-unique entries by kind (owner: dozens of wall/gate rows are
    // noise). Group rows cycle through their instances; unique kinds stay
    // single rows. Group order follows the first occurrence (rank order).
    const groups = [];
    const byKind = new Map();
    for (const e of list) {
      let g = byKind.get(e.kind);
      if (!g) { g = { kind: e.kind, label: e.label, items: [] }; byKind.set(e.kind, g); groups.push(g); }
      g.items.push(e);
    }
    return { counts, list, groups };
  }

  // Unit list (FEATURE 1): one row per unit type present in the colony. Hover
  // highlights every unit of that type on the map; click cycles the camera to
  // the NEXT unit of that type (list order, wrap-around). No select/inspect.
  function buildUnitListHtml(col) {
    if (!col || col.ants.length === 0) return '';
    const byRole = new Map();
    for (let i = 0; i < col.ants.length; i++) {
      const a = col.ants[i];
      if (a._dead || a.hp <= 0) continue;
      const label = getAntRoleLabel(a);
      if (!byRole.has(label)) byRole.set(label, []);
      byRole.get(label).push(a.id);
    }
    if (byRole.size === 0) return '';
    let rows = '';
    for (const [label, ids] of byRole) {
      const key = 'unit:' + escapeHtml(label);
      rows += `<button type="button" class="unit-row" data-unit-role="${escapeHtml(label)}" data-unit-ids="${ids.join(',')}" data-insp-act="cycle-unit" title="Click: center on next ${escapeHtml(label)}">
        <span class="unit-row-name">${escapeHtml(label)}</span>
        <span class="unit-row-count">&times;${ids.length}</span>
      </button>`;
    }
    return `<div class="insp-sub" data-section="units">
      <div class="insp-sub-head">Units <span class="insp-badge">${col.ants.length}</span></div>
      <div class="unit-list">${rows}</div>
    </div>`;
  }

  // Building list (FEATURE 2): counts by type + a clickable list; clicking a
  // building centers the view on it.
  function buildBuildingListHtml(col) {
    if (!col) return '';
    const b = buildBuildingSnapshot(col);
    if (!b || b.list.length === 0) return '';
    const c = b.counts;
    const chips = [];
    const chipDefs = [
      ['Walls', c.walls], ['Gates', c.gates], ['Farms', c.farms], ['Mortars', c.mortars],
      ['Labs', c.labs], ['Turrets', c.turrets], ['Watch', c.watchtowers], ['Decoys', c.decoys],
      ['One-way', c.oneways], ['Traps', c.traps], ['Tendrils', c.tendrils], ['Hubs', c.hubs],
      ['Smokestacks', c.smokestacks], ['Spore', c.sporeEmitters], ['Hatcheries', c.hatcheries]
    ];
    for (const [label, n] of chipDefs) {
      if (n > 0) chips.push(`<span class="bld-chip">${escapeHtml(label)} <b>${n}</b></span>`);
    }
    let rows = '';
    for (let i = 0; i < b.groups.length; i++) {
      const g = b.groups[i];
      const n = g.items.length;
      if (n === 1) {
        const e = g.items[0];
        rows += `<button type="button" class="bld-row" data-insp-act="center-building" data-bld-kind="${escapeHtml(e.kind)}" data-bld-x="${e.x.toFixed(2)}" data-bld-y="${e.y.toFixed(2)}" title="Center view on ${escapeHtml(e.label)}">
          <span class="bld-row-name">${escapeHtml(e.label)}</span>
          <span class="bld-row-pos">(${Math.round(e.x)}, ${Math.round(e.y)})</span>
        </button>`;
      } else {
        rows += `<button type="button" class="bld-row" data-insp-act="cycle-building" data-bld-kind="${escapeHtml(g.kind)}" title="Click: center on next ${escapeHtml(g.label)}">
          <span class="bld-row-name">${escapeHtml(g.label)} <span class="bld-row-count">&times;${n}</span></span>
          <span class="bld-row-pos">cycle</span>
        </button>`;
      }
    }
    return `<div class="insp-sub" data-section="buildings">
      <div class="insp-sub-head">Buildings <span class="insp-badge">${b.list.length}</span></div>
      <div class="bld-chips">${chips.join('')}</div>
      <div class="bld-list">${rows}</div>
    </div>`;
  }

  function buildColonySnapshot(col) {
    let workers = 0, soldiers = 0, guards = 0, raiders = 0, healers = 0, archers = 0;
    let scouts = 0, leaders = 0, shieldguards = 0, broodmothers = 0, hatcheries = 0, saboteurs = 0;
    let guardSquadSize = 0;
    for (let i = 0; i < col.ants.length; i++) {
      const a = col.ants[i];
      if (a.role === 'soldier' && a.guardRole) guardSquadSize++;
      // Tech-unit roles (units.js Workstream C) are checked FIRST: their string
      // role must never fall into the legacy worker bucket.
      if (a.role === 'scout') scouts++;
      else if (a.role === 'leader') leaders++;
      else if (a.role === 'shieldguard') shieldguards++;
      else if (a.role === 'broodmother') broodmothers++;
      else if (a.role === 'hatchery') hatcheries++;
      else if (a.role === 'saboteur') saboteurs++;
      else if (a.role === 'archer') archers++;
      else if (a.role === 'healer') healers++;
      else if (a.raiding) raiders++;
      else if (a.role === 'soldier' && a.guardRole) guards++;
      else if (a.role === 'soldier') soldiers++;
      else workers++;
    }
    const pop = col.ants.length;
    const pct = (n) => (pop > 0 ? Math.round((n / pop) * 100) : 0);

    const cols = S.world.cols;
    const bk = S.world.blockKind;
    let tendrils = 0, hubs = 0, walls = 0, gates = 0, maxNetworkDist = 0;
    for (const idx of col.blockCells) {
      const k = bk ? bk[idx] : 0;
      if (k === 1) walls++;
      else if (k === 2) gates++;
      else if (k === 3) hubs++;
      else tendrils++;
      const bx = (idx % cols) + 0.5;
      const by = ((idx / cols) | 0) + 0.5;
      const d = Math.hypot(bx - col.home.x, by - col.home.y);
      if (d > maxNetworkDist) maxNetworkDist = d;
    }
    const totalBlocks = col.blockCells.size;
    const maxHealthRef = Math.max(1, totalBlocks * Math.max(1, S.CFG.sim.blockHp || 40));
    const rs = col.raidState;
    return {
      id: col.id,
      index: col.index,
      name: col.name,
      color: col.spec.color,
      health: +Math.max(0, col.health || 0).toFixed(1),
      healthMaxRef: +maxHealthRef.toFixed(1),
      nestHp: +Math.max(0, col.nestHp || 0).toFixed(1),
      maxNestHp: Math.max(1, col.maxNestHp || S.CFG.sim.nestHp || 100),
      population: pop,
      distribution: {
        workers,
        soldiers,
        guards,
        raiders,
        healers,
        archers,
        scouts,
        leaders,
        shieldguards,
        broodmothers,
        hatcheries,
        saboteurs,
        workerPct: pct(workers),
        soldierPct: pct(soldiers),
        guardPct: pct(guards),
        raiderPct: pct(raiders),
        healerPct: pct(healers),
        archerPct: pct(archers),
        scoutPct: pct(scouts),
        leaderPct: pct(leaders),
        shieldguardPct: pct(shieldguards),
        broodmotherPct: pct(broodmothers),
        hatcheryPct: pct(hatcheries),
        saboteurPct: pct(saboteurs)
      },
      foodBank: +Math.max(0, col.foodBank || 0).toFixed(1),
      deliveries: col.deliveries || 0,
      deliveryRate: +getColonyRecentDeliveryRate(col).toFixed(2),
      aggression: +S.clampNum(col.aggression || 0, 0, 1).toFixed(3),
      structures: {
        total: totalBlocks,
        blocks: tendrils + hubs,
        tendrils,
        hubs,
        walls,
        gates,
        maxNetworkDist: +maxNetworkDist.toFixed(1)
      },
      raid: {
        active: !!rs,
        remaining: rs ? +rs.remaining.toFixed(1) : 0,
        cooldown: +(col.raidCooldown || 0).toFixed(1),
        targetId: rs ? rs.targetId : null,
        activeRaiders: raiders
      },
      war: buildWarSnapshot(col),
      strategy: buildStrategySnapshot(col),
      brain: buildBrainSnapshot(col),
      tech: buildTechSnapshot(col),
      guardSquadSize
    };
  }

  // FEATURE 4: highest-aggro target + current raid target, color-named.
  function buildWarSnapshot(col) {
    let bestAttacker = null, bestRemaining = 0;
    const pfx = col.id + ':';
    for (const [k, v] of S.colonyAggro.entries()) {
      if (!k.startsWith(pfx) || v <= 0) continue;
      const atkId = parseInt(k.slice(pfx.length), 10);
      if (Number.isNaN(atkId)) continue;
      const atk = S.colonies.find((c) => c.id === atkId);
      if (!atk || atk.ants.length === 0) continue;
      if (v > bestRemaining) { bestRemaining = v; bestAttacker = atk; }
    }
    const rs = col.raidState;
    const raidTarget = rs ? S.findLivingColonyById(rs.targetId) : null;
    return {
      angryAt: bestAttacker ? { id: bestAttacker.id, name: bestAttacker.name, color: bestAttacker.spec.color } : null,
      angryRemaining: +bestRemaining.toFixed(1),
      raiding: raidTarget ? { id: raidTarget.id, name: raidTarget.name, color: raidTarget.spec.color } : null
    };
  }
  S.buildWarSnapshot = buildWarSnapshot;

  // Genome archetype snapshot for the inspector (descriptive label only).
  function buildStrategySnapshot(col) {
    if (!col || !col.genome || !S.CFG.sim.tacticsEnabled) return null;
    const idx = S.genomeArchetypeIdx(col);
    const label = S.archetypeLabel(idx);
    if (!label) return null;
    return { key: label, label, weight: +(col.fitnessEMA || 0).toFixed(2) };
  }

  // Tech snapshot for the inspector tree (only built when the inspector renders).
  function buildTechSnapshot(col) {
    if (!col || !col.tech || !S.CFG.sim.techEnabled || !S.TECH_NODES) return null;
    const t = col.tech;
    const nodes = S.TECH_NODES.map((n) => ({
      id: n.id,
      name: n.name,
      branch: n.branch,
      unlocked: t.unlocked.has(n.id),
      researchable: S.canResearchTech ? S.canResearchTech(col, n.id) : false,
      cost: S.techCostOf ? S.techCostOf(col, n.id) : 0
    }));
    const r = t.researching;
    return {
      nodes,
      unlockedCount: t.unlocked.size,
      researchPts: +Math.max(0, t.researchPts).toFixed(1),
      researching: r ? {
        id: r.id,
        name: (S.TECH_BY_ID[r.id] && S.TECH_BY_ID[r.id].name) || r.id,
        progress: Math.round(S.clampNum(r.progress, 0, 1) * 100),
        cost: S.techCostOf ? +S.techCostOf(col, r.id).toFixed(1) : 0
      } : null,
      labCell: (t.labCell !== null && t.labCell !== undefined)
    };
  }

  // Tech descriptions: what each node does, shown in the click-explanation
  // popup. Kept in sync with TECH_NODES in config.js.
  const TECH_DESC = {
    fort_watchtower: 'Raises a watchtower cell: wide alarm relay that warns the colony of approaching enemies early.',
    fort_reinforced: 'Unlocks reinforced walls — a stronger wall tier with higher HP for the perimeter ring.',
    fort_traps: 'Seeds trap cells on owned floor tiles: enemies crossing them take damage and are slowed.',
    fort_turret: 'Unlocks turrets: auto-attacking structures with line-of-sight gating. Ants must build mazes so turrets can cover approach lanes.',
    fort_maze: 'Enables baffle-maze wall placement: the colony weaves confusing wall mazes to slow raiders.',
    fort_oneway: 'Unlocks one-way gates: passage only for the colony\'s own ants, sealed to enemies.',
    fort_decoy: 'Unlocks decoy beacons: fake targets that draw enemy aggro away from the real nest.',
    proj_sappers: 'Field engineering: workers can tunnel through enemy walls when the cost-benefit says so — tunneling is gated on this node.',
    proj_saboteur: 'Unlocks the Saboteur unit: a siege specialist that ignores enemy ants and chews structures at 4x damage.',
    proj_mortar: 'Unlocks the acid mortar: a forward-deployed field structure that lobs high-arc acid shells over walls.',
    proj_breach: 'Breach charges: raiders place a charge that briefly opens an enemy wall/gate cell for shock entry, then it restores.',
    proj_pillage: 'Lab siphon: raiders can steal research points from an enemy lab they reach.',
    proj_bosshunter: 'Boss Hunter: soldiers that find the boss or a mini-boss drop a pheromone beacon at the contact point, marking it so nearby allies converge on the fight.',
    smoke_spore: 'Spore Cloud: unlocks the spore emitter structure — a solid pod that puffs a temporary local cloud breaking turret line-of-sight whenever enemies are sensed near it.',
    smoke_stack: 'Smokestack: a solid structure cell that continuously emits smoke into the surroundings, obscuring the area for everyone but the colony\'s own smoke-aware ants.',
    smoke_trails: 'Smoke-Trail Adaptation: the colony\'s ants learn to navigate through smoke — they treat dense smoke as a far weaker obstacle and push through it instead of veering away.',
    smoke_sight: 'Smoke-Sight: ants detect food and pheromone trails through smoke — the smoke no longer suppresses their antenna sensing of both.',
    smoke_blight: 'Smoke Blight: enemy ants caught in dense smoke take damage over time — the smoke becomes a weapon against intruders, while your own ants are immune (blighted ants pulse a warning tint).',
    smoke_genes: 'Smoke Genes: the colony\'s genome leans into smoke — it spawns more smoke-tolerant warriors and its ants move and fight inside smoke instead of around it.',
    smoke_search: 'Smoke-Search: depth-6 upgrade to Smoke-Sight — soldiers and archers detect and shoot enemy ants through smoke occlusion.',
    brood_scout: 'Unlocks the Scout unit: wide-sense intel ant that reveals enemy structures and food to the colony.',
    brood_leader: 'Unlocks the Leader unit: a costly aura unit that buffs nearby allies but draws higher aggro.',
    brood_bodyguard: 'Unlocks the Shieldguard unit: a tanky guard with 1.45x HP that protects the nest.',
    brood_broodmother: 'Unlocks the Broodmother: a mobile spawn point that lays eggs on the move (supplementary, not a replacement for the nest).',
    brood_nursery: 'Field hatchery: unlocks the hatchery structure — broodmothers root in during a raid to reinforce the raid position with eggs.',
    myco_farmnet: 'Farm network: connected farms share storage, so a colony\'s food pool balances across its farms — linked farms show a dull green connection vein.',
    myco_overclock: 'Myco vat: the colony grows distinct vat farms — a new farm type with its own bio-vat rendering (same output rates).',
    myco_vault: 'Hardened vault lab: the lab becomes a defended structure — raiders must break through to siphon it.',
    myco_traplab: 'Volatile spores: the vaulted lab bursts, damaging raiders who hit a lab cell.',
    myco_pherotrails: 'Pheromone Trails: foragers that sense food mark the approach with food-trail pheromone, building a visible route to every source they discover — trail-trusting colonies weave a stronger network.'
  };

  // Tech tree panel: 5 branches, each rendered as an actual TREE — nodes are
  // grouped under their prereq parent (a node with prereq [X] is a child of X;
  // no resolvable same-branch prereq = root), indented by parent-chain depth
  // with CSS connector lines so forks (fort_watchtower → reinforced/maze,
  // proj_saboteur → mortar/bosshunter, two myco roots) are visually visible.
  // Siblings sort by (config depth, id). Nodes light up when unlocked; current
  // research shows a progress bar. Nodes whose prereqs are not met are greyed
  // (never researchable). Gated: only rendered from the colony inspector (no
  // hot-path cost). Collapsible via the header (FEATURE 3).
  function buildTechTreeHtml(tech, colonyColor) {
    if (!tech) return '';
    const accent = escapeHtml(colonyColor || '#e3256b');
    const collapsed = inspector.techCollapsed;
    const research = tech.researching
      ? `<div class="tech-research">
           <span class="tech-research-name">Researching: ${escapeHtml(tech.researching.name)}</span>
           <span class="tech-research-meta">${tech.researching.cost} pts</span>
         </div>
         <div class="insp-bar"><div class="insp-bar-fill tech" style="width:${tech.researching.progress}%"></div></div>`
      : '<div class="tech-research"><span class="tech-research-name" style="opacity:0.6">No active research</span></div>';
    let branchesHtml = '';
    for (let bi = 0; bi < S.TECH_BRANCHES.length; bi++) {
      const br = S.TECH_BRANCHES[bi];
      // Collect the branch's snapshot nodes. The snapshot carries no depth
      // field, so depth/sort always come from the config node.
      const branchNodes = [];
      const inBranch = {};
      for (let ni = 0; ni < tech.nodes.length; ni++) {
        const n = tech.nodes[ni];
        if (n.branch === br.key) { branchNodes.push(n); inBranch[n.id] = true; }
      }
      // Parent map: a node is a CHILD of its first prereq that resolves inside
      // this branch; if none resolve in-branch (or the "prereq" is itself), it
      // is a root. Defensive against cycles: nodes unreachable from any root
      // (e.g. a prereq loop) are re-rooted so nothing is lost.
      const parentOf = {};
      for (let xi = 0; xi < branchNodes.length; xi++) {
        const n = branchNodes[xi];
        const raw = S.TECH_BY_ID[n.id];
        let pid = null;
        if (raw && raw.prereq) {
          for (let pi = 0; pi < raw.prereq.length; pi++) {
            if (raw.prereq[pi] !== n.id && inBranch[raw.prereq[pi]]) { pid = raw.prereq[pi]; break; }
          }
        }
        parentOf[n.id] = pid;
      }
      const kidsOf = {};
      const roots = [];
      for (let xi = 0; xi < branchNodes.length; xi++) {
        const n = branchNodes[xi];
        const pid = parentOf[n.id];
        if (pid) (kidsOf[pid] = kidsOf[pid] || []).push(n);
        else roots.push(n);
      }
      // Defensive cycle guard: DFS the child forest; any back edge (node whose
      // parent is still on the stack) is cut — the node becomes a root and its
      // edge is removed from kidsOf — so every node renders exactly once.
      const state = {}; // 0 unvisited, 1 on stack (gray), 2 done (black)
      const dfs = (n) => {
        state[n.id] = 1;
        const kids = kidsOf[n.id];
        if (kids) {
          for (let ki = kids.length - 1; ki >= 0; ki--) {
            const c = kids[ki];
            if (state[c.id] === 1) {
              // back edge: cut it, make the child a root
              kids.splice(ki, 1);
              parentOf[c.id] = null;
              roots.push(c);
            } else if (!state[c.id]) {
              dfs(c);
            }
          }
        }
        state[n.id] = 2;
      };
      for (let xi = roots.length - 1; xi >= 0; xi--) {
        if (!state[roots[xi].id]) dfs(roots[xi]);
      }
      // Sibling order within each tree level: (config depth, id) — same
      // comparator as the old flat list.
      const byDepth = (a, b) => {
        const na = S.TECH_BY_ID[a.id], nb = S.TECH_BY_ID[b.id];
        const da = (na && na.depth) | 0, db = (nb && nb.depth) | 0;
        return (da - db) || (a.id < b.id ? -1 : 1);
      };
      roots.sort(byDepth);
      for (const kidKey in kidsOf) kidsOf[kidKey].sort(byDepth);
      // Render one node row, then recursively nest its children in a
      // .tech-kids container (CSS indents + draws the parent→child connector).
      const renderNode = (n, level) => {
        const raw = S.TECH_BY_ID[n.id];
        const depth = (raw && raw.depth | 0) || (level + 1);
        let cls = 'tech-node locked';
        let badge = '—';
        if (tech.researching && tech.researching.id === n.id) {
          cls = 'tech-node researching';
          badge = tech.researching.progress + '%';
        } else if (n.unlocked) {
          cls = 'tech-node unlocked';
          badge = '✓';
        } else if (n.researchable) {
          cls = 'tech-node available';
          badge = Math.round(n.cost) + 'p';
        }
        // Prereq hint: names of locked prerequisites (why this node is greyed).
        let prereqTxt = '';
        if (raw && raw.prereq && raw.prereq.length) {
          const missing = [];
          for (let pi = 0; pi < raw.prereq.length; pi++) {
            const pn = S.TECH_BY_ID[raw.prereq[pi]];
            if (pn) missing.push(pn.name);
          }
          if (missing.length) prereqTxt = ' — needs ' + missing.join(' + ');
        }
        let html = `<div class="${cls} tech-node-l${level} tech-node-click" data-tech-id="${escapeHtml(n.id)}" title="${escapeHtml(n.name + prereqTxt)}">
          <span class="tech-node-depth">${depth}.</span>
          <span class="tech-node-name">${escapeHtml(n.name)}</span>
          <span class="tech-node-state">${badge}</span>
        </div>`;
        const kids = kidsOf[n.id];
        if (kids && kids.length) {
          let kidsHtml = '';
          for (let ki = 0; ki < kids.length; ki++) kidsHtml += renderNode(kids[ki], level + 1);
          html += `<div class="tech-kids">${kidsHtml}</div>`;
        }
        return html;
      };
      let rows = '';
      for (let xi = 0; xi < roots.length; xi++) rows += renderNode(roots[xi], 0);
      branchesHtml += `<div class="tech-branch">
        <div class="tech-branch-head">${escapeHtml(br.label)}</div>
        ${rows}
      </div>`;
    }
    const body = collapsed ? '' : `<div class="tech-body">
      ${research}
      <div class="tech-branches">${branchesHtml}</div>
    </div>`;
    return `<div class="tech-panel${collapsed ? ' collapsed' : ''}" data-collapse-section="tech">
      <button type="button" class="tech-head tech-collapse-head" data-insp-act="toggle-collapse" data-collapse-key="tech" aria-expanded="${collapsed ? 'false' : 'true'}">
        <span class="tech-collapse-arrow">${collapsed ? '▸' : '▾'}</span>
        <span>Tech Tree</span>
        <span class="tech-pts" style="color:${accent}">pts ${tech.researchPts}</span>
        <span style="margin-left:auto;font-size:8px;opacity:0.7">${tech.unlockedCount}/${S.TECH_NODES.length} unlocked</span>
      </button>
      ${body}
    </div>`;
  }

  // Tech-node click: floating explanation popup. Anchored to the clicked node;
  // closes on any outside click / Esc.
  let _techPopEl = null;
  function _closeTechPop() {
    if (_techPopEl) { _techPopEl.remove(); _techPopEl = null; }
  }
  function showTechExplain(anchorEl, techId) {
    _closeTechPop();
    const node = S.TECH_BY_ID[techId];
    const desc = TECH_DESC[techId] || (node ? node.name : techId);
    const pop = document.createElement('div');
    pop.className = 'tech-pop';
    pop.innerHTML = `<span class="tech-pop-close" title="Close">&times;</span>
      <div class="tech-pop-title">${escapeHtml(node ? node.name : techId)}</div>
      <div>${escapeHtml(desc)}</div>`;
    document.body.appendChild(pop);
    _techPopEl = pop;
    // Position near the anchor, clamped into the viewport.
    const r = anchorEl.getBoundingClientRect();
    const pw = Math.min(240, window.innerWidth - 20);
    pop.style.maxWidth = pw + 'px';
    let left = r.right + 10;
    if (left + pw > window.innerWidth - 8) left = Math.max(8, r.left - pw - 10);
    let top = r.top - 6;
    if (top + pop.offsetHeight > window.innerHeight - 8) top = window.innerHeight - 8 - pop.offsetHeight;
    if (top < 8) top = 8;
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
    const close = pop.querySelector('.tech-pop-close');
    close.addEventListener('click', (ev) => { ev.stopPropagation(); _closeTechPop(); });
    // One-shot outside dismiss.
    const outside = (ev) => {
      if (!pop.contains(ev.target)) { _closeTechPop(); document.removeEventListener('mousedown', outside, true); }
    };
    setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
  }

  // Brain view snapshot: levers, recent mutation deltas, fitness history.
  function buildBrainSnapshot(col) {
    if (!col || !col.genome || !col.learn || !S.CFG.sim.tacticsEnabled) return null;
    const levers = [];
    for (let i = 0; i < S.K_LEVERS; i++) levers.push({ name: S.LEVER_KEYS[i], v: +col.genome[i].toFixed(3) });
    const L = col.learn;
    return {
      levers,
      fitnessEMA: +(col.fitnessEMA || 0).toFixed(3),
      fitnessHistory: L.history.slice(-20),
      recentMutations: L.lastMutations.slice(-6),
      sigma: +L.sigma.toFixed(3),
      trials: L.trials,
      accepted: L.accepted,
      parentId: col.parentId,
      gen: col.gen || 0
    };
  }

  function buildBrainPanelHtml(brain) {
    if (!brain) return '';
    const collapsed = inspector.brainCollapsed;
    const leverHtml = brain.levers.map((l) => {
      const pct = Math.round(l.v * 100);
      const hue = Math.round(l.v * 120);
      return `<div class="brain-lever">
        <span class="brain-lever-name">${escapeHtml(l.name)}</span>
        <span class="brain-lever-bar"><span class="brain-lever-fill" style="left:0;width:${pct}%;background:hsl(${hue},70%,55%)"></span></span>
        <span class="brain-lever-val">${pct}</span>
      </div>`;
    }).join('');
    const mutHtml = brain.recentMutations.length
      ? brain.recentMutations.map((m) => `<span class="brain-mut-badge${m.d >= 0 ? ' pos' : ''}">${escapeHtml(m.lever)} ${m.d >= 0 ? '+' : ''}${m.d.toFixed(2)}</span>`).join('')
      : '<span style="opacity:0.5;font-size:8px">no recent mutations</span>';
    const hist = brain.fitnessHistory;
    let sparkHtml = '';
    if (hist.length) {
      const maxAbs = Math.max(0.05, ...hist.map((h) => Math.abs(h)));
      sparkHtml = '<div class="brain-sparkline">' + hist.map((h) => {
        const frac = Math.abs(h) / maxAbs;
        const barH = Math.max(2, Math.round(frac * 16));
        const col = h >= 0 ? '#52e07c' : '#e3256b';
        return `<span class="brain-spark-bar" style="height:${barH}px;background:${col};opacity:0.85"></span>`;
      }).join('') + '</div>';
    }
    const body = collapsed ? '' : `<div class="brain-body">
      <div class="brain-levers">${leverHtml}</div>
      <div class="brain-mutations">${mutHtml}</div>
      ${sparkHtml}
    </div>`;
    return `<div class="brain-panel${collapsed ? ' collapsed' : ''}" data-collapse-section="brain">
      <button type="button" class="brain-head brain-collapse-head" data-insp-act="toggle-collapse" data-collapse-key="brain" aria-expanded="${collapsed ? 'false' : 'true'}">
        <span class="brain-collapse-arrow">${collapsed ? '▸' : '▾'}</span>
        <span>Brain</span>
        <span style="margin-left:auto;font-size:8px;opacity:0.7">σ ${brain.sigma.toFixed(2)} · fit ${brain.fitnessEMA.toFixed(2)} · ${brain.accepted}/${brain.trials} kept</span>
      </button>
      ${body}
    </div>`;
  }

  function buildLeaderboardSnapshot() {
    const items = [];
    for (let i = 0; i < S.colonies.length; i++) {
      const col = S.colonies[i];
      items.push({
        rank: 0,
        id: col.id,
        index: col.index,
        name: col.name,
        color: col.spec.color,
        population: col.ants.length,
        health: +Math.max(0, col.health || 0).toFixed(1),
        nestHp: +Math.max(0, col.nestHp || 0).toFixed(1),
        maxNestHp: Math.max(1, col.maxNestHp || S.CFG.sim.nestHp || 100)
      });
    }
    items.sort((a, b) => (b.population - a.population) || (b.health - a.health) || (a.id - b.id));
    for (let i = 0; i < items.length; i++) items[i].rank = i + 1;
    return items;
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  S.escapeHtml = escapeHtml;

  // FEATURE 4: render a war target as a color-chip + name, or an em-dash.
  function warHtml(target, extra) {
    if (!target) return '—';
    const suffix = extra ? ' <span class="insp-war-rem">' + extra + 's</span>' : '';
    return '<span class="insp-chip" style="background:' + escapeHtml(target.color) + ';display:inline-block;vertical-align:-1px;margin-right:4px"></span>' +
      escapeHtml(target.name) + suffix;
  }

  // FEATURE 4c: notable-events feed (newest first, capped, colony color dot).
  function buildLiveEventsHtml() {
    const evs = S.liveEvents.slice(-40).reverse();
    let html = `
      <div class="lb-head ev-head">
        <span>Notable Events</span>
        <span class="insp-badge">${S.liveEvents.length}</span>
      </div>`;
    if (evs.length === 0) {
      html += '<div class="insp-empty ev-empty">No notable events yet…</div>';
    } else {
      html += '<div class="lb-list ev-list">';
      for (const ev of evs) {
        const dot = ev.color
          ? '<span class="insp-chip ev-dot" style="background:' + escapeHtml(ev.color) + '"></span>'
          : '<span class="insp-chip ev-dot" style="background:#888"></span>';
        html += `
          <div class="ev-row">
            ${dot}
            <span class="ev-text">${escapeHtml(ev.text)}</span>
            <span class="ev-t">${Math.floor(ev.t / 60)}:${String(Math.floor(ev.t % 60)).padStart(2, '0')}</span>
          </div>`;
      }
      html += '</div>';
    }
    return html;
  }

  function refreshEventsDom(force) {
    if (!eventsBodyEl) return;
    if (!force && !events.open) return;
    if (!force && events._lastRenderedSeq === S.liveEventSeq && events._lastRenderedLen === S.liveEvents.length) return;
    // Same pointer-stability guard as the inspector: don't rebuild under the
    // cursor; apply the pending refresh when the pointer leaves.
    if (!force && eventsBodyEl.matches(':hover')) {
      events._dirty = true;
      return;
    }
    events._lastRenderedSeq = S.liveEventSeq;
    events._lastRenderedLen = S.liveEvents.length;
    eventsBodyEl.innerHTML = buildLiveEventsHtml();
  }
  S.refreshEventsDom = refreshEventsDom;

  // === Structure inspector (view 'structure') ===
  // Human labels for blockGrid cell kinds (structures.js K_* table).
  const BLOCK_KIND_LABELS = {
    0: 'Tendril', 1: 'Wall', 2: 'Gate', 3: 'Hub', 4: 'Reinforced wall',
    5: 'Trap', 6: 'Turret', 7: 'Watchtower', 8: 'One-way gate', 9: 'Decoy',
    10: 'Smokestack', 11: 'Spore emitter', 12: 'Field hatchery'
  };

  function findColonyById(id) {
    for (let ci = 0; ci < S.colonies.length; ci++) {
      if (S.colonies[ci].id === id) return S.colonies[ci];
    }
    return null;
  }

  // Resolve the currently-selected structure into a compact live snapshot.
  // Returns null if the structure no longer exists (destroyed / decayed / gone).
  function buildStructureSnapshot() {
    const sel = inspector.structSel;
    if (!sel) return null;
    const world = S.world;

    if (sel.type === 'block') {
      const idx = sel.cellIdx;
      if (!world.blockGrid || idx < 0 || idx >= world.blockGrid.length) return null;
      const ownerVal = world.blockGrid[idx];
      if (!ownerVal) return null; // cell cleared
      const kind = world.blockKind ? world.blockKind[idx] : 0;
      // blockGrid stores colony index + 1 (not the colony id).
      const col = S.colonies[ownerVal - 1] || null;
      const hp = world.blockHp ? (world.blockHp[idx] || 0) : 0;
      const maxHp = (typeof S.structureHpForKind === 'function' ? S.structureHpForKind(kind) : -1);
      const nominalMax = maxHp >= 0 ? maxHp
        : (kind === 3) ? Math.max(1, S.CFG.sim.hubHp || 80)
        : (kind === 2) ? Math.max(1, S.CFG.sim.gateHp || 90)
        : Math.max(1, S.CFG.sim.blockHp || 40);
      return {
        type: 'block',
        kind,
        kindLabel: BLOCK_KIND_LABELS[kind] || ('Block ' + kind),
        hp, maxHp: nominalMax,
        ownerName: col ? col.name : '—',
        ownerColor: col ? S.colColorOf(col) : '#888',
        ownerColId: col ? col.id : null,
        x: idx % world.cols, y: Math.floor(idx / world.cols),
        alive: true
      };
    }

    if (sel.type === 'farm') {
      const farms = world.farms || [];
      let farm = null;
      for (let i = 0; i < farms.length; i++) if (farms[i].id === sel.farmId) { farm = farms[i]; break; }
      if (!farm) return null;
      const col = findColonyById(farm.ownerColId);
      return {
        type: 'farm',
        kindLabel: farm.isBlack ? 'Black farm' : 'Farm',
        hp: farm.hp, maxHp: farm.maxHp,
        ownerName: col ? col.name : '—',
        ownerColor: col ? S.colColorOf(col) : '#888',
        ownerColId: farm.ownerColId,
        x: farm.x, y: farm.y,
        productivity: farm.productivity,
        tending: !!(farm._tendingAnt),
        untendedTime: farm.untendedTime || 0,
        alive: true
      };
    }

    if (sel.type === 'mortar') {
      const fs = world.fieldMortars || [];
      let m = null, bestD = 0.75;
      for (let i = 0; i < fs.length; i++) {
        const e = fs[i];
        if (e.kind !== 'mortar') continue;
        const d = Math.hypot(e.x - sel.x, e.y - sel.y);
        if (d <= bestD) { bestD = d; m = e; }
      }
      if (!m) return null;
      const col = findColonyById(m.ownerColId);
      return {
        type: 'mortar',
        kindLabel: 'Acid mortar',
        hp: m.hp, maxHp: m.maxHp,
        ownerName: col ? col.name : '—',
        ownerColor: col ? S.colColorOf(col) : '#888',
        ownerColId: m.ownerColId,
        x: m.x, y: m.y,
        alive: true
      };
    }

    if (sel.type === 'lab') {
      const col = findColonyById(sel.ownerColId);
      const labs = (col && col._tech && col._tech.labs) ? col._tech.labs : [];
      let lab = null, bestD = 0.75;
      for (let i = 0; i < labs.length; i++) {
        const e = labs[i];
        const d = Math.hypot(e.x - sel.x, e.y - sel.y);
        if (d <= bestD) { bestD = d; lab = e; }
      }
      if (!lab) return null;
      const tags = [];
      if (lab.isVat) tags.push('vat');
      if (lab.overclocked) tags.push('overclocked');
      if (lab.trapped) tags.push('trapped');
      if (lab.vaulted) tags.push('vaulted');
      return {
        type: 'lab',
        kindLabel: 'Research lab' + (tags.length ? ' (' + tags.join(', ') + ')' : ''),
        hp: null, maxHp: null,
        ownerName: col ? col.name : '—',
        ownerColor: col ? S.colColorOf(col) : '#888',
        ownerColId: sel.ownerColId,
        x: lab.x, y: lab.y,
        alive: true
      };
    }

    if (sel.type === 'wall') {
      const wIdx = sel.iy * S.WALL_COLS + sel.ix;
      if (!S.wallGrid || !S.wallGrid[wIdx]) return null; // wall cell erased
      const ownerVal = S.wallOwner ? S.wallOwner[wIdx] : 0;
      // wallOwner stores colony index + 1 (not the colony id).
      const col = ownerVal ? (S.colonies[ownerVal - 1] || null) : null;
      const hp = S.wallHp ? (S.wallHp[wIdx] || 0) : 0;
      const maxHp = Math.max(1, S.wallMaxHp || 40);
      return {
        type: 'wall',
        kindLabel: S.bedrockGrid && S.bedrockGrid[wIdx] ? 'Bedrock' : 'User wall',
        hp, maxHp,
        ownerName: col ? col.name : 'Unclaimed',
        ownerColor: col ? S.colColorOf(col) : '#888',
        ownerColId: col ? col.id : null,
        x: sel.ix, y: sel.iy,
        alive: true
      };
    }

    return null;
  }

  function refreshInspectorDom(force) {
    if (!inspectorBodyEl) return;
    if (!force && !inspector.open) return;

    // Pointer-stability: a full innerHTML rebuild destroys the element under the
    // cursor, which fires spurious mouseover/mouseleave (flickering selection) and
    // swallows clicks whose pointerdown landed on the old node. If the pointer is
    // over the panel, defer the refresh (a flag makes the next loop apply it) so
    // hover/click never races the DOM rebuild; a forced refresh (view switch)
    // always applies so navigation never feels stuck.
    if (!force && inspectorBodyEl.matches(':hover')) {
      S._inspectorDirty = true;
      return;
    }

    // Default view: Colony Leaderboard ranked by population descending
    if (inspector.view === 'leaderboard') {
      const ranked = buildLeaderboardSnapshot();
      const maxPop = ranked.length > 0 ? Math.max(1, ranked[0].population) : 1;
      let html = `<div class="lb-col">
        <div class="lb-head">
          <span>Colony Leaderboard</span>
          <span class="insp-badge">${ranked.length} alive</span>
        </div>`;
      if (ranked.length === 0) {
        html += '<div class="insp-empty">No active colonies — respawning...</div>';
      } else {
        html += '<div class="lb-list" data-section="leaderboard">';
        for (let i = 0; i < ranked.length; i++) {
          const r = ranked[i];
          const pct = S.clampNum((r.population / maxPop) * 100, 0, 100).toFixed(1);
          html += `
            <button type="button" class="lb-row" data-insp-act="open-colony" data-col-id="${r.id}" data-col-idx="${r.index}" data-rank="${r.rank}">
              <div class="lb-row-top">
                <span class="lb-rank">#${r.rank}</span>
                <span class="insp-chip" style="background:${escapeHtml(r.color)}"></span>
                <span class="lb-name">${escapeHtml(r.name)}<span class="lb-id">#${r.id}</span></span>
                <span class="lb-pop">${r.population}</span>
              </div>
              <div class="lb-bar"><div class="lb-bar-fill" style="width:${pct}%;background:${escapeHtml(r.color)}"></div></div>
            </button>`;
        }
        html += '</div>';
      }
      html += '<div class="lb-hint">Click a colony to inspect · or click any ant</div>';
      html += `</div>`;
      inspectorBodyEl.innerHTML = html;
      return;
    }

    // Structure view: compact "what is this?" panel for walls/structures.
    if (inspector.view === 'structure') {
      const snap = buildStructureSnapshot();
      if (!snap) {
        // Structure was destroyed/decayed while selected: drop back to leaderboard.
        inspector.view = 'leaderboard';
        inspector.structSel = null;
        inspector.antId = null;
        inspector.colonyId = null;
        inspector.following = false;
        inspector.lastDeadAnt = null;
        refreshInspectorDom(true);
        return;
      }
      const ownerCol = findColonyById(snap.ownerColId);
      const ownerIdx = ownerCol ? ownerCol.index : -1;
      const backTitle = ownerCol ? `Back to ${ownerCol.name}` : 'Back to leaderboard';
      let html = `
        <div class="insp-nav">
          <button type="button" class="insp-back" data-insp-act="nav-back" title="${escapeHtml(backTitle)}" aria-label="${escapeHtml(backTitle)}">←</button>
          <span class="insp-nav-title">Structure Inspector</span>
        </div>
        <div class="insp-section" data-section="structure">
          <div class="insp-head">
            <span class="insp-chip" style="background:${escapeHtml(snap.ownerColor)}"></span>
            <span>${escapeHtml(snap.kindLabel)}</span>
            <span class="insp-badge">${escapeHtml(snap.ownerName)}</span>
          </div>`;
      if (snap.hp !== null && snap.maxHp > 0) {
        const hpPct = S.clampNum((snap.hp / snap.maxHp) * 100, 0, 100).toFixed(1);
        html += `
          <div class="insp-bar-wrap">
            <div class="insp-bar-label"><span>HP</span><span>${Math.ceil(snap.hp)} / ${snap.maxHp}</span></div>
            <div class="insp-bar"><div class="insp-bar-fill hp" style="width:${hpPct}%"></div></div>
          </div>`;
      }
      html += '<div class="insp-grid">';
      if (snap.type === 'block') {
        html += `<div class="insp-kv"><span class="k">Cell</span><span class="v">(${snap.x}, ${snap.y})</span></div>`;
      } else if (snap.type === 'farm') {
        html += `<div class="insp-kv"><span class="k">Plot</span><span class="v">(${snap.x.toFixed(1)}, ${snap.y.toFixed(1)})</span></div>
                 <div class="insp-kv"><span class="k">Productivity</span><span class="v">${(snap.productivity * 100).toFixed(0)}%</span></div>
                 <div class="insp-kv"><span class="k">Tending</span><span class="v">${snap.tending ? 'Ant tending' : (snap.untendedTime > 0 ? 'Untended ' + snap.untendedTime.toFixed(0) + 's' : '—')}</span></div>`;
      } else {
        html += `<div class="insp-kv"><span class="k">Position</span><span class="v">(${snap.x}, ${snap.y})</span></div>`;
      }
      html += `<div class="insp-kv" style="grid-column:1 / -1"><span class="k">Owner</span><span class="v">${escapeHtml(snap.ownerName)}</span></div>
               </div>
          <div class="insp-actions">
            ${ownerIdx >= 0 ? `<button type="button" class="insp-btn" data-insp-act="jump-colony" data-col-idx="${ownerIdx}">Open owner colony</button>` : ''}
          </div>
        </div>`;
      inspectorBodyEl.innerHTML = html;
      return;
    }

    const antRef = (inspector.view === 'ant') ? getSelectedAntRef() : null;
    const colRef = getSelectedColonyRef() || (antRef ? antRef.col : null);
    let antSnap = null;
    if (inspector.view === 'ant') {
      if (antRef) {
        antSnap = buildAntSnapshot(antRef.ant, antRef.col);
      } else if (inspector.antId !== null && inspector.lastDeadAnt && inspector.lastDeadAnt.id === inspector.antId) {
        antSnap = inspector.lastDeadAnt;
      }
    }
    // Ant view shows ant-specific info only: the full colony snapshot (brain
    // graph, tech tree, war, structures) belongs to the colony inspector. The
    // ant view only needs light colony meta for the back-title and jump button.
    const antView = inspector.view === 'ant';
    const colMeta = colRef ? { name: colRef.name, index: colRef.index } : null;
    const colSnap = (!antView && colRef) ? buildColonySnapshot(colRef) : null;

    let html = '';
    if (antView) {
      const backTitle = colMeta ? `Back to ${colMeta.name}` : 'Back to leaderboard';
      html += `
        <div class="insp-nav">
          <button type="button" class="insp-back" data-insp-act="nav-back" title="${escapeHtml(backTitle)}" aria-label="${escapeHtml(backTitle)}">←</button>
          <span class="insp-nav-title">Ant Inspector</span>
          ${colMeta ? '<button type="button" class="insp-nav-link" data-insp-act="nav-leaderboard" title="Return to colony leaderboard">Ranks</button>' : ''}
        </div>`;
    } else {
      html += `
        <div class="insp-nav">
          <button type="button" class="insp-back" data-insp-act="nav-back" title="Back to colony leaderboard" aria-label="Back to colony leaderboard">←</button>
          <span class="insp-nav-title">Colony Inspector</span>
        </div>`;
    }

    if (!antSnap && !colSnap) {
      html += '<div class="insp-empty">Colony no longer exists</div>';
      inspectorBodyEl.innerHTML = html;
      return;
    }

    if (antSnap) {
      const hpPct = S.clampNum((antSnap.hp / Math.max(1, antSnap.maxHp)) * 100, 0, 100).toFixed(1);
      const lifePct = S.clampNum((antSnap.lifespanRemaining / Math.max(0.5, antSnap.lifespanTotal)) * 100, 0, 100).toFixed(1);
      html += `
        <div class="insp-section" data-section="ant">
          <div class="insp-head">
            <span class="insp-chip" style="background:${escapeHtml(antSnap.colonyColor)}"></span>
            <span>Ant #${antSnap.id}</span>
            <span class="insp-badge${antSnap.alive ? '' : ' dead'}">${antSnap.alive ? escapeHtml(antSnap.role) : 'dead'}</span>
          </div>
          <div class="insp-bar-wrap">
            <div class="insp-bar-label"><span>HP</span><span>${antSnap.hp} / ${antSnap.maxHp}</span></div>
            <div class="insp-bar"><div class="insp-bar-fill hp" style="width:${hpPct}%"></div></div>
          </div>
          <div class="insp-bar-wrap">
            <div class="insp-bar-label"><span>Lifespan</span><span>${antSnap.lifespanRemaining.toFixed(1)}s / ${antSnap.lifespanTotal.toFixed(0)}s</span></div>
            <div class="insp-bar"><div class="insp-bar-fill life" style="width:${lifePct}%"></div></div>
          </div>
          <div class="insp-grid">
            <div class="insp-kv"><span class="k">State</span><span class="v">${escapeHtml(antSnap.state)}</span></div>
            <div class="insp-kv"><span class="k">Carrying</span><span class="v">${antSnap.carrying ? 'Yes' : 'No'}</span></div>
            <div class="insp-kv"><span class="k">Dmg dealt</span><span class="v">${antSnap.damageDealt}</span></div>
            <div class="insp-kv"><span class="k">Dmg taken</span><span class="v">${antSnap.damageTaken}</span></div>
            <div class="insp-kv"><span class="k">Kills</span><span class="v">${antSnap.kills}</span></div>
            <div class="insp-kv"><span class="k">Delivered</span><span class="v">${antSnap.foodDelivered}</span></div>
            <div class="insp-kv" style="grid-column:1 / -1"><span class="k">Position</span><span class="v">(${antSnap.x}, ${antSnap.y})</span></div>
          </div>
          <div class="insp-actions">
            <button type="button" class="insp-btn${inspector.following ? ' active' : ''}" data-insp-act="toggle-follow">${inspector.following ? 'Following' : 'Follow'}</button>
            ${colMeta ? `<button type="button" class="insp-btn" data-insp-act="jump-colony" data-col-idx="${colMeta.index}">Jump to colony</button>` : ''}
          </div>
        </div>`;
    }

    if (colSnap) {
      const lifePct = S.clampNum((colSnap.health / Math.max(1, colSnap.healthMaxRef)) * 100, 0, 100).toFixed(1);
      const nestPct = S.clampNum((colSnap.nestHp / Math.max(1, colSnap.maxNestHp)) * 100, 0, 100).toFixed(1);
      const aggroPct = S.clampNum(colSnap.aggression * 100, 0, 100).toFixed(0);
      const st = colSnap.structures;
      const raidTxt = colSnap.raid.active
        ? `Raiding (${colSnap.raid.remaining}s)`
        : (colSnap.raid.cooldown > 0 ? `CD ${colSnap.raid.cooldown}s` : 'Idle');
      html += `
        <div class="insp-section" data-section="colony">
          <div class="insp-head" data-hover-col-id="${colSnap.id}">
            <span class="insp-chip" style="background:${escapeHtml(colSnap.color)}"></span>
            <span>${escapeHtml(colSnap.name)}</span>
            <span class="insp-badge">Pop ${colSnap.population}</span>
          </div>
          <div class="insp-bar-wrap">
            <div class="insp-bar-label"><span>Colony life</span><span>${colSnap.health}</span></div>
            <div class="insp-bar"><div class="insp-bar-fill hp" style="width:${lifePct}%"></div></div>
          </div>
          <div class="insp-bar-wrap">
            <div class="insp-bar-label"><span>Nest HP</span><span>${colSnap.nestHp} / ${colSnap.maxNestHp}</span></div>
            <div class="insp-bar"><div class="insp-bar-fill life" style="width:${nestPct}%"></div></div>
          </div>
          <div class="insp-bar-wrap">
            <div class="insp-bar-label"><span>Aggression</span><span>${aggroPct}%</span></div>
            <div class="insp-bar"><div class="insp-bar-fill aggro" style="width:${aggroPct}%"></div></div>
          </div>
          <div class="insp-grid">
            <div class="insp-kv"><span class="k">Guard sq</span><span class="v">${colSnap.guardSquadSize}</span></div>
            <div class="insp-kv"><span class="k">Food bank</span><span class="v">${colSnap.foodBank}</span></div>
            <div class="insp-kv"><span class="k">Rate</span><span class="v">${colSnap.deliveryRate}/s</span></div>
            <div class="insp-kv"><span class="k">Blocks</span><span class="v">${st.total}</span></div>
            <div class="insp-kv"><span class="k">Tendrils</span><span class="v">${st.tendrils}</span></div>
            <div class="insp-kv"><span class="k">Max dist</span><span class="v">${st.maxNetworkDist}</span></div>
            <div class="insp-kv" style="grid-column:1 / -1"><span class="k">Raid</span><span class="v">${raidTxt}</span></div>
            <div class="insp-kv" style="grid-column:1 / -1"><span class="k">Angry at</span><span class="v">${warHtml(colSnap.war.angryAt, colSnap.war.angryRemaining)}</span></div>
            <div class="insp-kv" style="grid-column:1 / -1"><span class="k">Raiding</span><span class="v">${warHtml(colSnap.war.raiding, null)}</span></div>
            <div class="insp-kv" style="grid-column:1 / -1"><span class="k">Archetype</span><span class="v">${colSnap.strategy ? escapeHtml(colSnap.strategy.label) + ' (fit ' + colSnap.strategy.weight.toFixed(2) + ')' : '—'}</span></div>
            <div class="insp-kv" style="grid-column:1 / -1"><span class="k">Gen</span><span class="v">${colSnap.brain ? (colSnap.brain.gen + (colSnap.brain.parentId !== null ? ' · child of #' + colSnap.brain.parentId : '')) : '—'}</span></div>
          </div>
          ${buildUnitListHtml(colRef)}
          ${buildBuildingListHtml(colRef)}
          ${buildBrainPanelHtml(colSnap.brain)}
          ${buildTechTreeHtml(colSnap.tech, colSnap.color)}
          <div class="insp-actions">
            <button type="button" class="insp-btn" data-insp-act="center-colony" data-col-idx="${colSnap.index}">Center on nest</button>
          </div>
        </div>`;
    }
    inspectorBodyEl.innerHTML = html;
  }
  S.refreshInspectorDom = refreshInspectorDom;

  function showLeaderboard(open = true) {
    inspector.view = 'leaderboard';
    inspector.antId = null;
    inspector.colonyId = null;
    inspector.structSel = null;
    inspector.following = false;
    inspector.lastDeadAnt = null;
    inspector.lastLbUiSim = S.worldSimTime;
    if (open) setInspectorOpen(true);
    else refreshInspectorDom(true);
    S.wake();
    return getPaneState();
  }
  S.showLeaderboard = showLeaderboard;

  function selectAntById(id) {
    const targetId = Number(id);
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const col = S.colonies[ci];
      for (let ai = 0; ai < col.ants.length; ai++) {
        if (col.ants[ai].id === targetId) {
          inspector.view = 'ant';
          inspector.antId = targetId;
          inspector.colonyId = col.id;
          inspector.structSel = null;
          inspector.following = true;
          inspector.lastAntUiSim = S.worldSimTime;
          inspector.lastColUiSim = S.worldSimTime;
          inspector.lastDeadAnt = null;
          setInspectorOpen(true);
          refreshInspectorDom(true);
          S.wake();
          return true;
        }
      }
    }
    return false;
  }
  S.selectAntById = selectAntById;

  function selectColonyByIndex(idx) {
    const col = S.colonies[idx];
    if (!col) return false;
    inspector.view = 'colony';
    inspector.antId = null;
    inspector.colonyId = col.id;
    inspector.structSel = null;
    inspector.following = false;
    inspector.lastColUiSim = S.worldSimTime;
    inspector.lastDeadAnt = null;
    setInspectorOpen(true);
    refreshInspectorDom(true);
    S.wake();
    return true;
  }
  S.selectColonyByIndex = selectColonyByIndex;

  function clearInspectorSelection() {
    inspector.view = 'leaderboard';
    inspector.antId = null;
    inspector.colonyId = null;
    inspector.structSel = null;
    inspector.following = false;
    inspector.lastDeadAnt = null;
    refreshInspectorDom(true);
    S.wake();
  }
  S.clearInspectorSelection = clearInspectorSelection;

  // === Structure selection (view 'structure') ===
  function selectStructure(sel) {
    inspector.view = 'structure';
    inspector.antId = null;
    inspector.colonyId = null;
    inspector.structSel = sel;
    inspector.following = false;
    inspector.lastDeadAnt = null;
    setInspectorOpen(true);
    refreshInspectorDom(true);
    S.wake();
    return true;
  }
  function selectStructureBlock(cellIdx) {
    const world = S.world;
    return selectStructure({
      type: 'block',
      cellIdx,
      cellX: cellIdx % world.cols,
      cellY: Math.floor(cellIdx / world.cols),
      ownerColId: world.blockGrid[cellIdx]
    });
  }
  function selectStructureFarm(farmId) {
    return selectStructure({ type: 'farm', farmId });
  }
  function selectStructureMortar(x, y) {
    return selectStructure({ type: 'mortar', x, y });
  }
  function selectStructureLab(ownerColId, x, y) {
    return selectStructure({ type: 'lab', ownerColId, x, y });
  }
  function selectStructureWall(ix, iy) {
    return selectStructure({ type: 'wall', ix, iy });
  }

  function getInspectorState() {
    const antRef = (inspector.view === 'ant') ? getSelectedAntRef() : null;
    const colRef = (inspector.view !== 'leaderboard') ? (getSelectedColonyRef() || (antRef ? antRef.col : null)) : null;
    let antSnap = null;
    if (inspector.view === 'ant') {
      if (antRef) antSnap = buildAntSnapshot(antRef.ant, antRef.col);
      else if (inspector.antId !== null && inspector.lastDeadAnt && inspector.lastDeadAnt.id === inspector.antId) {
        antSnap = Object.assign({}, inspector.lastDeadAnt);
      }
    }
    const colSnap = colRef ? buildColonySnapshot(colRef) : null;
    const structSnap = (inspector.view === 'structure') ? buildStructureSnapshot() : null;
    return {
      open: inspector.open,
      view: inspector.view,
      following: inspector.following,
      selectedAntId: inspector.antId,
      selectedColonyId: colRef ? colRef.id : null,
      selectedColonyIndex: colRef ? colRef.index : -1,
      ant: antSnap,
      colony: colSnap,
      structure: structSnap
    };
  }
  S.getInspectorState = getInspectorState;

  function getPaneState() {
    const base = getInspectorState();
    base.leaderboard = buildLeaderboardSnapshot();
    return base;
  }
  S.getPaneState = getPaneState;

  function inspectAtScreenPx(sx, sy) {
    // 1. Ant hit-test (screen pixel distance so clickable at any zoom)
    const hitR = Math.max(12, 7 * S.cam.zoom);
    let bestAnt = null, bestCol = null, bestD = hitR;
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const col = S.colonies[ci];
      for (let ai = 0; ai < col.ants.length; ai++) {
        const a = col.ants[ai];
        const [asx, asy] = S.simToScreen(a.x, a.y);
        const d = Math.hypot(asx - sx, asy - sy);
        if (d < bestD) {
          bestD = d;
          bestAnt = a;
          bestCol = col;
        }
      }
    }
    if (bestAnt && bestCol) {
      return selectAntById(bestAnt.id);
    }

    const [simX, simY] = S.screenToSim(sx, sy);
    const gx = Math.floor(simX), gy = Math.floor(simY);

    // 2. Structure hit-test: farms, mortars, labs, blockGrid cells -> 'structure' view.
    const structHit = structureHitAt(simX, simY, sx, sy);
    if (structHit) return structHit;

    // 3. Colony structure hit-test (blockGrid cell or nest mound) -> colony view.
    if (S.world.blockGrid && gx >= 0 && gy >= 0 && gx < S.world.cols && gy < S.world.rows) {
      let owner = S.world.blockGrid[gy * S.world.cols + gx];
      if (!owner) {
        // 1-cell forgiveness around structures
        for (let dy = -1; dy <= 1 && !owner; dy++) {
          for (let dx = -1; dx <= 1 && !owner; dx++) {
            const nx = gx + dx, ny = gy + dy;
            if (nx >= 0 && ny >= 0 && nx < S.world.cols && ny < S.world.rows) {
              owner = S.world.blockGrid[ny * S.world.cols + nx];
            }
          }
        }
      }
      if (owner > 0 && S.colonies[owner - 1]) {
        return selectColonyByIndex(owner - 1);
      }
    }
    let bestNestIdx = -1, bestNestD = Math.max(4.5, 26 / Math.max(1, S.world.cellSize));
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const d = Math.hypot(S.colonies[ci].home.x - simX, S.colonies[ci].home.y - simY);
      if (d <= bestNestD) {
        bestNestD = d;
        bestNestIdx = ci;
      }
    }
    if (bestNestIdx >= 0) {
      return selectColonyByIndex(bestNestIdx);
    }

    // 4. Empty space -> deselect
    clearInspectorSelection();
    return false;
  }

  // Hit-test walls/structures at a sim-space point; returns selectStructure*() result or null.
  function structureHitAt(simX, simY, sx, sy) {
    const gx = Math.floor(simX), gy = Math.floor(simY);
    const world = S.world;

    // Farm plots (rectangular, world.farms). farm.x/farm.y is the plot CENTER
    // (plantFarm clamps a center, farmSpotClear/render draw around it), so the
    // hit rect must be expanded by half the footprint in each axis. Tested in
    // continuous sim space (not floored cells) so clicks anywhere inside the
    // drawn plot hit, including half-cells at the plot edge.
    const farms = world.farms || [];
    for (let i = 0; i < farms.length; i++) {
      const f = farms[i];
      const fw = f.w || 4, fh = f.h || 3;
      if (simX >= f.x - fw / 2 && simX < f.x + fw / 2 && simY >= f.y - fh / 2 && simY < f.y + fh / 2) {
        return selectStructureFarm(f.id);
      }
    }

    // Acid mortars (field structures, sim-space proximity)
    const fs = world.fieldMortars || [];
    for (let i = 0; i < fs.length; i++) {
      const e = fs[i];
      if (e.kind === 'mortar' && Math.hypot(e.x - simX, e.y - simY) <= 1.2) {
        return selectStructureMortar(e.x, e.y);
      }
    }

    // Research labs (blockGrid cell, col._tech.labs)
    if (gx >= 0 && gy >= 0 && gx < world.cols && gy < world.rows && world.blockGrid) {
      const ownerVal = world.blockGrid[gy * world.cols + gx];
      if (ownerVal > 0) {
        const col = S.colonies[ownerVal - 1];
        const labs = (col && col._tech && col._tech.labs) ? col._tech.labs : [];
        for (let i = 0; i < labs.length; i++) {
          const lab = labs[i];
          if (lab.idx === gy * world.cols + gx) {
            return selectStructureLab(col.id, lab.x, lab.y);
          }
        }
      }
    }

    // blockGrid cells (walls, gates, tendrils, hubs, tech structures) -> structure view.
    // The 1-cell forgiveness keeps clicking near (not exactly on) a thin structure working.
    if (gx >= 0 && gy >= 0 && gx < world.cols && gy < world.rows && world.blockGrid) {
      let idx = gy * world.cols + gx;
      let owner = world.blockGrid[idx];
      if (!owner) {
        outer:
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = gx + dx, ny = gy + dy;
            if (nx < 0 || ny < 0 || nx >= world.cols || ny >= world.rows) continue;
            const nIdx = ny * world.cols + nx;
            if (world.blockGrid[nIdx]) { owner = world.blockGrid[nIdx]; idx = nIdx; break outer; }
          }
        }
      }
      if (owner > 0) {
        return selectStructureBlock(idx);
      }
    }

    // User-painted walls (wallGrid) — drawn with the wall tool, no colony ownership.
    if (S.hasWalls && S.wallGrid && S.WALL_COLS && S.WALL_ROWS) {
      const wIx = Math.floor(simX * world.cellSize / S.size.w * S.WALL_COLS);
      const wIy = Math.floor(simY * world.cellSize / S.size.h * S.WALL_ROWS);
      if (wIx >= 0 && wIy >= 0 && wIx < S.WALL_COLS && wIy < S.WALL_ROWS) {
        const wIdx = wIy * S.WALL_COLS + wIx;
        if (S.wallGrid[wIdx] && !S.bedrockGrid[wIdx]) {
          return selectStructureWall(wIx, wIy);
        }
      }
    }
    return null;
  }

  if (inspectorToggleBtn) {
    inspectorToggleBtn.addEventListener('click', () => setInspectorOpen(!inspector.open));
  }
  if (eventsToggleBtn) {
    eventsToggleBtn.addEventListener('click', () => setEventsOpen(!events.open));
  }
  if (inspectorBodyEl) {
    inspectorBodyEl.addEventListener('mouseover', (e) => {
      // Tech-node hover: highlight where this tech is in use on the map.
      const techEl = e.target && e.target.closest ? e.target.closest('.tech-node-click[data-tech-id]') : null;
      const techId = techEl ? techEl.dataset.techId : null;
      if (techId !== S._hoverTechId) {
        S._hoverTechId = techId;
        if (typeof S.setHoverTech === 'function') S.setHoverTech(techId);
        S.wake();
      }
      // Unit-row hover: highlight every unit of that type on the map.
      const unitEl = e.target && e.target.closest ? e.target.closest('.unit-row[data-unit-role]') : null;
      const unitKey = unitEl ? unitEl.dataset.unitRole : null;
      if (unitKey !== (S._hoverUnitRole || null)) {
        S._hoverUnitRole = unitKey;
        if (unitEl) {
          const ids = (unitEl.dataset.unitIds || '').split(',').map(Number).filter((n) => Number.isFinite(n));
          S.hoveredUnitIds = ids;
        } else {
          S.hoveredUnitIds = null;
        }
        startUnitOverlay();
      }
      const target = e.target && e.target.closest ? e.target.closest('.lb-row[data-col-id], [data-hover-col-id]') : null;
      const nextId = target ? Number(target.dataset.colId || target.dataset.hoverColId) : null;
      const resolved = (nextId !== null && Number.isFinite(nextId)) ? nextId : null;
      if (resolved !== S.hoveredColonyId) {
        S.hoveredColonyId = resolved;
        S.wake();
      }
    });
    inspectorBodyEl.addEventListener('mouseleave', () => {
      if (S.hoveredColonyId !== null) {
        S.hoveredColonyId = null;
        S.wake();
      }
      if (S._hoverTechId) {
        S._hoverTechId = null;
        if (typeof S.setHoverTech === 'function') S.setHoverTech(null);
        S.wake();
      }
      if (S._hoverUnitRole) {
        S._hoverUnitRole = null;
        S.hoveredUnitIds = null;
      }
      // Pointer left the panel: apply any refresh that was deferred while hovering.
      if (S._inspectorDirty) {
        S._inspectorDirty = false;
        refreshInspectorDom(false);
      }
    });
    eventsBodyEl.addEventListener('mouseleave', () => {
      if (events._dirty) {
        events._dirty = false;
        refreshEventsDom(false);
      }
    });
    inspectorBodyEl.addEventListener('click', (e) => {
      // Tech-node click: explanation popup (what this tech does).
      const techEl = e.target && e.target.closest ? e.target.closest('.tech-node-click[data-tech-id]') : null;
      if (techEl) {
        e.preventDefault();
        e.stopPropagation();
        showTechExplain(techEl, techEl.dataset.techId);
        return;
      }
      const btn = e.target && e.target.closest ? e.target.closest('button[data-insp-act]') : null;
      if (!btn) return;
      const act = btn.dataset.inspAct;
      if (act === 'open-colony') {
        const colId = Number(btn.dataset.colId);
        let idx = S.colonies.findIndex((c) => c.id === colId);
        if (idx < 0) idx = Number(btn.dataset.colIdx);
        if (idx >= 0 && S.colonies[idx]) selectColonyByIndex(idx);
      } else if (act === 'nav-back') {
        if (inspector.view === 'ant') {
          const colRef = getSelectedColonyRef() || (getSelectedAntRef() ? getSelectedAntRef().col : null);
          if (colRef) {
            inspector.view = 'colony';
            inspector.antId = null;
            inspector.colonyId = colRef.id;
            inspector.structSel = null;
            inspector.following = false;
            inspector.lastDeadAnt = null;
            refreshInspectorDom(true);
            S.wake();
          } else {
            showLeaderboard(true);
          }
        } else if (inspector.view === 'structure') {
          const sel = inspector.structSel;
          const ownerCol = sel ? findColonyById(sel.ownerColId) : null;
          if (ownerCol) {
            inspector.view = 'colony';
            inspector.antId = null;
            inspector.colonyId = ownerCol.id;
            inspector.structSel = null;
            inspector.following = false;
            inspector.lastDeadAnt = null;
            refreshInspectorDom(true);
            S.wake();
          } else {
            showLeaderboard(true);
          }
        } else {
          showLeaderboard(true);
        }
      } else if (act === 'nav-leaderboard') {
        showLeaderboard(true);
      } else if (act === 'toggle-follow') {
        const ref = getSelectedAntRef();
        if (ref && !ref.ant._dead) {
          inspector.following = !inspector.following;
          refreshInspectorDom(true);
          S.wake();
        }
      } else if (act === 'jump-colony' || act === 'center-colony') {
        const idx = Number(btn.dataset.colIdx);
        const col = S.colonies[idx];
        if (col) {
          if (act === 'jump-colony') {
            inspector.view = 'colony';
            inspector.antId = null;
            inspector.colonyId = col.id;
            inspector.structSel = null;
          }
          inspector.following = false;
          S.setCamera(col.home.x * S.world.cellSize, S.size.h - col.home.y * S.world.cellSize, S.cam.zoom);
          refreshInspectorDom(true);
        }
      } else if (act === 'toggle-collapse') {
        const key = btn.dataset.collapseKey;
        if (key === 'brain' || key === 'tech') {
          const field = key === 'brain' ? 'brainCollapsed' : 'techCollapsed';
          const wasCollapsed = inspector[field];
          inspector[field] = !inspector[field];
          writeCollapsedPref(key, inspector[field]);
          // Expanding (wasCollapsed=true): the body was rendered as '' when
          // collapsed, so there is no body node to reveal in place — force a
          // full rebuild so the body is created. Collapsing (wasCollapsed=false):
          // in-place class toggle is enough (body stays in the DOM, just hidden).
          if (wasCollapsed) {
            refreshInspectorDom(true);
          } else {
            const panel = btn.closest('.brain-panel, .tech-panel');
            if (panel) {
              panel.classList.add('collapsed');
              btn.setAttribute('aria-expanded', 'false');
              const arrow = btn.querySelector('.brain-collapse-arrow, .tech-collapse-arrow');
              if (arrow) arrow.textContent = '▸';
              const body = panel.querySelector('.brain-body, .tech-body');
              if (body) body.style.display = 'none';
            } else {
              refreshInspectorDom(true);
            }
          }
        }
      } else if (act === 'cycle-unit') {
        const col = getSelectedColonyRef();
        if (col) cycleUnitOfRole(col, btn.dataset.unitRole);
      } else if (act === 'center-building') {
        const x = Number(btn.dataset.bldX);
        const y = Number(btn.dataset.bldY);
        if (Number.isFinite(x) && Number.isFinite(y)) centerOnBuilding(btn.dataset.bldKind, x, y);
      } else if (act === 'cycle-building') {
        const col = getSelectedColonyRef();
        if (col) cycleBuildingOfKind(col, btn.dataset.bldKind);
      }
    });
  }

  new ResizeObserver(S.resize).observe(S.host);
  new IntersectionObserver((entries) => {
    S.visible = entries.some((en) => en.isIntersecting);
    if (S.visible) { S.lastMs = 0; S.wake(); }
  }).observe(S.host);

  let panning = false;
  let panMoved = false;
  let panStartX = 0, panStartY = 0;
  let panStartCamX = 0, panStartCamY = 0;
  let panIsInspectClick = false;
  // Two-finger pinch-zoom (touch). activePointers tracks in-flight touch/mouse
  // pointers so a second finger can upgrade a pan into a pinch.
  const activePointers = new Map();
  let pinching = false;
  let pinchStartDist = 0, pinchStartZoom = 1;

  function isUiTarget(target) {
    return !!(target && target.closest && (target.closest('#toolbar') || target.closest('#inspector') || target.closest('#perf-tracker') || target.closest('#draw-bar')));
  }

  window.addEventListener('keydown', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    if (e.code === 'Space') {
      // Universal pause shortcut. Space no longer acts as a pan modifier:
      // middle-drag still pans, and left-drag pans in inspect mode.
      if (!e.repeat) togglePause();
      e.preventDefault();
    } else if (e.key === '+' || e.key === '=') {
      inspector.following = false;
      S.zoomAtScreenPx(S.size.w * 0.5, S.size.h * 0.5, 1.25);
    } else if (e.key === '-' || e.key === '_') {
      inspector.following = false;
      S.zoomAtScreenPx(S.size.w * 0.5, S.size.h * 0.5, 1 / 1.25);
    } else if (e.key === '0' || e.key === 'r' || e.key === 'R') {
      S.resetCamera();
    } else if ((e.key === 'b' || e.key === 'B') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const sx = S.pointer.inside ? S.pointer.x : S.size.w * 0.5;
      const sy = S.pointer.inside ? S.pointer.y : S.size.h * 0.5;
      placeSpiderAtScreenPx(sx, sy);
    } else if (e.key === 'ArrowLeft') {
      inspector.following = false;
      S.setCamera(S.cam.x - 40 / S.cam.zoom, S.cam.y, S.cam.zoom);
    } else if (e.key === 'ArrowRight') {
      inspector.following = false;
      S.setCamera(S.cam.x + 40 / S.cam.zoom, S.cam.y, S.cam.zoom);
    } else if (e.key === 'ArrowUp') {
      inspector.following = false;
      S.setCamera(S.cam.x, S.cam.y - 40 / S.cam.zoom, S.cam.zoom);
    } else if (e.key === 'ArrowDown') {
      inspector.following = false;
      S.setCamera(S.cam.x, S.cam.y + 40 / S.cam.zoom, S.cam.zoom);
    } else if (e.key === 'Escape' && (inspector.antId !== null || inspector.colonyId !== null || inspector.view === 'structure')) {
      clearInspectorSelection();
    }
  });

  window.addEventListener('wheel', (e) => {
    if (isUiTarget(e.target)) return;
    trackPointer(e);
    if (!S.pointer.inside) return;
    e.preventDefault();
    const scale = e.ctrlKey ? 0.008 : 0.0015;
    const factor = Math.exp(-e.deltaY * scale);
    if (inspector.following) {
      inspector.following = false;
      refreshInspectorDom(false);
    }
    S.zoomAtScreenPx(S.pointer.x, S.pointer.y, factor);
  }, { passive: false });

  window.addEventListener('dblclick', (e) => {
    if (isUiTarget(e.target)) return;
    if (S.activeTool !== 'inspect') return;
    trackPointer(e);
    if (!S.pointer.inside) return;
    // Double-click empty space resets camera to fit-world
    const hit = inspectAtScreenPx(S.pointer.x, S.pointer.y);
    if (!hit) S.resetCamera();
  });

  window.addEventListener('pointermove', (e) => {
    trackPointer(e);
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: S.pointer.x, y: S.pointer.y });
    }
    if (pinching && activePointers.size >= 2) {
      const pts = [...activePointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
      const midX = (pts[0].x + pts[1].x) * 0.5;
      const midY = (pts[0].y + pts[1].y) * 0.5;
      // Zoom around the pinch midpoint, keeping the world point under it fixed.
      const targetZoom = S.clampNum(pinchStartZoom * (dist / pinchStartDist), S.CAM_MIN_ZOOM, S.CAM_MAX_ZOOM);
      if (Math.abs(targetZoom - S.cam.zoom) > 1e-6) {
        const wx = (midX - S.size.w * 0.5) / S.cam.zoom + S.cam.x;
        const wy = (midY - S.size.h * 0.5) / S.cam.zoom + S.cam.y;
        S.cam.zoom = targetZoom;
        S.cam.x = wx - (midX - S.size.w * 0.5) / S.cam.zoom;
        S.cam.y = wy - (midY - S.size.h * 0.5) / S.cam.zoom;
        S.updateCamReadout();
        S.wake();
      }
      return;
    }
    if (panning) {
      const dx = S.pointer.x - panStartX;
      const dy = S.pointer.y - panStartY;
      if (!panMoved && Math.hypot(dx, dy) > 4) {
        panMoved = true;
        if (inspector.following) {
          inspector.following = false;
          refreshInspectorDom(false);
        }
        document.body.classList.add('cam-panning');
      }
      if (panMoved) {
        S.cam.x = panStartCamX - dx / S.cam.zoom;
        S.cam.y = panStartCamY - dy / S.cam.zoom;
        S.updateCamReadout();
        S.wake();
      }
      return;
    }
    if (S.painting && S.pointer.inside) {
      const [wx0, wy0] = S.screenToWorldPx(lastPaintX, lastPaintY);
      const [wx1, wy1] = S.screenToWorldPx(S.pointer.x, S.pointer.y);
      applyToolStroke(wx0, wy0, wx1, wy1);
    }
    lastPaintX = S.pointer.x; lastPaintY = S.pointer.y;
    S.wake();
  }, { passive: true });
  window.addEventListener('pointerdown', (e) => {
    if (isUiTarget(e.target)) return;
    trackPointer(e);
    if (!S.pointer.inside) return;
    // Track in-flight pointers so a second finger can upgrade to a pinch-zoom.
    activePointers.set(e.pointerId, { x: S.pointer.x, y: S.pointer.y });
    if (activePointers.size === 2 && e.pointerType !== 'mouse') {
      // Second touch finger: upgrade the current pan into a pinch-zoom.
      const pts = [...activePointers.values()];
      pinching = true;
      panning = false;
      panMoved = true; // suppress the inspect-on-tap that the pan would otherwise allow
      S.painting = false;
      pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
      pinchStartZoom = S.cam.zoom;
      if (inspector.following) { inspector.following = false; refreshInspectorDom(false); }
      S.wake();
      return;
    }
    // Middle-drag or Space+left-drag pans regardless of active tool
    const isMiddle = (e.pointerType === 'mouse' && e.button === 1);
    const isLeft = (e.pointerType !== 'mouse' || e.button === 0);
    if (isMiddle || (isLeft && S.activeTool === 'inspect')) {
      if (isMiddle) e.preventDefault();
      panning = true;
      panMoved = false;
      panIsInspectClick = (!isMiddle && S.activeTool === 'inspect');
      panStartX = S.pointer.x;
      panStartY = S.pointer.y;
      panStartCamX = S.cam.x;
      panStartCamY = S.cam.y;
      S.wake();
      return;
    }
    if (!isLeft) return;
    const [wx, wy] = S.screenToWorldPx(S.pointer.x, S.pointer.y);
    if (S.activeTool === 'place') {
      placeColonyAtPx(wx, wy, S.colonyColor);
      return;
    }
    if (S.activeTool === 'delete') {
      deleteColonyAtPx(wx, wy);
      return;
    }
    if (S.activeTool === 'spider') {
      // Summon the boss spider AT the clicked sim-cell position (replaces any living boss).
      e.preventDefault();
      placeSpiderAtScreenPx(S.pointer.x, S.pointer.y);
      return;
    }
    if (S.activeTool !== 'draw') return;
    S.painting = true;
    foodStrokeActive = false;
    lastPaintX = S.pointer.x; lastPaintY = S.pointer.y;
    applyToolStroke(wx, wy, wx, wy);
    S.wake();
  }, { passive: false });
  function endPointerGesture() {
    panning = false;
    panMoved = false;
    panIsInspectClick = false;
    pinching = false;
    S.painting = false;
    foodStrokeActive = false;
    document.body.classList.remove('cam-panning');
  }
  window.addEventListener('pointerup', (e) => {
    activePointers.delete(e.pointerId);
    if (pinching) {
      // Dropping below two fingers ends the pinch; keep the new zoom.
      if (activePointers.size < 2) { pinching = false; }
      return;
    }
    if (panning) {
      const shouldInspect = panIsInspectClick && !panMoved;
      panning = false;
      panMoved = false;
      panIsInspectClick = false;
      document.body.classList.remove('cam-panning');
      if (shouldInspect) {
        trackPointer(e);
        if (S.pointer.inside) inspectAtScreenPx(S.pointer.x, S.pointer.y);
      }
    }
    S.painting = false;
    foodStrokeActive = false;
    if (e.pointerType !== 'mouse') S.pointer.inside = false;
  }, { passive: true });
  // Browser-steered gestures (scroll/zoom takeover) fire pointercancel: reset all
  // pan/pinch state so a cancelled touch never leaves the camera stuck.
  window.addEventListener('pointercancel', (e) => {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) pinching = false;
    if (activePointers.size === 0) endPointerGesture();
    if (e.pointerType !== 'mouse') S.pointer.inside = false;
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => { S.pointer.inside = false; });
  document.addEventListener('visibilitychange', () => { S.lastMs = 0; S.wake(); });
})();
