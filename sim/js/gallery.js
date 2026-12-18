/* ==========================================================================
   MawaeNet Sim — gallery.js
   Gallery card renderer, extracted from sim/gallery.html's inline IIFE.
   Loaded after config/art/shaders/helpers (uses S.CFG, S.VS, S.ANT_FS...,
   S.buildProgram, S.parseColor).
   ========================================================================== */
(function () {
  'use strict';
  const S = window.SIM;
  const root = document.getElementById('root');
  const CELL = S.CFG.pixelSize; // 6 CSS px dither cell
  const CELL_SIM = S.CFG.sim.cellSize; // 8 CSS px per sim grid cell

  // Shared offscreen GL canvas — every card/modal renders here, then blits to a 2d canvas.
  // Mirrors the sim: dithered passes render into a field-sized viewport, blit upscales.
  const glCanvas = document.createElement('canvas');
  glCanvas.width = 4; glCanvas.height = 4;
  const gl = glCanvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true });
  if (!gl) { root.innerHTML = '<p class="err">WebGL2 unavailable.</p>'; return; }
  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  // ---- shader plumbing (shared: helpers.js buildProgram handles compile/link,
  //      deleteShader/deleteProgram cleanup and __mawaeDiag error reporting) ----
  const progs = {
    ant: S.buildProgram(gl, S.ANT_FS, S.ANT_VS, [[0, 'aCorner'], [1, 'aAnt']], 'ant'),
    nest: S.buildProgram(gl, S.NEST_FS, S.VS, [[0, 'aPos']], 'nest'),
    overlay: S.buildProgram(gl, S.OVERLAY_FS, S.VS, [[0, 'aPos']], 'overlay'),
    vfx: S.buildProgram(gl, S.VFX_FS, S.VS, [[0, 'aPos']], 'vfx'),
    struct: S.buildProgram(gl, S.STRUCT_FS, S.VS, [[0, 'aPos']], 'struct'),
    wall: S.buildProgram(gl, S.WALL_FS, S.VS, [[0, 'aPos']], 'wall')
  };
  for (const k of Object.keys(progs)) {
    if (!progs[k]) { root.innerHTML = '<p class="err">Shader compile failed (' + k + '). Check console.</p>'; return; }
  }

  // ---- VAOs ----
  const quadVao = gl.createVertexArray();
  gl.bindVertexArray(quadVao);
  const quadVbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const antVao = gl.createVertexArray();
  gl.bindVertexArray(antVao);
  const antQuadVbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, antQuadVbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(0, 0);
  const antInstVbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, antInstVbo);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(1, 1);
  gl.bindVertexArray(null);

  // ---- textures ----
  function makeTex(fmt, w, h, data) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, fmt, w, h, 0, fmt === gl.RG8 ? gl.RG : gl.RGBA, gl.UNSIGNED_BYTE, data);
    return t;
  }
  const emptyBlockTex = makeTex(gl.RG8, 2, 2, new Uint8Array(8));
  const pherTex = makeTex(gl.RGBA8, 2, 2, new Uint8Array(16));

  // ---- colony colors ----
  // Canonical palette lives on S.COLONY_PALETTE (config.js, shared with world.js).
  // Convert hex -> linear RGB via S.parseColor (same conversion the sim render
  // path uses for uAntColors/uWallTints), so gallery cards match sim colony colors.
  const COLONY_PALETTE = S.COLONY_PALETTE;
  const colorData = new Float32Array(S.MAX_COLONIES * 3);
  for (let i = 0; i < S.MAX_COLONIES; i++) {
    const c = S.parseColor(COLONY_PALETTE[i % COLONY_PALETTE.length]);
    colorData[i * 3] = c[0]; colorData[i * 3 + 1] = c[1]; colorData[i * 3 + 2] = c[2];
  }

  const TIME = 1.2; // frozen anim time for deterministic stills
  const HOVER_CELLS = new Float32Array(256);
  const ZERO_HUBS = new Float32Array(S.MAX_HUBS_UNIFORM * 4);

  // ---- render target: mirrors sim field-pass geometry ----
  // The sim renders each field pass into a low-res FBO whose viewport equals the
  // dither-cell grid (cols x rows) with uCellDevice = 1, so gl_FragCoord is already
  // in cell units; uCellCss then maps cell -> CSS px. The gallery must do the same:
  // render the GL canvas at FULL css size (not the cell grid), with uCellDevice =
  // device px per dither cell, so the shaders' cell->screen math fills the card.
  function makeTarget(wCss, hCss) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cellDev = Math.max(1, Math.round(CELL * dpr)); // device px per dither cell
    const cellCss = cellDev / dpr;                        // css px per dither cell
    const cols = Math.max(4, Math.ceil(wCss / cellCss));
    const rows = Math.max(4, Math.ceil(hCss / cellCss));
    // Full-resolution backing store so the shader fills the whole card.
    glCanvas.width = Math.max(1, Math.round(wCss * dpr));
    glCanvas.height = Math.max(1, Math.round(hCss * dpr));
    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    gl.clearColor(0.039, 0.047, 0.059, 1); // #0a0c0f
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { wCss, hCss, cols, rows, cellDev, cellCss };
  }
  function blit(target, ctx2d) {
    // GL canvas is full-res; read it and flip vertically into the 2d canvas.
    const w = glCanvas.width, h = glCanvas.height;
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const img = ctx2d.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      const src = (h - 1 - y) * w * 4;
      img.data.set(px.subarray(src, src + w * 4), y * w * 4);
    }
    ctx2d.putImageData(img, 0, 0);
  }

  // ---- draw helpers (all take a target + per-kind camera) ----
  function baseUniforms(p, t) {
    gl.useProgram(p.program);
    const u = p.uniforms;
    gl.uniform2f(u.uResolution, t.wCss, t.hCss);
    gl.uniform1f(u.uCellDevice, t.cellDev);
    gl.uniform1f(u.uCellCss, t.cellCss);
    gl.uniform1f(u.uTime, TIME);
    gl.uniform3fv(u.uAntColors, colorData);
    return u;
  }
  function camFor(t, span) {
    const z = Math.min(t.wCss, t.hCss) / span;
    return { x: t.wCss / 2, y: t.hCss / 2, z };
  }

  // role bit constants mirroring units.js packAntW / ANT_VS decode
  const UF = { ARCHER: 64, RAIDER: 32, GUARD: 16, SOLDIER: 8, HEALER: 4, CARRY: 2 };
  const UF_TECH = 32768, UF_SCOUT = 512, UF_LEADER = 1024, UF_GUARDT = 2048, UF_BROOD = 4096, UF_HATCH = 8192, UF_SABO = 16384;
  const CARRY_NORM = 128;

  function drawAnt(p, t, wBits, colIdx) {
    const cam = camFor(t, 34);
    gl.useProgram(p.program);
    const u = p.uniforms;
    gl.uniform2f(u.uResolution, t.wCss, t.hCss);
    gl.uniform2i(u.uFieldSize, t.cols, t.rows);
    gl.uniform1f(u.uCellDevice, t.cellDev);
    gl.uniform1f(u.uCellCss, t.cellCss);
    gl.uniform3f(u.uCam, cam.x, cam.y, cam.z);
    gl.uniform1f(u.uTime, TIME);
    gl.uniform1f(u.uAntOpacity, 1.0); // gallery cards always render ants at full opacity
    gl.uniform3fv(u.uAntColors, colorData);
    const data = new Float32Array([t.wCss / 2, t.hCss / 2, colIdx, wBits]);
    gl.bindBuffer(gl.ARRAY_BUFFER, antInstVbo);
    gl.bufferData(gl.ARRAY_BUFFER, 4 * 4, gl.STREAM_DRAW);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    gl.bindVertexArray(antVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);
    gl.bindVertexArray(null);
  }

  function nestCommon(p, t, cam) {
    const u = baseUniforms(p, t);
    gl.uniform3f(u.uCam, cam.x, cam.y, cam.z);
    gl.uniform3f(u.uSelAnt, 0, 0, 0);
    gl.uniform1i(u.uNestCount, 0);
    gl.uniform4fv(u.uNests, new Float32Array(S.MAX_COLONIES * 4));
    gl.uniform3fv(u.uNestMeta, new Float32Array(S.MAX_COLONIES * 3));
    gl.uniform1i(u.uHoverColony, -1);
    gl.uniform1i(u.uHoverTechCount, 0);
    gl.uniform2fv(u.uHoverTechCells, HOVER_CELLS);
    gl.uniform1i(u.uHubCount, 0);
    gl.uniform4fv(u.uHubs, ZERO_HUBS);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, emptyBlockTex);
    gl.uniform1i(u.uBlockTex, 5);
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, pherTex);
    gl.uniform1i(u.uPherVis, 6);
    return u;
  }

  function drawBlockCells(p, t, cells, bw, bh, cellPx) {
    const data = new Uint8Array(bw * bh * 2);
    for (const c of cells) {
      if (c.x < 0 || c.y < 0 || c.x >= bw || c.y >= bh) continue;
      const o = (c.y * bw + c.x) * 2;
      // blockGrid stores owner+1 (0=empty); shader decodes colIdx = owner-1
      data[o] = c.owner + 1; data[o + 1] = c.kind;
    }
    const bt = makeTex(gl.RG8, bw, bh, data);
    // NEST_FS maps screen-center -> simPos = (cam.x, res.y - cam.y) / cellPx, i.e. cam is the
    // world point (y-down) shown at screen center. Center the camera on the cells' bbox center
    // (converted to world y-down), not on the card center.
    let minx = bw, maxx = -1, miny = bh, maxy = -1;
    for (const c of cells) {
      if (c.x < minx) minx = c.x; if (c.x > maxx) maxx = c.x;
      if (c.y < miny) miny = c.y; if (c.y > maxy) maxy = c.y;
    }
    if (maxx < 0) { maxx = 0; minx = 0; maxy = 0; miny = 0; }
    const cam = camFor(t, Math.max((maxx - minx + 1) * cellPx, (maxy - miny + 1) * cellPx, 30));
    cam.x = ((minx + maxx + 1) / 2) * cellPx;
    cam.y = t.hCss - ((miny + maxy + 1) / 2) * cellPx;
    const u = nestCommon(p, t, cam);
    gl.uniform2f(u.uWorldSpan, bw * cellPx, bh * cellPx);
    gl.uniform2i(u.uWorldGrid, bw, bh);
    gl.uniform1f(u.uSimCellSize, cellPx);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, bt);
    gl.uniform1i(u.uBlockTex, 5);
    gl.bindVertexArray(quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.deleteTexture(bt);
  }

  function drawNest(p, t, colIdx, popFrac, aggro) {
    const cam = camFor(t, 64);
    const u = nestCommon(p, t, cam);
    gl.uniform1i(u.uNestCount, 1);
    gl.uniform4fv(u.uNests, new Float32Array([t.wCss / 2, t.hCss / 2, colIdx, popFrac]));
    gl.uniform3fv(u.uNestMeta, new Float32Array([aggro, 0, -1]));
    gl.uniform2f(u.uWorldSpan, 200, 200);
    gl.uniform2i(u.uWorldGrid, 2, 2);
    gl.uniform1f(u.uSimCellSize, CELL_SIM);
    gl.bindVertexArray(quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  function drawHub(p, t, colIdx) {
    const cam = camFor(t, 46);
    const u = nestCommon(p, t, cam);
    gl.uniform1i(u.uHubCount, 1);
    gl.uniform4fv(u.uHubs, new Float32Array([t.wCss / 2, t.hCss / 2, colIdx, 1.0]));
    gl.uniform2f(u.uWorldSpan, 200, 200);
    gl.uniform2i(u.uWorldGrid, 2, 2);
    gl.uniform1f(u.uSimCellSize, CELL_SIM);
    gl.bindVertexArray(quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  function drawOverlay(p, t, setup) {
    const cam = camFor(t, setup.span);
    const u = baseUniforms(p, t);
    gl.uniform3f(u.uCam, cam.x, cam.y, cam.z);
    const food = new Float32Array(S.MAX_FOODS * 4);
    const spawners = new Float32Array(S.MAX_SPAWNERS * 4);
    const farms = new Float32Array(S.MAX_FARMS * 4);
    const farmMeta = new Float32Array(S.MAX_FARMS * 4);
    const farmLinks = new Float32Array((S.MAX_FARM_LINKS || 96) * 4);
    let foodCount = 0, spawnerCount = 0, farmCount = 0;
    const linkOut = { count: 0 };
    setup.fill({ food, spawners, farms, farmMeta, farmLinks, setCounts: (f, s, fa) => { foodCount = f; spawnerCount = s; farmCount = fa; }, setLinkCount: (n) => { linkOut.count = n; } });
    gl.uniform4fv(u.uFoods, food);
    gl.uniform1i(u.uFoodCount, foodCount);
    gl.uniform3fv(u.uFoodColor, S.parseColor(S.CFG.sim.foodColor));
    gl.uniform4fv(u.uSpawners, spawners);
    gl.uniform1i(u.uSpawnerCount, spawnerCount);
    gl.uniform4fv(u.uFarms, farms);
    gl.uniform4fv(u.uFarmMeta, farmMeta);
    gl.uniform1i(u.uFarmCount, farmCount);
    if (u.uFarmLinks !== undefined && u.uFarmLinkCount !== undefined) {
      gl.uniform4fv(u.uFarmLinks, farmLinks);
      gl.uniform1i(u.uFarmLinkCount, linkOut.count);
    }
    gl.bindVertexArray(quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  function drawVfx(p, t, isBlack) {
    const cam = camFor(t, 34);
    const u = baseUniforms(p, t);
    gl.uniform3f(u.uCam, cam.x, cam.y, cam.z);
    const seeds = new Float32Array(S.MAX_SEEDS * 4);
    seeds[0] = t.wCss / 2; seeds[1] = t.hCss / 2; seeds[2] = isBlack ? 1 : 0; seeds[3] = 0.7;
    gl.uniform4fv(u.uSeeds, seeds);
    gl.uniform1i(u.uSeedCount, 1);
    gl.uniform4fv(u.uHealBeams, new Float32Array(S.MAX_HEAL_BEAMS * 4));
    gl.uniform1i(u.uHealBeamCount, 0);
    gl.uniform4fv(u.uAcidProjs, new Float32Array(S.MAX_ACID_PROJS * 4));
    gl.uniform1i(u.uAcidProjCount, 0);
    gl.bindVertexArray(quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  function drawStruct(p, t, kind, colIdx) {
    const cam = camFor(t, 46);
    const u = baseUniforms(p, t);
    gl.uniform3f(u.uCam, cam.x, cam.y, cam.z);
    // STRUCT_FS decodes colSlot = zInt - angleBin*64 where angleBin = floor(zInt/64).
    // Pack as: z = colSlot + aimBin*64 + hpFrac (aimBin=0 -> angleBin=0 -> colSlot=z)
    const z = colIdx + 0.5; // aimBin 0, hpFrac 0.5
    const cx = t.wCss / 2, cy = t.hCss / 2;
    if (kind === 'turret') {
      gl.uniform4f(u.uTurrets, cx, cy, z, 0.5);
      gl.uniform1i(u.uTurretCount, 1);
      gl.uniform1i(u.uWatchtowerCount, 0); gl.uniform1i(u.uDecoyCount, 0);
      gl.uniform1i(u.uLabCount, 0); gl.uniform1i(u.uMortarCount, 0);
      gl.uniform1i(u.uSporeEmitterCount, 0); gl.uniform1i(u.uSporeCloudCount, 0);
    } else if (kind === 'watchtower') {
      gl.uniform4f(u.uWatchtowers, cx, cy, z, 0.3);
      gl.uniform1i(u.uWatchtowerCount, 1);
      gl.uniform1i(u.uTurretCount, 0); gl.uniform1i(u.uDecoyCount, 0);
      gl.uniform1i(u.uLabCount, 0); gl.uniform1i(u.uMortarCount, 0);
      gl.uniform1i(u.uSporeEmitterCount, 0); gl.uniform1i(u.uSporeCloudCount, 0);
    } else if (kind === 'decoy') {
      gl.uniform4f(u.uDecoys, cx, cy, z, 0.4);
      gl.uniform1i(u.uDecoyCount, 1);
      gl.uniform1i(u.uTurretCount, 0); gl.uniform1i(u.uWatchtowerCount, 0);
      gl.uniform1i(u.uLabCount, 0); gl.uniform1i(u.uMortarCount, 0);
      gl.uniform1i(u.uSporeEmitterCount, 0); gl.uniform1i(u.uSporeCloudCount, 0);
    } else if (kind === 'lab') {
      gl.uniform4f(u.uLabs, cx, cy, z, 0.2);
      gl.uniform1i(u.uLabCount, 1);
      gl.uniform1i(u.uTurretCount, 0); gl.uniform1i(u.uWatchtowerCount, 0);
      gl.uniform1i(u.uDecoyCount, 0); gl.uniform1i(u.uMortarCount, 0);
      gl.uniform1i(u.uSporeEmitterCount, 0); gl.uniform1i(u.uSporeCloudCount, 0);
    } else if (kind === 'mortar') {
      gl.uniform4f(u.uMortars, cx, cy, z, 0.6);
      gl.uniform1i(u.uMortarCount, 1);
      gl.uniform1i(u.uTurretCount, 0); gl.uniform1i(u.uWatchtowerCount, 0);
      gl.uniform1i(u.uDecoyCount, 0); gl.uniform1i(u.uLabCount, 0);
      gl.uniform1i(u.uSporeEmitterCount, 0); gl.uniform1i(u.uSporeCloudCount, 0);
    } else if (kind === 'sporeEmitter') {
      gl.uniform4f(u.uSporeEmitters, cx, cy, z, 0.5);
      gl.uniform1i(u.uSporeEmitterCount, 1);
      gl.uniform1i(u.uSporeCloudCount, 0);
      gl.uniform1i(u.uTurretCount, 0); gl.uniform1i(u.uWatchtowerCount, 0);
      gl.uniform1i(u.uDecoyCount, 0); gl.uniform1i(u.uLabCount, 0);
      gl.uniform1i(u.uMortarCount, 0);
    } else if (kind === 'sporeCloud') {
      // z = radiusCSS (packed with lifeFrac remainder); use ~40 CSS px radius, half life.
      gl.uniform4f(u.uSporeClouds, cx, cy, 40 + 0.5, 0.3);
      gl.uniform1i(u.uSporeCloudCount, 1);
      gl.uniform1i(u.uSporeEmitterCount, 0);
      gl.uniform1i(u.uTurretCount, 0); gl.uniform1i(u.uWatchtowerCount, 0);
      gl.uniform1i(u.uDecoyCount, 0); gl.uniform1i(u.uLabCount, 0);
      gl.uniform1i(u.uMortarCount, 0);
    }
    gl.bindVertexArray(quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  function drawWalls(p, t, cells) {
    const bw = 32, bh = 32;
    const data = new Uint8Array(bw * bh * 4);
    let minx = bw, maxx = -1, miny = bh, maxy = -1;
    for (const c of cells) {
      if (c.x < 0 || c.y < 0 || c.x >= bw || c.y >= bh) continue;
      if (c.x < minx) minx = c.x; if (c.x > maxx) maxx = c.x;
      if (c.y < miny) miny = c.y; if (c.y > maxy) maxy = c.y;
      // wallGrid row 0 = bottom (sim y-up); flip so gallery cells (y-down) land correctly
      const fy = bh - 1 - c.y;
      const o = (fy * bw + c.x) * 4;
      // occupancy is a normalized float in the shader (wv.r): must be 255, not 1, or every
      // fragment fails the w < 0.25 discard. Same for bedrock/damaged flags (step(0.5, x)).
      data[o] = 255; data[o + 1] = c.bedrock ? 255 : 0;
      // wallOwner stores owner+1 (0=neutral); shader decodes owner = floor(wv.b*255+0.5) - 1
      data[o + 2] = c.owner + 1; data[o + 3] = c.damaged ? 255 : 0;
    }
    if (maxx < 0) { maxx = 0; minx = 0; maxy = 0; miny = 0; }
    const wt = makeTex(gl.RGBA8, bw, bh, data);
    // WALL_FS: worldPosUp = (screenPosUp - res/2)/z + (cam.x, res.y - cam.y); cellUv = worldPosUp/res.
    // cam.x = world-x (y-up) at screen center; cam.y maps to world-y via res.y - cam.y.
    // Gallery cells are y-down (row 0 = top); texture row = bh-1-y (row 0 = bottom). Texel (col,row)
    // sits at worldPosUp = ((col+.5)*cellW, (row+.5)*cellH). Center camera on the bbox center.
    const cellW = t.wCss / bw, cellH = t.hCss / bh;
    const rowTop = bh - 1 - maxy, rowBot = bh - 1 - miny; // flipped rows: top row has smaller index
    const worldCx = ((minx + maxx + 1) / 2) * cellW;
    const worldCyUp = ((rowTop + rowBot + 1) / 2) * cellH;
    const spanPx = Math.max((maxx - minx + 1) * cellW, (maxy - miny + 1) * cellH, 30);
    const cam = camFor(t, spanPx);
    cam.x = worldCx;
    cam.y = t.hCss - worldCyUp;
    const u = baseUniforms(p, t);
    gl.uniform3f(u.uCam, cam.x, cam.y, cam.z);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, wt);
    gl.uniform1i(u.uWall, 3);
    gl.uniform3fv(u.uWallTints, colorData);
    gl.bindVertexArray(quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.deleteTexture(wt);
  }

  // ================= scene definitions =================
  function ring(cells, cx, cy, r, kind, owner) {
    for (let a = 0; a < 24; a++) {
      const ang = a / 24 * Math.PI * 2;
      const x = Math.round(cx + Math.cos(ang) * r), y = Math.round(cy + Math.sin(ang) * r);
      cells.push({ x, y, kind, owner });
    }
  }

  const progFor = (tag) => tag === 'ANT_FS' ? 'ant' : tag === 'NEST_FS' ? 'nest' : tag === 'OVERLAY_FS' ? 'overlay' : tag === 'VFX_FS' ? 'vfx' : tag === 'STRUCT_FS' ? 'struct' : 'wall';

  const SCENES = {
    units: [
      { name: 'worker', desc: 'Forages, builds, tends farms. 3-part body + V-antennae.', tag: 'ANT_FS',
        draw: (tag, t) => drawAnt(progs[progFor(tag)], t, 0, 0) },
      { name: 'worker (carrying)', desc: 'Same body, wider stance + seed pip.', tag: 'ANT_FS',
        draw: (tag, t) => drawAnt(progs[progFor(tag)], t, CARRY_NORM + UF.CARRY, 0) },
      { name: 'soldier', desc: 'Melee combat. Armored carapace + forked pincers.', tag: 'ANT_FS',
        draw: (tag, t) => drawAnt(progs[progFor(tag)], t, UF.SOLDIER, 1) },
      { name: 'soldier (raider)', desc: 'Raider variant.', tag: 'ANT_FS',
        draw: (tag, t) => drawAnt(progs[progFor(tag)], t, UF.SOLDIER + UF.RAIDER, 1) },
      { name: 'archer', desc: 'Ranged acid. Glowing rear sac + bow arc.', tag: 'ANT_FS',
        draw: (tag, t) => drawAnt(progs[progFor(tag)], t, UF.ARCHER, 2) },
      { name: 'healer', desc: 'Heals allies. Mint body + white cross + halo.', tag: 'ANT_FS',
        draw: (tag, t) => drawAnt(progs[progFor(tag)], t, UF.HEALER, 3) },
      { name: 'scout', desc: 'Fast recon. Slim dart + swept cyan wings.', tag: 'ANT_FS',
        draw: (tag, t) => drawAnt(progs[progFor(tag)], t, UF_TECH + UF_SCOUT, 4) },
      { name: 'leader', desc: 'Aura buffer + aggro magnet. Gold crown + ring.', tag: 'ANT_FS',
        draw: (tag, t) => drawAnt(progs[progFor(tag)], t, UF_TECH + UF_LEADER, 5) },
      { name: 'shieldguard', desc: 'Bodyguard tank. Tower-shield.', tag: 'ANT_FS',
        draw: (tag, t) => drawAnt(progs[progFor(tag)], t, UF_TECH + UF_GUARDT, 0) },
      { name: 'broodmother', desc: 'Mobile spawn point. Egg-sac abdomen.', tag: 'ANT_FS',
        draw: (tag, t) => drawAnt(progs[progFor(tag)], t, UF_TECH + UF_BROOD, 1) },
      { name: 'hatchery', desc: 'Rooted field bio-pod. Ribbed sac + eggs.', tag: 'ANT_FS',
        draw: (tag, t) => drawAnt(progs[progFor(tag)], t, UF_TECH + UF_HATCH, 2) },
      { name: 'saboteur', desc: 'Siege specialist. Hazard stripes + drill.', tag: 'ANT_FS',
        draw: (tag, t) => drawAnt(progs[progFor(tag)], t, UF_TECH + UF_SABO + UF.SOLDIER, 3) }
    ],
    blocks: (() => {
      const defs = [
        ['Tendril', 'Organic mycelium-vein corridor.', 0],
        ['Wall', 'Mortared stone/chitin brick courses.', 1],
        ['Reinforced wall', 'Iron-slate bastion, X-brace + rivets.', 4],
        ['Gate', 'Twin arch pillars + energy threshold.', 2],
        ['One-way gate', 'Armored valve + directional chevron.', 8],
        ['Hub pad', 'Colony hub anchor pad.', 3],
        ['Trap', 'Acid-spike hazard pit + caltrop barbs.', 5],
        ['Field hatchery', 'Chitin brood chamber: pulsing egg-sac core + brood-glow ribs.', 12]
      ];
      return defs.map((d) => ({
        name: d[0], desc: d[1], tag: 'NEST_FS',
        draw: (tag, t) => {
          const cells = [];
          ring(cells, 8, 8, 5, d[2], 1);
          drawBlockCells(progs[progFor(tag)], t, cells, 16, 16, CELL_SIM);
        }
      }));
    })(),
    nestHub: [
      { name: 'Nest mound', desc: 'Tiered organic ant-hill citadel + entrance crater.', tag: 'NEST_FS',
        draw: (tag, t) => drawNest(progs[progFor(tag)], t, 0, 0.8, 0.3) },
      { name: 'Hub relay', desc: 'Octagonal relay junction + 4 conduit spokes.', tag: 'NEST_FS',
        draw: (tag, t) => drawHub(progs[progFor(tag)], t, 1) }
    ],
    structs: [
      { name: 'turret', desc: 'Rotating twin-rail acid cannon bunker.', tag: 'STRUCT_FS',
        draw: (tag, t) => drawStruct(progs[progFor(tag)], t, 'turret', 0) },
      { name: 'watchtower', desc: 'Lookout spire + radar sweep.', tag: 'STRUCT_FS',
        draw: (tag, t) => drawStruct(progs[progFor(tag)], t, 'watchtower', 1) },
      { name: 'decoy', desc: 'Magenta lure crystal + wave rings.', tag: 'STRUCT_FS',
        draw: (tag, t) => drawStruct(progs[progFor(tag)], t, 'decoy', 2) },
      { name: 'lab', desc: 'Hex lab housing + mycelium vat.', tag: 'STRUCT_FS',
        draw: (tag, t) => drawStruct(progs[progFor(tag)], t, 'lab', 3) },
      { name: 'mortar', desc: 'Tripod acid siege mortar.', tag: 'STRUCT_FS',
        draw: (tag, t) => drawStruct(progs[progFor(tag)], t, 'mortar', 4) },
      { name: 'spore emitter', desc: 'Spore-pod bunker: puffs a local LOS-breaking cloud when enemies are near.', tag: 'STRUCT_FS',
        draw: (tag, t) => drawStruct(progs[progFor(tag)], t, 'sporeEmitter', 0) },
      { name: 'spore cloud', desc: 'Soft spore puff breaking turret line-of-sight locally.', tag: 'STRUCT_FS',
        draw: (tag, t) => drawStruct(progs[progFor(tag)], t, 'sporeCloud', 0) }
    ],
    farms: [
      { name: 'Spawner', desc: 'Root-ringed caldera + pulsing amber seed bud.', tag: 'OVERLAY_FS',
        draw: (tag, t) => drawOverlay(progs[progFor(tag)], t, { span: 36, fill: (o) => {
          o.spawners[0] = t.wCss / 2; o.spawners[1] = t.hCss / 2; o.spawners[2] = 1.0; o.spawners[3] = 0.5;
          o.setCounts(0, 1, 0);
        } }) },
      { name: 'Farm', desc: 'Terraced crop plot with furrows + sprouts.', tag: 'OVERLAY_FS',
        draw: (tag, t) => drawOverlay(progs[progFor(tag)], t, { span: 56, fill: (o) => {
          o.farms[0] = t.wCss / 2; o.farms[1] = t.hCss / 2; o.farms[2] = 40; o.farms[3] = 30;
          o.farmMeta[0] = 1 + 0.5; o.farmMeta[1] = 1.0; o.farmMeta[2] = 0.8; o.farmMeta[3] = 0.3;
          o.setCounts(0, 0, 1);
        } }) },
      { name: 'Black farm', desc: 'Obsidian frame + violet mushroom rows.', tag: 'OVERLAY_FS',
        draw: (tag, t) => drawOverlay(progs[progFor(tag)], t, { span: 56, fill: (o) => {
          o.farms[0] = t.wCss / 2; o.farms[1] = t.hCss / 2; o.farms[2] = 40; o.farms[3] = 30;
          o.farmMeta[0] = 64 + 1 + 0.5; o.farmMeta[1] = 1.0; o.farmMeta[2] = 0.9; o.farmMeta[3] = 0.6;
          o.setCounts(0, 0, 1);
        } }) },
      { name: 'Vat farm', desc: 'Glass-teal bio-vat plot with nutrient columns + bubbles (myco_overclock farm type).', tag: 'OVERLAY_FS',
        draw: (tag, t) => drawOverlay(progs[progFor(tag)], t, { span: 56, fill: (o) => {
          o.farms[0] = t.wCss / 2; o.farms[1] = t.hCss / 2; o.farms[2] = 40; o.farms[3] = 30;
          o.farmMeta[0] = 32 + 1 + 0.5; o.farmMeta[1] = 1.0; o.farmMeta[2] = 0.85; o.farmMeta[3] = 0.4;
          o.setCounts(0, 0, 1);
        } }) },
      { name: 'Farm-network vein', desc: 'Dull green link vein between a colony\'s networked farms (myco_farmnet).', tag: 'OVERLAY_FS',
        draw: (tag, t) => drawOverlay(progs[progFor(tag)], t, { span: 56, fill: (o) => {
          o.farmLinks[0] = t.wCss / 2 - 18; o.farmLinks[1] = t.hCss / 2;
          o.farmLinks[2] = t.wCss / 2 + 18; o.farmLinks[3] = t.hCss / 2;
          o.setLinkCount(1);
        } }) },
      { name: 'Food blob', desc: 'Lumpy dull-green blob, shrinks with amount.', tag: 'OVERLAY_FS',
        draw: (tag, t) => drawOverlay(progs[progFor(tag)], t, { span: 28, fill: (o) => {
          o.food[0] = t.wCss / 2; o.food[1] = t.hCss / 2;
          o.food[2] = Math.round(10 * 64) + 0.9; o.food[3] = 0.4;
          o.setCounts(1, 0, 0);
        } }) },
      { name: 'Seed', desc: 'Pointed acorn-gold pip + sprout glint.', tag: 'VFX_FS',
        draw: (tag, t) => drawVfx(progs[progFor(tag)], t, false) },
      { name: 'Black seed', desc: '4-point obsidian-violet star crystal.', tag: 'VFX_FS',
        draw: (tag, t) => drawVfx(progs[progFor(tag)], t, true) }
    ],
    walls: (() => {
      const defs = [
        ['Wall', 'Neutral gray ridge block.', { bedrock: false, owner: 0 }],
        ['Bedrock', 'Dark obsidian basalt, indestructible.', { bedrock: true, owner: 0 }],
        ['Claimed wall', 'Colony-tinted claimed wall.', { bedrock: false, owner: 2 }]
      ];
      return defs.map((d) => ({
        name: d[0], desc: d[1], tag: 'WALL_FS',
        draw: (tag, t) => {
          const cells = [];
          for (let x = 8; x <= 24; x++) for (let y = 12; y <= 20; y++) cells.push({ x, y, bedrock: d[2].bedrock, owner: d[2].owner });
          drawWalls(progs[progFor(tag)], t, cells);
        }
      }));
    })()
  };

  // ================= build cards =================
  root.innerHTML = '';
  const CARD_W = 250, CARD_H = 190;
  const SECTIONS = [
    ['Unit Roles', SCENES.units],
    ['Colony Blocks (block-grid cells)', SCENES.blocks],
    ['Nest and Hub', SCENES.nestHub],
    ['Entity Structures', SCENES.structs],
    ['Farms, Spawners, Food and Seeds', SCENES.farms],
    ['User Walls', SCENES.walls]
  ];
  for (const [title, scenes] of SECTIONS) {
    const h = document.createElement('h2'); h.textContent = title; root.appendChild(h);
    const g = document.createElement('div'); g.className = 'grid'; root.appendChild(g);
    for (const sc of scenes) {
      const card = document.createElement('div');
      card.className = 'card';
      const cv = document.createElement('canvas');
      cv.width = CARD_W; cv.height = CARD_H;
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.innerHTML = '<div class="name">' + sc.name + '</div>' +
        '<div class="desc">' + sc.desc + '</div>' +
        '<span class="tag">' + sc.tag + '</span>';
      card.appendChild(cv); card.appendChild(meta);
      g.appendChild(card);
      // render the card
      const t = makeTarget(CARD_W, CARD_H);
      sc.draw(sc.tag, t);
      blit(t, cv.getContext('2d'));
      // click -> fullscreen viewer
      card.addEventListener('click', () => openViewer(sc));
    }
  }

  // ================= fullscreen viewer =================
  const viewer = document.getElementById('viewer');
  const vcanvas = document.getElementById('vcanvas');
  const vtitle = document.getElementById('vtitle');
  function openViewer(sc) {
    // Size the modal canvas from the viewport, keeping a sane aspect.
    const mw = Math.min(900, Math.round(window.innerWidth * 0.85));
    const mh = Math.min(650, Math.round(window.innerHeight * 0.75));
    vcanvas.width = mw; vcanvas.height = mh;
    vcanvas.style.width = mw + 'px'; vcanvas.style.height = mh + 'px';
    const t = makeTarget(mw, mh);
    sc.draw(sc.tag, t);
    blit(t, vcanvas.getContext('2d'));
    vtitle.textContent = sc.name + ' — ' + sc.desc;
    viewer.classList.add('open');
  }
  function closeViewer() { viewer.classList.remove('open'); }
  document.getElementById('vclose').addEventListener('click', closeViewer);
  viewer.addEventListener('click', (e) => { if (e.target === viewer) closeViewer(); });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeViewer(); });

  console.log('gallery ready');
})();
