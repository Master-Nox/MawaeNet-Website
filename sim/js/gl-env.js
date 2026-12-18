/* ==========================================================================
   MawaeNet Sim — gl-env.js
   WebGL2 context setup, shader program compilation, VAOs/FBOs/textures, ink & wall grids and advection.
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;

  // ---------------------------------------------------------------- setup
  const host = document.getElementById('smoke');
  S.host = host;
  const canvas = host.querySelector('canvas');
  S.canvas = canvas;

  const gl = canvas.getContext('webgl2', {
    alpha: false, antialias: false, depth: false, stencil: false
  });
  S.gl = gl;
  if (!gl) {
    S.glOk = false;

    // no WebGL2 (older phones/WebViews): the canvas-2D dithered-smoke fallback
    // lives in a second top-level block below and starts there.
    const tb = document.getElementById('toolbar');
    if (tb) {
      const spBtn = tb.querySelector('button.tb-btn[data-tool="spider"]');
      if (spBtn) {
        spBtn.disabled = true;
        spBtn.title = 'Boss spider requires WebGL2 (unavailable in 2D fallback mode)';
      }
      tb.style.display = 'none';
    }
    const insp = document.getElementById('inspector');
    if (insp) insp.style.display = 'none';
    const pt = document.getElementById('perf-tracker');
    if (pt) pt.style.display = 'none';
    window.__noGl = true;
    window.__noGlReason = 'no-webgl2-context';
    try {
      if (window.__mawaeDiag && !window.__mawaeDiag.shaderFail) {
        window.__mawaeDiag.shaderFail = 'no-webgl2-context';
      }
    } catch (_) {}
  
    return;
  }
  

  // If the GPU context is lost (phone tab backgrounding, driver reset), repaint a
  // fallback and stop hammering rAF instead of leaving a black screen.
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    try { window.__mawaeDiag.lost++; } catch (_) {}
    if (S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; }
    host.style.background = S.CFG.waveColor;
  }, false);
  canvas.addEventListener('webglcontextrestored', () => {
    try { window.__mawaeDiag.restored++; } catch (_) {}
  }, false);

  try {
    if (window.__mawaeDiag) {
      window.__mawaeDiag.glLimits = {
        maxFragUniVecs: gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS),
        maxFragUniComps: gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_COMPONENTS),
        maxVertUniVecs: gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS),
        maxTexUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
        maxTexSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
        renderer: gl.getParameter(gl.RENDERER),
        version: gl.getParameter(gl.VERSION)
      };
    }
  } catch (_) {}

  const fieldProg = S.buildProgram(gl, S.FIELD_FS, S.VS, [[0, 'aPos']], 'fieldProg');
  S.fieldProg = fieldProg;
  const ditherProg = S.buildProgram(gl, S.DITHER_FS, S.VS, [[0, 'aPos']], 'ditherProg');
  S.ditherProg = ditherProg;
  const overlayProg = S.buildProgram(gl, S.OVERLAY_FS, S.VS, [[0, 'aPos']], 'overlayProg');
  S.overlayProg = overlayProg;
  const farmLinkProg = S.buildProgram(gl, S.FARM_LINK_FS, S.VS, [[0, 'aPos']], 'farmLinkProg');
  S.farmLinkProg = farmLinkProg;
  const vfxProg = S.buildProgram(gl, S.VFX_FS, S.VS, [[0, 'aPos']], 'vfxProg');
  S.vfxProg = vfxProg;
  const antProg = S.buildProgram(gl, S.ANT_FS, S.ANT_VS, [[0, 'aCorner'], [1, 'aAnt']], 'antProg');
  S.antProg = antProg;
  const nestProg = S.buildProgram(gl, S.NEST_FS, S.VS, [[0, 'aPos']], 'nestProg');
  S.nestProg = nestProg;
  const hoverProg = S.buildProgram(gl, S.HOVER_FS, S.VS, [[0, 'aPos']], 'hoverProg');
  S.hoverProg = hoverProg;
  const structProg = S.buildProgram(gl, S.STRUCT_FS, S.VS, [[0, 'aPos']], 'structProg');
  S.structProg = structProg;
  const sporeProg = S.buildProgram(gl, S.SPORE_FS, S.VS, [[0, 'aPos']], 'sporeProg');
  S.sporeProg = sporeProg;
  const wallProg = S.buildProgram(gl, S.WALL_FS, S.VS, [[0, 'aPos']], 'wallProg');
  S.wallProg = wallProg;
  const spiderProg = S.buildProgram(gl, S.SPIDER_FS, S.VS, [[0, 'aPos']], 'spiderProg');
  S.spiderProg = spiderProg;
  const blitProg = S.buildProgram(gl, S.BLIT_FS, S.VS, [[0, 'aPos']], 'blitProg');
  S.blitProg = blitProg;
  const _failedProgs = [
    ['fieldProg', fieldProg],
    ['ditherProg', ditherProg],
    ['overlayProg', overlayProg],
    ['farmLinkProg', farmLinkProg],
    ['vfxProg', vfxProg],
    ['antProg', antProg],
    ['nestProg', nestProg],
    ['hoverProg', hoverProg],
    ['structProg', structProg],
    ['sporeProg', sporeProg],
    ['wallProg', wallProg],
    ['spiderProg', spiderProg],
    ['blitProg', blitProg]
  ].filter(([, p]) => !p).map(([name]) => name);
  if (_failedProgs.length > 0) {
    window.__noGl = true;
    window.__noGlReason = 'shader-fail:' + _failedProgs.join(',');
    try {
      if (window.__mawaeDiag) {
        window.__mawaeDiag.failedProgs = _failedProgs;
        const firstErr = window.__mawaeDiag.shaderErrors && window.__mawaeDiag.shaderErrors[0];
        window.__mawaeDiag.shaderFail = _failedProgs.join(',') +
          (firstErr ? ' [' + firstErr.stage + ': ' + firstErr.log.slice(0, 160) + ']' : '');
      }
    } catch (_) {}
    console.warn('MawaeNet sim: WebGL2 shaders failed (' + _failedProgs.join(', ') + '), falling back to canvas-2D');
    var _oldC = canvas;
    var _newC = document.createElement('canvas');
    host.replaceChild(_newC, _oldC);
    S.glOk = false;
    return;
  }
  S.glOk = true;

  const vao = gl.createVertexArray();
  S.vao = vao;
  const vbo = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const antVao = gl.createVertexArray();
  S.antVao = antVao;
  const antQuadVbo = gl.createBuffer();
  const antInstVbo = gl.createBuffer();
  S.antInstVbo = antInstVbo;
  gl.bindVertexArray(antVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, antQuadVbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, antInstVbo);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(1, 1);
  gl.bindVertexArray(vao);

  const fieldTex = gl.createTexture();
  S.fieldTex = fieldTex;
  const fbo = gl.createFramebuffer();
  S.fbo = fbo;
  const overlayTex = gl.createTexture();
  S.overlayTex = overlayTex;
  const overlayFbo = gl.createFramebuffer();
  S.overlayFbo = overlayFbo;
  function allocField(cols, rows) {
    gl.bindTexture(gl.TEXTURE_2D, fieldTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fieldTex, 0);

    gl.bindTexture(gl.TEXTURE_2D, overlayTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, overlayFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, overlayTex, 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  S.allocField = allocField;

  // Single unified pheromone map texture: RGBA8 (RGB=colony-tinted exit+return trail, A=alarm+help intensity)
  // Rendered in ONE unified pass (Pass 3a NEST_FS) — never mixed into Pass 1 razzmatazz smoke.
  const pherMapTex = gl.createTexture();
  S.pherMapTex = pherMapTex;
  S.pherMapRgba = null;
  S.pherMapRgba32 = null;
  function allocPherTex(cols, rows) {
    S.pherMapRgba = new Uint8Array(cols * rows * 4);
    S.pherMapRgba32 = new Uint32Array(S.pherMapRgba.buffer);
    S.world.pherMap = {
      cols,
      rows,
      totalDensity: new Float32Array(cols * rows),
      colMask: new Uint32Array(cols * rows),
      rgba: S.pherMapRgba
    };
    gl.bindTexture(gl.TEXTURE_2D, pherMapTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, S.pherMapRgba);
  }
  S.allocPherTex = allocPherTex;

  // Colony block ownership + kind texture: RG8 (R = ownerColonyIdx + 1 or 0, G = kind 0/1/2)
  const blockTex = gl.createTexture();
  S.blockTex = blockTex;
  let blockTexBytes = null;
  S.blockTexDirty = true;
  S._blockGridVer = 0;
  function markBlockGridDirty() {
    S.blockTexDirty = true;
    S._blockGridVer++;
  }
  S.markBlockGridDirty = markBlockGridDirty;
  function packBlockTexBytes() {
    const N = S.world.cols * S.world.rows;
    if (!blockTexBytes || blockTexBytes.length !== N * 2) {
      blockTexBytes = new Uint8Array(N * 2);
    } else {
      blockTexBytes.fill(0);
    }
    const bg = S.world.blockGrid;
    const bk = S.world.blockKind;
    const out = blockTexBytes;
    for (let ci = 0; ci < S.colonies.length; ci++) {
      for (const idx of S.colonies[ci].blockCells) {
        const o = idx << 1;
        out[o] = bg[idx];
        out[o | 1] = bk ? bk[idx] : 0;
      }
    }
    if (S.world.neutralCells && S.world.neutralCells.size > 0) {
      for (const idx of S.world.neutralCells) {
        const o = idx << 1;
        out[o] = bg[idx];
        out[o | 1] = bk ? bk[idx] : 0;
      }
    }
  }
  function allocBlockTex(cols, rows) {
    gl.bindTexture(gl.TEXTURE_2D, blockTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (S.world.blockGrid) {
      packBlockTexBytes();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, cols, rows, 0, gl.RG, gl.UNSIGNED_BYTE, blockTexBytes);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, cols, rows, 0, gl.RG, gl.UNSIGNED_BYTE, null);
    }
    S.blockTexDirty = false;
    S._blockGridVer++;
  }
  S.allocBlockTex = allocBlockTex;
  function uploadBlockTex() {
    if (!S.world.blockGrid) return;
    const _tb0 = performance.now();
    S._perf.uploadBlockTexCalls++;
    packBlockTexBytes();
    gl.bindTexture(gl.TEXTURE_2D, blockTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, S.world.cols, S.world.rows, 0, gl.RG, gl.UNSIGNED_BYTE, blockTexBytes);
    S.blockTexDirty = false;
    S._perf.wallsMs += performance.now() - _tb0;
  }
  S.uploadBlockTex = uploadBlockTex;

  // Persistent user-drawn smoke ("ink"): uv-space grid (independent of world
  // trims — drawn clouds survive resizes), LINEAR-filtered so GPU advection
  // smears it like fluid. RG8 with UNPACK_ALIGNMENT=1 (R=ink, G=erase mask).
  // Never decays; the flow field stirs ink, natural noise makes it ebb and flow.
  const INK_COLS = 288, INK_ROWS = 288;
  S.INK_COLS = INK_COLS; S.INK_ROWS = INK_ROWS;
  const FLOW_COLS = 48, FLOW_ROWS = 32;
  const flowVal = new Float32Array(FLOW_COLS * FLOW_ROWS);
  const flowGx = new Float32Array(FLOW_COLS * FLOW_ROWS);
  const flowGy = new Float32Array(FLOW_COLS * FLOW_ROWS);
  const inkTex = gl.createTexture();
  S.inkTex = inkTex;
  S.inkGrid = new Float32Array(INK_COLS * INK_ROWS);
  let inkScratch = new Float32Array(INK_COLS * INK_ROWS);
  const eraseGrid = new Float32Array(INK_COLS * INK_ROWS);
  S.eraseGrid = eraseGrid;
  const eraseScratch = new Float32Array(INK_COLS * INK_ROWS);
  const inkBytes = new Uint8Array(INK_COLS * INK_ROWS * 2);
  S.hasInk = false;
  S.hasErase = false;
  S.advectCount = 0;
  let _inkTexPrevX0 = 0, _inkTexPrevX1 = -1, _inkTexPrevY0 = 0, _inkTexPrevY1 = -1;
  let _inkTexEraseDirty = false;
  function allocInkTex() {
    gl.bindTexture(gl.TEXTURE_2D, inkTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, INK_COLS, INK_ROWS, 0, gl.RG, gl.UNSIGNED_BYTE, inkBytes);
    _inkTexPrevX0 = 0; _inkTexPrevX1 = -1; _inkTexPrevY0 = 0; _inkTexPrevY1 = -1;
    _inkTexEraseDirty = false;
  }
  function uploadInkTex(rx0, ry0, rx1, ry1) {
    const t0 = performance.now();
    S._perf.uploadInkTexCalls++;
    gl.bindTexture(gl.TEXTURE_2D, inkTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (rx0 !== undefined && !S.hasErase && !_inkTexEraseDirty) {
      const px0 = _inkTexPrevX1 >= 0 ? (rx0 < _inkTexPrevX0 ? rx0 : _inkTexPrevX0) : 0;
      const px1 = _inkTexPrevX1 >= 0 ? (rx1 > _inkTexPrevX1 ? rx1 : _inkTexPrevX1) : INK_COLS - 1;
      const py0 = _inkTexPrevY1 >= 0 ? (ry0 < _inkTexPrevY0 ? ry0 : _inkTexPrevY0) : 0;
      const py1 = _inkTexPrevY1 >= 0 ? (ry1 > _inkTexPrevY1 ? ry1 : _inkTexPrevY1) : INK_ROWS - 1;
      for (let gy = py0; gy <= py1; gy++) {
        const row = gy * INK_COLS;
        for (let gx = px0; gx <= px1; gx++) {
          const i = row + gx;
          const v = S.inkGrid[i] * 255;
          inkBytes[i << 1] = v < 255 ? v : 255;
          inkBytes[(i << 1) | 1] = 0;
        }
      }
      const subRows = py1 - py0 + 1;
      gl.texSubImage2D(
        gl.TEXTURE_2D, 0, 0, py0, INK_COLS, subRows, gl.RG, gl.UNSIGNED_BYTE,
        inkBytes.subarray(py0 * INK_COLS * 2, (py1 + 1) * INK_COLS * 2)
      );
      _inkTexPrevX0 = rx0; _inkTexPrevX1 = rx1; _inkTexPrevY0 = ry0; _inkTexPrevY1 = ry1;
    } else {
      const N = INK_COLS * INK_ROWS;
      if (S.hasErase || _inkTexEraseDirty) {
        for (let i = 0; i < N; i++) {
          const vi = S.inkGrid[i] * 255;
          const ve = eraseGrid[i] * 255;
          inkBytes[i << 1] = vi < 255 ? vi : 255;
          inkBytes[(i << 1) | 1] = ve < 255 ? ve : 255;
        }
      } else {
        for (let i = 0; i < N; i++) {
          const vi = S.inkGrid[i] * 255;
          inkBytes[i << 1] = vi < 255 ? vi : 255;
          inkBytes[(i << 1) | 1] = 0;
        }
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, INK_COLS, INK_ROWS, 0, gl.RG, gl.UNSIGNED_BYTE, inkBytes);
      _inkTexEraseDirty = false;
      if (_inkBboxValid) {
        _inkTexPrevX0 = _inkMinGx; _inkTexPrevX1 = _inkMaxGx;
        _inkTexPrevY0 = _inkMinGy; _inkTexPrevY1 = _inkMaxGy;
      } else {
        _inkTexPrevX0 = 0; _inkTexPrevX1 = INK_COLS - 1;
        _inkTexPrevY0 = 0; _inkTexPrevY1 = INK_ROWS - 1;
      }
    }
    S._perf.uploadInkTexMs += performance.now() - t0;
  }
  S.uploadInkTex = uploadInkTex;
  allocInkTex();

  // Persistent solid walls (viewport-normalized grid, never drifts)
  const WALL_COLS = INK_COLS, WALL_ROWS = INK_ROWS;
  S.WALL_COLS = WALL_COLS; S.WALL_ROWS = WALL_ROWS;
  const wallTex = gl.createTexture();
  S.wallTex = wallTex;
  const wallGrid = new Uint8Array(WALL_COLS * WALL_ROWS);
  S.wallGrid = wallGrid;
  // Bedrock flag per user-wall cell (1 = indestructible: immune to every damage path,
  // skipped by erase/clear strokes; ants & smoke treat it as solid via wallGrid).
  const bedrockGrid = new Uint8Array(WALL_COLS * WALL_ROWS);
  S.bedrockGrid = bedrockGrid;
  // Colony ownership per user-wall cell: (colonyIndex + 1) when claimed, 0 = unclaimed.
  const wallOwner = new Uint8Array(WALL_COLS * WALL_ROWS);
  S.wallOwner = wallOwner;
  // HP per user-wall cell. 0 = full/untracked (walls are indestructible; HP only exists after
  // test damage); >0 = current HP of a damaged wall (claimed walls regen toward wallMaxHp).
  const wallHp = new Float32Array(WALL_COLS * WALL_ROWS);
  S.wallHp = wallHp;
  S.wallMaxHp = 40;
  // Claimed user-wall cells (wallOwner[i] > 0), maintained alongside wallOwner.
  const _claimedWalls = new Set();
  S._claimedWalls = _claimedWalls;
  // Coarse 8x8 block count of unclaimed non-bedrock user-wall cells (accelerates stepWallClaims Pass 1)
  const WALL_CLAIM_BSHIFT = 3;
  S.WALL_CLAIM_BSHIFT = WALL_CLAIM_BSHIFT;
  const WALL_CLAIM_BW = WALL_COLS >> WALL_CLAIM_BSHIFT;
  S.WALL_CLAIM_BW = WALL_CLAIM_BW;
  const WALL_CLAIM_BH = WALL_ROWS >> WALL_CLAIM_BSHIFT;
  const _unclaimedWallCoarse = new Uint8Array(WALL_CLAIM_BW * WALL_CLAIM_BH);
  S._unclaimedWallCoarse = _unclaimedWallCoarse;
  S._unclaimedWallDirty = true;
  // Combined user-wall + ant-built-wall occupancy mask in WALL_COLS x WALL_ROWS space
  const combinedWallGrid = new Uint8Array(WALL_COLS * WALL_ROWS);
  // Wall deflection/proximity/wake field (RGBA8, viewport space, rebuilt only when wallFlowDirty):
  // R,G = deflection vector (127 = 0.0 exact), B = proximity density, A = downwind wake
  const wallFlowTex = gl.createTexture();
  S.wallFlowTex = wallFlowTex;
  const wallBlurA = new Float32Array(WALL_COLS * WALL_ROWS);
  const wallBlurB = new Float32Array(WALL_COLS * WALL_ROWS);
  const wallWakeA = new Float32Array(WALL_COLS * WALL_ROWS);
  const wallWakeB = new Float32Array(WALL_COLS * WALL_ROWS);
  const wallFlowBytes = new Uint8Array(WALL_COLS * WALL_ROWS * 4);
  const wallFlowBytes32 = new Uint32Array(wallFlowBytes.buffer);
  const _wallFlowNeutral32 = (() => {
    const tmp = new Uint8Array([127, 127, 0, 0]);
    return new Uint32Array(tmp.buffer)[0];
  })();
  const wallInkMask = new Uint8Array(INK_COLS * INK_ROWS);
  let wallInkMaskAspect = 0;
  S.wallDirty = false;
  S.wallFlowDirty = false;
  S.hasWalls = false;
  S.wallCount = 0;
  S.antWallCount = 0;
  S.antGateCount = 0;
  // RGBA wall-tex pack: R = wallGrid (occupancy), G = bedrock flag, B = owner+1 (claim tint),
  // A = damaged flag (hp > 0 and < max). Bedrock renders near-black; claimed walls tint toward
  // the colony color; damaged claimed walls get a red damage tint.
  const wallTexBytes = new Uint8Array(WALL_COLS * WALL_ROWS * 4);
  const wallTexBytes32 = new Uint32Array(wallTexBytes.buffer);
  function packWallTexBytes() {
    if (!S.hasWalls) {
      wallTexBytes32.fill(0);
      return;
    }
    const N = wallGrid.length;
    const wg = wallGrid, bg = bedrockGrid, wo = wallOwner, wh = wallHp;
    const out = wallTexBytes, out32 = wallTexBytes32;
    const maxHpLim = S.wallMaxHp - 0.1;
    for (let i = 0; i < N; i++) {
      const w = wg[i];
      if (!w) {
        out32[i] = 0;
        continue;
      }
      const o = i << 2;
      const b = bg[i];
      out[o] = w;
      out[o + 1] = b;
      out[o + 2] = wo[i];
      out[o + 3] = (!b && wh[i] > 0 && wh[i] < maxHpLim) ? 255 : 0;
    }
  }
  function allocWallTex() {
    gl.bindTexture(gl.TEXTURE_2D, wallTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    packWallTexBytes();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, WALL_COLS, WALL_ROWS, 0, gl.RGBA, gl.UNSIGNED_BYTE, wallTexBytes);

    wallFlowBytes32.fill(_wallFlowNeutral32);
    gl.bindTexture(gl.TEXTURE_2D, wallFlowTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, WALL_COLS, WALL_ROWS, 0, gl.RGBA, gl.UNSIGNED_BYTE, wallFlowBytes);
  }
  allocWallTex();

  let _boxBlurColSum = new Float32Array(WALL_COLS);
  function boxBlurFloat(src, dst, cols, rows, rad) {
    const win = rad * 2 + 1;
    const invWin = 1 / win;
    // Horizontal pass: src -> dst (row-major)
    for (let y = 0; y < rows; y++) {
      const row = y * cols;
      let sum = src[row] * (rad + 1);
      for (let k = 1; k <= rad; k++) sum += src[row + (k < cols ? k : cols - 1)];
      for (let x = 0; x < cols; x++) {
        dst[row + x] = sum * invWin;
        const xRem = x - rad;
        const xAdd = x + rad + 1;
        sum += src[row + (xAdd < cols ? xAdd : cols - 1)] - src[row + (xRem > 0 ? xRem : 0)];
      }
    }
    // Vertical pass: dst -> src (row-major using running column-sum buffer for L1 cache locality)
    if (_boxBlurColSum.length < cols) _boxBlurColSum = new Float32Array(cols);
    const colSum = _boxBlurColSum;
    for (let x = 0; x < cols; x++) colSum[x] = dst[x] * (rad + 1);
    for (let k = 1; k <= rad; k++) {
      const rOff = (k < rows ? k : rows - 1) * cols;
      for (let x = 0; x < cols; x++) colSum[x] += dst[rOff + x];
    }
    for (let y = 0; y < rows; y++) {
      const dstRow = y * cols;
      const yRem = y - rad;
      const yAdd = y + rad + 1;
      const remRow = (yRem > 0 ? yRem : 0) * cols;
      const addRow = (yAdd < rows ? yAdd : rows - 1) * cols;
      for (let x = 0; x < cols; x++) {
        const s = colSum[x];
        src[dstRow + x] = s * invWin;
        colSum[x] = s + dst[addRow + x] - dst[remRow + x];
      }
    }
  }

  function buildCombinedWallGrid() {
    if (S.hasWalls) combinedWallGrid.set(wallGrid);
    else combinedWallGrid.fill(0);
    if (S.antWallCount > 0 && S.world.blockKind && S.size.w > 0 && S.size.h > 0) {
      const cols = S.world.cols;
      const cellSize = S.world.cellSize;
      const sxWall = (cellSize / S.size.w) * WALL_COLS;
      const syWall = (cellSize / S.size.h) * WALL_ROWS;
      const bk = S.world.blockKind;
      const wColsM1 = WALL_COLS - 1, wRowsM1 = WALL_ROWS - 1;
      for (let ci = 0; ci < S.colonies.length; ci++) {
        for (const idx of S.colonies[ci].blockCells) {
          if (bk[idx] !== 1) continue;
          const bx = idx % cols;
          const by = (idx / cols) | 0;
          let ix0 = Math.floor(bx * sxWall);
          if (ix0 < 0) ix0 = 0; else if (ix0 > wColsM1) ix0 = wColsM1;
          let ix1 = Math.ceil((bx + 1) * sxWall);
          if (ix1 < ix0) ix1 = ix0; else if (ix1 > wColsM1) ix1 = wColsM1;
          let iy0 = Math.floor(by * syWall);
          if (iy0 < 0) iy0 = 0; else if (iy0 > wRowsM1) iy0 = wRowsM1;
          let iy1 = Math.ceil((by + 1) * syWall);
          if (iy1 < iy0) iy1 = iy0; else if (iy1 > wRowsM1) iy1 = wRowsM1;
          for (let iy = iy0; iy <= iy1; iy++) {
            const row = iy * WALL_COLS;
            for (let ix = ix0; ix <= ix1; ix++) combinedWallGrid[row + ix] = 255;
          }
        }
      }
      if (S.world.neutralCells && S.world.neutralCells.size > 0) {
        for (const idx of S.world.neutralCells) {
          if (bk[idx] !== 1) continue;
          const bx = idx % cols;
          const by = (idx / cols) | 0;
          let ix0 = Math.floor(bx * sxWall);
          if (ix0 < 0) ix0 = 0; else if (ix0 > wColsM1) ix0 = wColsM1;
          let ix1 = Math.ceil((bx + 1) * sxWall);
          if (ix1 < ix0) ix1 = ix0; else if (ix1 > wColsM1) ix1 = wColsM1;
          let iy0 = Math.floor(by * syWall);
          if (iy0 < 0) iy0 = 0; else if (iy0 > wRowsM1) iy0 = wRowsM1;
          let iy1 = Math.ceil((by + 1) * syWall);
          if (iy1 < iy0) iy1 = iy0; else if (iy1 > wRowsM1) iy1 = wRowsM1;
          for (let iy = iy0; iy <= iy1; iy++) {
            const row = iy * WALL_COLS;
            for (let ix = ix0; ix <= ix1; ix++) combinedWallGrid[row + ix] = 255;
          }
        }
      }
    }
  }

  const _wallInkWixLut = new Int32Array(INK_COLS);
  function rebuildWallInkMask() {
    const anyWalls = S.hasWalls || S.antWallCount > 0;
    if (!anyWalls) {
      wallInkMask.fill(0);
      wallInkMaskAspect = 0;
      return;
    }
    const aspect = S.size.w / Math.max(1, S.size.h);
    const invAspect = 1 / Math.max(1e-4, aspect);
    const scale2 = 2 * S.CFG.scale;
    const scale2InvAsp = scale2 * invAspect;
    const invInkCols = 1 / INK_COLS;
    const invInkRows = 1 / INK_ROWS;
    let xStart = INK_COLS, xEnd = -1;
    for (let gx = 0; gx < INK_COLS; gx++) {
      const u = (gx + 0.5) * invInkCols;
      const wu = (u - 0.5) * scale2InvAsp + 0.5;
      if (wu < 0 || wu >= 1) {
        _wallInkWixLut[gx] = -1;
      } else {
        _wallInkWixLut[gx] = (wu * WALL_COLS) | 0;
        if (gx < xStart) xStart = gx;
        xEnd = gx;
      }
    }
    for (let gy = 0; gy < INK_ROWS; gy++) {
      const v = (gy + 0.5) * invInkRows;
      const wv = (v - 0.5) * scale2 + 0.5;
      const rowOff = gy * INK_COLS;
      if (wv < 0 || wv >= 1 || xEnd < xStart) {
        wallInkMask.fill(0, rowOff, rowOff + INK_COLS);
        continue;
      }
      if (xStart > 0) wallInkMask.fill(0, rowOff, rowOff + xStart);
      if (xEnd + 1 < INK_COLS) wallInkMask.fill(0, rowOff + xEnd + 1, rowOff + INK_COLS);
      const wRow = ((wv * WALL_ROWS) | 0) * WALL_COLS;
      for (let gx = xStart; gx <= xEnd; gx++) {
        wallInkMask[rowOff + gx] = combinedWallGrid[wRow + _wallInkWixLut[gx]] > 127 ? 1 : 0;
      }
    }
    wallInkMaskAspect = aspect;
  }

  function rebuildWallFlow() {
    const _twf0 = performance.now();
    S._perf.rebuildWallFlowCalls++;
    S.wallFlowDirty = false;
    const N = WALL_COLS * WALL_ROWS;
    const anyWalls = S.hasWalls || S.antWallCount > 0;
    if (!anyWalls) {
      wallFlowBytes32.fill(_wallFlowNeutral32);
      wallInkMask.fill(0);
      wallInkMaskAspect = 0;
      gl.bindTexture(gl.TEXTURE_2D, wallFlowTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, WALL_COLS, WALL_ROWS, 0, gl.RGBA, gl.UNSIGNED_BYTE, wallFlowBytes);
      S._perf.wallsMs += performance.now() - _twf0;
      return;
    }

    buildCombinedWallGrid();

    for (let i = 0; i < N; i++) wallBlurA[i] = combinedWallGrid[i] > 127 ? 1.0 : 0.0;
    // Tight 1-pass radius-2 blur for wall-core proximity (blocks glow-through without dimming upwind pile-up)
    boxBlurFloat(wallBlurA, wallBlurB, WALL_COLS, WALL_ROWS, 2);
    wallWakeB.set(wallBlurA); // stash tight prox in wallWakeB temporarily

    // 2 more radius-3 passes -> ~10-texel smooth field for deflection gradient
    boxBlurFloat(wallBlurA, wallBlurB, WALL_COLS, WALL_ROWS, 3);
    boxBlurFloat(wallBlurA, wallBlurB, WALL_COLS, WALL_ROWS, 3);

    // Directional downwind wake in (+x, -0.42y) — row-major top-to-bottom (identical dependencies, L1 cache friendly)
    const maxRow = WALL_ROWS - 1;
    for (let iy = maxRow; iy >= 0; iy--) {
      const row = iy * WALL_COLS;
      const hasUp = iy < maxRow;
      const rowUp = row + WALL_COLS;
      // ix = 0
      wallWakeA[row] = combinedWallGrid[row] > 127 ? 1.0 : 0.0;
      if (hasUp) {
        for (let ix = 1; ix < WALL_COLS; ix++) {
          const idx = row + ix;
          if (combinedWallGrid[idx] > 127) {
            wallWakeA[idx] = 1.0;
          } else {
            wallWakeA[idx] = 0.94 * (0.58 * wallWakeA[idx - 1] + 0.42 * wallWakeA[rowUp + ix - 1]);
          }
        }
      } else {
        for (let ix = 1; ix < WALL_COLS; ix++) {
          const idx = row + ix;
          wallWakeA[idx] = combinedWallGrid[idx] > 127 ? 1.0 : 0.94 * (0.58 * wallWakeA[idx - 1]);
        }
      }
    }
    // Use wallBlurB as scratch for softening wake (wallWakeB holds tight prox!)
    boxBlurFloat(wallWakeA, wallBlurB, WALL_COLS, WALL_ROWS, 2);

    // Pack RGBA8: RG = deflection (+grad of wallBlurA so inverse-mapping bends smoke around walls),
    // B = tight wall proximity fade, A = downwind wake
    const colsM1 = WALL_COLS - 1;
    for (let iy = 0; iy < WALL_ROWS; iy++) {
      const row = iy * WALL_COLS;
      const rowD = (iy > 0 ? iy - 1 : 0) * WALL_COLS;
      const rowU = (iy < maxRow ? iy + 1 : maxRow) * WALL_COLS;
      for (let ix = 0; ix < WALL_COLS; ix++) {
        const idx = row + ix;
        const gx = (wallBlurA[row + (ix < colsM1 ? ix + 1 : colsM1)] - wallBlurA[row + (ix > 0 ? ix - 1 : 0)]) * 0.5;
        const gy = (wallBlurA[rowU + ix] - wallBlurA[rowD + ix]) * 0.5;
        let nx = 0, ny = 0;
        const mag2 = gx * gx + gy * gy;
        if (mag2 > 1e-10) {
          const mag = Math.sqrt(mag2);
          let env = wallBlurA[idx] * 2.5;
          if (env > 1) env = 1;
          const sc = env / (mag + 0.035);
          nx = gx * sc;
          ny = gy * sc;
          if (nx < -1) nx = -1; else if (nx > 1) nx = 1;
          if (ny < -1) ny = -1; else if (ny > 1) ny = 1;
        }
        let prox = combinedWallGrid[idx] > 127 ? 1.0 : wallWakeB[idx] * 1.4;
        if (prox > 1) prox = 1;
        let wake = wallWakeA[idx] * 1.25;
        if (wake > 1) wake = 1;
        const o = idx << 2;
        wallFlowBytes[o]     = (127.5 + nx * 127) | 0;
        wallFlowBytes[o + 1] = (127.5 + ny * 127) | 0;
        wallFlowBytes[o + 2] = (prox * 255 + 0.5) | 0;
        wallFlowBytes[o + 3] = (wake * 255 + 0.5) | 0;
      }
    }

    gl.bindTexture(gl.TEXTURE_2D, wallFlowTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, WALL_COLS, WALL_ROWS, 0, gl.RGBA, gl.UNSIGNED_BYTE, wallFlowBytes);
    // Defer rebuilding 288x288 wallInkMask until advectInk actually needs it (saves ~1.5ms when no ink is active)
    wallInkMaskAspect = -1;
    if (S.hasInk) rebuildWallInkMask();
    S._perf.wallsMs += performance.now() - _twf0;
  }
  S.rebuildWallFlow = rebuildWallFlow;

  function uploadWallTex() {
    const _twu0 = performance.now();
    S._perf.uploadWallTexCalls++;
    gl.bindTexture(gl.TEXTURE_2D, wallTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    packWallTexBytes();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, WALL_COLS, WALL_ROWS, 0, gl.RGBA, gl.UNSIGNED_BYTE, wallTexBytes);
    S.wallDirty = false;
    S._perf.wallsMs += performance.now() - _twu0;
  }
  S.uploadWallTex = uploadWallTex;

  S._wallSimScaleX = 1;
  S._wallSimScaleY = 1;
  S._inkSimScaleX = 0;
  S._inkSimOffX = 0.5;
  S._inkSimScaleY = 0;
  S._inkSimOffY = 0.5;
  let _scW = -1, _scH = -1, _scCs = -1, _scScale = -1;
  // Tight user-wall bounding box in WALL_COLS/WALL_ROWS and sim-space (O(1) reject in wallAtSim & smokeAt)
  S._wallMinIx = WALL_COLS;
  S._wallMaxIx = -1;
  S._wallMinIy = WALL_ROWS;
  S._wallMaxIy = -1;
  S._wallBboxDirty = false;
  S._wallSimX0 = 1e9;
  S._wallSimX1 = -1e9;
  S._wallSimY0 = 1e9;
  S._wallSimY1 = -1e9;
  // Active ink sim-space bounding box (O(1) reject in smokeAt without computing affine UV)
  S._inkSimX0 = -1e9;
  S._inkSimX1 = 1e9;
  S._inkSimY0 = -1e9;
  S._inkSimY1 = 1e9;
  function updateWallSimBounds() {
    if (!S.hasWalls) {
      S._wallMinIx = WALL_COLS; S._wallMaxIx = -1; S._wallMinIy = WALL_ROWS; S._wallMaxIy = -1;
      S._wallBboxDirty = false;
      S._wallSimX0 = 1e9; S._wallSimX1 = -1e9; S._wallSimY0 = 1e9; S._wallSimY1 = -1e9;
      return;
    }
    if (S._wallBboxDirty) {
      let x0 = WALL_COLS, x1 = -1, y0 = WALL_ROWS, y1 = -1;
      for (let iy = 0; iy < WALL_ROWS; iy++) {
        const ro = iy * WALL_COLS;
        for (let ix = 0; ix < WALL_COLS; ix++) {
          if (wallGrid[ro + ix] > 127) {
            if (ix < x0) x0 = ix;
            if (ix > x1) x1 = ix;
            if (iy < y0) y0 = iy;
            if (iy > y1) y1 = iy;
          }
        }
      }
      S._wallMinIx = x0; S._wallMaxIx = x1; S._wallMinIy = y0; S._wallMaxIy = y1;
      S._wallBboxDirty = false;
    }
    if (S._wallMaxIx < S._wallMinIx || !(S._wallSimScaleX > 0) || !(S._wallSimScaleY > 0)) {
      S._wallSimX0 = 1e9; S._wallSimX1 = -1e9; S._wallSimY0 = 1e9; S._wallSimY1 = -1e9;
      return;
    }
    const invSX = 1 / S._wallSimScaleX;
    const invSY = 1 / S._wallSimScaleY;
    S._wallSimX0 = S._wallMinIx <= 0 ? -1e9 : (S._wallMinIx * invSX - 0.01);
    S._wallSimX1 = S._wallMaxIx >= WALL_COLS - 1 ? 1e9 : ((S._wallMaxIx + 1) * invSX + 0.01);
    S._wallSimY0 = S._wallMinIy <= 0 ? -1e9 : (S._wallMinIy * invSY - 0.01);
    S._wallSimY1 = S._wallMaxIy >= WALL_ROWS - 1 ? 1e9 : ((S._wallMaxIy + 1) * invSY + 0.01);
  }
  S.updateWallSimBounds = updateWallSimBounds;
  function updateInkSimBounds() {
    if (!_inkBboxValid || !(S._inkSimScaleX > 0) || !(S._inkSimScaleY > 0)) {
      S._inkSimX0 = -1e9; S._inkSimX1 = 1e9; S._inkSimY0 = -1e9; S._inkSimY1 = 1e9;
      return;
    }
    const invSX = 1 / S._inkSimScaleX;
    const invSY = 1 / S._inkSimScaleY;
    S._inkSimX0 = (S._inkU0 - S._inkSimOffX) * invSX - 0.01;
    S._inkSimX1 = (S._inkU1 - S._inkSimOffX) * invSX + 0.01;
    S._inkSimY0 = (S._inkV0 - S._inkSimOffY) * invSY - 0.01;
    S._inkSimY1 = (S._inkV1 - S._inkSimOffY) * invSY + 0.01;
  }
  function refreshSimCoordCache() {
    const w = Math.max(1, S.size.w), h = Math.max(1, S.size.h);
    const cs = S.world.cellSize, sc = S.CFG.scale;
    if (w === _scW && h === _scH && cs === _scCs && sc === _scScale) {
      if (S._wallBboxDirty) updateWallSimBounds();
      return;
    }
    _scW = w; _scH = h; _scCs = cs; _scScale = sc;
    const invW = 1 / w, invH = 1 / h, invScale = 1 / sc;
    S._wallSimScaleX = cs * invW * WALL_COLS;
    S._wallSimScaleY = cs * invH * WALL_ROWS;
    // Exact algebraic match to ((x * cellSize / w - 0.5) * (w / h) * invScale) * 0.5 + 0.5
    S._inkSimScaleX = cs * invH * invScale * 0.5;
    S._inkSimOffX = 0.5 - 0.25 * (w * invH) * invScale;
    S._inkSimScaleY = cs * invH * invScale * 0.5;
    S._inkSimOffY = 0.5 - 0.25 * invScale;
    updateWallSimBounds();
    updateInkSimBounds();
  }
  S.refreshSimCoordCache = refreshSimCoordCache;

  function wallAtSim(x, y) {
    if (!S.hasWalls) return false;
    if (x < S._wallSimX0 || x > S._wallSimX1 || y < S._wallSimY0 || y > S._wallSimY1) return false;
    let ix = (x * S._wallSimScaleX) | 0;
    if (ix < 0) ix = 0; else if (ix >= WALL_COLS) ix = WALL_COLS - 1;
    let iy = (y * S._wallSimScaleY) | 0;
    if (iy < 0) iy = 0; else if (iy >= WALL_ROWS) iy = WALL_ROWS - 1;
    return wallGrid[iy * WALL_COLS + ix] > 127;
  }
  S.wallAtSim = wallAtSim;

  function paintWallPx(px, py, radiusCss, kind = 0) {
    const r = Math.max(3, radiusCss);
    const i0x = Math.max(0, Math.floor((px - r) / S.size.w * WALL_COLS));
    const i1x = Math.min(WALL_COLS - 1, Math.ceil((px + r) / S.size.w * WALL_COLS));
    const i0y = Math.max(0, Math.floor((1 - (py + r) / S.size.h) * WALL_ROWS));
    const i1y = Math.min(WALL_ROWS - 1, Math.ceil((1 - (py - r) / S.size.h) * WALL_ROWS));
    const r2 = r * r;
    const asBedrock = (kind === 1);
    let addedWall = false;
    let changedTex = false;
    for (let iy = i0y; iy <= i1y; iy++) {
      const pyCss = (1 - (iy + 0.5) / WALL_ROWS) * S.size.h;
      const dy = pyCss - py;
      for (let ix = i0x; ix <= i1x; ix++) {
        const pxCss = (ix + 0.5) / WALL_COLS * S.size.w;
        const dx = pxCss - px;
        if (dx * dx + dy * dy <= r2) {
          const idx = iy * WALL_COLS + ix;
          if (bedrockGrid[idx] && !asBedrock) continue;   // bedrock cells are never overwritten by normal wall paint
          if (!wallGrid[idx]) {
            wallGrid[idx] = 255;
            S.wallCount++;
            addedWall = true;
            changedTex = true;
            if (ix < S._wallMinIx) S._wallMinIx = ix;
            if (ix > S._wallMaxIx) S._wallMaxIx = ix;
            if (iy < S._wallMinIy) S._wallMinIy = iy;
            if (iy > S._wallMaxIy) S._wallMaxIy = iy;
          }
          if (asBedrock) {
            // Repainting a cell as bedrock: indestructible; clear any claim/HP.
            if (!bedrockGrid[idx]) { bedrockGrid[idx] = 1; changedTex = true; }
            if (wallOwner[idx]) { wallOwner[idx] = 0; _claimedWalls.delete(idx); changedTex = true; }
            if (wallHp[idx]) { wallHp[idx] = 0; changedTex = true; }
          }
        }
      }
    }
    S.hasWalls = S.wallCount > 0;
    if (changedTex) {
      S.wallDirty = true;
      S._unclaimedWallDirty = true;
    }
    if (addedWall) {
      S.wallFlowDirty = true;
      S._solidCoarseDirty = true;
      updateWallSimBounds();
    }
  }
  S.paintWallPx = paintWallPx;

  function eraseWallPx(px, py, radiusCss) {
    if (!S.hasWalls) return;
    const r = Math.max(3, radiusCss);
    const i0x = Math.max(0, Math.floor((px - r) / S.size.w * WALL_COLS));
    const i1x = Math.min(WALL_COLS - 1, Math.ceil((px + r) / S.size.w * WALL_COLS));
    const i0y = Math.max(0, Math.floor((1 - (py + r) / S.size.h) * WALL_ROWS));
    const i1y = Math.min(WALL_ROWS - 1, Math.ceil((1 - (py - r) / S.size.h) * WALL_ROWS));
    const r2 = r * r;
    let changed = false;
    for (let iy = i0y; iy <= i1y; iy++) {
      const pyCss = (1 - (iy + 0.5) / WALL_ROWS) * S.size.h;
      const dy = pyCss - py;
      for (let ix = i0x; ix <= i1x; ix++) {
        const pxCss = (ix + 0.5) / WALL_COLS * S.size.w;
        const dx = pxCss - px;
        if (dx * dx + dy * dy <= r2) {
          const idx = iy * WALL_COLS + ix;
          if (wallGrid[idx]) {
            if (bedrockGrid[idx]) continue;   // bedrock survives erase strokes
            wallGrid[idx] = 0;
            S.wallCount--;
            wallOwner[idx] = 0;
            wallHp[idx] = 0;
            _claimedWalls.delete(idx);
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
      updateWallSimBounds();
    }
  }
  S.eraseWallPx = eraseWallPx;

  function sampleInkUv(u, v) {
    let gx = u * INK_COLS - 0.5;
    if (gx < 0) gx = 0; else if (gx > INK_COLS - 1) gx = INK_COLS - 1;
    let gy = v * INK_ROWS - 0.5;
    if (gy < 0) gy = 0; else if (gy > INK_ROWS - 1) gy = INK_ROWS - 1;
    let x0 = gx | 0;
    if (x0 > INK_COLS - 2) x0 = INK_COLS - 2;
    let y0 = gy | 0;
    if (y0 > INK_ROWS - 2) y0 = INK_ROWS - 2;
    const tx = gx - x0, ty = gy - y0;
    const i00 = y0 * INK_COLS + x0;
    const i01 = i00 + INK_COLS;
    const a = S.inkGrid[i00] + (S.inkGrid[i00 + 1] - S.inkGrid[i00]) * tx;
    const b = S.inkGrid[i01] + (S.inkGrid[i01 + 1] - S.inkGrid[i01]) * tx;
    return a + (b - a) * ty;
  }
  S.sampleInkUv = sampleInkUv;

  function sampleEraseUv(u, v) {
    let gx = u * INK_COLS - 0.5;
    if (gx < 0) gx = 0; else if (gx > INK_COLS - 1) gx = INK_COLS - 1;
    let gy = v * INK_ROWS - 0.5;
    if (gy < 0) gy = 0; else if (gy > INK_ROWS - 1) gy = INK_ROWS - 1;
    let x0 = gx | 0;
    if (x0 > INK_COLS - 2) x0 = INK_COLS - 2;
    let y0 = gy | 0;
    if (y0 > INK_ROWS - 2) y0 = INK_ROWS - 2;
    const tx = gx - x0, ty = gy - y0;
    const i00 = y0 * INK_COLS + x0;
    const i01 = i00 + INK_COLS;
    const a = eraseGrid[i00] + (eraseGrid[i00 + 1] - eraseGrid[i00]) * tx;
    const b = eraseGrid[i01] + (eraseGrid[i01 + 1] - eraseGrid[i01]) * tx;
    return a + (b - a) * ty;
  }
  S.sampleEraseUv = sampleEraseUv;

  // Exact match to FIELD_FS & smokeAt ink UV mapping: inkP = uv / scale, texUv = inkP * 0.5 + 0.5
  function cssToInkUv(px, py) {
    const aspect = S.size.w / Math.max(1, S.size.h);
    const invScale = 1 / S.CFG.scale;
    const u = ((px / Math.max(1, S.size.w) - 0.5) * aspect * invScale) * 0.5 + 0.5;
    const v = ((0.5 - py / Math.max(1, S.size.h)) * invScale) * 0.5 + 0.5;
    return [u, v];
  }
  S.cssToInkUv = cssToInkUv;

  function simToInkUv(sx, sy) {
    return cssToInkUv(sx * S.world.cellSize, S.size.h - sy * S.world.cellSize);
  }
  S.simToInkUv = simToInkUv;

  // Active ink bounding box in grid coords & padded UV coords (accelerates advectInk & smokeAt)
  let _inkBboxValid = false;
  let _inkMinGx = 0, _inkMaxGx = INK_COLS - 1, _inkMinGy = 0, _inkMaxGy = INK_ROWS - 1;
  S._inkU0 = 0;
  S._inkU1 = 1;
  S._inkV0 = 0;
  S._inkV1 = 1;
  function updateInkUvBounds() {
    if (!_inkBboxValid) { S._inkU0 = 0; S._inkU1 = 1; S._inkV0 = 0; S._inkV1 = 1; updateInkSimBounds(); return; }
    S._inkU0 = Math.max(0, (_inkMinGx - 1) / INK_COLS);
    S._inkU1 = Math.min(1, (_inkMaxGx + 2) / INK_COLS);
    S._inkV0 = Math.max(0, (_inkMinGy - 1) / INK_ROWS);
    S._inkV1 = Math.min(1, (_inkMaxGy + 2) / INK_ROWS);
    updateInkSimBounds();
  }
  function expandInkBbox(x0, x1, y0, y1) {
    if (!_inkBboxValid) {
      _inkMinGx = x0; _inkMaxGx = x1; _inkMinGy = y0; _inkMaxGy = y1;
      _inkBboxValid = true;
    } else {
      if (x0 < _inkMinGx) _inkMinGx = x0;
      if (x1 > _inkMaxGx) _inkMaxGx = x1;
      if (y0 < _inkMinGy) _inkMinGy = y0;
      if (y1 > _inkMaxGy) _inkMaxGy = y1;
    }
    updateInkUvBounds();
  }
  // Active erase-mask bounding box in grid coords (accelerates regrowErase)
  let _eraseBboxValid = false;
  let _eraseMinGx = 0, _eraseMaxGx = INK_COLS - 1, _eraseMinGy = 0, _eraseMaxGy = INK_ROWS - 1;
  function expandEraseBbox(x0, x1, y0, y1) {
    if (!_eraseBboxValid) {
      _eraseMinGx = x0; _eraseMaxGx = x1; _eraseMinGy = y0; _eraseMaxGy = y1;
      _eraseBboxValid = true;
    } else {
      if (x0 < _eraseMinGx) _eraseMinGx = x0;
      if (x1 > _eraseMaxGx) _eraseMaxGx = x1;
      if (y0 < _eraseMinGy) _eraseMinGy = y0;
      if (y1 > _eraseMaxGy) _eraseMaxGy = y1;
    }
  }
  // Flow-potential cache for advectInk (avoids re-evaluating ~1000 patternCpu/frame while wave drift < 0.0008 UV)
  let _flowCacheValid = false;
  let _flowCacheTime = -1e9, _flowCacheAspect = 0, _flowCacheScale = 0;
  let _flowCacheFreq = 0, _flowCacheAmp = 0, _flowCacheWaveSpeed = 0;
  let _flowCacheFx0 = 0, _flowCacheFx1 = -1, _flowCacheFy0 = 0, _flowCacheFy1 = -1;

  function paintInkPx(px, py, radiusCss, strength) {
    const r = Math.max(2, radiusCss);
    const aspect = S.size.w / Math.max(1, S.size.h);
    const invScale = 1 / S.CFG.scale;
    const [u0, v0] = cssToInkUv(px, py);
    const duR = (r / Math.max(1, S.size.w)) * aspect * invScale * 0.5;
    const dvR = (r / Math.max(1, S.size.h)) * invScale * 0.5;
    const i0x = Math.max(0, Math.floor((u0 - duR) * INK_COLS));
    const i1x = Math.min(INK_COLS - 1, Math.ceil((u0 + duR) * INK_COLS));
    const i0y = Math.max(0, Math.floor((v0 - dvR) * INK_ROWS));
    const i1y = Math.min(INK_ROWS - 1, Math.ceil((v0 + dvR) * INK_ROWS));
    const invR2 = 1 / (0.36 * r * r);
    for (let iy = i0y; iy <= i1y; iy++) {
      const v = (iy + 0.5) / INK_ROWS;
      const pyCss = (0.5 - (v - 0.5) * 2 * S.CFG.scale) * S.size.h;
      const dy = pyCss - py;
      for (let ix = i0x; ix <= i1x; ix++) {
        const u = (ix + 0.5) / INK_COLS;
        const pxCss = (((u - 0.5) * 2 * S.CFG.scale) / aspect + 0.5) * S.size.w;
        const dx = pxCss - px;
        const d2 = dx * dx + dy * dy;
        if (d2 > r * r) continue;
        const w = Math.exp(-d2 * invR2) * strength;
        const i = iy * INK_COLS + ix;
        S.inkGrid[i] = Math.min(1, S.inkGrid[i] + w);   // additive: strokes build up
        if (eraseGrid[i] > 0) eraseGrid[i] = Math.max(0, eraseGrid[i] - w * 1.5);
      }
    }
    S.hasInk = true;
    expandInkBbox(i0x, i1x, i0y, i1y);
  }
  S.paintInkPx = paintInkPx;

  function eraseInkPx(px, py, radiusCss, strength) {
    const r = Math.max(2, radiusCss);
    const aspect = S.size.w / Math.max(1, S.size.h);
    const invScale = 1 / S.CFG.scale;
    const [u0, v0] = cssToInkUv(px, py);
    const duR = (r / Math.max(1, S.size.w)) * aspect * invScale * 0.5;
    const dvR = (r / Math.max(1, S.size.h)) * invScale * 0.5;
    const i0x = Math.max(0, Math.floor((u0 - duR) * INK_COLS));
    const i1x = Math.min(INK_COLS - 1, Math.ceil((u0 + duR) * INK_COLS));
    const i0y = Math.max(0, Math.floor((v0 - dvR) * INK_ROWS));
    const i1y = Math.min(INK_ROWS - 1, Math.ceil((v0 + dvR) * INK_ROWS));
    const invR2 = 1 / (0.36 * r * r);
    for (let iy = i0y; iy <= i1y; iy++) {
      const v = (iy + 0.5) / INK_ROWS;
      const pyCss = (0.5 - (v - 0.5) * 2 * S.CFG.scale) * S.size.h;
      const dy = pyCss - py;
      for (let ix = i0x; ix <= i1x; ix++) {
        const u = (ix + 0.5) / INK_COLS;
        const pxCss = (((u - 0.5) * 2 * S.CFG.scale) / aspect + 0.5) * S.size.w;
        const dx = pxCss - px;
        const d2 = dx * dx + dy * dy;
        if (d2 > r * r) continue;
        const w = Math.exp(-d2 * invR2) * strength;
        const i = iy * INK_COLS + ix;
        S.inkGrid[i] = Math.max(0, S.inkGrid[i] - w);                        // subtractive: permanently erase drawn smoke
        eraseGrid[i] = Math.max(eraseGrid[i], Math.min(1, w * 1.8));     // local suppression: clean core, capped Gaussian profile
      }
    }
    S.hasErase = true;
    _inkTexEraseDirty = true;
    expandEraseBbox(i0x, i1x, i0y, i1y);
  }
  S.eraseInkPx = eraseInkPx;

  // Slow edge-biased relaxation of eraseGrid so native smoke naturally regrows
  // back into erased zones (drawn ink stays permanently subtracted).
  function regrowErase(dt) {
    if (!S.hasErase) return false;
    const rate = S.CFG.sim.eraseRegrow;
    if (!(rate > 0)) return false;
    const ex0 = _eraseBboxValid ? _eraseMinGx : 0;
    const ex1 = _eraseBboxValid ? _eraseMaxGx : (INK_COLS - 1);
    const ey0 = _eraseBboxValid ? _eraseMinGy : 0;
    const ey1 = _eraseBboxValid ? _eraseMaxGy : (INK_ROWS - 1);
    let any = false;
    for (let gy = ey0; gy <= ey1 && !any; gy++) {
      const row = gy * INK_COLS;
      for (let gx = ex0; gx <= ex1; gx++) {
        const v = eraseGrid[row + gx];
        if (v > 0) { any = true; break; }
        else if (v !== 0) eraseGrid[row + gx] = 0;
      }
    }
    if (!any) { S.hasErase = false; _eraseBboxValid = false; _inkTexEraseDirty = true; return false; }
    // Copy padded bbox [cX0..cX1, cY0..cY1] into eraseScratch so 4-neighbor reads match full-grid copy exactly
    const cX0 = ex0 > 0 ? ex0 - 1 : 0;
    const cX1 = ex1 < INK_COLS - 1 ? ex1 + 1 : (INK_COLS - 1);
    const cY0 = ey0 > 0 ? ey0 - 1 : 0;
    const cY1 = ey1 < INK_ROWS - 1 ? ey1 + 1 : (INK_ROWS - 1);
    for (let gy = cY0; gy <= cY1; gy++) {
      const row = gy * INK_COLS;
      eraseScratch.set(eraseGrid.subarray(row + cX0, row + cX1 + 1), row + cX0);
    }
    let nextMinGx = INK_COLS, nextMaxGx = -1, nextMinGy = INK_ROWS, nextMaxGy = -1;
    for (let gy = ey0; gy <= ey1; gy++) {
      const row = gy * INK_COLS;
      const rowU = (gy > 0 ? gy - 1 : gy) * INK_COLS;
      const rowD = (gy < INK_ROWS - 1 ? gy + 1 : gy) * INK_COLS;
      for (let gx = ex0; gx <= ex1; gx++) {
        const i = row + gx;
        const v = eraseScratch[i];
        if (!(v > 0)) { if (v !== 0) eraseGrid[i] = 0; continue; }
        const avgNb = 0.25 * (
          eraseScratch[gx > 0 ? i - 1 : i] +
          eraseScratch[gx < INK_COLS - 1 ? i + 1 : i] +
          eraseScratch[rowU + gx] +
          eraseScratch[rowD + gx]
        );
        const edgeBoost = avgNb < 1 ? (1 - avgNb) : 0;
        const next = v - rate * (0.55 + 0.65 * edgeBoost) * dt;
        if (next > 1e-4) {
          eraseGrid[i] = next;
          if (gx < nextMinGx) nextMinGx = gx;
          if (gx > nextMaxGx) nextMaxGx = gx;
          if (gy < nextMinGy) nextMinGy = gy;
          if (gy > nextMaxGy) nextMaxGy = gy;
        } else {
          eraseGrid[i] = 0;
        }
      }
    }
    if (nextMaxGx < nextMinGx) {
      S.hasErase = false;
      _eraseBboxValid = false;
    } else {
      _eraseMinGx = nextMinGx; _eraseMaxGx = nextMaxGx;
      _eraseMinGy = nextMinGy; _eraseMaxGy = nextMaxGy;
      _eraseBboxValid = true;
    }
    _inkTexEraseDirty = true;
    return true;
  }
  S.regrowErase = regrowErase;

  // CPU mirror of the GPU pattern(): gradient of fbm(p+fbm(p2)) ~ flow direction.
  function patternGrad(px, py) {
    const e = 0.02;
    // time arg REQUIRED: without it the domain warp is NaN and poisons every caller
    const t = S.anim.time;
    const fx1 = S.patternCpu(px + e, py, t), fx0 = S.patternCpu(px - e, py, t);
    const fy1 = S.patternCpu(px, py + e, t), fy0 = S.patternCpu(px, py - e, t);
    return [(fx1 - fx0) / (2 * e), (fy1 - fy0) / (2 * e)];
  }

  function wallAtInkUv(u, v) {
    const ix = S.clampNum((u * INK_COLS) | 0, 0, INK_COLS - 1);
    const iy = S.clampNum((v * INK_ROWS) | 0, 0, INK_ROWS - 1);
    return wallInkMask[iy * INK_COLS + ix] !== 0;
  }

  function segmentHitsWall(u0, v0, u1, v1) {
    if (wallAtInkUv(u1, v1)) return true;
    if (wallAtInkUv(u0 + (u1 - u0) * 0.33, v0 + (v1 - v0) * 0.33)) return true;
    if (wallAtInkUv(u0 + (u1 - u0) * 0.67, v0 + (v1 - v0) * 0.67)) return true;
    return false;
  }

  function sampleInkUvWallSafe(u, v, fallbackVal) {
    const gx = S.clampNum(u * INK_COLS - 0.5, 0, INK_COLS - 1);
    const gy = S.clampNum(v * INK_ROWS - 0.5, 0, INK_ROWS - 1);
    const x0 = Math.min(INK_COLS - 2, gx | 0);
    const y0 = Math.min(INK_ROWS - 2, gy | 0);
    const tx = gx - x0, ty = gy - y0;
    const i00 = y0 * INK_COLS + x0;
    const i10 = i00 + 1;
    const i01 = i00 + INK_COLS;
    const i11 = i01 + 1;
    let wSum = 0, vSum = 0;
    if (!wallInkMask[i00]) { const w = (1 - tx) * (1 - ty); wSum += w; vSum += S.inkGrid[i00] * w; }
    if (!wallInkMask[i10]) { const w = tx * (1 - ty);       wSum += w; vSum += S.inkGrid[i10] * w; }
    if (!wallInkMask[i01]) { const w = (1 - tx) * ty;       wSum += w; vSum += S.inkGrid[i01] * w; }
    if (!wallInkMask[i11]) { const w = tx * ty;             wSum += w; vSum += S.inkGrid[i11] * w; }
    return wSum > 1e-6 ? vSum / wSum : fallbackVal;
  }

  // Semi-Lagrangian advection: each texel samples backward along the flow.
  // No decay term anywhere — ink is permanent; it only moves and mixes.
  function advectInk(dt) {
    if (!S.hasInk) return false;
    if (S.wallDirty) uploadWallTex();
    if (S.wallFlowDirty) rebuildWallFlow();
    const anyWalls = S.hasWalls || S.antWallCount > 0;
    const aspect = S.size.w / Math.max(1, S.size.h);
    if (anyWalls && Math.abs(wallInkMaskAspect - aspect) > 1e-4) {
      const _twm0 = performance.now();
      rebuildWallInkMask();
      S._perf.wallsMs += performance.now() - _twm0;
    }

    const scanX0 = _inkBboxValid ? Math.max(0, _inkMinGx - 2) : 0;
    const scanX1 = _inkBboxValid ? Math.min(INK_COLS - 1, _inkMaxGx + 2) : INK_COLS - 1;
    const scanY0 = _inkBboxValid ? Math.max(0, _inkMinGy - 2) : 0;
    const scanY1 = _inkBboxValid ? Math.min(INK_ROWS - 1, _inkMaxGy + 2) : INK_ROWS - 1;
    let sumBefore = 0;
    let minGx = INK_COLS, maxGx = -1, minGy = INK_ROWS, maxGy = -1;
    for (let gy = scanY0; gy <= scanY1; gy++) {
      const row = gy * INK_COLS;
      for (let gx = scanX0; gx <= scanX1; gx++) {
        const v = S.inkGrid[row + gx];
        if (v > 0) {
          sumBefore += v;
          if (gx < minGx) minGx = gx;
          if (gx > maxGx) maxGx = gx;
          if (gy < minGy) minGy = gy;
          if (gy > maxGy) maxGy = gy;
        } else if (v !== 0) {
          S.inkGrid[row + gx] = 0;
        }
      }
    }
    if (!(sumBefore > 0)) { S.hasInk = false; _inkBboxValid = false; updateInkUvBounds(); return false; }

    const ax0 = Math.max(0, minGx - 2);
    const ax1 = Math.min(INK_COLS - 1, maxGx + 2);
    const ay0 = Math.max(0, minGy - 2);
    const ay1 = Math.min(INK_ROWS - 1, maxGy + 2);
    const dx0 = Math.max(0, ax0 - 1);
    const dx1 = Math.min(INK_COLS - 1, ax1 + 1);
    const dy0 = Math.max(0, ay0 - 1);
    const dy1 = Math.min(INK_ROWS - 1, ay1 + 1);

    // Coarse flow-potential grid (48x32) evaluated only over the active ink bounding box,
    // cached across frames while wave drift < 0.0008 UV (cuts ~75% of patternCpu calls).
    const invScale = 1 / S.CFG.scale;
    const fColMax = FLOW_COLS - 1;
    const fRowMax = FLOW_ROWS - 1;
    const fx0 = Math.max(0, Math.floor((ax0 / INK_COLS) * fColMax) - 1);
    const fx1 = Math.min(fColMax, Math.ceil(((ax1 + 1) / INK_COLS) * fColMax) + 1);
    const fy0 = Math.max(0, Math.floor((ay0 / INK_ROWS) * fRowMax) - 1);
    const fy1 = Math.min(fRowMax, Math.ceil(((ay1 + 1) / INK_ROWS) * fRowMax) + 1);
    const tNow = S.anim.time;
    const flowNeedRecompute = !_flowCacheValid
      || Math.abs(tNow - _flowCacheTime) * Math.max(0.001, S.CFG.waveSpeed) >= 0.0008
      || Math.abs(aspect - _flowCacheAspect) > 1e-4
      || S.CFG.scale !== _flowCacheScale
      || S.CFG.waveFrequency !== _flowCacheFreq
      || S.CFG.waveAmplitude !== _flowCacheAmp
      || S.CFG.waveSpeed !== _flowCacheWaveSpeed
      || fx0 < _flowCacheFx0 || fx1 > _flowCacheFx1
      || fy0 < _flowCacheFy0 || fy1 > _flowCacheFy1;

    if (flowNeedRecompute) {
      const cfx0 = Math.max(0, fx0 - 1);
      const cfx1 = Math.min(fColMax, fx1 + 1);
      const cfy0 = Math.max(0, fy0 - 1);
      const cfy1 = Math.min(fRowMax, fy1 + 1);
      const invFColMax = 1 / fColMax;
      const invFRowMax = 1 / fRowMax;
      for (let fy = cfy0; fy <= cfy1; fy++) {
        const py = (fy * invFRowMax - 0.5) * invScale;
        const row = fy * FLOW_COLS;
        for (let fx = cfx0; fx <= cfx1; fx++) {
          const px = (fx * invFColMax - 0.5) * aspect * invScale;
          flowVal[row + fx] = S.patternCpu(px, py, tNow);
        }
      }
      const dpx = (aspect * invScale) * invFColMax;
      const dpy = invScale * invFRowMax;
      const invDpx = 1 / Math.max(1e-6, dpx);
      const invDpy = 1 / Math.max(1e-6, dpy);
      for (let fy = cfy0; fy <= cfy1; fy++) {
        const row = fy * FLOW_COLS;
        const ym = fy > cfy0 ? fy - 1 : fy;
        const yp = fy < cfy1 ? fy + 1 : fy;
        const invDySpan = invDpy / Math.max(1, yp - ym);
        const rowM = ym * FLOW_COLS;
        const rowP = yp * FLOW_COLS;
        for (let fx = cfx0; fx <= cfx1; fx++) {
          const xm = fx > cfx0 ? fx - 1 : fx;
          const xp = fx < cfx1 ? fx + 1 : fx;
          const invDxSpan = invDpx / Math.max(1, xp - xm);
          const idx = row + fx;
          flowGx[idx] = (flowVal[row + xp] - flowVal[row + xm]) * invDxSpan;
          flowGy[idx] = (flowVal[rowP + fx] - flowVal[rowM + fx]) * invDySpan;
        }
      }
      _flowCacheValid = true;
      _flowCacheTime = tNow;
      _flowCacheAspect = aspect;
      _flowCacheScale = S.CFG.scale;
      _flowCacheFreq = S.CFG.waveFrequency;
      _flowCacheAmp = S.CFG.waveAmplitude;
      _flowCacheWaveSpeed = S.CFG.waveSpeed;
      _flowCacheFx0 = cfx0;
      _flowCacheFx1 = cfx1;
      _flowCacheFy0 = cfy0;
      _flowCacheFy1 = cfy1;
    }

    // Only zero inkScratch inside the padded diffusion bbox (instead of all 82,944 cells)
    for (let gy = dy0; gy <= dy1; gy++) {
      const row = gy * INK_COLS;
      inkScratch.fill(0, row + dx0, row + dx1 + 1);
    }
    const kx = S.CFG.waveSpeed * S.CFG.sim.inkAdvection * dt * 0.35;
    const kxScale = -kx * invScale;
    // Bound per-frame displacement to <= 0.65 CSS px/frame (and <= 0.5/INK_COLS UV)
    // so gradient cusps never shear or stretch freshly painted puffs.
    const maxStep = Math.min(0.5 / INK_COLS, 0.65 / Math.max(1, 2 * S.CFG.scale * S.size.h));
    const maxStep2 = maxStep * maxStep;
    const invInkCols = 1 / INK_COLS;
    const invInkRows = 1 / INK_ROWS;
    let sumAfter = 0, sumW = 0;
    for (let gy = ay0; gy <= ay1; gy++) {
      const v0 = (gy + 0.5) * invInkRows;
      const y0n = gy > 0 ? gy - 1 : 0;
      const y1n = gy < INK_ROWS - 1 ? gy + 1 : INK_ROWS - 1;
      const rowBase = gy * INK_COLS;
      const fgy = v0 * fRowMax;
      const fyA = Math.min(fRowMax - 1, fgy | 0);
      const tyF = fgy - fyA;
      const fRow0 = fyA * FLOW_COLS;
      const fRow1 = fRow0 + FLOW_COLS;
      for (let gx = ax0; gx <= ax1; gx++) {
        const i = rowBase + gx;
        // Skip advecting into solid wall cells (preserve any ink painted directly on wall)
        if (anyWalls && wallInkMask[i]) {
          const val = S.inkGrid[i];
          inkScratch[i] = val;
          sumAfter += val;
          sumW += val * (1 - val);
          continue;
        }
        // Only skip cells whose reachable upstream neighborhood (<= 1.2 cols, <= 0.7 rows) is empty
        // Fast-path: interior ink cells (inkGrid[i] > 0) skip the 3x5 scan immediately.
        if (!(S.inkGrid[i] > 0)) {
          const x0n = gx > 1 ? gx - 2 : 0;
          const x1n = gx < INK_COLS - 2 ? gx + 2 : INK_COLS - 1;
          let near = false;
          for (let yy = y0n; yy <= y1n && !near; yy++) {
            const row = yy * INK_COLS;
            for (let xx = x0n; xx <= x1n; xx++) {
              if (S.inkGrid[row + xx] > 0) { near = true; break; }
            }
          }
          if (!near) { continue; }
        }
        const u0 = (gx + 0.5) * invInkCols;
        const fgx = u0 * fColMax;
        const fxA = Math.min(fColMax - 1, fgx | 0);
        const txF = fgx - fxA;
        const fi00 = fRow0 + fxA;
        const fi01 = fRow1 + fxA;
        const gxA = flowGx[fi00] + (flowGx[fi00 + 1] - flowGx[fi00]) * txF;
        const gxB = flowGx[fi01] + (flowGx[fi01 + 1] - flowGx[fi01]) * txF;
        const gyA = flowGy[fi00] + (flowGy[fi00 + 1] - flowGy[fi00]) * txF;
        const gyB = flowGy[fi01] + (flowGy[fi01 + 1] - flowGy[fi01]) * txF;
        let du = kxScale * (gxA + (gxB - gxA) * tyF);
        let dv = kxScale * (gyA + (gyB - gyA) * tyF);
        const mag2 = du * du + dv * dv;
        if (mag2 > maxStep2) {
          const sc = maxStep / Math.sqrt(mag2);
          du *= sc; dv *= sc;
        }
        let u = u0 - du;
        if (u < 0) u = 0; else if (u > 1) u = 1;
        let v = v0 - dv;
        if (v < 0) v = 0; else if (v > 1) v = 1;
        let val;
        if (anyWalls) {
          if (!segmentHitsWall(u0, v0, u, v)) {
            val = sampleInkUvWallSafe(u, v, S.inkGrid[i]);
          } else if (Math.abs(du) > 1e-7 && !segmentHitsWall(u0, v0, u, v0)) {
            // Tangential slide along horizontal wall
            val = sampleInkUvWallSafe(u, v0, S.inkGrid[i]);
          } else if (Math.abs(dv) > 1e-7 && !segmentHitsWall(u0, v0, u0, v)) {
            // Tangential slide along vertical wall
            val = sampleInkUvWallSafe(u0, v, S.inkGrid[i]);
          } else {
            val = S.inkGrid[i];
          }
        } else {
          val = sampleInkUv(u, v);
        }
        inkScratch[i] = val;
        sumAfter += val;
        sumW += val * (1 - val);
      }
    }
    // Conserve total ink mass against non-zero divergence of -grad(pattern)
    // and boundary clamping, while keeping all cells bounded in [0, 1].
    if (sumAfter > 0) {
      if (sumAfter > sumBefore) {
        const sc = sumBefore / sumAfter;
        for (let gy = ay0; gy <= ay1; gy++) {
          const row = gy * INK_COLS;
          for (let gx = ax0; gx <= ax1; gx++) inkScratch[row + gx] *= sc;
        }
      } else if (sumW > 1e-6) {
        const alpha = (sumBefore - sumAfter) / sumW;
        for (let gy = ay0; gy <= ay1; gy++) {
          const row = gy * INK_COLS;
          for (let gx = ax0; gx <= ax1; gx++) {
            const idx = row + gx;
            const v = inkScratch[idx];
            if (v > 0 && v < 1) inkScratch[idx] = Math.min(1, v + alpha * v * (1 - v));
          }
        }
      }
    }
    if (!S.painting) {
      // Mass-preserving 4-neighbor diffusion (Neumann boundary at edges AND walls)
      // so painted puffs gently bloom into soft clouds without ever leaking through walls.
      const diffMix = 0.035 * S.clampNum(dt * 60, 0.2, 2.0);
      const keep = 1 - diffMix;
      const nb = diffMix * 0.25;
      if (anyWalls) {
        for (let gy = dy0; gy <= dy1; gy++) {
          const row = gy * INK_COLS;
          const rowU = (gy > 0 ? gy - 1 : gy) * INK_COLS;
          const rowD = (gy < INK_ROWS - 1 ? gy + 1 : gy) * INK_COLS;
          for (let gx = dx0; gx <= dx1; gx++) {
            const i = row + gx;
            const c = inkScratch[i];
            if (wallInkMask[i]) { S.inkGrid[i] = c; continue; }
            const lIdx = gx > 0 ? i - 1 : i;
            const rIdx = gx < INK_COLS - 1 ? i + 1 : i;
            const uIdx = rowU + gx;
            const dIdx = rowD + gx;
            const vL = wallInkMask[lIdx] ? c : inkScratch[lIdx];
            const vR = wallInkMask[rIdx] ? c : inkScratch[rIdx];
            const vU = wallInkMask[uIdx] ? c : inkScratch[uIdx];
            const vD = wallInkMask[dIdx] ? c : inkScratch[dIdx];
            S.inkGrid[i] = keep * c + nb * (vL + vR + vU + vD);
          }
        }
      } else {
        for (let gy = dy0; gy <= dy1; gy++) {
          const row = gy * INK_COLS;
          const rowU = (gy > 0 ? gy - 1 : gy) * INK_COLS;
          const rowD = (gy < INK_ROWS - 1 ? gy + 1 : gy) * INK_COLS;
          for (let gx = dx0; gx <= dx1; gx++) {
            const i = row + gx;
            const l = gx > 0 ? i - 1 : i;
            const r = gx < INK_COLS - 1 ? i + 1 : i;
            S.inkGrid[i] = keep * inkScratch[i] + nb * (inkScratch[l] + inkScratch[r] + inkScratch[rowU + gx] + inkScratch[rowD + gx]);
          }
        }
      }
    } else {
      // Copy only active bbox back into inkGrid (since inkScratch was only cleared inside [dy0..dy1, dx0..dx1])
      for (let gy = dy0; gy <= dy1; gy++) {
        const row = gy * INK_COLS;
        for (let gx = dx0; gx <= dx1; gx++) S.inkGrid[row + gx] = inkScratch[row + gx];
      }
    }
    _inkMinGx = dx0; _inkMaxGx = dx1; _inkMinGy = dy0; _inkMaxGy = dy1;
    _inkBboxValid = true;
    updateInkUvBounds();
    S.advectCount++;
    uploadInkTex(dx0, dy0, dx1, dy1);
    return true;
  }
  S.advectInk = advectInk;
})();
