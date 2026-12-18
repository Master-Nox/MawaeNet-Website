/* ==========================================================================
   MawaeNet Sim — world.js
   Core world & colony state, smoke cache/queries, colony lifecycle/respawns, food, resizeWorld, and pheromones.
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;
  if (!S || !S.glOk) return;

  // ---------------------------------------------------------------- state
  const size = { w: 1, h: 1, ratio: 1, cell: 1, cellCss: 1, cols: 1, rows: 1 };
  S.size = size;
  const pointer = { x: -1, y: -1, inside: false, seen: false };
  S.pointer = pointer;
  S.ripples = [];
  const trailData = new Float32Array(S.MAX_TRAILS * 3);
  S.trailData = trailData;
  const rippleData = new Float32Array(S.MAX_RIPPLES * 4);
  S.rippleData = rippleData;
  const raidRingData = new Float32Array(S.MAX_COLONIES * 4);
  S.raidRingData = raidRingData;
  const paletteData = new Float32Array(8 * 3);
  S.paletteData = paletteData;
  S.antDataCap = 1024;
  const _lastRenderSync = { simTotal: 0, renderedTotal: 0, perColony: [] };
  S._lastRenderSync = _lastRenderSync;
  const antColorData = new Float32Array(S.MAX_COLONIES * 3);
  S.antColorData = antColorData;
  const foodData = new Float32Array(S.MAX_FOODS * 4);
  S.foodData = foodData;
  const spawnerData = new Float32Array(S.MAX_SPAWNERS * 4);
  S.spawnerData = spawnerData;
  const farmData = new Float32Array(S.MAX_FARMS * 4);
  S.farmData = farmData;
  const farmMetaData = new Float32Array(S.MAX_FARMS * 4);
  S.farmMetaData = farmMetaData;
  const seedData = new Float32Array(S.MAX_SEEDS * 4);
  S.seedData = seedData;
  const nestData = new Float32Array(S.MAX_COLONIES * 4);
  S.nestData = nestData;
  // Tech-hover highlight buffer: up to 128 cells as (x,y) sim coords.
  const hoverTechData = new Float32Array(256);
  S._hoverTechData = hoverTechData;
  const nestMetaData = new Float32Array(S.MAX_COLONIES * 3);
  S.nestMetaData = nestMetaData;
  S.hoveredColonyId = null;
  function getHoveredColonyIndex() {
    if (S.hoveredColonyId === null) return -1;
    for (let i = 0; i < colonies.length; i++) {
      if (colonies[i].id === S.hoveredColonyId) return i;
    }
    return -1;
  }
  S.getHoveredColonyIndex = getHoveredColonyIndex;
  // Tech-hover highlight: when the user hovers a tech node in the inspector,
  // the map highlights every live structure governed by that tech.
  S._hoverTechId = null;
  S._hoverTechCells = [];
  const TECH_KIND_BY_ID = {
    fort_reinforced: 4, fort_traps: 5, fort_turret: 6, fort_watchtower: 7,
    fort_oneway: 8, fort_decoy: 9, brood_nursery: 12
  };
  function setHoverTech(techId) {
    S._hoverTechId = techId || null;
    S._hoverTechCells.length = 0;
    if (!techId) return;
    const kind = TECH_KIND_BY_ID[techId];
    if (kind === undefined) return; // unit/economy techs: nothing structural to highlight
    const bk = S.world.blockKind;
    const bg = S.world.blockGrid;
    if (!bk || !bg) return;
    for (let ci = 0; ci < colonies.length; ci++) {
      const col = colonies[ci];
      const ownerVal = ci + 1;
      for (const idx of col.blockCells) {
        if (bg[idx] === ownerVal && bk[idx] === kind) S._hoverTechCells.push(idx);
      }
    }
    // Lab techs (myco_vault/overclock/traplab): highlight the colony's lab cells.
    if (techId === 'myco_vault' || techId === 'myco_overclock' || techId === 'myco_traplab') {
      for (let ci = 0; ci < colonies.length; ci++) {
        const ts = colonies[ci]._tech;
        if (ts && ts.labCells) for (const idx of ts.labCells) S._hoverTechCells.push(idx);
      }
    }
  }
  S.setHoverTech = setHoverTech;
  const hubData = new Float32Array(S.MAX_HUBS_UNIFORM * 4);
  S.hubData = hubData;
  const healBeamData = new Float32Array(S.MAX_HEAL_BEAMS * 4);
  S.healBeamData = healBeamData;
  const acidProjData = new Float32Array(S.MAX_ACID_PROJS * 4);
  S.acidProjData = acidProjData;
  const miniBossData = new Float32Array(S.MAX_MINI_BOSSES * 4);
  S.miniBossData = miniBossData;
  const acidProjectiles = [];
  S.acidProjectiles = acidProjectiles;
  const acidSplats = [];
  S.acidSplats = acidSplats;
  const _archerStats = { fired: 0, hits: 0, structHits: 0, antHits: 0, bossHits: 0, structDamageTotal: 0 };
  S._archerStats = _archerStats;
  const MAX_ACTIVE_COLONIES = 15;
  S.MAX_ACTIVE_COLONIES = MAX_ACTIVE_COLONIES;
  const anim = { time: 0, hx: 0, hy: 0, presence: 0, reveal: S.CFG.intro ? 0 : 1 };
  S.anim = anim;
  S.raf = 0;
  S.lastMs = 0;
  S.visible = true;
  S.frameCount = 0;
  S.inFrame = false;

  // ================================================================ WORLD ==
  const world = {
    cols: 0,
    rows: 0,
    cellSize: S.CFG.sim.cellSize,
    foods: [],
    spawners: [],
    seeds: [],
    farms: [],
    // coarse smoke density cache for fast ant obstacle sensing
    smokeGrid: null,
    smokeCols: 0,
    smokeRows: 0,
    smokeStride: S.CFG.sim.smokeCacheStride,
    // colony blocks (sim-grid resolution): Uint8 owner+1 (0=empty), Uint8 kind (0=tendril/block,1=wall,2=gate,3=hub), Float32 HP, Float32 continuous smoke exposure
    blockGrid: null,
    blockKind: null,
    blockHp: null,
    blockSmokeTime: null,
    neutralCells: new Set()
  };
  S.world = world;

  const colonies = [];
  S.colonies = colonies;
  function uniqueColonyName(hex, excludeColId = -1) {
    const base = S.colorName(hex);
    const used = new Set();
    for (let i = 0; i < colonies.length; i++) {
      const c = colonies[i];
      if (c && c.id !== excludeColId && c.name) used.add(c.name);
    }
    if (!used.has(base)) return base;
    for (let n = 2; n < 100; n++) {
      const candidate = base + ' ' + S.toRomanNumeral(n);
      if (!used.has(candidate)) return candidate;
    }
    return base + ' ' + (used.size + 1);
  }
  S.uniqueColonyName = uniqueColonyName;
  const blockPlacementLog = [];
  S.blockPlacementLog = blockPlacementLog;
  const colonySplitLog = [];
  S.colonySplitLog = colonySplitLog;
  let worldInitialized = false;
  S.simPaused = false;
  // Canonical colony palette — shared with gallery.js via config.js (S.COLONY_PALETTE).
  const COLONY_PALETTE = S.COLONY_PALETTE;
  let paletteCursor = 1;
  let nextRespawnId = 1;
  const pendingRespawns = [];
  S.pendingRespawns = pendingRespawns;
  const _respawnStats = { skippedScheduleAboveCap: 0, skippedFireAboveCap: 0, scheduled: 0, spawned: 0 };
  S._respawnStats = _respawnStats;
  const pendingFoodRespawns = [];
  S.pendingFoodRespawns = pendingFoodRespawns;

  // --- War / combat state (defensive aggro, role quotas & reusable spatial hash) -----
  S.worldSimTime = 0;
  let nextColonyId = 1;

  function allocSmokeCache(cols, rows) {
    const stride = Math.max(1, S.CFG.sim.smokeCacheStride | 0);
    world.smokeStride = stride;
    world.invSmokeStride = 1 / stride;
    world.smokeCols = Math.ceil(cols / stride) + 1;
    world.smokeRows = Math.ceil(rows / stride) + 1;
    world.smokeColsM1 = world.smokeCols - 1.0001;
    world.smokeRowsM1 = world.smokeRows - 1.0001;
    world.smokeGrid = new Float32Array(world.smokeCols * world.smokeRows);
  }

  let _smokeCacheValid = false, _smokeCacheTime = -1e9, _smokeCacheScale = 0;
  let _smokeCacheFreq = 0, _smokeCacheAmp = 0, _smokeCacheW = 0, _smokeCacheH = 0;
  function updateSmokeCache(time, force = false) {
    // Guard: this runs from resizeWorld BEFORE the first resize() sets size.w/h;
    // a zero viewport made invW=Infinity -> NaN in the grid, which poisoned every
    // ant heading and then flooded the ink layer via smokeAt.
    if (!(size.w > 0) || !(size.h > 0)) return;
    if (!force && _smokeCacheValid
      && Math.abs(time - _smokeCacheTime) * Math.max(0.001, S.CFG.waveSpeed) < 0.0008
      && S.CFG.scale === _smokeCacheScale
      && S.CFG.waveFrequency === _smokeCacheFreq
      && S.CFG.waveAmplitude === _smokeCacheAmp
      && size.w === _smokeCacheW && size.h === _smokeCacheH) {
      return;
    }
    const sCols = world.smokeCols, sRows = world.smokeRows;
    const stride = world.smokeStride;
    const cellSize = world.cellSize;
    const invW = 1.0 / Math.max(1, size.w);
    const invH = 1.0 / Math.max(1, size.h);
    const aspect = size.w * invH;
    const invScale = 1.0 / S.CFG.scale;
    const grid = world.smokeGrid;

    for (let gy = 0; gy < sRows; gy++) {
      const pyCss = gy * stride * cellSize;
      const uvY = (pyCss * invH - 0.5) * invScale;
      const rowOff = gy * sCols;
      for (let gx = 0; gx < sCols; gx++) {
        const pxCss = gx * stride * cellSize;
        const uvX = (pxCss * invW - 0.5) * aspect * invScale;
        grid[rowOff + gx] = S.patternCpu(uvX, uvY, time);
      }
    }
    _smokeCacheValid = true;
    _smokeCacheTime = time;
    _smokeCacheScale = S.CFG.scale;
    _smokeCacheFreq = S.CFG.waveFrequency;
    _smokeCacheAmp = S.CFG.waveAmplitude;
    _smokeCacheW = size.w;
    _smokeCacheH = size.h;
    _smokeCacheEpoch++;
  }
  S.updateSmokeCache = updateSmokeCache;

  // Baked per-sim-cell smoke + ink + erase + userWall + antWall Float32Array.
  // Eliminates repeated bilinear interpolation + 10+ branch checks in the ant hot loop.
  let _smokeCacheEpoch = 0;
  let _bakedSmoke = null;
  let _bakedCols = 0, _bakedRows = 0;
  let _bakedEpoch = -1, _bakedBlockVer = -1;
  let _bakedHadWalls = false, _bakedWallDirty = false;
  S._bakedSmoke = null;

  function ensureBakedSmoke() {
    const cols = world.cols, rows = world.rows;
    const nCells = cols * rows;
    if (nCells <= 0) return null;
    const needDynamic = !!(S.hasInk || S.hasErase || S.wallDirty);
    const blkVer = S._blockGridVer || 0;
    if (!needDynamic && _bakedSmoke && _bakedCols === cols && _bakedRows === rows &&
        _bakedEpoch === _smokeCacheEpoch && _bakedBlockVer === blkVer && _bakedHadWalls === !!S.hasWalls) {
      return _bakedSmoke;
    }
    if (!_bakedSmoke || _bakedSmoke.length !== nCells) {
      _bakedSmoke = new Float32Array(nCells);
      S._bakedSmoke = _bakedSmoke;
    }
    _bakedCols = cols;
    _bakedRows = rows;
    _bakedEpoch = _smokeCacheEpoch;
    _bakedBlockVer = blkVer;
    _bakedHadWalls = !!S.hasWalls;

    const sCols = world.smokeCols;
    const invStride = world.invSmokeStride;
    const sColsM1 = world.smokeColsM1;
    const sRowsM1 = world.smokeRowsM1;
    const sGrid = world.smokeGrid;
    const hasAntWalls = S.antWallCount > 0;
    const bg = hasAntWalls ? world.blockGrid : null;
    const bk = hasAntWalls ? world.blockKind : null;
    const hasInk = !!S.hasInk;
    const hasErase = !!S.hasErase;
    const hasWalls = !!S.hasWalls;
    const inkGain = S.CFG.drawSmokeGain;
    const inkScaleX = S._inkSimScaleX, inkOffX = S._inkSimOffX;
    const inkScaleY = S._inkSimScaleY, inkOffY = S._inkSimOffY;

    const threshNow = S.CFG.sim.obstacleThreshold;
    const scW = (cols + 3) >> 2, scH = (rows + 3) >> 2;
    if (!S._smokeCoarse || S._smokeCoarse.length !== scW * scH) {
      S._smokeCoarse = new Uint8Array(scW * scH);
    } else {
      S._smokeCoarse.fill(0);
    }
    S._smokeCoarseW = scW; S._smokeCoarseH = scH;
    S._smokeCoarseThresh = threshNow;
    const smokeCoarse = S._smokeCoarse;

    for (let yi = 0; yi < rows; yi++) {
      let gy = (yi + 0.5) * invStride;
      if (gy > sRowsM1) gy = sRowsM1;
      const y0 = gy | 0;
      const ty = gy - y0;
      const sRow0 = y0 * sCols;
      const sRow1 = sRow0 + sCols;
      const rowOff = yi * cols;
      const scRow = (yi >> 2) * scW;
      const yCenter = yi + 0.5;
      const inInkY = hasInk && yCenter >= S._inkSimY0 && yCenter <= S._inkSimY1;
      const inWallY = hasWalls && yCenter >= S._wallSimY0 && yCenter <= S._wallSimY1;
      const inkV = (inInkY || hasErase) ? (yCenter * inkScaleY + inkOffY) : 0;
      const inInkV = inInkY && inkV >= S._inkV0 && inkV <= S._inkV1;
      for (let xi = 0; xi < cols; xi++) {
        const idx = rowOff + xi;
        if (hasAntWalls && bk[idx] === 1) {
          if (bg[idx] !== 0) {
            _bakedSmoke[idx] = 2.0;
            if (2.0 > threshNow) smokeCoarse[scRow + (xi >> 2)] = 1;
            continue;
          }
        }
        let gx = (xi + 0.5) * invStride;
        if (gx > sColsM1) gx = sColsM1;
        const x0 = gx | 0;
        const tx = gx - x0;
        const g00 = sGrid[sRow0 + x0];
        const a = g00 + (sGrid[sRow0 + x0 + 1] - g00) * tx;
        const g10 = sGrid[sRow1 + x0];
        const b = g10 + (sGrid[sRow1 + x0 + 1] - g10) * tx;
        let v = a + (b - a) * ty;
        if (hasAntWalls && bk[idx] === 1 && bg[idx] === 0) {
          v += 10.0;
        }
        if (inInkV) {
          const xCenter = xi + 0.5;
          if (xCenter >= S._inkSimX0 && xCenter <= S._inkSimX1) {
            const inkU = xCenter * inkScaleX + inkOffX;
            if (inkU >= S._inkU0 && inkU <= S._inkU1) {
              v += S.sampleInkUv(inkU, inkV) * inkGain;
            }
          }
        }
        if (hasErase) {
          const inkU = (xi + 0.5) * inkScaleX + inkOffX;
          v *= (1 - S.sampleEraseUv(inkU, inkV));
        }
        if (inWallY) {
          const xCenter = xi + 0.5;
          if (xCenter >= S._wallSimX0 && xCenter <= S._wallSimX1 && S.wallAtSim(xCenter, yCenter)) {
            v += 10.0;
          }
        }
        _bakedSmoke[idx] = v;
        if (v > threshNow) smokeCoarse[scRow + (xi >> 2)] = 1;
      }
    }
    // Set bit 2 on any 4x4 cell whose 3x3 4x4-neighborhood has bit 1 (covers antenna senseDist <= 4 cells)
    const scWM1 = scW - 1, scHM1 = scH - 1;
    for (let cy = 0; cy < scH; cy++) {
      const y0 = cy > 0 ? cy - 1 : 0, y1 = cy < scHM1 ? cy + 1 : scHM1;
      const rowC = cy * scW;
      for (let cx = 0; cx < scW; cx++) {
        if ((smokeCoarse[rowC + cx] & 1) === 0) continue;
        const x0 = cx > 0 ? cx - 1 : 0, x1 = cx < scWM1 ? cx + 1 : scWM1;
        for (let ny = y0; ny <= y1; ny++) {
          const nr = ny * scW;
          for (let nx = x0; nx <= x1; nx++) smokeCoarse[nr + nx] |= 2;
        }
      }
    }
    return _bakedSmoke;
  }
  S.ensureBakedSmoke = ensureBakedSmoke;

  // Bilinear sample of cached CPU smoke pattern at sim coordinates (x, y).
  // Adds the click-injected smoke layer so ants treat injected puffs as walls too.
  function smokeAt(x, y, ownerVal = 0) {
    S._perf.smokeAtCalls++;
    const sCols = world.smokeCols;
    let gx = x * world.invSmokeStride;
    if (gx < 0) gx = 0; else if (gx > world.smokeColsM1) gx = world.smokeColsM1;
    let gy = y * world.invSmokeStride;
    if (gy < 0) gy = 0; else if (gy > world.smokeRowsM1) gy = world.smokeRowsM1;
    const x0 = gx | 0, y0 = gy | 0;
    const tx = gx - x0, ty = gy - y0;
    const g = world.smokeGrid;
    const i00 = y0 * sCols + x0;
    const g00 = g[i00];
    const a = g00 + (g[i00 + 1] - g00) * tx;
    const i10 = i00 + sCols;
    const g10 = g[i10];
    const b = g10 + (g[i10 + 1] - g10) * tx;
    let v = a + (b - a) * ty;
    if (!S.hasInk && !S.hasErase && !S.hasWalls && S.antWallCount === 0 && S.antGateCount === 0) return v;
    const xi = x | 0, yi = y | 0;
    const inBounds = (x >= 0 && y >= 0 && xi < world.cols && yi < world.rows);
    const hasNearbySolid = !(inBounds && S._solidCoarse && !S._solidCoarseDirty &&
      S._solidCoarse[((yi >> 2) * S._solidCoarseW) + (xi >> 2)] === 0);
    let neutralWallSolid = false;
    if (hasNearbySolid && (S.antWallCount > 0 || S.antGateCount > 0) && inBounds) {
      const bIdx = yi * world.cols + xi;
      const bk = world.blockKind[bIdx];
      if (bk === 1 || bk === 2) {
        const bOwner = world.blockGrid[bIdx];
        if (bOwner !== 0) {
          if (bk === 1 || (ownerVal > 0 && bOwner !== ownerVal)) return 2.0;
        } else if (bk === 1 || ownerVal > 0) {
          neutralWallSolid = true;
        }
      }
      if (!S.hasInk && !S.hasErase && !S.hasWalls) return neutralWallSolid ? v + 10.0 : v;
    } else if (!S.hasInk && !S.hasErase && (!S.hasWalls || !hasNearbySolid)) {
      return v;
    }

    // persistent drawn smoke & erase mask: O(1) sim-space ink bbox skip before affine sim->inkUv
    if (S.hasInk && x >= S._inkSimX0 && x <= S._inkSimX1 && y >= S._inkSimY0 && y <= S._inkSimY1) {
      const inkU = x * S._inkSimScaleX + S._inkSimOffX;
      const inkV = y * S._inkSimScaleY + S._inkSimOffY;
      if (inkU >= S._inkU0 && inkU <= S._inkU1 && inkV >= S._inkV0 && inkV <= S._inkV1) {
        v += S.sampleInkUv(inkU, inkV) * S.CFG.drawSmokeGain;
      }
      if (S.hasErase) v *= (1 - S.sampleEraseUv(inkU, inkV));
    } else if (S.hasErase) {
      const inkU = x * S._inkSimScaleX + S._inkSimOffX;
      const inkV = y * S._inkSimScaleY + S._inkSimOffY;
      v *= (1 - S.sampleEraseUv(inkU, inkV));
    }
    if (neutralWallSolid || (hasNearbySolid && S.hasWalls && x >= S._wallSimX0 && x <= S._wallSimX1 && y >= S._wallSimY0 && y <= S._wallSimY1 && S.wallAtSim(x, y))) {
      v += 10.0;
    }
    return v;
  }
  S.smokeAt = smokeAt;

  // Exact smoke density at sim coordinates (x, y): evaluates patternCpu at the true UV
  // (no coarse smokeCacheStride interpolation) + drawn ink layer, masked by erase layer.
  function smokeAtExact(x, y) {
    S._perf.smokeAtExactCalls++;
    if (!(size.w > 0) || !(size.h > 0)) return 0;
    const invW = 1.0 / size.w;
    const invH = 1.0 / size.h;
    const aspect = size.w * invH;
    const invScale = 1.0 / S.CFG.scale;
    const pxUv = ((x * world.cellSize) * invW - 0.5) * aspect * invScale;
    const pyUv = ((y * world.cellSize) * invH - 0.5) * invScale;
    const inkU = pxUv * 0.5 + 0.5;
    const inkV = pyUv * 0.5 + 0.5;
    let v = S.patternCpu(pxUv, pyUv, anim.time);
    v += S.sampleInkUv(inkU, inkV) * S.CFG.drawSmokeGain;
    v *= (1 - S.sampleEraseUv(inkU, inkV));
    return v;
  }
  S.smokeAtExact = smokeAtExact;

  function mutateColonyColor(parentHex) {
    const rgb = S.hexToRgb(parentHex) || [245, 197, 66];
    const [h, s, v] = S.rgbToHsv(rgb[0], rgb[1], rgb[2]);
    const sign = Math.random() < 0.5 ? -1 : 1;
    const deltaH = sign * (30 + Math.random() * 60); // ±(30°..90°)
    let nh = (h + deltaH + 360) % 360;
    // Avoid razzmatazz hue band [310°..355°] so mutant colony trails never confuse with smoke (#e3256b, H=338°)
    if (nh >= 310 && nh <= 355) {
      nh = (nh < 332.5) ? 295 : 10;
    }
    const ns = S.clampNum(s + (Math.random() * 2 - 1) * 0.15, 0.25, 1.0);
    const nv = S.clampNum(v + (Math.random() * 2 - 1) * 0.15, 0.45, 1.0);
    return S.rgbToHex(...S.hsvToRgb(nh, ns, nv));
  }
  S.mutateColonyColor = mutateColonyColor;

  const COLONY_PROTO = {
    get pherReturn() { return this.pher; }
  };

  function createColony(spec, index, skipSeed = false, genomeInherit = null, parentId = null, gen = 0) {
    const cols = world.cols, rows = world.rows;
    const nx = S.clampNum(spec.nest.fx * cols, 2, Math.max(2, cols - 3));
    const ny = S.clampNum(spec.nest.fy * rows, 2, Math.max(2, rows - 3));
    const resolvedName = uniqueColonyName(spec.color);
    spec.name = resolvedName;
    const col = {
      __proto__: COLONY_PROTO,
      id: nextColonyId++,
      index,
      name: resolvedName,
      spec,
      home: { x: nx, y: ny },
      pher: new Float32Array(cols * rows),
      tmp: new Float32Array(cols * rows),
      _retBox: new Int32Array([cols, -1, rows, -1]),
      _retTmpBox: new Int32Array([cols, -1, rows, -1]),
      pherExit: new Float32Array(cols * rows),
      tmpExit: new Float32Array(cols * rows),
      _exBox: new Int32Array([cols, -1, rows, -1]),
      _exTmpBox: new Int32Array([cols, -1, rows, -1]),
      pherAlarm: new Float32Array(cols * rows),
      tmpAlarm: new Float32Array(cols * rows),
      _alBox: new Int32Array([cols, -1, rows, -1]),
      _alTmpBox: new Int32Array([cols, -1, rows, -1]),
      alarmActive: false,
      _alarmCells: null,
      pherHelp: new Float32Array(cols * rows),
      tmpHelp: new Float32Array(cols * rows),
      _hlBox: new Int32Array([cols, -1, rows, -1]),
      _hlTmpBox: new Int32Array([cols, -1, rows, -1]),
      helpActive: false,
      _helpCalls: null,
      _helpBeacons: [],
      _ownedFarms: [],
      _structCoarse: null,
      _structCoarseW: 0,
      _structCoarseH: 0,
      _structCoarseCount: -1,
      threatWallsBuilt: 0,
      chokepointWallsBuilt: 0,
      farmWallsBuilt: 0,
      farmGatesBuilt: 0,
      foodBank: Math.max(0, S.CFG.sim.starterFoodBank !== undefined ? S.CFG.sim.starterFoodBank : 20), // initial bank so fresh colonies establish before raiding
      deliveries: 0, // total food units delivered since founding
      spawned: 0,    // ants born since founding (display only)
      health: 0,     // derived sum of blockHp across owned blocks
      nestHp: Math.max(1, S.CFG.sim.nestHp),
      maxNestHp: Math.max(1, S.CFG.sim.nestHp),
      capitalTransfers: 0,
      simTime: 0,
      raidGraceRemaining: 0,
      combatDeaths: 0,
      damageDealt: 0,
      damageTaken: 0,
      healsAntHp: 0,
      healsNestHp: 0,
      healsStructHp: 0,
      healFoodSpent: 0,
      _healBeams: [],
      lastThreatAngle: 0,
      blockCells: new Set(),
      tendrilTips: [],
      nonHomeHubDeliveries: 0,
      deliveryDistBuckets: { near: 0, mid: 0, far: 0 },
      buildCooldown: 0,
      wallBuildCooldown: 0,
      activeBuilder: null,
      activeWallBuilder: null,
      pendingWallTarget: null,
      pendingGateTarget: null,
      demolishCount: 0,
      nextBuildKind: null,
      wallDeficit: 0,
      gateDeficit: 0,
      popHistory: [],
      popSampleTimer: 0,
      raidState: null,
      raidCooldown: 0,
      raidCount: 0,
      raidFoodStolen: 0,
      lastRaidTrigger: null,
      leashDisengages: 0,
      lastLeashDisengage: null,
      tactics: null,
      _hubPts: null,
      aggression: 0,
      _lastDomTactic: null,
      _popRecord: 0,
      _lastStealEvent: -999,
      hubWallsBuilt: 0,
      branchWallsBuilt: 0,
      _contestedNodes: null,
      _hasReturnTrail: false,
      _recentDeliveries: [],
      seeds: 0,
      blackSeeds: 0,
      totalSeedsBanked: 0,
      totalBlackSeedsBanked: 0,
      activeFarmBuilder: null,
      farmsWithered: 0,
      farmsDestroyed: 0,
      starveTimer: 0,
      _rqLastN: -1,
      _rqMaxS: 0,
      _rqMaxH: 0,
      _rqMaxA: 0,
      _rqGuardMax: 0,
      _rqValid: false,
      _intruders: null,
      _defendEnemyStructs: null,
      _hasRing: false,
      _defendR: 10,
      _defendR2: 100,
      _structDist2: null,
      _structNearCell: null,
      _structCoarseColVer: -1,
      _structCoarseVer: -1,
      _structMinX: 0,
      _structMaxX: -1,
      _structMinY: 0,
      _structMaxY: -1,
      _structEdtX0: 0,
      _structEdtX1: -1,
      _structEdtY0: 0,
      _structEdtY1: -1,
      _colBlockVer: 0,
      _soldiers: [],
      _archers: [],
      _guards: [],
      _roleListsTick: -1,
      _cntRoleTick: -1,
      _cntRoleLen: -1,
      _cntSoldiers: 0,
      _cntArchers: 0,
      _cntHealers: 0,
      _cntTechUnits: 0,
      _auraActive: false,
      _threatBins: null,
      _threatBinTotal: 0,
      _threatenedFarms: null,
      _defUnderFireDmg: 0,
      _defTurretKills: 0,
      _nestThreatened: false,
      _hubPtsCount: -1,
      _hubPtsCols: -1,
      _hubPtsVer: -1,
      _aggroEnemies: null,
      _adjacentSiegeTarget: null,
      _raidMortarT: 0,
      _raidReadiness: null,
      _raidTargetCol: null,
      _alPeakMinX: 0,
      _alPeakMaxX: -1,
      _alPeakMinY: 0,
      _alPeakMaxY: -1,
      _pheroTrailTech: false,
      _bossHunterTech: false,
      _smokeSeeActive: false,
      _smokeGeneActive: false,
      _smokeSearchActive: false,
      _navHubs: null,
      _navGates: null,
      _liveGatePts: null,
      _renderHubPts: null,
      _renderHubVer: -1,
      _renderHubCols: -1,
      _hasLiveGate: false,
      _ringOwnCount: 0,
      _navBlockCount: -1,
      _navCols: -1,
      _navVer: -1,
      _navHomeX: 0,
      _navHomeY: 0,
      _navAntGateCount: -1,
      _navAntWallCount: -1,
      _gateMinX: 0,
      _gateMaxX: -1,
      _gateMinY: 0,
      _gateMaxY: -1,
      _wallRingKey: '',
      _wallRing: null,
      _tech: null,
      _lastNestAttackerId: 0,
      _lastNestAttackerAt: -999,
      _rgbKey: '',
      _rgbLinear: null,
      _killVs: new Map(),
      _raidAnnounced: new Map(),
      _wiStart: 0,
      _wiEnd: 0,
      _alarmPeakPool: [],
      ants: []
    };
    S.initColonyGenome(col, genomeInherit, parentId, gen);
    // No forced initHp: makeAnt applies the per-role cost-proportional HP
    // scaling. Initial-spawn workers/soldiers/healers are worker-cost (mult 1,
    // base 32 HP unchanged); an occasional archer picked by pickSpawnRole gets
    // its proper 2x durability + lifespan, consistent with every other spawn path.
    for (let i = 0; i < spec.count; i++) {
      col.ants.push(S.makeAnt(
        col,
        S.clampNum(nx + (Math.random() - 0.5) * 4, 1, Math.max(1, cols - 2)),
        S.clampNum(ny + (Math.random() - 0.5) * 4, 1, Math.max(1, rows - 2)),
        (i & 1) ? 1 : -1
      ));
    }
    if (!skipSeed) S.seedColonyBlocks(col);
    return col;
  }
  S.createColony = createColony;

  function pickRespawnColor() {
    const used = new Set(colonies.map((c) => c.spec.color.toLowerCase()));
    for (let k = 0; k < COLONY_PALETTE.length; k++) {
      const idx = (paletteCursor + k) % COLONY_PALETTE.length;
      const color = COLONY_PALETTE[idx];
      if (!used.has(color.toLowerCase())) {
        paletteCursor = (idx + 1) % COLONY_PALETTE.length;
        return color;
      }
    }
    const fallback = COLONY_PALETTE[paletteCursor % COLONY_PALETTE.length];
    paletteCursor = (paletteCursor + 1) % COLONY_PALETTE.length;
    return fallback;
  }

  function getRespawnColonyCap() {
    const cap = S.CFG.sim.respawnColonyCap;
    return (cap !== undefined && cap !== null && Number.isFinite(cap)) ? Math.max(0, cap) : 5;
  }
  S.getRespawnColonyCap = getRespawnColonyCap;

  function scheduleColonyRespawn() {
    const cap = getRespawnColonyCap();
    if (colonies.length > cap) {
      _respawnStats.skippedScheduleAboveCap++;
      return false;
    }
    if (colonies.length + pendingRespawns.length >= MAX_ACTIVE_COLONIES) return false;
    pendingRespawns.push({
      id: nextRespawnId++,
      remaining: Math.max(0.5, S.CFG.sim.colonyRespawnDelay)
    });
    _respawnStats.scheduled++;
    return true;
  }

  function spawnRespawnedColony() {
    if (colonies.length > getRespawnColonyCap()) {
      _respawnStats.skippedFireAboveCap++;
      return false;
    }
    if (colonies.length >= MAX_ACTIVE_COLONIES) return false;
    const cols = world.cols, rows = world.rows;
    const margin = Math.min(6, Math.floor(Math.min(cols, rows) * 0.2));
    const minDist = Math.max(10, (S.CFG.sim.wallRingRadius || 11) + 14);
    let rx = cols * 0.5, ry = rows * 0.5;
    let found = false;
    for (let tries = 0; tries < 48; tries++) {
      rx = margin + Math.random() * Math.max(1, cols - margin * 2);
      ry = margin + Math.random() * Math.max(1, rows - margin * 2);
      let tooClose = false;
      for (const c of colonies) {
        if (Math.hypot(rx - c.home.x, ry - c.home.y) < minDist) { tooClose = true; break; }
      }
      if (!tooClose && (!world.smokeGrid || smokeAt(rx, ry) < S.CFG.sim.obstacleThreshold)) {
        found = true;
        break;
      }
    }
    if (!found) return false;
    const baseSpec = S.CFG.colonies[0];
    const respawnColor = pickRespawnColor();
    const spec = Object.assign({}, baseSpec, {
      name: uniqueColonyName(respawnColor),
      color: respawnColor,
      nest: {
        fx: S.clampNum(rx / Math.max(1, cols), 0.03, 0.97),
        fy: S.clampNum(ry / Math.max(1, rows), 0.03, 0.97)
      }
    });
    const respawnGenome = S.pickRespawnGenome();
    colonies.push(createColony(spec, colonies.length, false, respawnGenome.genome, respawnGenome.parentId, 0));
    _respawnStats.spawned++;
    S.pushLiveEvent(spec.name + ' respawns', spec.color, 'birth');
    uploadPherAtlas();
    S.updateColonyCapUi();
    if (S.inspector.open && S.inspector.view === 'leaderboard') S.refreshInspectorDom(false);
    return true;
  }
  S.spawnRespawnedColony = spawnRespawnedColony;

  // Food node budget scales with screen area so larger viewports get proportionally
  // more food (same density per cell as the 1280x720 reference). Clamped to [4, MAX_FOODS].
  function effectiveFoodCount() {
    const refArea = Math.max(1, S.CFG.sim.foodAreaRefW * S.CFG.sim.foodAreaRefH);
    const area = Math.max(1, world.cols * S.CFG.sim.cellSize * world.rows * S.CFG.sim.cellSize);
    return S.clampNum(Math.round(S.CFG.sim.foodCount * area / refArea), 4, S.MAX_FOODS);
  }

  function scheduleFoodRespawn() {
    // Only respawn non-spawner natural foods if spawner count is somehow below target
    if (world.spawners.length >= effectiveFoodCount()) return;
    if (world.foods.length + pendingFoodRespawns.length >= effectiveFoodCount()) return;
    const delay = S.CFG.sim.foodRespawnDelay;
    if (delay <= 0) {
      spawnFood();
    } else {
      pendingFoodRespawns.push({ remaining: delay });
    }
  }
  S.scheduleFoodRespawn = scheduleFoodRespawn;

  function spawnFood(x, y) {
    if (world.foods.length >= S.MAX_FOODS) world.foods.shift();
    const cols = world.cols, rows = world.rows;
    const margin = Math.min(6, Math.floor(Math.min(cols, rows) * 0.2));
    let fx, fy;
    if (x !== undefined && y !== undefined) {
      fx = S.clampNum(x, margin, Math.max(margin, cols - margin));
      fy = S.clampNum(y, margin, Math.max(margin, rows - margin));
    } else {
      let bestFx = margin, bestFy = margin, bestSm = Infinity;
      for (let tries = 0; tries < 48; tries++) {
        const cx = margin + Math.random() * Math.max(1, cols - margin * 2);
        const cy = margin + Math.random() * Math.max(1, rows - margin * 2);
        let tooClose = false;
        for (const c of colonies) {
          if (Math.hypot(cx - c.home.x, cy - c.home.y) < 10) { tooClose = true; break; }
        }
        if (tooClose) continue;
        const sm = world.smokeGrid ? smokeAt(cx, cy) : 0;
        if (sm < bestSm) { bestSm = sm; bestFx = cx; bestFy = cy; }
        if (sm < S.CFG.sim.obstacleThreshold) { fx = cx; fy = cy; break; }
      }
      if (fx === undefined) { fx = bestFx; fy = bestFy; }
    }
    const lifeMin = Math.max(1, S.CFG.sim.naturalFoodLifeMin ?? 60);
    const lifeMax = Math.max(lifeMin + 1, S.CFG.sim.naturalFoodLifeMax ?? 180);
    world.foods.push({
      x: fx,
      y: fy,
      amount: S.CFG.sim.foodAmount,
      maxAmount: S.CFG.sim.foodAmount,
      seed: Math.random() * Math.PI * 2,
      natural: true,
      age: 0,
      life: lifeMin + Math.random() * (lifeMax - lifeMin),
      withering: false,
      witherLeft: 0,
      lastUsers: [],
      contestedUntil: 0,
      contestedBy: null,
      contestedDeaths: 0,
      contestedDeathsByCol: null,
      backoffUntil: null,
      _soldiersNear: null,
      totalCombatEvents: 0,
      totalDeaths: 0,
      clashTimes: [],
      skirmishUntil: 0,
      skirmishActive: false,
      skirmishCols: null,
      _lastClashRecord: -999,
      _lastSkirmishBeacon: -999
    });
  }
  S.spawnFood = spawnFood;

  function recordFoodUser(fd, col) {
    if (!fd || !col) return;
    if (!fd.lastUsers) fd.lastUsers = [];
    const win = Math.max(1.0, S.CFG.sim.foodContentionWindow ?? 10.0);
    const cutoff = S.worldSimTime - win;
    while (fd.lastUsers.length > 0 && fd.lastUsers[0].time < cutoff) {
      fd.lastUsers.shift();
    }
    fd.lastUsers.push({ colonyId: col.id, colonyIdx: col.index, time: S.worldSimTime });
    if (fd.lastUsers.length > 32) fd.lastUsers.shift();
  }
  S.recordFoodUser = recordFoodUser;

  function shouldWorkerAvoidNode(fd, col) {
    if (!fd || !col) return false;
    if (!fd.contestedUntil || fd.contestedUntil <= S.worldSimTime) return false;
    const ownBackoff = !!(fd.backoffUntil && fd.backoffUntil[col.id] > S.worldSimTime);
    const isContested = !!(fd.contestedBy && fd.contestedBy.length >= 2);
    if (!ownBackoff && !isContested) return false;
    let ownSoldiers = 0, enemySoldiers = 0;
    if (fd._soldiersNear) {
      for (const cidStr in fd._soldiersNear) {
        const cnt = fd._soldiersNear[cidStr] | 0;
        if (+cidStr === col.id) ownSoldiers += cnt;
        else enemySoldiers += cnt;
      }
    }
    // Keep harvesting under escort if own soldiers are present and at least match enemy soldiers
    if (ownSoldiers > 0 && ownSoldiers >= enemySoldiers && !ownBackoff) return false;
    if (ownSoldiers > enemySoldiers && ownSoldiers >= 2) return false;
    return true;
  }
  S.shouldWorkerAvoidNode = shouldWorkerAvoidNode;

  // Trim/extend world on resize: copy bottom-left-anchored overlap cell-for-cell,
  // keep entity world coords, clamp out-of-bounds entities back inside.
  function resizeWorld(viewW, viewH) {
    const cellSize = S.CFG.sim.cellSize;
    world.cellSize = cellSize;
    const newCols = Math.max(4, Math.floor(viewW / cellSize));
    const newRows = Math.max(4, Math.floor(viewH / cellSize));
    const oldCols = world.cols;
    const oldRows = world.rows;
    const first = !worldInitialized;

    if (!first && newCols === oldCols && newRows === oldRows) return;

    world.cols = newCols;
    world.rows = newRows;
    _smokeCacheValid = false;
    allocSmokeCache(newCols, newRows);
    S.refreshSimCoordCache();
    updateSmokeCache(anim.time, true);

    if (first) {
      worldInitialized = true;
      world.blockGrid = new Uint8Array(newCols * newRows);
      world.blockKind = new Uint8Array(newCols * newRows);
      world.blockHp = new Float32Array(newCols * newRows);
      world.blockSmokeTime = new Float32Array(newCols * newRows);
      // Start with 3 colonies, spaced equi-distant at random angles around the
      // world center (min separation enforced), each with a unique random color.
      const START_COLONIES = Math.min(3, S.MAX_ACTIVE_COLONIES);
      const baseSpec = S.CFG.colonies[0];
      const cx = newCols * 0.5, cy = newRows * 0.5;
      const ringR = Math.min(newCols, newRows) * 0.30;
      const minSep = Math.min(newCols, newRows) * 0.25;
      const startPts = [];
      for (let i = 0; i < START_COLONIES; i++) {
        let ax = 0, ay = 0, ok = false;
        for (let tries = 0; tries < 40 && !ok; tries++) {
          const a = Math.random() * Math.PI * 2;
          ax = S.clampNum(cx + Math.cos(a) * ringR, 3, Math.max(3, newCols - 4));
          ay = S.clampNum(cy + Math.sin(a) * ringR, 3, Math.max(3, newRows - 4));
          ok = startPts.every((p) => Math.hypot(p[0] - ax, p[1] - ay) >= minSep);
        }
        startPts.push([ax, ay]);
      }
      for (let i = 0; i < START_COLONIES; i++) {
        const color = pickRespawnColor();
        const spec = Object.assign({}, baseSpec, {
          color,
          nest: { fx: startPts[i][0] / Math.max(1, newCols), fy: startPts[i][1] / Math.max(1, newRows) }
        });
        colonies.push(createColony(spec, i));
      }
      for (let i = 0; i < effectiveFoodCount(); i++) S.spawnSeedSpawner();
    } else {
      const copyCols = Math.min(oldCols, newCols);
      const copyRows = Math.min(oldRows, newRows);
      const maxX = Math.max(1, newCols - 2);
      const maxY = Math.max(1, newRows - 2);

      // Resize-copy block grids (bottom-left anchored) and rebuild each colony's blockCells
      const oldBlockGrid = world.blockGrid;
      const oldBlockKind = world.blockKind;
      const oldBlockHp = world.blockHp;
      const oldBlockSmoke = world.blockSmokeTime;
      const newBlockGrid = new Uint8Array(newCols * newRows);
      const newBlockKind = new Uint8Array(newCols * newRows);
      const newBlockHp = new Float32Array(newCols * newRows);
      const newBlockSmoke = new Float32Array(newCols * newRows);
      let blocksClipped = false;

      if (oldBlockGrid) {
        const prevCounts = colonies.map((c) => c.blockCells.size);
        for (const col of colonies) { col.blockCells.clear(); col._colBlockVer = (col._colBlockVer || 0) + 1; }
        if (world.neutralCells) world.neutralCells.clear();
        for (let y = 0; y < copyRows; y++) {
          const dstOff = y * newCols;
          const srcOff = y * oldCols;
          for (let x = 0; x < copyCols; x++) {
            const owner = oldBlockGrid[srcOff + x];
            const oldKind = oldBlockKind ? oldBlockKind[srcOff + x] : 0;
            if (owner > 0 && owner <= colonies.length) {
              const dstIdx = dstOff + x;
              newBlockGrid[dstIdx] = owner;
              newBlockKind[dstIdx] = oldKind;
              newBlockHp[dstIdx] = oldBlockHp[srcOff + x];
              newBlockSmoke[dstIdx] = oldBlockSmoke[srcOff + x];
              colonies[owner - 1].blockCells.add(dstIdx);
              colonies[owner - 1]._colBlockVer = (colonies[owner - 1]._colBlockVer || 0) + 1;
            } else if (owner === 0 && (oldKind === 1 || oldKind === 2)) {
              const dstIdx = dstOff + x;
              newBlockGrid[dstIdx] = 0;
              newBlockKind[dstIdx] = oldKind;
              newBlockHp[dstIdx] = oldBlockHp[srcOff + x];
              newBlockSmoke[dstIdx] = oldBlockSmoke[srcOff + x];
              if (world.neutralCells) world.neutralCells.add(dstIdx);
            }
          }
        }
        for (let i = 0; i < colonies.length; i++) {
          if (colonies[i].blockCells.size < prevCounts[i]) blocksClipped = true;
        }
      }
      world.blockGrid = newBlockGrid;
      world.blockKind = newBlockKind;
      world.blockHp = newBlockHp;
      world.blockSmokeTime = newBlockSmoke;
      S.recountStructures();

      for (const col of colonies) {
        const oldPher = col.pher;
        const oldExit = col.pherExit;
        const oldAlarm = col.pherAlarm;
        const oldHelp = col.pherHelp;
        const newPher = new Float32Array(newCols * newRows);
        const newExit = new Float32Array(newCols * newRows);
        const newAlarm = new Float32Array(newCols * newRows);
        const newHelp = new Float32Array(newCols * newRows);
        for (let y = 0; y < copyRows; y++) {
          const dstOff = y * newCols;
          const srcOff = y * oldCols;
          for (let x = 0; x < copyCols; x++) {
            newPher[dstOff + x] = oldPher[srcOff + x];
            if (oldExit) newExit[dstOff + x] = oldExit[srcOff + x];
            if (oldAlarm) newAlarm[dstOff + x] = oldAlarm[srcOff + x];
            if (oldHelp) newHelp[dstOff + x] = oldHelp[srcOff + x];
          }
        }
        col.pher = newPher;
        col.tmp = new Float32Array(newCols * newRows);
        col._retBox = new Int32Array([0, newCols - 1, 0, newRows - 1]);
        col._retTmpBox = new Int32Array([newCols, -1, newRows, -1]);
        col.pherExit = newExit;
        col.tmpExit = new Float32Array(newCols * newRows);
        col._exBox = new Int32Array([0, newCols - 1, 0, newRows - 1]);
        col._exTmpBox = new Int32Array([newCols, -1, newRows, -1]);
        col.pherAlarm = newAlarm;
        col.tmpAlarm = new Float32Array(newCols * newRows);
        col._alBox = new Int32Array([0, newCols - 1, 0, newRows - 1]);
        col._alTmpBox = new Int32Array([newCols, -1, newRows, -1]);
        col.pherHelp = newHelp;
        col.tmpHelp = new Float32Array(newCols * newRows);
        col._hlBox = new Int32Array([0, newCols - 1, 0, newRows - 1]);
        col._hlTmpBox = new Int32Array([newCols, -1, newRows, -1]);
        col._structCoarse = null;
        col._structCoarseCount = -1;
        col._navCols = -1;

        // Re-clamp nest sanely from fractions if pushed out of bounds, else keep world coord
        col.home.x = S.clampNum(col.home.x, 2, Math.max(2, newCols - 3));
        col.home.y = S.clampNum(col.home.y, 2, Math.max(2, newRows - 3));
        S.recomputeColonyHealth(col);

        if (col.pendingWallTarget && (col.pendingWallTarget.x >= newCols - 1 || col.pendingWallTarget.y >= newRows - 1)) {
          col.pendingWallTarget = null;
        }
        // Clamp out-of-bounds ants back inside and bounce off the new edge
        for (const ant of col.ants) {
          if (ant.building && (ant.building.x >= newCols - 1 || ant.building.y >= newRows - 1)) {
            if (col.activeBuilder === ant) col.activeBuilder = null;
            if (col.activeWallBuilder === ant) col.activeWallBuilder = null;
            ant.building = null;
            ant.buildTimer = 0;
          }
          if (ant.x < 1 || ant.x > maxX) {
            ant.a = Math.PI - ant.a;
            ant.x = S.clampNum(ant.x, 1, maxX);
          }
          if (ant.y < 1 || ant.y > maxY) {
            ant.a = -ant.a;
            ant.y = S.clampNum(ant.y, 1, maxY);
          }
        }
      }

      // If resize cut off blocks, run connectivity check per existing colony
      if (blocksClipped) {
        const snapshot = colonies.slice();
        for (const col of snapshot) S.checkColonyConnectivity(col);
      }

      // Clamp shared foods, spawners, seeds, and farms inside new bounds
      for (const fd of world.foods) {
        fd.x = S.clampNum(fd.x, 2, Math.max(2, newCols - 3));
        fd.y = S.clampNum(fd.y, 2, Math.max(2, newRows - 3));
      }
      for (const sp of world.spawners) {
        sp.x = S.clampNum(sp.x, 2, Math.max(2, newCols - 3));
        sp.y = S.clampNum(sp.y, 2, Math.max(2, newRows - 3));
        if (sp.foodRef) { sp.foodRef.x = sp.x; sp.foodRef.y = sp.y; }
      }
      for (const sd of world.seeds) {
        sd.x = S.clampNum(sd.x, 2, Math.max(2, newCols - 3));
        sd.y = S.clampNum(sd.y, 2, Math.max(2, newRows - 3));
      }
      for (const fm of world.farms) {
        fm.x = S.clampNum(fm.x, 2.5, Math.max(2.5, newCols - 2.5));
        fm.y = S.clampNum(fm.y, 2.5, Math.max(2.5, newRows - 2.5));
      }

      // Scale spawner budget with the new screen area
      const wantSpawners = effectiveFoodCount();
      while (world.spawners.length < wantSpawners) S.spawnSeedSpawner();
      if (world.spawners.length > wantSpawners) {
        const distFromColony = (sp) => {
          let d = Infinity;
          for (const c of colonies) d = Math.min(d, Math.hypot(sp.x - c.home.x, sp.y - c.home.y));
          return d;
        };
        world.spawners.sort((a, b) => distFromColony(b) - distFromColony(a));
        while (world.spawners.length > wantSpawners) {
          const rm = world.spawners.shift();
          if (rm && rm.foodRef) {
            const fIdx = world.foods.indexOf(rm.foodRef);
            if (fIdx !== -1) world.foods.splice(fIdx, 1);
          }
        }
      }
    }

    S.allocPherTex(newCols, newRows);
    uploadPherAtlas();
    S.allocBlockTex(newCols, newRows);
  }
  S.resizeWorld = resizeWorld;

  function pherAt(pher, cols, rows, x, y) {
    const xi = x | 0, yi = y | 0;
    if (xi < 0 || yi < 0 || xi >= cols || yi >= rows) return 0;
    return pher[yi * cols + xi];
  }
  S.pherAt = pherAt;

  function depositAlarmPulse(col, x, y, amount) {
    if (!col || !col.pherAlarm) return false;
    const cols = world.cols, rows = world.rows;
    const xi = x | 0, yi = y | 0;
    if (xi < 0 || yi < 0 || xi >= cols || yi >= rows) return false;
    const grid = col.pherAlarm;
    const gi = yi * cols + xi;
    const add = Math.max(0, amount);
    grid[gi] = Math.min(255, grid[gi] + add);
    const splash = add * 0.5;
    if (xi > 0)        grid[gi - 1]    = Math.min(255, grid[gi - 1] + splash);
    if (xi < cols - 1) grid[gi + 1]    = Math.min(255, grid[gi + 1] + splash);
    if (yi > 0)        grid[gi - cols] = Math.min(255, grid[gi - cols] + splash);
    if (yi < rows - 1) grid[gi + cols] = Math.min(255, grid[gi + cols] + splash);
    if (!col._alBox) col._alBox = new Int32Array([cols, -1, rows, -1]);
    const ab = col._alBox;
    const bx0 = xi > 0 ? xi - 1 : 0, bx1 = xi < cols - 1 ? xi + 1 : cols - 1;
    const by0 = yi > 0 ? yi - 1 : 0, by1 = yi < rows - 1 ? yi + 1 : rows - 1;
    if (ab[1] < ab[0]) {
      ab[0] = bx0; ab[1] = bx1; ab[2] = by0; ab[3] = by1;
    } else {
      if (bx0 < ab[0]) ab[0] = bx0;
      if (bx1 > ab[1]) ab[1] = bx1;
      if (by0 < ab[2]) ab[2] = by0;
      if (by1 > ab[3]) ab[3] = by1;
    }
    col.alarmActive = true;
    return true;
  }
  S.depositAlarmPulse = depositAlarmPulse;

  function depositHelpPulse(col, x, y, amount, radius = 0) {
    if (!col || !col.pherHelp) return false;
    const cols = world.cols, rows = world.rows;
    const xi = x | 0, yi = y | 0;
    if (xi < 0 || yi < 0 || xi >= cols || yi >= rows) return false;
    const grid = col.pherHelp;
    const gi = yi * cols + xi;
    const add = Math.max(0, amount);
    grid[gi] = Math.min(255, grid[gi] + add);
    const splash = add * 0.55;
    if (xi > 0)        grid[gi - 1]    = Math.min(255, grid[gi - 1] + splash);
    if (xi < cols - 1) grid[gi + 1]    = Math.min(255, grid[gi + 1] + splash);
    if (yi > 0)        grid[gi - cols] = Math.min(255, grid[gi - cols] + splash);
    if (yi < rows - 1) grid[gi + cols] = Math.min(255, grid[gi + cols] + splash);
    if (!col._hlBox) col._hlBox = new Int32Array([cols, -1, rows, -1]);
    const hb = col._hlBox;
    const bx0 = xi > 0 ? xi - 1 : 0, bx1 = xi < cols - 1 ? xi + 1 : cols - 1;
    const by0 = yi > 0 ? yi - 1 : 0, by1 = yi < rows - 1 ? yi + 1 : rows - 1;
    if (hb[1] < hb[0]) {
      hb[0] = bx0; hb[1] = bx1; hb[2] = by0; hb[3] = by1;
    } else {
      if (bx0 < hb[0]) hb[0] = bx0;
      if (bx1 > hb[1]) hb[1] = bx1;
      if (by0 < hb[2]) hb[2] = by0;
      if (by1 > hb[3]) hb[3] = by1;
    }
    col.helpActive = true;
    if (!col._helpBeacons) col._helpBeacons = [];
    // Merge into existing nearby beacon (within 2.5 cells) to keep beacon list tiny
    let merged = false;
    for (let i = 0; i < col._helpBeacons.length; i++) {
      const b = col._helpBeacons[i];
      const dx = b.x - x, dy = b.y - y;
      if (dx * dx + dy * dy <= 6.25) {
        b.x = (b.x + x) * 0.5;
        b.y = (b.y + y) * 0.5;
        b.time = S.worldSimTime;
        b.strength = Math.min(255, Math.max(b.strength, add));
        if (radius > 0) b.radius = Math.max(b.radius || 0, radius);
        merged = true;
        break;
      }
    }
    if (!merged) {
      col._helpBeacons.push({ x, y, time: S.worldSimTime, strength: Math.min(255, add), radius: radius > 0 ? radius : 0 });
      if (col._helpBeacons.length > 24) col._helpBeacons.shift();
    }
    return true;
  }
  S.depositHelpPulse = depositHelpPulse;

  // Exact active-bounding-box 4-neighbor diffusion for localized pheromone grids (alarm & help).
  function diffusePherBBox(src, dst, srcBox, dstBox, cols, rows, evap, diff, dt) {
    if (srcBox[1] < srcBox[0]) {
      if (dstBox[1] >= dstBox[0]) {
        const ox0 = dstBox[0], ox1 = dstBox[1] + 1, oy0 = dstBox[2], oy1 = dstBox[3];
        for (let y = oy0; y <= oy1; y++) dst.fill(0, y * cols + ox0, y * cols + ox1);
      }
      dstBox[0] = cols; dstBox[1] = -1; dstBox[2] = rows; dstBox[3] = -1;
      return 0;
    }
    const colsM1 = cols - 1, rowsM1 = rows - 1;
    const ex0 = srcBox[0] > 0 ? srcBox[0] - 1 : 0;
    const ex1 = srcBox[1] < colsM1 ? srcBox[1] + 1 : colsM1;
    const ey0 = srcBox[2] > 0 ? srcBox[2] - 1 : 0;
    const ey1 = srcBox[3] < rowsM1 ? srcBox[3] + 1 : rowsM1;
    // Clear ONLY strips of previous dstBox that lie OUTSIDE [ex0..ex1, ey0..ey1]; interior writes 0 inline (1 pass, not 2!)
    if (dstBox[1] >= dstBox[0]) {
      const ox0 = dstBox[0], ox1 = dstBox[1], oy0 = dstBox[2], oy1 = dstBox[3];
      for (let y = oy0; y <= oy1; y++) {
        const ro = y * cols;
        if (y < ey0 || y > ey1) {
          dst.fill(0, ro + ox0, ro + ox1 + 1);
        } else {
          if (ox0 < ex0) dst.fill(0, ro + ox0, ro + (ox1 + 1 < ex0 ? ox1 + 1 : ex0));
          if (ox1 > ex1) dst.fill(0, ro + (ox0 > ex1 + 1 ? ox0 : ex1 + 1), ro + ox1 + 1);
        }
      }
    }
    const keep = Math.exp(-Math.max(0, evap) * dt);
    const mixAmt = S.clampNum(diff * dt * 4, 0, 0.9);
    const invMixKeep = (1 - mixAmt) * keep;
    const mixKeep4 = (mixAmt * 0.25) * keep;
    let maxVal = 0;
    let nx0 = cols, nx1 = -1, ny0 = rows, ny1 = -1;

    const ix0 = ex0 > 1 ? ex0 : 1;
    const ix1 = ex1 < colsM1 - 1 ? ex1 : colsM1 - 1;
    const iy0 = ey0 > 1 ? ey0 : 1;
    const iy1 = ey1 < rowsM1 - 1 ? ey1 : rowsM1 - 1;
    for (let y = iy0; y <= iy1; y++) {
      const rowOff = y * cols;
      const rowU = rowOff - cols;
      const rowD = rowOff + cols;
      let rFirst = -1, rLast = -1;
      for (let x = ix0; x <= ix1; x++) {
        const i = rowOff + x;
        const v = src[i] * invMixKeep + (src[i - 1] + src[i + 1] + src[rowU + x] + src[rowD + x]) * mixKeep4;
        if (v > 1e-4) {
          dst[i] = v;
          if (v > maxVal) maxVal = v;
          if (rFirst === -1) rFirst = x;
          rLast = x;
        } else {
          dst[i] = 0;
        }
      }
      if (rFirst !== -1) {
        if (rFirst < nx0) nx0 = rFirst;
        if (rLast > nx1) nx1 = rLast;
        if (y < ny0) ny0 = y;
        ny1 = y;
      }
    }

    const invMix = 1 - mixAmt;
    if (ey0 === 0) {
      for (let x = ex0; x <= ex1; x++) {
        let sumT = src[x + cols], nT = 1;
        if (x > 0)      { sumT += src[x - 1]; nT++; }
        if (x < colsM1) { sumT += src[x + 1]; nT++; }
        const vT = (src[x] * invMix + (sumT / nT) * mixAmt) * keep;
        if (vT > 1e-4) {
          dst[x] = vT;
          if (x < nx0) nx0 = x;
          if (x > nx1) nx1 = x;
          if (0 < ny0) ny0 = 0;
          if (0 > ny1) ny1 = 0;
        } else {
          dst[x] = 0;
        }
      }
    }
    if (ey1 === rowsM1) {
      const bOff = rowsM1 * cols;
      for (let x = ex0; x <= ex1; x++) {
        const iB = bOff + x;
        let sumB = src[iB - cols], nB = 1;
        if (x > 0)      { sumB += src[iB - 1]; nB++; }
        if (x < colsM1) { sumB += src[iB + 1]; nB++; }
        const vB = (src[iB] * invMix + (sumB / nB) * mixAmt) * keep;
        if (vB > 1e-4) {
          dst[iB] = vB;
          if (x < nx0) nx0 = x;
          if (x > nx1) nx1 = x;
          if (rowsM1 < ny0) ny0 = rowsM1;
          if (rowsM1 > ny1) ny1 = rowsM1;
        } else {
          dst[iB] = 0;
        }
      }
    }
    if (ex0 === 0) {
      for (let y = iy0; y <= iy1; y++) {
        const iL = y * cols;
        const vL = (src[iL] * invMix + ((src[iL - cols] + src[iL + cols] + src[iL + 1]) / 3) * mixAmt) * keep;
        if (vL > 1e-4) {
          dst[iL] = vL;
          if (0 < nx0) nx0 = 0;
          if (0 > nx1) nx1 = 0;
          if (y < ny0) ny0 = y;
          if (y > ny1) ny1 = y;
        } else {
          dst[iL] = 0;
        }
      }
    }
    if (ex1 === colsM1) {
      for (let y = iy0; y <= iy1; y++) {
        const iR = y * cols + colsM1;
        const vR = (src[iR] * invMix + ((src[iR - cols] + src[iR + cols] + src[iR - 1]) / 3) * mixAmt) * keep;
        if (vR > 1e-4) {
          dst[iR] = vR;
          if (colsM1 < nx0) nx0 = colsM1;
          if (colsM1 > nx1) nx1 = colsM1;
          if (y < ny0) ny0 = y;
          if (y > ny1) ny1 = y;
        } else {
          dst[iR] = 0;
        }
      }
    }
    dstBox[0] = nx0; dstBox[1] = nx1; dstBox[2] = ny0; dstBox[3] = ny1;
    return maxVal;
  }

  function updateUnifiedPherMap() {
    const _tpm0 = performance.now();
    const pm = world.pherMap;
    if (!pm || !pm.totalDensity) return;
    const cols = world.cols, rows = world.rows;
    const total = cols * rows;
    const tot = pm.totalDensity;
    if (!pm.colMask || pm.colMask.length !== total) pm.colMask = new Uint32Array(total);
    const mask = pm.colMask;
    tot.fill(0);
    mask.fill(0);
    const nCol = colonies.length;
    for (let ci = 0; ci < nCol; ci++) {
      const col = colonies[ci];
      const colBit = ci < 31 ? (1 << ci) : (1 << 31);
      const pR = col.pher;
      const pE = col.pherExit;
      const rb = col._retBox;
      const eb = col._exBox;
      if (rb && eb) {
        const hasR = rb[1] >= rb[0];
        const hasE = !!(pE && eb[1] >= eb[0]);
        if (hasR && hasE) {
          const x0 = rb[0] < eb[0] ? rb[0] : eb[0];
          const x1 = rb[1] > eb[1] ? rb[1] : eb[1];
          const y0 = rb[2] < eb[2] ? rb[2] : eb[2];
          const y1 = rb[3] > eb[3] ? rb[3] : eb[3];
          for (let y = y0; y <= y1; y++) {
            const ro = y * cols;
            for (let x = x0; x <= x1; x++) {
              const i = ro + x;
              const d = pR[i] + pE[i] * 0.45;
              if (d > 0) { tot[i] += d; mask[i] |= colBit; }
            }
          }
        } else if (hasR) {
          const x0 = rb[0], x1 = rb[1], y0 = rb[2], y1 = rb[3];
          for (let y = y0; y <= y1; y++) {
            const ro = y * cols;
            for (let x = x0; x <= x1; x++) {
              const i = ro + x;
              const d = pR[i];
              if (d > 0) { tot[i] += d; mask[i] |= colBit; }
            }
          }
        } else if (hasE) {
          const x0 = eb[0], x1 = eb[1], y0 = eb[2], y1 = eb[3];
          for (let y = y0; y <= y1; y++) {
            const ro = y * cols;
            for (let x = x0; x <= x1; x++) {
              const i = ro + x;
              const d = pE[i] * 0.45;
              if (d > 0) { tot[i] += d; mask[i] |= colBit; }
            }
          }
        }
      } else if (pE) {
        for (let i = 0; i < total; i++) {
          const d = pR[i] + pE[i] * 0.45;
          if (d > 0) { tot[i] += d; mask[i] |= colBit; }
        }
      } else {
        for (let i = 0; i < total; i++) {
          const d = pR[i];
          if (d > 0) { tot[i] += d; mask[i] |= colBit; }
        }
      }
      if (col.alarmActive && col.pherAlarm) {
        const pA = col.pherAlarm;
        const ab = col._alBox;
        if (ab && ab[1] >= ab[0]) {
          const ax0 = ab[0], ax1 = ab[1], ay0 = ab[2], ay1 = ab[3];
          for (let y = ay0; y <= ay1; y++) {
            const ro = y * cols;
            for (let x = ax0; x <= ax1; x++) {
              const i = ro + x;
              const v = pA[i];
              if (v > 0) { tot[i] += v * 0.15; mask[i] |= colBit; }
            }
          }
        } else if (!ab) {
          for (let i = 0; i < total; i++) {
            const v = pA[i];
            if (v > 0) { tot[i] += v * 0.15; mask[i] |= colBit; }
          }
        }
      }
      if (col.helpActive && col.pherHelp) {
        const pH = col.pherHelp;
        const hb = col._hlBox;
        if (hb && hb[1] >= hb[0]) {
          const hx0 = hb[0], hx1 = hb[1], hy0 = hb[2], hy1 = hb[3];
          for (let y = hy0; y <= hy1; y++) {
            const ro = y * cols;
            for (let x = hx0; x <= hx1; x++) {
              const i = ro + x;
              const v = pH[i];
              if (v > 0) { tot[i] += v * 0.15; mask[i] |= colBit; }
            }
          }
        } else if (!hb) {
          for (let i = 0; i < total; i++) {
            const v = pH[i];
            if (v > 0) { tot[i] += v * 0.15; mask[i] |= colBit; }
          }
        }
      }
    }
    S._perf.pherMapMs += performance.now() - _tpm0;
  }
  S.updateUnifiedPherMap = updateUnifiedPherMap;

  // Zero-allocation single-pass own + foreign cross sampler (eliminates 8 closures/ant + redundant 5-tap reads)
  S._crossOwn = 0;
  let _crossForeign = 0;
  function sampleCrossOwnForeign(col, cols, rows, x, y, invScale) {
    const pm = world.pherMap;
    if (!pm || !pm.totalDensity) { S._crossOwn = 0; _crossForeign = 0; return; }
    let xi = x | 0;
    if (xi < 0) xi = 0; else if (xi >= cols) xi = cols - 1;
    let yi = y | 0;
    if (yi < 0) yi = 0; else if (yi >= rows) yi = rows - 1;
    const tot = pm.totalDensity;
    const xm = xi >= 2 ? xi - 2 : 0;
    const xp = xi + 2 < cols ? xi + 2 : cols - 1;
    const ym = yi >= 2 ? yi - 2 : 0;
    const yp = yi + 2 < rows ? yi + 2 : rows - 1;
    const rC = yi * cols;
    const i0 = rC + xi, i1 = rC + xm, i2 = rC + xp, i3 = ym * cols + xi, i4 = yp * cols + xi;
    const t0 = tot[i0], t1 = tot[i1], t2 = tot[i2], t3 = tot[i3], t4 = tot[i4];
    if (t0 <= 0.01 && t1 <= 0.01 && t2 <= 0.01 && t3 <= 0.01 && t4 <= 0.01) {
      S._crossOwn = 0; _crossForeign = 0;
      return;
    }
    const pR = col.pher;
    const pE = col.pherExit;
    const pA = col.alarmActive ? col.pherAlarm : null;
    const pH = col.helpActive ? col.pherHelp : null;
    let o0 = pR[i0], o1 = pR[i1], o2 = pR[i2], o3 = pR[i3], o4 = pR[i4];
    if (pE) {
      o0 += pE[i0] * 0.45; o1 += pE[i1] * 0.45; o2 += pE[i2] * 0.45; o3 += pE[i3] * 0.45; o4 += pE[i4] * 0.45;
    }
    if (pA) {
      o0 += pA[i0] * 0.15; o1 += pA[i1] * 0.15; o2 += pA[i2] * 0.15; o3 += pA[i3] * 0.15; o4 += pA[i4] * 0.15;
    }
    if (pH) {
      o0 += pH[i0] * 0.15; o1 += pH[i1] * 0.15; o2 += pH[i2] * 0.15; o3 += pH[i3] * 0.15; o4 += pH[i4] * 0.15;
    }
    let oMax = o0;
    if (o1 > oMax) oMax = o1;
    if (o2 > oMax) oMax = o2;
    if (o3 > oMax) oMax = o3;
    if (o4 > oMax) oMax = o4;
    const oVal = (o0 * 2.0 + o1 + o2 + o3 + o4) * 0.1 + oMax * 0.4;
    S._crossOwn = oVal > 0.01 ? oVal * invScale : 0;

    let f0 = t0 - o0; if (f0 < 0) f0 = 0;
    let f1 = t1 - o1; if (f1 < 0) f1 = 0;
    let f2 = t2 - o2; if (f2 < 0) f2 = 0;
    let f3 = t3 - o3; if (f3 < 0) f3 = 0;
    let f4 = t4 - o4; if (f4 < 0) f4 = 0;
    let fMax = f0;
    if (f1 > fMax) fMax = f1;
    if (f2 > fMax) fMax = f2;
    if (f3 > fMax) fMax = f3;
    if (f4 > fMax) fMax = f4;
    const fVal = (f0 * 2.0 + f1 + f2 + f3 + f4) * 0.1 + fMax * 0.4;
    _crossForeign = fVal > 0.01 ? fVal * invScale : 0;
  }

  // Per-colony-substep stamp cache for sampleForeignForAvoid (zero-fill O(1) reset, stable state container so S never mutates)
  let _fAvoidStampArr = null;
  let _fAvoidVal = null;
  let _fAvoidOwn = null;
  let _fAvoidStamp = 0;
  let _fAvoidCol = null;
  let _fAvoidLen = 0;
  const _fAvoidState = { arr: null, val: null, own: null, stamp: 0, col: null, len: 0 };
  S._fAvoidState = _fAvoidState;
  function resetForeignAvoidCache(col, cols, rows) {
    const n = cols * rows;
    if (!_fAvoidStampArr || _fAvoidLen !== n) {
      _fAvoidStampArr = new Uint32Array(n);
      _fAvoidVal = new Float32Array(n);
      _fAvoidOwn = new Float32Array(n);
      _fAvoidLen = n;
      _fAvoidStamp = 0;
      _fAvoidState.arr = _fAvoidStampArr;
      _fAvoidState.val = _fAvoidVal;
      _fAvoidState.own = _fAvoidOwn;
      _fAvoidState.len = n;
    }
    _fAvoidStamp++;
    if (_fAvoidStamp >= 0xFFFFFFFE) {
      _fAvoidStampArr.fill(0);
      _fAvoidStamp = 1;
    }
    _fAvoidCol = col;
    _fAvoidState.stamp = _fAvoidStamp;
    _fAvoidState.col = col;
  }
  S.resetForeignAvoidCache = resetForeignAvoidCache;

  // Exact foreign-trail-avoidance sampler using colMask O(1) skip + per-substep cell stamp cache:
  // When no foreign colony has pheromone at any of the 5 cross taps, _crossForeign is guaranteed 0
  // (skipping all 25 Float32Array reads); when no own pheromone is present, reads only totalDensity.
  function sampleForeignForAvoid(col, cols, rows, x, y, invScale, ownBit, foreignMask) {
    const pm = world.pherMap;
    if (!pm || !pm.totalDensity) { S._crossOwn = 0; _crossForeign = 0; return 0; }
    let xi = x | 0;
    if (xi < 0) xi = 0; else if (xi >= cols) xi = cols - 1;
    let yi = y | 0;
    if (yi < 0) yi = 0; else if (yi >= rows) yi = rows - 1;
    const rC = yi * cols;
    const i0 = rC + xi;
    const useCache = (_fAvoidCol === col && _fAvoidLen === cols * rows);
    if (useCache && _fAvoidStampArr[i0] === _fAvoidStamp) {
      S._crossOwn = _fAvoidOwn[i0];
      const v = _fAvoidVal[i0];
      _crossForeign = v;
      return v;
    }
    const xm = xi >= 2 ? xi - 2 : 0;
    const xp = xi + 2 < cols ? xi + 2 : cols - 1;
    const ym = yi >= 2 ? yi - 2 : 0;
    const yp = yi + 2 < rows ? yi + 2 : rows - 1;
    const i1 = rC + xm, i2 = rC + xp, i3 = ym * cols + xi, i4 = yp * cols + xi;
    const mask = pm.colMask;
    const uMask = mask[i0] | mask[i1] | mask[i2] | mask[i3] | mask[i4];
    if ((uMask & foreignMask) === 0) {
      S._crossOwn = 0; _crossForeign = 0;
      if (useCache) { _fAvoidStampArr[i0] = _fAvoidStamp; _fAvoidVal[i0] = 0; _fAvoidOwn[i0] = 0; }
      return 0;
    }
    const tot = pm.totalDensity;
    const t0 = tot[i0], t1 = tot[i1], t2 = tot[i2], t3 = tot[i3], t4 = tot[i4];
    if (t0 <= 0.01 && t1 <= 0.01 && t2 <= 0.01 && t3 <= 0.01 && t4 <= 0.01) {
      S._crossOwn = 0; _crossForeign = 0;
      if (useCache) { _fAvoidStampArr[i0] = _fAvoidStamp; _fAvoidVal[i0] = 0; _fAvoidOwn[i0] = 0; }
      return 0;
    }
    if ((uMask & ownBit) === 0) {
      S._crossOwn = 0;
      let fMax = t0;
      if (t1 > fMax) fMax = t1;
      if (t2 > fMax) fMax = t2;
      if (t3 > fMax) fMax = t3;
      if (t4 > fMax) fMax = t4;
      const fVal = (t0 * 2.0 + t1 + t2 + t3 + t4) * 0.1 + fMax * 0.4;
      const res = fVal > 0.01 ? fVal * invScale : 0;
      _crossForeign = res;
      if (useCache) { _fAvoidStampArr[i0] = _fAvoidStamp; _fAvoidVal[i0] = res; _fAvoidOwn[i0] = 0; }
      return res;
    }
    const pR = col.pher;
    const pE = col.pherExit;
    const pA = col.alarmActive ? col.pherAlarm : null;
    const pH = col.helpActive ? col.pherHelp : null;
    let o0 = pR[i0], o1 = pR[i1], o2 = pR[i2], o3 = pR[i3], o4 = pR[i4];
    if (pE) {
      o0 += pE[i0] * 0.45; o1 += pE[i1] * 0.45; o2 += pE[i2] * 0.45; o3 += pE[i3] * 0.45; o4 += pE[i4] * 0.45;
    }
    if (pA) {
      o0 += pA[i0] * 0.15; o1 += pA[i1] * 0.15; o2 += pA[i2] * 0.15; o3 += pA[i3] * 0.15; o4 += pA[i4] * 0.15;
    }
    if (pH) {
      o0 += pH[i0] * 0.15; o1 += pH[i1] * 0.15; o2 += pH[i2] * 0.15; o3 += pH[i3] * 0.15; o4 += pH[i4] * 0.15;
    }
    let oMax = o0;
    if (o1 > oMax) oMax = o1;
    if (o2 > oMax) oMax = o2;
    if (o3 > oMax) oMax = o3;
    if (o4 > oMax) oMax = o4;
    const oVal = (o0 * 2.0 + o1 + o2 + o3 + o4) * 0.1 + oMax * 0.4;
    const ownRes = oVal > 0.01 ? oVal * invScale : 0;
    S._crossOwn = ownRes;

    let f0 = t0 - o0; if (f0 < 0) f0 = 0;
    let f1 = t1 - o1; if (f1 < 0) f1 = 0;
    let f2 = t2 - o2; if (f2 < 0) f2 = 0;
    let f3 = t3 - o3; if (f3 < 0) f3 = 0;
    let f4 = t4 - o4; if (f4 < 0) f4 = 0;
    let fMax = f0;
    if (f1 > fMax) fMax = f1;
    if (f2 > fMax) fMax = f2;
    if (f3 > fMax) fMax = f3;
    if (f4 > fMax) fMax = f4;
    const fVal = (f0 * 2.0 + f1 + f2 + f3 + f4) * 0.1 + fMax * 0.4;
    const res = fVal > 0.01 ? fVal * invScale : 0;
    _crossForeign = res;
    if (useCache) { _fAvoidStampArr[i0] = _fAvoidStamp; _fAvoidVal[i0] = res; _fAvoidOwn[i0] = ownRes; }
    return res;
  }
  S.sampleForeignForAvoid = sampleForeignForAvoid;

  function pherCrossAt(col, cols, rows, x, y, foreignOnly) {
    const invScale = 1 / Math.max(1.0, S.CFG.sim.trailAvoidNormScale ?? 16.0);
    sampleCrossOwnForeign(col, cols, rows, x, y, invScale);
    return foreignOnly ? _crossForeign : S._crossOwn;
  }

  function foreignPherNormAt(col, cols, rows, x, y) {
    if (colonies.length < 2) return 0;
    return pherCrossAt(col, cols, rows, x, y, true);
  }
  S.foreignPherNormAt = foreignPherNormAt;

  function getColonyLinearRgb(col) {
    const cKey = col.spec.color;
    if (col._rgbLinear && col._rgbKey === cKey) return col._rgbLinear;
    const rgb = S.parseColor(cKey);
    col._rgbKey = cKey;
    col._rgbLinear = rgb;
    return rgb;
  }
  S.getColonyLinearRgb = getColonyLinearRgb;
  let _paAccR = null, _paAccG = null, _paAccB = null, _paAccAl = null;
  function uploadPherAtlas() {
    const _tpu0 = performance.now();
    S._perf.uploadPherAtlasCalls++;
    const cols = world.cols, rows = world.rows;
    const total = cols * rows;
    if (!S.pherMapRgba || S.pherMapRgba.length !== total * 4) S.allocPherTex(cols, rows);
    if (!_paAccR || _paAccR.length !== total) {
      _paAccR = new Float32Array(total);
      _paAccG = new Float32Array(total);
      _paAccB = new Float32Array(total);
      _paAccAl = new Float32Array(total);
    }
    const tot = world.pherMap.totalDensity;
    const mask = world.pherMap.colMask;
    const rgba = S.pherMapRgba;
    const rgba32 = S.pherMapRgba32;
    tot.fill(0);
    if (mask) mask.fill(0);
    rgba32.fill(0);

    const nCol = colonies.length;
    let uX0 = cols, uX1 = -1, uY0 = rows, uY1 = -1;
    let anyAlarmOrHelp = false;
    // First pass: compute global union active bbox across all colonies
    for (let ci = 0; ci < nCol; ci++) {
      const col = colonies[ci];
      const rb = col._retBox;
      if (!rb) { uX0 = 0; uX1 = cols - 1; uY0 = 0; uY1 = rows - 1; }
      else if (rb[1] >= rb[0]) {
        if (rb[0] < uX0) uX0 = rb[0];
        if (rb[1] > uX1) uX1 = rb[1];
        if (rb[2] < uY0) uY0 = rb[2];
        if (rb[3] > uY1) uY1 = rb[3];
      }
      if (col.pherExit) {
        const eb = col._exBox;
        if (!eb) { uX0 = 0; uX1 = cols - 1; uY0 = 0; uY1 = rows - 1; }
        else if (eb[1] >= eb[0]) {
          if (eb[0] < uX0) uX0 = eb[0];
          if (eb[1] > uX1) uX1 = eb[1];
          if (eb[2] < uY0) uY0 = eb[2];
          if (eb[3] > uY1) uY1 = eb[3];
        }
      }
      if (col.alarmActive && col.pherAlarm) {
        anyAlarmOrHelp = true;
        const ab = col._alBox;
        if (!ab) { uX0 = 0; uX1 = cols - 1; uY0 = 0; uY1 = rows - 1; }
        else if (ab[1] >= ab[0]) {
          if (ab[0] < uX0) uX0 = ab[0];
          if (ab[1] > uX1) uX1 = ab[1];
          if (ab[2] < uY0) uY0 = ab[2];
          if (ab[3] > uY1) uY1 = ab[3];
        }
      }
      if (col.helpActive && col.pherHelp) {
        anyAlarmOrHelp = true;
        const hb = col._hlBox;
        if (!hb) { uX0 = 0; uX1 = cols - 1; uY0 = 0; uY1 = rows - 1; }
        else if (hb[1] >= hb[0]) {
          if (hb[0] < uX0) uX0 = hb[0];
          if (hb[1] > uX1) uX1 = hb[1];
          if (hb[2] < uY0) uY0 = hb[2];
          if (hb[3] > uY1) uY1 = hb[3];
        }
      }
    }

    if (uX1 >= uX0 && uY1 >= uY0) {
      const accR = _paAccR, accG = _paAccG, accB = _paAccB, accAl = _paAccAl;
      const fillEndOff = uX1 + 1;
      for (let y = uY0; y <= uY1; y++) {
        const ro = y * cols;
        accR.fill(0, ro + uX0, ro + fillEndOff);
        accG.fill(0, ro + uX0, ro + fillEndOff);
        accB.fill(0, ro + uX0, ro + fillEndOff);
        if (anyAlarmOrHelp) accAl.fill(0, ro + uX0, ro + fillEndOff);
      }

      // Colony-outer boxed accumulation (sequential L1-friendly memory access per colony)
      for (let ci = 0; ci < nCol; ci++) {
        const col = colonies[ci];
        const pR = col.pher;
        const pE = col.pherExit || null;
        const pA = (col.alarmActive && col.pherAlarm) ? col.pherAlarm : null;
        const pH = (col.helpActive && col.pherHelp) ? col.pherHelp : null;
        let cx0 = cols, cx1 = -1, cy0 = rows, cy1 = -1;
        const rb = col._retBox;
        if (!rb) { cx0 = 0; cx1 = cols - 1; cy0 = 0; cy1 = rows - 1; }
        else if (rb[1] >= rb[0]) { cx0 = rb[0]; cx1 = rb[1]; cy0 = rb[2]; cy1 = rb[3]; }
        if (pE) {
          const eb = col._exBox;
          if (!eb) { cx0 = 0; cx1 = cols - 1; cy0 = 0; cy1 = rows - 1; }
          else if (eb[1] >= eb[0]) {
            if (eb[0] < cx0) cx0 = eb[0];
            if (eb[1] > cx1) cx1 = eb[1];
            if (eb[2] < cy0) cy0 = eb[2];
            if (eb[3] > cy1) cy1 = eb[3];
          }
        }
        if (pA) {
          const ab = col._alBox;
          if (!ab) { cx0 = 0; cx1 = cols - 1; cy0 = 0; cy1 = rows - 1; }
          else if (ab[1] >= ab[0]) {
            if (ab[0] < cx0) cx0 = ab[0];
            if (ab[1] > cx1) cx1 = ab[1];
            if (ab[2] < cy0) cy0 = ab[2];
            if (ab[3] > cy1) cy1 = ab[3];
          }
        }
        if (pH) {
          const hb = col._hlBox;
          if (!hb) { cx0 = 0; cx1 = cols - 1; cy0 = 0; cy1 = rows - 1; }
          else if (hb[1] >= hb[0]) {
            if (hb[0] < cx0) cx0 = hb[0];
            if (hb[1] > cx1) cx1 = hb[1];
            if (hb[2] < cy0) cy0 = hb[2];
            if (hb[3] > cy1) cy1 = hb[3];
          }
        }
        if (cx1 < cx0 || cy1 < cy0) continue;

        const rgb = getColonyLinearRgb(col);
        const lum = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
        const rcR = rgb[0] * 0.90, rcG = rgb[1] * 0.90, rcB = rgb[2] * 0.90;
        const ecR = (lum * 0.45 + rgb[0] * 0.55) * 0.44;
        const ecG = (lum * 0.45 + rgb[1] * 0.55) * 0.44;
        const ecB = (lum * 0.45 + rgb[2] * 0.55) * 0.44;
        const colBit = ci < 31 ? (1 << ci) : (1 << 31);

        if (!pA && !pH) {
          for (let y = cy0; y <= cy1; y++) {
            const ro = y * cols;
            for (let x = cx0; x <= cx1; x++) {
              const i = ro + x;
              const rv = pR[i];
              const ev = pE ? pE[i] : 0;
              if (rv === 0 && ev === 0) continue;
              const d = rv + ev * 0.45;
              if (d > 0) {
                tot[i] += d;
                if (mask) mask[i] |= colBit;
              }
              if (rv > 1.0) {
                accR[i] += rcR * rv;
                accG[i] += rcG * rv;
                accB[i] += rcB * rv;
              }
              if (ev > 1.0) {
                accR[i] += ecR * ev;
                accG[i] += ecG * ev;
                accB[i] += ecB * ev;
              }
            }
          }
        } else {
          for (let y = cy0; y <= cy1; y++) {
            const ro = y * cols;
            for (let x = cx0; x <= cx1; x++) {
              const i = ro + x;
              const rv = pR[i];
              const ev = pE ? pE[i] : 0;
              const av = pA ? pA[i] : 0;
              const hv = pH ? pH[i] : 0;
              if (rv === 0 && ev === 0 && av === 0 && hv === 0) continue;
              const d = rv + ev * 0.45 + av * 0.15 + hv * 0.15;
              if (d > 0) {
                tot[i] += d;
                if (mask) mask[i] |= colBit;
              }
              if (rv > 1.0) {
                accR[i] += rcR * rv;
                accG[i] += rcG * rv;
                accB[i] += rcB * rv;
              }
              if (ev > 1.0) {
                accR[i] += ecR * ev;
                accG[i] += ecG * ev;
                accB[i] += ecB * ev;
              }
              let al = accAl[i];
              if (av > al) al = av;
              if (hv > al) al = hv;
              accAl[i] = al;
            }
          }
        }
      }

      if (!anyAlarmOrHelp) {
        for (let y = uY0; y <= uY1; y++) {
          const ro = y * cols;
          for (let x = uX0; x <= uX1; x++) {
            const i = ro + x;
            let rr = accR[i], gg = accG[i], bb = accB[i];
            if (rr === 0 && gg === 0 && bb === 0) continue;
            const maxC = rr > gg ? (rr > bb ? rr : bb) : (gg > bb ? gg : bb);
            if (maxC > 255) {
              const s = 255 / maxC;
              rr *= s; gg *= s; bb *= s;
            }
            const o = i << 2;
            rgba[o] = rr; rgba[o + 1] = gg; rgba[o + 2] = bb; rgba[o + 3] = 0;
          }
        }
      } else {
        for (let y = uY0; y <= uY1; y++) {
          const ro = y * cols;
          for (let x = uX0; x <= uX1; x++) {
            const i = ro + x;
            let rr = accR[i], gg = accG[i], bb = accB[i];
            const al = accAl[i];
            if (rr === 0 && gg === 0 && bb === 0 && al === 0) continue;
            const maxC = rr > gg ? (rr > bb ? rr : bb) : (gg > bb ? gg : bb);
            if (maxC > 255) {
              const s = 255 / maxC;
              rr *= s; gg *= s; bb *= s;
            }
            const o = i << 2;
            rgba[o] = rr; rgba[o + 1] = gg; rgba[o + 2] = bb; rgba[o + 3] = al < 255 ? al : 255;
          }
        }
      }
    }

    S.gl.bindTexture(S.gl.TEXTURE_2D, S.pherMapTex);
    S.gl.pixelStorei(S.gl.UNPACK_ALIGNMENT, 1);
    S.gl.texImage2D(S.gl.TEXTURE_2D, 0, S.gl.RGBA8, cols, rows, 0, S.gl.RGBA, S.gl.UNSIGNED_BYTE, S.pherMapRgba);
    S._perf.pherUploadMs += performance.now() - _tpu0;
  }
  S.uploadPherAtlas = uploadPherAtlas;

  function findLivingColonyById(cid) {
    for (let i = 0; i < colonies.length; i++) {
      const c = colonies[i];
      if (c.id === cid && c.ants.length > 0) return c;
    }
    return null;
  }
  S.findLivingColonyById = findLivingColonyById;

  function stepFoodRegrowAndRelocate(dt, cols, rows, thresh) {
    const foods = world.foods;
    const foodRegrow = S.CFG.sim.foodRegrow;
    const foodMargin = Math.min(6, Math.floor(Math.min(cols, rows) * 0.2));
    const nFoods = foods.length;
    for (let f = nFoods - 1; f >= 0; f--) {
      const fd = foods[f];
      // Naturally-spawned nodes wither after a randomized lifetime (spawner/farm food exempt)
      if (fd.natural) {
        fd.age = (fd.age || 0) + dt;
        if (fd.withering) {
          fd.witherLeft -= dt;
          if (fd.witherLeft <= 0) {
            foods.splice(f, 1);
            if (fd.spawnerId == null) scheduleFoodRespawn();
          }
          continue;
        }
        const lifeMax = Math.max(1, S.CFG.sim.naturalFoodLifeMax);
        if (fd.age >= fd.life) {
          fd.withering = true;
          fd.witherLeft = Math.max(0.5, S.CFG.sim.naturalFoodWitherFade);
          continue;
        }
      }
      if (fd.spawnerId != null) continue; // spawner-linked foods are grown & relocated by stepSpawnersAndFarms
      if (foodRegrow > 0 && fd.amount > 0 && fd.amount < fd.maxAmount) {
        fd.amount = Math.min(fd.maxAmount, fd.amount + foodRegrow * dt);
      }
      if (world.smokeGrid && smokeAt(fd.x, fd.y) > thresh) {
        fd.smokeTime = (fd.smokeTime || 0) + dt;
        if (fd.smokeTime >= 10.0) {
          let bestX = fd.x, bestY = fd.y, bestSm = smokeAt(fd.x, fd.y);
          for (let tries = 0; tries < 48; tries++) {
            const cx = foodMargin + Math.random() * Math.max(1, cols - foodMargin * 2);
            const cy = foodMargin + Math.random() * Math.max(1, rows - foodMargin * 2);
            let tooClose = false;
            for (let ci = 0; ci < colonies.length; ci++) {
              const c = colonies[ci];
              const dx = cx - c.home.x, dy = cy - c.home.y;
              if (dx * dx + dy * dy < 144.0) { tooClose = true; break; }
            }
            if (tooClose) continue;
            const sm = smokeAt(cx, cy);
            if (sm < bestSm) { bestSm = sm; bestX = cx; bestY = cy; }
            if (sm < thresh * 0.85) { bestX = cx; bestY = cy; bestSm = sm; break; }
          }
          if (bestSm < thresh) {
            fd.x = bestX;
            fd.y = bestY;
            fd.smokeTime = 0;
          }
        }
      } else if (fd.smokeTime > 0) {
        fd.smokeTime = Math.max(0, fd.smokeTime - dt * 2);
      }
    }
  }
  S.stepFoodRegrowAndRelocate = stepFoodRegrowAndRelocate;

  function stepColonyPheromones(col, dt, cols, rows) {
    const _tPher0 = performance.now();
    const A = col.spec;
    // 1. Return pheromone (col.pher) — boxed active diffusion
    if (!col._retBox) col._retBox = new Int32Array([0, cols - 1, 0, rows - 1]);
    if (!col._retTmpBox) col._retTmpBox = new Int32Array([cols, -1, rows, -1]);
    const maxRetPher = diffusePherBBox(
      col.pher, col.tmp, col._retBox, col._retTmpBox, cols, rows,
      A.evaporate, A.diffusion, dt
    );
    { const sw = col.pher; col.pher = col.tmp; col.tmp = sw; }
    { const swb = col._retBox; col._retBox = col._retTmpBox; col._retTmpBox = swb; }
    col._hasReturnTrail = (maxRetPher > 1.5);

    // 2. Exit pheromone (col.pherExit) — boxed active diffusion
    if (col.pherExit && col.tmpExit) {
      if (!col._exBox) col._exBox = new Int32Array([0, cols - 1, 0, rows - 1]);
      if (!col._exTmpBox) col._exTmpBox = new Int32Array([cols, -1, rows, -1]);
      diffusePherBBox(
        col.pherExit, col.tmpExit, col._exBox, col._exTmpBox, cols, rows,
        S.CFG.sim.exitEvaporate ?? 0.20,
        S.CFG.sim.exitDiffusion ?? 0.06,
        dt
      );
      { const sw = col.pherExit; col.pherExit = col.tmpExit; col.tmpExit = sw; }
      { const swb = col._exBox; col._exBox = col._exTmpBox; col._exTmpBox = swb; }
    }

    // 3. Alarm pheromone (col.pherAlarm) — boxed active diffusion & active-box 4x4 peak scan
    if (col.alarmActive && col.pherAlarm && col.tmpAlarm) {
      if (!col._alBox) col._alBox = new Int32Array([0, cols - 1, 0, rows - 1]);
      if (!col._alTmpBox) col._alTmpBox = new Int32Array([cols, -1, rows, -1]);
      const maxAl = diffusePherBBox(
        col.pherAlarm, col.tmpAlarm, col._alBox, col._alTmpBox, cols, rows,
        S.CFG.sim.alarmEvaporate ?? 0.14,
        S.CFG.sim.alarmDiffusion ?? 0.08,
        dt
      );
      { const sw = col.pherAlarm; col.pherAlarm = col.tmpAlarm; col.tmpAlarm = sw; }
      { const swb = col._alBox; col._alBox = col._alTmpBox; col._alTmpBox = swb; }
      if (maxAl < 0.25) {
        col.alarmActive = false;
        col._alarmCells = null;
      } else if (maxAl <= 6.0) {
        col._alarmCells = null;
      } else {
        const alGrid = col.pherAlarm;
        const ab = col._alBox;
        const pool = col._alarmPeakPool || (col._alarmPeakPool = []);
        let pCount = 0;
        const byStart = 1 + (Math.max(0, ab[2] - 1) & ~3);
        const byLim = Math.min(rows - 1, ab[3] + 1);
        const bxStart = 1 + (Math.max(0, ab[0] - 1) & ~3);
        const bxLim = Math.min(cols - 1, ab[1] + 1);
        let pMinX = 1e9, pMaxX = -1e9, pMinY = 1e9, pMaxY = -1e9;
        for (let by = byStart; by < byLim; by += 4) {
          const yEnd = Math.min(rows - 1, by + 4);
          for (let bx = bxStart; bx < bxLim; bx += 4) {
            const xEnd = Math.min(cols - 1, bx + 4);
            let bestV = 6.0, bestX = bx, bestY = by;
            for (let y = by; y < yEnd; y++) {
              const ro = y * cols;
              for (let x = bx; x < xEnd; x++) {
                const v = alGrid[ro + x];
                if (v > bestV) { bestV = v; bestX = x; bestY = y; }
              }
            }
            if (bestV > 6.0) {
              const px = bestX + 0.5, py = bestY + 0.5;
              let pk = pool[pCount];
              if (!pk) { pk = { x: px, y: py, v: bestV }; pool[pCount] = pk; }
              else { pk.x = px; pk.y = py; pk.v = bestV; }
              pCount++;
              if (px < pMinX) pMinX = px;
              if (px > pMaxX) pMaxX = px;
              if (py < pMinY) pMinY = py;
              if (py > pMaxY) pMaxY = py;
            }
          }
        }
        pool.length = pCount;
        if (pCount > 16) {
          pool.sort((a, b) => b.v - a.v);
          pool.length = 16;
          pCount = 16;
          pMinX = 1e9; pMaxX = -1e9; pMinY = 1e9; pMaxY = -1e9;
          for (let k = 0; k < 16; k++) {
            const pk = pool[k];
            if (pk.x < pMinX) pMinX = pk.x;
            if (pk.x > pMaxX) pMaxX = pk.x;
            if (pk.y < pMinY) pMinY = pk.y;
            if (pk.y > pMaxY) pMaxY = pk.y;
          }
        }
        col._alarmCells = pCount > 0 ? pool : null;
        col._alPeakMinX = pMinX - 4.0;
        col._alPeakMaxX = pMaxX + 4.0;
        col._alPeakMinY = pMinY - 4.0;
        col._alPeakMaxY = pMaxY + 4.0;
      }
    } else {
      col._alarmCells = null;
    }

    // 4. Help pheromone (col.pherHelp) — boxed active diffusion
    if (col.helpActive && col.pherHelp && col.tmpHelp) {
      if (!col._hlBox) col._hlBox = new Int32Array([0, cols - 1, 0, rows - 1]);
      if (!col._hlTmpBox) col._hlTmpBox = new Int32Array([cols, -1, rows, -1]);
      const maxHelp = diffusePherBBox(
        col.pherHelp, col.tmpHelp, col._hlBox, col._hlTmpBox, cols, rows,
        S.CFG.sim.helpEvaporate ?? 0.16,
        S.CFG.sim.helpDiffusion ?? 0.06,
        dt
      );
      { const sw = col.pherHelp; col.pherHelp = col.tmpHelp; col.tmpHelp = sw; }
      { const swb = col._hlBox; col._hlBox = col._hlTmpBox; col._hlTmpBox = swb; }
      if (maxHelp < 0.25) {
        col.helpActive = false;
      }
    }
    S._perf.pherDiffuseMs += performance.now() - _tPher0;
  }
  S.stepColonyPheromones = stepColonyPheromones;

  function tryCapitalTransfer(col, cols, rows) {
    const maxXfers = Math.max(0, S.CFG.sim.maxCapitalTransfers !== undefined ? S.CFG.sim.maxCapitalTransfers : 2);
    if ((col.capitalTransfers || 0) >= maxXfers) return false;
    if (!world.blockGrid || !world.blockKind || col.blockCells.size === 0) return false;
    const bg = world.blockGrid, bk = world.blockKind;
    const ownerVal = col.index + 1;
    const oldHx = col.home.x, oldHy = col.home.y;

    const oldHomeCells = new Set();
    for (const idx of col.blockCells) {
      const k = bk[idx];
      if (k === 3) {
        const cx = (idx % cols) + 0.5;
        const cy = ((idx / cols) | 0) + 0.5;
        if ((cx - oldHx) * (cx - oldHx) + (cy - oldHy) * (cy - oldHy) <= 4.0) {
          oldHomeCells.add(idx);
        }
      }
    }

    const visited = new Set(oldHomeCells);
    let bestComp = null;
    let bestHubs = null;
    for (const startIdx of col.blockCells) {
      const sk = bk[startIdx];
      if ((sk !== 0 && sk !== 3) || visited.has(startIdx)) continue;
      const comp = [];
      const hubs = [];
      const queue = [startIdx];
      visited.add(startIdx);
      for (let qi = 0; qi < queue.length; qi++) {
        const cur = queue[qi];
        comp.push(cur);
        if (bk[cur] === 3) hubs.push(cur);
        const cx = cur % cols;
        const cy = (cur / cols) | 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= rows) continue;
          const rowOff = ny * cols;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= cols) continue;
            const nIdx = rowOff + nx;
            const nk = bk[nIdx];
            if (bg[nIdx] === ownerVal && (nk === 0 || nk === 3) && !visited.has(nIdx)) {
              visited.add(nIdx);
              queue.push(nIdx);
            }
          }
        }
      }
      if (hubs.length > 0 && comp.length >= 2) {
        if (!bestComp || comp.length > bestComp.length || (comp.length === bestComp.length && hubs.length > bestHubs.length)) {
          bestComp = comp;
          bestHubs = hubs;
        }
      }
    }

    if (!bestComp || !bestHubs || bestHubs.length === 0) return false;

    for (const idx of oldHomeCells) {
      col.blockCells.delete(idx);
      col._colBlockVer = (col._colBlockVer || 0) + 1;
      bg[idx] = 0;
      bk[idx] = 0;
      world.blockHp[idx] = 0;
      world.blockSmokeTime[idx] = 0;
    }

    let sumX = 0, sumY = 0;
    for (let i = 0; i < bestComp.length; i++) {
      sumX += (bestComp[i] % cols);
      sumY += ((bestComp[i] / cols) | 0);
    }
    const centX = sumX / bestComp.length;
    const centY = sumY / bestComp.length;
    let newHub = bestHubs[0], bestD = Infinity;
    for (let i = 0; i < bestHubs.length; i++) {
      const hIdx = bestHubs[i];
      const d = Math.hypot((hIdx % cols) - centX, ((hIdx / cols) | 0) - centY);
      if (d < bestD) { bestD = d; newHub = hIdx; }
    }

    col.home.x = S.clampNum((newHub % cols) + 0.5, 1, Math.max(1, cols - 2));
    col.home.y = S.clampNum(((newHub / cols) | 0) + 0.5, 1, Math.max(1, rows - 2));
    const xferIdx = (col.capitalTransfers || 0) + 1;
    const hpFrac = xferIdx === 1 ? 0.30 : Math.max(0.10, 0.30 / Math.pow(2, xferIdx - 1));
    col.nestHp = Math.max(1, col.maxNestHp * hpFrac);
    col.foodBank = Math.max(0, (col.foodBank || 0) * 0.5);
    col.capitalTransfers = xferIdx;
    S.recomputeColonyHealth(col);
    S.markBlockGridDirty();
    return true;
  }

  function stepColonyDeathsAndRespawns(dt, cols, rows) {
    let colonyDied = false;
    for (let ci = colonies.length - 1; ci >= 0; ci--) {
      const col = colonies[ci];
      const starvedOut = (col.ants.length === 0 && col.foodBank < S.CFG.sim.foodPerAnt);
      let shouldDie = starvedOut;
      if (!shouldDie && col.nestHp <= 0) {
        if (!tryCapitalTransfer(col, cols, rows)) {
          shouldDie = true;
        }
      }
      if (shouldDie) {
        for (let ai = 0; ai < col.ants.length; ai++) col.ants[ai]._dead = true;
        S.clearColonyBlocks(col, true);
        S.clearColonyAggro(col.id);
        // FEATURE 4c: attribute the kill to the last attacking colony when known.
        const killerId = col._lastNestAttackerId;
        const killer = (killerId != null) ? colonies.find((c) => c.id === killerId) : null;
        if (killer && killer.id !== col.id && killer.ants.length > 0) {
          S.pushLiveEvent(killer.name + ' destroyed ' + col.name, S.colColorOf(killer), 'war');
        } else {
          S.pushLiveEvent(col.name + ' was destroyed', S.colColorOf(col), 'death');
        }
        S.recordGenomeHallOfFame(col);
        colonies.splice(ci, 1);
        colonyDied = true;
        scheduleColonyRespawn();
      }
    }
    if (colonyDied) {
      S.reindexColonyBlocks();
      uploadPherAtlas();
      S.updateColonyCapUi();
      if (S.inspector.open) S.refreshInspectorDom(false);
    }

    const respawnCap = getRespawnColonyCap();
    for (let ri = pendingRespawns.length - 1; ri >= 0; ri--) {
      pendingRespawns[ri].remaining -= dt;
      if (pendingRespawns[ri].remaining <= 0) {
        if (colonies.length > respawnCap) {
          _respawnStats.skippedFireAboveCap++;
          pendingRespawns[ri].remaining = Math.max(2.0, Math.min(10.0, S.CFG.sim.colonyRespawnDelay * 0.5));
        } else if (spawnRespawnedColony()) {
          pendingRespawns.splice(ri, 1);
        } else {
          pendingRespawns[ri].remaining = Math.max(2.0, Math.min(10.0, S.CFG.sim.colonyRespawnDelay * 0.5));
        }
      }
    }

    for (let fi = pendingFoodRespawns.length - 1; fi >= 0; fi--) {
      pendingFoodRespawns[fi].remaining -= dt;
      if (pendingFoodRespawns[fi].remaining <= 0) {
        pendingFoodRespawns.splice(fi, 1);
        spawnFood();
      }
    }
  }
  S.stepColonyDeathsAndRespawns = stepColonyDeathsAndRespawns;
})();
