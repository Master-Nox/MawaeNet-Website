/* ==========================================================================
   MawaeNet Sim — structures.js
   Structures workstream: walls, gates, tendrils, hubs, blocks, connectivity, tunneling, building, wall claims & decay.
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;
  if (!S || !S.glOk) return;
  let _unclaimedWallTotal = 0;

  // === HOOK: WORKSTREAM B — TECH STRUCTURES (structures workstream) ===
  // New block kinds (blockKind table; existing kinds 0-3 unchanged):
  //   4 = reinforced wall (fort_reinforced): kind 1 + 3x HP + anti-tunnel cost
  //   5 = trap tile (fort_traps): floor tile; damage+slow enemy ants crossing; chewable
  //   6 = turret cell (fort_turret): LOS-gated auto-attack (own-colony solid like a wall)
  //   7 = watchtower cell (fort_watchtower): own-colony solid + wide alarm relay
  //   8 = one-way gate (fort_oneway): like a gate but foreign ants pass OUTWARD only
  //   9 = decoy beacon cell (fort_decoy): own-colony solid + pheromone lure
  //   10 = smokestack (smoke_stack): own-colony solid + emits smoke into the ink grid
  //   11 = spore emitter (smoke_spore): own-colony solid + spawns local spore clouds
  //   12 = field hatchery (brood_nursery): own-colony solid + broodmother rooting point
  const K_WALL = 1, K_GATE = 2, K_HUB = 3;
  const K_REINF_WALL = 4, K_TRAP = 5, K_TURRET = 6, K_WATCH = 7, K_ONEWAY = 8, K_DECOY = 9, K_SMOKESTACK = 10, K_SPORE_EMITTER = 11, K_HATCHERY = 12;
  const _techOn = (col, node) => !!(col && S.isTechUnlocked && S.isTechUnlocked(col, node));
  // BUILD eligibility must check RESEARCHED only (not physical presence). Using
  // _techOn here would create a build-side deadlock: canBuildTechKind demands a
  // live instance to build another one, so a colony with 0 spore emitters could
  // never build the first. isTechUnlocked keeps the physical gate for EFFECTS
  // (a lost turret disables turret fire) — that is correct and unchanged.
  const _techResearched = (col, node) => !!(col && col.tech && col.tech.unlocked && col.tech.unlocked.has(node));
  function isWallKind(k) { return k === K_WALL || k === K_REINF_WALL || k === K_TURRET || k === K_WATCH || k === K_DECOY || k === K_SMOKESTACK || k === K_SPORE_EMITTER || k === K_HATCHERY; }
  function isGateKind(k) { return k === K_GATE || k === K_ONEWAY; }
  function isSolidStructKind(k) { return isWallKind(k) || isGateKind(k); }

  // Structure placement costs by block kind (tech kinds gated by their node IDs).
  function structureCost(kind) {
    const st = S.CFG.sim.structs;
    if (kind === K_WALL) return S.CFG.sim.wallCostFood;
    if (kind === K_GATE) return S.CFG.sim.gateCostFood;
    if (kind === K_REINF_WALL) return S.CFG.sim.wallCostFood;
    if (kind === K_TRAP) return Math.max(4, Math.round((S.CFG.sim.blockCostFood || 8) * 0.75));
    if (kind === K_TURRET) return st.turretCostFood;
    if (kind === K_WATCH) return st.watchtowerCostFood;
    if (kind === K_ONEWAY) return st.onewayCostFood;
    if (kind === K_DECOY) return st.decoyCostFood;
    if (kind === K_SMOKESTACK) return st.smokestackCostFood;
    if (kind === K_SPORE_EMITTER) return st.sporeEmitterCostFood;
    if (kind === K_HATCHERY) return st.hatcheryCostFood;
    return S.CFG.sim.blockCostFood;
  }
  S.structureCost = structureCost;

  function structureHpForKind(kind) {
    const st = S.CFG.sim.structs;
    if (kind === K_REINF_WALL) return Math.max(1, Math.round((S.CFG.sim.blockHp || 40) * st.reinforcedHpMult));
    if (kind === K_TRAP) return Math.max(1, st.trapHp);
    if (kind === K_TURRET) return Math.max(1, st.turretHp);
    if (kind === K_WATCH) return Math.max(1, st.watchtowerHp);
    if (kind === K_ONEWAY) return Math.max(1, st.onewayHp);
    if (kind === K_DECOY) return Math.max(1, st.decoyHp);
    if (kind === K_SMOKESTACK) return Math.max(1, st.smokestackHp);
    if (kind === K_SPORE_EMITTER) return Math.max(1, st.sporeEmitterHp);
    if (kind === K_HATCHERY) return Math.max(1, st.hatcheryHp);
    return -1; // fall through to existing per-kind HP logic
  }
  S.structureHpForKind = structureHpForKind;

  // Per-colony tech structure registry (field structures, clouds, counters). Lazily created.
  // Physical-presence gate: does this colony still hold a LIVE instance of the
  // structure this tech governs? Used by isTechUnlocked so gating follows the
  // map (fragmented colony loses turrets -> turret tech goes inert), not a
  // stale unlock flag. Returns true for techs with no physical structure
  // (units/economy), and true when the tech state is not yet built (lazy init).
  function techPhysicallyHeld(col, nodeId) {
    if (!col || !nodeId) return true;
    const ts = col._tech;
    if (!ts) return true; // registry not built yet: treat as held (lazy)
    switch (nodeId) {
      case 'fort_turret': return ts.turrets.length > 0;
      case 'fort_watchtower': return ts.watchtowers.length > 0;
      case 'fort_traps': return ts.traps.length > 0;
      case 'fort_oneway': return ts.oneways.length > 0;
      case 'fort_decoy': return ts.decoys.length > 0;
      case 'smoke_stack': return ts.smokestacks.length > 0;
      case 'smoke_spore': return ts.sporeEmitters.length > 0;
      case 'myco_vault': case 'myco_overclock': case 'myco_traplab':
        // The Research Lab is a DEFAULT building (auto-placed at colony start,
        // not a tech node), so the vault family acts while the colony still
        // holds its lab cell. (The old check keyed on the removed myco_lab
        // unlock flag, which was always set — equivalent to no gate; the
        // labCell form also goes inert when the lab cell is destroyed.)
        return !!(col.tech && col.tech.labCell !== null && col.tech.labCell !== undefined);
      default: return true; // unit/economy techs: no physical structure
    }
  }
  S.techPhysicallyHeld = techPhysicallyHeld;

  function getTechState(col) {
    if (!col) return null;
    if (!col._tech) {
      col._tech = {
        turrets: [],        // {idx,x,y,cd,scanT,targetIdx}
        watchtowers: [],    // {idx,x,y,pulseT}
        decoys: [],         // {idx,x,y,pulseT}
        oneways: [],        // {idx,x,y,ux,uy} (ux,uy = outward unit vector)
        traps: [],          // {idx,x,y,hp}
        smokestacks: [],    // {idx,x,y,emitT} — smokestack cells (smoke_stack)
        sporeEmitters: [],  // {idx,x,y,emitT} — spore emitter cells (smoke_spore)
        hatcheries: [],     // {idx,x,y} — field hatchery cells (brood_nursery)
        mortars: [],        // field mortars owned by this colony
        clouds: [],         // spore clouds (owner = this colony)
        labCells: [],       // vaulted-lab cell indices (myco_vault)
        labs: [],           // distinct research lab entities {idx,x,y,vaulted,overclocked,trapped,isVat}
        raidEndedAt: -1,    // sim time when this colony's raid ended (mortar decay anchor)
        counters: { reinf: 0, trap: 0, turret: 0, watch: 0, oneway: 0, decoy: 0 }
      };
    }
    return col._tech;
  }

  // Field structures (acid mortars): NOT block-grid cells. world.fieldMortars[] is the source of truth.
  if (!S.world.fieldMortars) S.world.fieldMortars = [];
  // Spore clouds: lightweight per-cloud circle records (NOT user ink).
  if (!S.world.sporeClouds) S.world.sporeClouds = [];

  let _globalMortarCount = 0;
  function recountFieldStructs() {
    _globalMortarCount = 0;
    const fs = S.world.fieldMortars;
    for (let i = 0; i < fs.length; i++) if (fs[i].kind === 'mortar') _globalMortarCount++;
    return _globalMortarCount;
  }

  // Count own tech structures of a given kind within a colony (cheap scan; capped lists).
  function countTechKind(col, kind) {
    const ts = getTechState(col);
    if (!ts || !S.world.blockKind) return 0;
    const bk = S.world.blockKind;
    let n = 0;
    for (const idx of col.blockCells) if (bk[idx] === kind) n++;
    return n;
  }

  function techCapForKind(col, kind) {
    const st = S.CFG.sim.structs;
    if (kind === K_REINF_WALL) return 999; // wall tier upgrade: no separate cap
    if (kind === K_TRAP) return st.maxTrapsPerColony;
    if (kind === K_TURRET) return st.maxTurretsPerColony;
    if (kind === K_WATCH) return st.maxWatchtowersPerColony;
    if (kind === K_ONEWAY) return st.maxOnewaysPerColony;
    if (kind === K_DECOY) return st.maxDecoysPerColony;
    if (kind === K_SMOKESTACK) return st.maxSmokestacksPerColony;
    if (kind === K_SPORE_EMITTER) return st.maxSporeEmittersPerColony;
    if (kind === K_HATCHERY) return st.maxHatcheriesPerColony;
    return 0;
  }

  // True if the given colony may build this tech kind right now (node unlocked + cap not reached).
  function canBuildTechKind(col, kind) {
    if (!col) return false;
    if (kind === K_REINF_WALL && !_techResearched(col, 'fort_reinforced')) return false;
    if (kind === K_TRAP && !_techResearched(col, 'fort_traps')) return false;
    if (kind === K_TURRET && !_techResearched(col, 'fort_turret')) return false;
    if (kind === K_WATCH && !_techResearched(col, 'fort_watchtower')) return false;
    if (kind === K_ONEWAY && !_techResearched(col, 'fort_oneway')) return false;
    if (kind === K_DECOY && !_techResearched(col, 'fort_decoy')) return false;
    if (kind === K_SMOKESTACK && !_techResearched(col, 'smoke_stack')) return false;
    if (kind === K_SPORE_EMITTER && !_techResearched(col, 'smoke_spore')) return false;
    if (kind === K_HATCHERY && !_techResearched(col, 'brood_nursery')) return false;
    const cap = techCapForKind(col, kind);
    if (cap <= 0) return false;
    return countTechKind(col, kind) < cap;
  }

  // Traps only seed on colony FLOOR cells (owned tendril/hub cells), never on walls/gates.
  function isFloorCellForTrap(col, idx) {
    const bk = S.world.blockKind;
    const k = bk[idx];
    return k === 0 || k === K_HUB;
  }

  // ---------------------------------------------------------------------------
  // Spore clouds (smoke_spore): temporary LOCAL circles breaking turret LOS for cloudLifeSec.
  // NOT user ink — ink is the persistent GPU fluid canvas. Lightweight per-cloud circle array.
  // ---------------------------------------------------------------------------
  function spawnSporeCloud(col, x, y, radiusOverride) {
    if (!col || !S.CFG.sim.structs) return null;
    const st = S.CFG.sim.structs;
    let mine = 0;
    for (let i = 0; i < S.world.sporeClouds.length; i++) {
      const c = S.world.sporeClouds[i];
      if (c.ownerColId === col.id) mine++;
    }
    if (mine >= st.maxClouds) return null;
    const cl = {
      x: S.clampNum(x, 1, Math.max(1, S.world.cols - 1)),
      y: S.clampNum(y, 1, Math.max(1, S.world.rows - 1)),
      r: radiusOverride || st.cloudRadius,
      life: st.cloudLifeSec,
      maxLife: st.cloudLifeSec,
      ownerColId: col.id,
      seed: Math.random() * Math.PI * 2
    };
    S.world.sporeClouds.push(cl);
    return cl;
  }

  // True if (x,y) lies inside any live spore cloud (turret LOS blocker + vision blocker).
  function sporeCloudAt(x, y) {
    const cls = S.world.sporeClouds;
    for (let i = 0; i < cls.length; i++) {
      const c = cls[i];
      const dx = x - c.x, dy = y - c.y;
      if (dx * dx + dy * dy <= c.r * c.r) return c;
    }
    return null;
  }

  function stepSporeClouds(dt) {
    const cls = S.world.sporeClouds;
    for (let i = cls.length - 1; i >= 0; i--) {
      cls[i].life -= dt;
      if (cls[i].life <= 0) cls.splice(i, 1);
    }
  }

  // Padded 4x4 coarse solid-presence acceleration grid (~920 bytes, L1-resident):
  // Marks any 4x4 sim-cell block within 2 sim cells of a user wall, ant wall (kind 1), or gate (kind 2).
  // Allows O(1) rejection in isSolidForAnt, segmentHitsSolidForAnt, and smokeAt for ~85% of open map space.
  S._solidCoarse = null;
  S._solidCoarseW = 0;
  let _solidCoarseH = 0;
  let _solidCoarseCols = 0;
  let _solidCoarseRows = 0;
  S._solidCoarseDirty = true;
  // Tight sim-cell bounding box of ant-built walls (kind === 1) for O(1) tunneling reject
  let _antWallMinX = 1e9, _antWallMaxX = -1, _antWallMinY = 1e9, _antWallMaxY = -1;
  function ensureSolidCoarse() {
    const cols = S.world.cols, rows = S.world.rows;
    if (cols <= 0 || rows <= 0) return;
    const cw = (cols + 3) >> 2, ch = (rows + 3) >> 2;
    if (!S._solidCoarseDirty && S._solidCoarse && _solidCoarseCols === cols && _solidCoarseRows === rows) return;
    if (!S._solidCoarse || S._solidCoarse.length !== cw * ch) {
      S._solidCoarse = new Uint8Array(cw * ch);
    } else {
      S._solidCoarse.fill(0);
    }
    S._solidCoarseW = cw; _solidCoarseH = ch;
    _solidCoarseCols = cols; _solidCoarseRows = rows;
    _antWallMinX = cols; _antWallMaxX = -1; _antWallMinY = rows; _antWallMaxY = -1;
    const sc = S._solidCoarse;
    const cwM1 = cw - 1, chM1 = ch - 1;
    if ((S.antWallCount > 0 || S.antGateCount > 0) && S.world.blockKind) {
      const bk = S.world.blockKind;
      for (let ci = 0; ci < S.colonies.length; ci++) {
        for (const idx of S.colonies[ci].blockCells) {
          const k = bk[idx];
          // HOOK workstream B: wall-like tech kinds (4,6,7,9) join kinds 1/2 in the coarse solid grid.
          if (k !== 1 && k !== 2 && k !== 4 && k !== 6 && k !== 7 && k !== 8 && k !== 9 && k !== 10 && k !== 11 && k !== 12) continue;
          const bx = idx % cols, by = (idx / cols) | 0;
          if (k === 1 || k === 4 || k === 6 || k === 7 || k === 9 || k === 10 || k === 11 || k === 12) {
            if (bx < _antWallMinX) _antWallMinX = bx;
            if (bx > _antWallMaxX) _antWallMaxX = bx;
            if (by < _antWallMinY) _antWallMinY = by;
            if (by > _antWallMaxY) _antWallMaxY = by;
          }
          let x0 = (bx - 2) >> 2; if (x0 < 0) x0 = 0;
          let x1 = (bx + 2) >> 2; if (x1 > cwM1) x1 = cwM1;
          let y0 = (by - 2) >> 2; if (y0 < 0) y0 = 0;
          let y1 = (by + 2) >> 2; if (y1 > chM1) y1 = chM1;
          for (let cy = y0; cy <= y1; cy++) {
            const ro = cy * cw;
            for (let cx = x0; cx <= x1; cx++) sc[ro + cx] = 1;
          }
        }
      }
      if (S.world.neutralCells && S.world.neutralCells.size > 0) {
        for (const idx of S.world.neutralCells) {
          const k = bk[idx];
          if (k !== 1 && k !== 2 && k !== 4 && k !== 6 && k !== 7 && k !== 8 && k !== 9 && k !== 10 && k !== 11 && k !== 12) continue;
          const bx = idx % cols, by = (idx / cols) | 0;
          if (k === 1 || k === 4 || k === 6 || k === 7 || k === 9 || k === 10 || k === 11 || k === 12) {
            if (bx < _antWallMinX) _antWallMinX = bx;
            if (bx > _antWallMaxX) _antWallMaxX = bx;
            if (by < _antWallMinY) _antWallMinY = by;
            if (by > _antWallMaxY) _antWallMaxY = by;
          }
          let x0 = (bx - 2) >> 2; if (x0 < 0) x0 = 0;
          let x1 = (bx + 2) >> 2; if (x1 > cwM1) x1 = cwM1;
          let y0 = (by - 2) >> 2; if (y0 < 0) y0 = 0;
          let y1 = (by + 2) >> 2; if (y1 > chM1) y1 = chM1;
          for (let cy = y0; cy <= y1; cy++) {
            const ro = cy * cw;
            for (let cx = x0; cx <= x1; cx++) sc[ro + cx] = 1;
          }
        }
      }
    }
    if (S.hasWalls && S._wallMaxIx >= S._wallMinIx && S._wallSimScaleX > 0 && S._wallSimScaleY > 0) {
      const invSX = 1 / S._wallSimScaleX;
      const invSY = 1 / S._wallSimScaleY;
      for (let iy = S._wallMinIy; iy <= S._wallMaxIy; iy++) {
        const roW = iy * S.WALL_COLS;
        const sy = iy * invSY;
        let y0 = ((sy - 2) | 0) >> 2; if (y0 < 0) y0 = 0;
        let y1 = ((sy + 3) | 0) >> 2; if (y1 > chM1) y1 = chM1;
        for (let ix = S._wallMinIx; ix <= S._wallMaxIx; ix++) {
          if (S.wallGrid[roW + ix] <= 127) continue;
          const sx = ix * invSX;
          let x0 = ((sx - 2) | 0) >> 2; if (x0 < 0) x0 = 0;
          let x1 = ((sx + 3) | 0) >> 2; if (x1 > cwM1) x1 = cwM1;
          for (let cy = y0; cy <= y1; cy++) {
            const ro = cy * cw;
            for (let cx = x0; cx <= x1; cx++) sc[ro + cx] = 1;
          }
        }
      }
    }
    S._solidCoarseDirty = false;
  }
  S.ensureSolidCoarse = ensureSolidCoarse;

  let _blockCoarseVer = -1, _blockCoarseCols = 0, _blockCoarseRows = 0;
  function ensureBlockCoarse() {
    const cols = S.world.cols, rows = S.world.rows;
    if (cols <= 0 || rows <= 0) return null;
    const ver = S._blockGridVer || 0;
    if (S._blockCoarseMask && _blockCoarseVer === ver && _blockCoarseCols === cols && _blockCoarseRows === rows) {
      return S._blockCoarseMask;
    }
    const cw = (cols + 3) >> 2, ch = (rows + 3) >> 2;
    if (!S._blockCoarseMask || S._blockCoarseMask.length !== cw * ch) {
      S._blockCoarseMask = new Int32Array(cw * ch);
    } else {
      S._blockCoarseMask.fill(0);
    }
    S._blockCoarseW = cw; S._blockCoarseH = ch;
    _blockCoarseVer = ver; _blockCoarseCols = cols; _blockCoarseRows = rows;
    const bm = S._blockCoarseMask;
    const cwM1 = cw - 1, chM1 = ch - 1;
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const col = S.colonies[ci];
      if (col.blockCells.size === 0) continue;
      const bit = ci < 31 ? (1 << ci) : (1 << 31);
      for (const idx of col.blockCells) {
        const bx = idx % cols, by = (idx / cols) | 0;
        let x0 = (bx - 2) >> 2; if (x0 < 0) x0 = 0;
        let x1 = (bx + 2) >> 2; if (x1 > cwM1) x1 = cwM1;
        let y0 = (by - 2) >> 2; if (y0 < 0) y0 = 0;
        let y1 = (by + 2) >> 2; if (y1 > chM1) y1 = chM1;
        for (let cy = y0; cy <= y1; cy++) {
          const ro = cy * cw;
          for (let cx = x0; cx <= x1; cx++) bm[ro + cx] |= bit;
        }
      }
    }
    if (S.world.neutralCells && S.world.neutralCells.size > 0) {
      const bit = 1 << 31;
      for (const idx of S.world.neutralCells) {
        const bx = idx % cols, by = (idx / cols) | 0;
        let x0 = (bx - 2) >> 2; if (x0 < 0) x0 = 0;
        let x1 = (bx + 2) >> 2; if (x1 > cwM1) x1 = cwM1;
        let y0 = (by - 2) >> 2; if (y0 < 0) y0 = 0;
        let y1 = (by + 2) >> 2; if (y1 > chM1) y1 = chM1;
        for (let cy = y0; cy <= y1; cy++) {
          const ro = cy * cw;
          for (let cx = x0; cx <= x1; cx++) bm[ro + cx] |= bit;
        }
      }
    }
    return bm;
  }
  S.ensureBlockCoarse = ensureBlockCoarse;

  // Returns true if sim coordinate (x, y) is solid for an ant belonging to ownerVal (col.index + 1).
  // User walls and ant-built walls (kind 1) block all ants; gates (kind 2) block only foreign ants.
  function isSolidForAnt(x, y, ownerVal) {
    if (!S.hasWalls && S.antWallCount === 0 && S.antGateCount === 0) return false;
    if (S._solidCoarse && !S._solidCoarseDirty && x >= 0 && y >= 0 && x < _solidCoarseCols && y < _solidCoarseRows) {
      if (S._solidCoarse[(((y | 0) >> 2) * S._solidCoarseW) + ((x | 0) >> 2)] === 0) return false;
    }
    if (S.hasWalls && S.wallAtSim(x, y)) return true;
    if ((S.antWallCount > 0 || S.antGateCount > 0) && S.world.blockGrid) {
      const xi = x | 0, yi = y | 0;
      if (xi >= 0 && yi >= 0 && xi < S.world.cols && yi < S.world.rows) {
        const idx = yi * S.world.cols + xi;
        const kind = S.world.blockKind[idx];
        // proj_breach (Breach Charges): a live breach charge suppresses this
        // wall/gate cell's solidity for its window (shock entry), then restores.
        if (_breachCells.length > 0 && (kind === 1 || kind === 2 || kind === 4 || kind === 8)
            && breachOpenAt(idx, S.windowSimTime())) return false;
        // HOOK workstream B: tech structures. Walls-like kinds (1,4,6,7,9) block all ants;
        // gates (2) block foreign ants; one-way gates (8) block foreign INBOUND ants only
        // (friendlies pass both ways, enemies are trapped inside — outward escape stays open).
        if (kind === 1 || kind === 4 || kind === 6 || kind === 7 || kind === 9 || kind === 10 || kind === 11 || kind === 12) return true;
        // One-way gate (8): same solidity as a normal gate for foreign ants (they cannot enter OR
        // exit — friendlies pass both ways, so friendlies exit freely and enemies get trapped).
        if ((kind === 2 || kind === 8) && ownerVal > 0 && S.world.blockGrid[idx] !== ownerVal) return true;
      }
    }
    return false;
  }
  S.isSolidForAnt = isSolidForAnt;

  // Sweep check along a step segment so fast ants cannot tunnel through 1-cell walls or gates.
  function segmentHitsSolidForAnt(x0, y0, x1, y1, ownerVal) {
    if (!S.hasWalls && S.antWallCount === 0 && S.antGateCount === 0) return false;
    const dx = x1 - x0, dy = y1 - y0;
    const d2 = dx * dx + dy * dy;
    if (d2 <= 3.61 && S._solidCoarse && !S._solidCoarseDirty && x0 >= 0 && y0 >= 0 && x0 < _solidCoarseCols && y0 < _solidCoarseRows) {
      if (S._solidCoarse[(((y0 | 0) >> 2) * S._solidCoarseW) + ((x0 | 0) >> 2)] === 0) return false;
    }
    if (isSolidForAnt(x1, y1, ownerVal)) return true;
    if (isSolidForAnt((x0 + x1) * 0.5, (y0 + y1) * 0.5, ownerVal)) return true;
    if (d2 > 0.64) {
      if (isSolidForAnt(x0 + dx * 0.25, y0 + dy * 0.25, ownerVal)) return true;
      if (isSolidForAnt(x0 + dx * 0.75, y0 + dy * 0.75, ownerVal)) return true;
    }
    return false;
  }
  S.segmentHitsSolidForAnt = segmentHitsSolidForAnt;

  function hasAdjacentSameColonyWall(x, y, ownerVal) {
    if (S.antWallCount === 0 || !S.world.blockGrid) return false;
    const cols = S.world.cols, rows = S.world.rows;
    const bg = S.world.blockGrid, bk = S.world.blockKind;
    // HOOK workstream B: wall-like tech kinds (1/4/6/7/9) count as walls for smoke shielding.
    const isW = (k) => k === 1 || k === 4 || k === 6 || k === 7 || k === 9 || k === 10 || k === 11 || k === 12;
    if (x > 0) {
      const i = y * cols + (x - 1);
      if (bg[i] === ownerVal && isW(bk[i])) return true;
    }
    if (x < cols - 1) {
      const i = y * cols + (x + 1);
      if (bg[i] === ownerVal && isW(bk[i])) return true;
    }
    if (y > 0) {
      const i = (y - 1) * cols + x;
      if (bg[i] === ownerVal && isW(bk[i])) return true;
    }
    if (y < rows - 1) {
      const i = (y + 1) * cols + x;
      if (bg[i] === ownerVal && isW(bk[i])) return true;
    }
    return false;
  }

  function countAdjacentSameColonyRingWalls(x, y, ownerVal) {
    if (S.antWallCount === 0 || !S.world.blockGrid) return 0;
    const cols = S.world.cols, rows = S.world.rows;
    const bg = S.world.blockGrid, bk = S.world.blockKind;
    // HOOK workstream B: wall-like tech kinds + gates count for ring adjacency.
    const isW = (k) => k === 1 || k === 4 || k === 6 || k === 7 || k === 9 || k === 10 || k === 11 || k === 2 || k === 8;
    let n = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= rows) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= cols) continue;
        const i = ny * cols + nx;
        if (bg[i] === ownerVal && isW(bk[i])) n++;
      }
    }
    return n;
  }

  function recountStructures() {
    let w = 0, g = 0;
    const bk = S.world.blockKind;
    if (bk) {
      for (const col of S.colonies) {
        for (const idx of col.blockCells) {
          const k = bk[idx];
          if (k === 1 || k === 4 || k === 6 || k === 7 || k === 9 || k === 10 || k === 11 || k === 12) w++;
          else if (k === 2 || k === 8) g++;
        }
      }
      if (S.world.neutralCells && S.world.neutralCells.size > 0) {
        for (const idx of S.world.neutralCells) {
          const k = bk[idx];
          if (k === 1 || k === 4 || k === 6 || k === 7 || k === 9 || k === 10 || k === 11 || k === 12) w++;
          else if (k === 2 || k === 8) g++;
        }
      }
    }
    const wallChanged = (w !== S.antWallCount);
    S.antWallCount = w;
    S.antGateCount = g;
    if (wallChanged) S.wallFlowDirty = true;
    S._solidCoarseDirty = true;
  }
  S.recountStructures = recountStructures;

  function countSameColonyNeighbors(x, y, ownerVal, excludeWalls = false) {
    const cols = S.world.cols, rows = S.world.rows, bg = S.world.blockGrid, bk = S.world.blockKind;
    if (!bg) return 0;
    let count = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= rows) continue;
      const rowOff = ny * cols;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= cols) continue;
        const nIdx = rowOff + nx;
        if (bg[nIdx] === ownerVal && (!excludeWalls || bk[nIdx] !== 1)) count++;
      }
    }
    return count;
  }

  // Counts 8-connected same-colony STRUCTURE neighbors (tendrils kind 0 and hubs kind 3; walls/gates excluded).
  function countSameColonyStructureNeighbors(x, y, ownerVal) {
    const cols = S.world.cols, rows = S.world.rows, bg = S.world.blockGrid, bk = S.world.blockKind;
    if (!bg || !bk) return 0;
    let count = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= rows) continue;
      const rowOff = ny * cols;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= cols) continue;
        const nIdx = rowOff + nx;
        if (bg[nIdx] === ownerVal && (bk[nIdx] === 0 || bk[nIdx] === 3)) count++;
      }
    }
    return count;
  }

  function countColonyStructureCells(col) {
    const bk = S.world.blockKind;
    if (!bk || !col || col.blockCells.size === 0) return 0;
    let n = 0;
    for (const idx of col.blockCells) {
      const k = bk[idx];
      if (k === 0 || k === 3) n++;
    }
    return n;
  }

  function getColonyHubs(col) {
    const hubs = [];
    const bk = S.world.blockKind;
    const cols = S.world.cols;
    if (bk) {
      for (const idx of col.blockCells) {
        if (bk[idx] === 3) {
          hubs.push({ x: idx % cols, y: (idx / cols) | 0, idx });
        }
      }
    }
    return hubs;
  }
  S.getColonyHubs = getColonyHubs;

  function seedTendrilTipsFromHub(col, hx, hy, hubIdx, baseAngle = null, count = 3) {
    if (!col.tendrilTips) col.tendrilTips = [];
    const maxTips = Math.max(1, S.CFG.sim.maxTendrils || 14);
    const startAng = (baseAngle !== null && Number.isFinite(baseAngle)) ? baseAngle : (Math.random() * Math.PI * 2);
    const step = (Math.PI * 2) / Math.max(1, count);
    for (let i = 0; i < count && col.tendrilTips.length < maxTips; i++) {
      const dir = S.wrapAngle(startAng + i * step + (Math.random() - 0.5) * 0.45);
      col.tendrilTips.push({
        x: hx,
        y: hy,
        dirAngle: dir,
        originHubIdx: hubIdx,
        length: 0
      });
    }
  }

  function ensureTendrilTips(col) {
    if (!col.tendrilTips) col.tendrilTips = [];
    const cols = S.world.cols, rows = S.world.rows;
    const bg = S.world.blockGrid, bk = S.world.blockKind;
    const ownerVal = col.index + 1;
    // Prune tips whose anchor cell no longer belongs to this colony's structure
    for (let i = col.tendrilTips.length - 1; i >= 0; i--) {
      const t = col.tendrilTips[i];
      if (t.x < 0 || t.x >= cols || t.y < 0 || t.y >= rows) {
        col.tendrilTips.splice(i, 1);
        continue;
      }
      const idx = t.y * cols + t.x;
      if (bg[idx] !== ownerVal || (bk[idx] !== 0 && bk[idx] !== 3)) {
        col.tendrilTips.splice(i, 1);
      }
    }
    if (col.tendrilTips.length > 0) return;

    // Re-seed from existing hubs first; if none, from outer structure endpoints
    const hubs = getColonyHubs(col);
    const foodAng = getColonyFoodBearing(col);
    if (hubs.length > 0) {
      for (let hi = 0; hi < hubs.length && col.tendrilTips.length < Math.min(4, S.CFG.sim.maxTendrils || 14); hi++) {
        const h = hubs[hi];
        const ang = (hi === 0 && foodAng !== null) ? foodAng : Math.atan2(h.y + 0.5 - col.home.y, h.x + 0.5 - col.home.x);
        seedTendrilTipsFromHub(col, h.x, h.y, h.idx, ang, hi === 0 ? 3 : 2);
      }
    } else if (col.blockCells.size > 0) {
      for (const idx of col.blockCells) {
        if (bk[idx] !== 0 && bk[idx] !== 3) continue;
        const bx = idx % cols, by = (idx / cols) | 0;
        const n = countSameColonyStructureNeighbors(bx, by, ownerVal);
        if (n <= 1) {
          const ang = Math.atan2(by + 0.5 - col.home.y, bx + 0.5 - col.home.x);
          col.tendrilTips.push({ x: bx, y: by, dirAngle: ang, originHubIdx: idx, length: 0 });
          if (col.tendrilTips.length >= 3) break;
        }
      }
    }
  }

  function advanceTendrilTip(col, cell) {
    if (!cell || (cell.kind !== 0 && cell.kind !== 3)) return;
    if (!col.tendrilTips) col.tendrilTips = [];
    const cols = S.world.cols;
    const maxTips = Math.max(1, S.CFG.sim.maxTendrils || 14);
    const nx = cell.x, ny = cell.y;
    const newIdx = ny * cols + nx;

    let tip = (cell.tipRef && col.tendrilTips.includes(cell.tipRef)) ? cell.tipRef : null;
    if (!tip) {
      // Find a tip adjacent to (nx, ny)
      for (let i = 0; i < col.tendrilTips.length; i++) {
        const t = col.tendrilTips[i];
        if (Math.abs(t.x - nx) <= 1 && Math.abs(t.y - ny) <= 1) { tip = t; break; }
      }
    }

    const oldX = tip ? tip.x : Math.floor(col.home.x);
    const oldY = tip ? tip.y : Math.floor(col.home.y);
    const stepAng = Math.atan2(ny - oldY, nx - oldX);

    if (cell.kind === 3) {
      // New hub formed: retire the arriving tip and sprout 2-3 fresh outward tips from this hub
      const baseDir = tip ? S.wrapAngle(tip.dirAngle + S.wrapAngle(stepAng - tip.dirAngle) * 0.5) : stepAng;
      if (tip) {
        const idxInList = col.tendrilTips.indexOf(tip);
        if (idxInList >= 0) col.tendrilTips.splice(idxInList, 1);
      }
      const branchAngles = [0, 1.25, -1.25];
      for (let i = 0; i < branchAngles.length && col.tendrilTips.length < maxTips; i++) {
        col.tendrilTips.push({
          x: nx,
          y: ny,
          dirAngle: S.wrapAngle(baseDir + branchAngles[i] + (Math.random() - 0.5) * 0.35),
          originHubIdx: newIdx,
          length: 0
        });
      }
      return;
    }

    // Tendril cell (kind 0) placed
    if (tip) {
      tip.x = nx;
      tip.y = ny;
      tip.length = (tip.length || 0) + 1;
      tip.dirAngle = S.wrapAngle(tip.dirAngle + S.wrapAngle(stepAng - tip.dirAngle) * 0.45 + (Math.random() - 0.5) * 0.32);
      // Side branching: perpendicular-ish sprout from active tendril tip
      const expandMult = (col.tactics && S.CFG.sim.tacticsEnabled) ? col.tactics.biases.expansionDriveMult : 1.0;
      if (tip.length >= 3 && col.tendrilTips.length < maxTips && Math.random() < S.clampNum((S.CFG.sim.branchChance ?? 0.35) * expandMult, 0.05, 0.85)) {
        const side = Math.random() < 0.5 ? 1 : -1;
        const sideAng = S.wrapAngle(tip.dirAngle + side * (1.05 + Math.random() * 0.55));
        col.tendrilTips.push({
          x: nx,
          y: ny,
          dirAngle: sideAng,
          originHubIdx: tip.originHubIdx,
          length: Math.max(1, Math.floor(tip.length * 0.35))
        });
        col.branchSpawns = (col.branchSpawns || 0) + 1;
      }
    } else if (col.tendrilTips.length < maxTips) {
      const hubs = getColonyHubs(col);
      let origIdx = newIdx;
      let bestD = Infinity;
      for (let i = 0; i < hubs.length; i++) {
        const d = Math.hypot(nx - hubs[i].x, ny - hubs[i].y);
        if (d < bestD) { bestD = d; origIdx = hubs[i].idx; }
      }
      col.tendrilTips.push({ x: nx, y: ny, dirAngle: stepAng, originHubIdx: origIdx, length: 1 });
    }
  }
  S.advanceTendrilTip = advanceTendrilTip;

  // Slime-mold network placement: picks the next 1-cell-wide tendril extension (kind 0) or
  // promotes a tip to a new hub (kind 3) once it reaches hubSpacing from its origin hub.
  function pickTendrilPlacementCell(col, busyA, busyW) {
    ensureTendrilTips(col);
    const cols = S.world.cols, rows = S.world.rows;
    const inkThresh = S.CFG.sim.blockDamageInkThreshold;
    if (!col.tendrilTips || col.tendrilTips.length === 0) {
      // Recovery: if a living colony lost all structure cells (e.g., home hub destroyed in combat/split),
      // re-seed a new home hub (kind 3) near col.home so network growth can resume instead of stalling forever.
      if (col.ants.length > 0 && col.nestHp > 0 && countColonyStructureCells(col) === 0) {
        const hx = S.clampNum(Math.floor(col.home.x), 1, cols - 2);
        const hy = S.clampNum(Math.floor(col.home.y), 1, rows - 2);
        const candidates = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
        for (let ci = 0; ci < candidates.length; ci++) {
          const nx = hx + candidates[ci][0], ny = hy + candidates[ci][1];
          if (nx < 1 || nx >= cols - 1 || ny < 1 || ny >= rows - 1) continue;
          const nIdx = ny * cols + nx;
          if (nIdx === busyA || nIdx === busyW) continue;
          if (!canPlaceBlock(col, nx, ny, 3)) continue;
          const [iu, iv] = S.simToInkUv(nx + 0.5, ny + 0.5);
          if (S.sampleInkUv(iu, iv) > inkThresh) continue;
          return { x: nx, y: ny, kind: 3 };
        }
      }
      col._tendrilNullCount = (col._tendrilNullCount || 0) + 1;
      if (!col._tendrilNullReasons) col._tendrilNullReasons = { noTips: 0, allBlocked: 0 };
      col._tendrilNullReasons.noTips++;
      return null;
    }
    const ownerVal = col.index + 1;
    const hubs = getColonyHubs(col);
    const hubCount = hubs.length;
    const maxHubs = Math.max(1, S.CFG.sim.maxHubs || 6);
    const hubSpacing = Math.max(6, S.CFG.sim.hubSpacing || 18);
    const minOtherHubDist = hubSpacing * 0.72;

    const distToNearestHub = (cx, cy) => {
      if (hubs.length === 0) return Math.hypot(cx + 0.5 - col.home.x, cy + 0.5 - col.home.y);
      let best = Infinity;
      for (let i = 0; i < hubs.length; i++) {
        const d = Math.hypot(cx - hubs[i].x, cy - hubs[i].y);
        if (d < best) best = d;
      }
      return best;
    };

    let best = null;
    let bestScore = Infinity;
    const deadTipIndices = [];

    for (let ti = 0; ti < col.tendrilTips.length; ti++) {
      const tip = col.tendrilTips[ti];
      const tx = tip.x, ty = tip.y;
      const origX = tip.originHubIdx % cols;
      const origY = (tip.originHubIdx / cols) | 0;
      const dTipHub = distToNearestHub(tx, ty);
      const tipAtHub = (S.world.blockKind[ty * cols + tx] === 3);
      // Slight per-tip jitter so multiple branches advance organically while leading tendrils finish hub runs
      const tipBias = Math.random() * 0.55;
      let tipHasValid = false;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = ty + dy;
        if (ny < 1 || ny >= rows - 1) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = tx + dx;
          if (nx < 1 || nx >= cols - 1) continue;
          const nIdx = ny * cols + nx;
          if (nIdx === busyA || nIdx === busyW) continue;
          if (!canPlaceBlock(col, nx, ny, 0)) continue;
          const [iu, iv] = S.simToInkUv(nx + 0.5, ny + 0.5);
          if (S.sampleInkUv(iu, iv) > inkThresh) continue;

          const structNbrs = countSameColonyStructureNeighbors(nx, ny, ownerVal);
          // Enforce thin 1-cell-wide tendrils: strongly prefer 1 neighbor; allow 2 only sparingly; forbid >=3 (no blobs)
          if (structNbrs >= 3) continue;
          if (structNbrs === 2 && !tipAtHub && tip.length > 1) {
            // Allow 2-neighbor turn only if no better option, heavily penalized
          }

          const stepAng = Math.atan2(dy, dx);
          const angDiff = Math.abs(S.wrapAngle(stepAng - tip.dirAngle));
          const ringR = Math.max(4, S.CFG.sim.wallRingRadius);
          const dTipHome = Math.hypot(tx + 0.5 - col.home.x, ty + 0.5 - col.home.y);
          const nearRing = (dTipHome >= ringR - 2.8 && dTipHome <= ringR + 0.8);
          if (angDiff > (nearRing ? Math.PI * 0.88 : Math.PI * 0.68)) continue; // allow sidestep along ring to slip out diagonal corner

          tipHasValid = true;
          const dCandHub = distToNearestHub(nx, ny);
          const outwardDelta = dCandHub - dTipHub;
          const distFromOrigin = Math.hypot(nx - origX, ny - origY);
          const dCandHome = Math.hypot(nx + 0.5 - col.home.x, ny + 0.5 - col.home.y);
          const crossRingBonus = (nearRing && dCandHome > ringR + 0.25) ? -2.2 : 0;

          // Promote to new hub (kind 3) if tip reached hubSpacing from origin hub and is clear of other hubs
          const makeHub = (hubCount < maxHubs && structNbrs === 1 && distFromOrigin >= hubSpacing && dCandHub >= minOtherHubDist);
          const candKind = makeHub ? 3 : 0;

          const nbrPenalty = (structNbrs === 1) ? -4.0 : 2.8;
          const hubBonus = makeHub ? -2.0 : 0;
          // Prefer growing tendrils that are progressing toward their next hub so hubs form cleanly within 600s
          const progressBonus = (hubCount < maxHubs && distFromOrigin > 2 && distFromOrigin < hubSpacing)
            ? -Math.min(distFromOrigin, hubSpacing) * 0.14
            : 0;
          const score = nbrPenalty + angDiff * 1.85 - outwardDelta * 1.5 + hubBonus + progressBonus + crossRingBonus + tipBias + Math.random() * 0.45;
          if (score < bestScore) {
            bestScore = score;
            best = { x: nx, y: ny, kind: candKind, tipRef: tip };
          }
        }
      }
      if (!tipHasValid) deadTipIndices.push(ti);
    }

    // Prune blocked/dead tips so maxTendrils stays available for live branches
    for (let i = deadTipIndices.length - 1; i >= 0; i--) {
      col.tendrilTips.splice(deadTipIndices[i], 1);
    }
    if (!best) {
      col._tendrilNullCount = (col._tendrilNullCount || 0) + 1;
      if (!col._tendrilNullReasons) col._tendrilNullReasons = { noTips: 0, allBlocked: 0 };
      col._tendrilNullReasons.allBlocked++;
    }
    return best;
  }

  function recomputeColonyHealth(col) {
    let sum = 0;
    const hp = S.world.blockHp;
    if (hp) {
      for (const idx of col.blockCells) sum += hp[idx];
    }
    col.health = sum;
    return sum;
  }
  S.recomputeColonyHealth = recomputeColonyHealth;

  function hasFoodAtCell(nx, ny) {
    const foods = S.world.foods;
    if (!foods || foods.length === 0) return false;
    const cx = nx + 0.5, cy = ny + 0.5;
    for (let f = 0; f < foods.length; f++) {
      const fd = foods[f];
      if (fd.amount <= 0) continue;
      const dx = fd.x - cx, dy = fd.y - cy;
      if (dx * dx + dy * dy < 2.25) return true;
    }
    return false;
  }

  // Ordered discrete 8-connected midpoint perimeter ring of sim cells around colony home at radius wallRingRadius.
  function getColonyWallRing(col) {
    const cols = S.world.cols, rows = S.world.rows;
    const R = Math.max(4, Math.round(S.CFG.sim.wallRingRadius));
    const cx = Math.floor(col.home.x);
    const cy = Math.floor(col.home.y);
    const key = `${cx},${cy},${R},${cols},${rows}`;
    if (col._wallRingKey === key && col._wallRing) return col._wallRing;
    const hx = col.home.x, hy = col.home.y;
    const seen = new Set();
    const ring = [];
    const addPt = (nx, ny) => {
      if (nx < 1 || nx >= cols - 1 || ny < 1 || ny >= rows - 1) return;
      const idx = ny * cols + nx;
      if (seen.has(idx)) return;
      seen.add(idx);
      const cellAng = Math.atan2(ny + 0.5 - hy, nx + 0.5 - hx);
      ring.push({ x: nx, y: ny, idx, ang: cellAng });
    };
    // Classic 8-connected midpoint circle (1 cell thick, no L-elbows)
    let x = R, y = 0, err = 1 - R;
    while (x >= y) {
      addPt(cx + x, cy + y); addPt(cx + y, cy + x);
      addPt(cx - y, cy + x); addPt(cx - x, cy + y);
      addPt(cx - x, cy - y); addPt(cx - y, cy - x);
      addPt(cx + y, cy - x); addPt(cx + x, cy - y);
      y++;
      if (err < 0) {
        err += 2 * y + 1;
      } else {
        x--;
        err += 2 * (y - x) + 1;
      }
    }
    ring.sort((a, b) => a.ang - b.ang);
    col._wallRingKey = key;
    col._wallRing = ring;
    return ring;
  }
  S.getColonyWallRing = getColonyWallRing;

  // ---- Farm enclosure perimeter (territory defense) ----
  // The home wall ring only covers radius wallRingRadius (~11); farms picked at radius up to 13
  // (farms.js pickFarmPlacementCell) sit outside it, undefended. This computes a 1-cell-thick
  // rectangular enclosure ring just OUTSIDE each farm's footprint — O(perimeter) per farm, never
  // a world scan. For the default 4x3 farm with a fractional center the floor/ceil footprint spans
  // 5x4 cells, so the ring is 22 cells (not ~18). Cells shared with the main home ring are dropped
  // (no double enclosure); farmEnclosureInBounds keeps only farms inside wallMaxDist of home
  // (wallMaxDist=28 already exceeds the farm placement radius, so this is just a guard).
  function getFarmEnclosureRing(farm) {
    if (!farm || !S.world.blockGrid) return [];
    const cols = S.world.cols, rows = S.world.rows;
    const w = farm.w | 0, h = farm.h | 0;
    if (w <= 0 || h <= 0) return [];
    // Cell range covered by the footprint: [cx-w/2, cx+w/2) x [cy-h/2, cy+h/2).
    const cx = farm.x, cy = farm.y;
    const x0 = Math.floor(cx - w / 2), x1 = Math.ceil(cx + w / 2) - 1;
    const y0 = Math.floor(cy - h / 2), y1 = Math.ceil(cy + h / 2) - 1;
    const ring = [];
    const seen = new Set();
    const add = (nx, ny) => {
      if (nx < 1 || nx >= cols - 1 || ny < 1 || ny >= rows - 1) return;
      const idx = ny * cols + nx;
      if (seen.has(idx)) return;
      seen.add(idx);
      ring.push({ x: nx, y: ny, idx });
    };
    for (let nx = x0 - 1; nx <= x1 + 1; nx++) { add(nx, y0 - 1); add(nx, y1 + 1); }
    for (let ny = y0; ny <= y1; ny++) { add(x0 - 1, ny); add(x1 + 1, ny); }
    return ring;
  }
  S.getFarmEnclosureRing = getFarmEnclosureRing;

  // Distance guard for enclosure placement: enclosures only make sense while the farm stays
  // inside the wall-build radius (wallMaxDist from home). Farms placed at radius ~13 pass easily.
  function farmEnclosureInBounds(col, farm) {
    const maxR = Math.max(S.CFG.sim.wallMaxDist || 28, (S.CFG.sim.wallRingRadius || 11) + 1.5);
    const d = Math.hypot(farm.x - col.home.x, farm.y - col.home.y);
    return d <= maxR;
  }

  // True if this farm is exposed enough to deserve its own enclosure: the plot or its
  // enclosure ring reaches the home ring or beyond. Farms fully inside the home ring are
  // already protected by it and are skipped (no double enclosure).
  function farmNeedsEnclosure(col, farm) {
    const ringR = S.CFG.sim.wallRingRadius || 11;
    const dHome = Math.hypot(farm.x - col.home.x, farm.y - col.home.y);
    return dHome > ringR - (Math.max(farm.w, farm.h) / 2 + 1.0);
  }

  // Pick a wall cell (kind 1, fortifyType 'farm') on the enclosure ring of an exposed farm.
  // O(farms * perimeter) ~ 22 cells per farm (4x3); never scans the world. Cells already on the
  // main home ring are skipped (no double enclosure). Prefers contiguous growth next to
  // existing owned enclosure walls.
  function pickFarmWallCell(col, busyA = -1, busyW = -1) {
    if (S.CFG.sim.farmWallEnabled === false) return null;
    if (!S.world.blockGrid || !S.world.blockKind) return null;
    const cols = S.world.cols, rows = S.world.rows;
    const bg = S.world.blockGrid, bk = S.world.blockKind;
    const ownerVal = col.index + 1;
    const inkThresh = S.CFG.sim.blockDamageInkThreshold;
    const farms = (col._ownedFarms && col._ownedFarms.length) ? col._ownedFarms : S.world.farms;
    if (!farms || farms.length === 0) return null;
    const mainRing = getColonyWallRing(col);
    const mainRingSet = new Set();
    for (let i = 0; i < mainRing.length; i++) mainRingSet.add(mainRing[i].idx);
    let best = null, bestScore = Infinity;
    for (let fi = 0; fi < farms.length; fi++) {
      const fm = farms[fi];
      if (fm.ownerColId !== col.id) continue;
      if (!farmNeedsEnclosure(col, fm)) continue;
      if (!farmEnclosureInBounds(col, fm)) continue;
      const ring = getFarmEnclosureRing(fm);
      const dHome = Math.hypot(fm.x - col.home.x, fm.y - col.home.y);
      for (let i = 0; i < ring.length; i++) {
        const c = ring[i];
        if (mainRingSet.has(c.idx)) continue;   // already on the home ring — no double enclosure
        if (bg[c.idx] === ownerVal) continue;   // already owned (wall/gate/tendril)
        if (c.idx === busyA || c.idx === busyW) continue;
        // Do not re-wall a cell reserved for a pending gate (same pattern as the main ring path)
        if (col.pendingGateTarget && c.x === col.pendingGateTarget.x && c.y === col.pendingGateTarget.y) continue;
        if (!canPlaceBlock(col, c.x, c.y, 1)) continue;
        const [iu, iv] = S.simToInkUv(c.x + 0.5, c.y + 0.5);
        if (S.sampleInkUv(iu, iv) > inkThresh) continue;
        // Prefer contiguous growth: count owned wall/gate neighbors on this ring
        let adjOwn = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = c.y + dy;
          if (ny < 0 || ny >= rows) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = c.x + dx;
            if (nx < 0 || nx >= cols) continue;
            const nIdx = ny * cols + nx;
            if (bg[nIdx] === ownerVal && (bk[nIdx] === 1 || bk[nIdx] === 2)) adjOwn++;
          }
        }
        const sc = -adjOwn * 2.0 + dHome * 0.02 + Math.random() * 0.3;
        if (sc < bestScore) {
          bestScore = sc;
          best = { x: c.x, y: c.y, kind: 1, fortifyType: 'farm', farmId: fm.id };
        }
      }
    }
    return best;
  }
  S.pickFarmWallCell = pickFarmWallCell;

  // Pick a gate cell (kind 2, fortifyType 'farm') for an enclosed farm cluster: once a farm's
  // enclosure ring has >= 4 owned wall cells and no gate yet, convert the wall cell facing the
  // colony home into a gate (isWallToGate path in placeBlockCell). Gates are color-restricted
  // (foreign ants blocked, own ants pass) so tending workers still reach the farm.
  function pickFarmGateCell(col, busyA = -1, busyW = -1) {
    if (S.CFG.sim.farmWallEnabled === false) return null;
    if (!S.world.blockGrid || !S.world.blockKind) return null;
    const cols = S.world.cols;
    const bg = S.world.blockGrid, bk = S.world.blockKind;
    const ownerVal = col.index + 1;
    const minWalls = 4;
    const farms = (col._ownedFarms && col._ownedFarms.length) ? col._ownedFarms : S.world.farms;
    if (!farms || farms.length === 0) return null;
    for (let fi = 0; fi < farms.length; fi++) {
      const fm = farms[fi];
      if (fm.ownerColId !== col.id) continue;
      if (!farmNeedsEnclosure(col, fm)) continue;
      if (!farmEnclosureInBounds(col, fm)) continue;
      const ring = getFarmEnclosureRing(fm);
      const wallCells = [];
      let hasGate = false;
      for (let i = 0; i < ring.length; i++) {
        const c = ring[i];
        if (bg[c.idx] === ownerVal && bk[c.idx] === 1) wallCells.push(c);
        else if (bg[c.idx] === ownerVal && bk[c.idx] === 2) hasGate = true;
      }
      if (hasGate || wallCells.length < minWalls) continue;
      // Gate facing the colony home: rank wall cells by bearing from the farm center
      const fAng = Math.atan2(col.home.y - fm.y, col.home.x - fm.x);
      wallCells.sort((a, b) => {
        const da = Math.abs(S.wrapAngle(Math.atan2(a.y + 0.5 - fm.y, a.x + 0.5 - fm.x) - fAng));
        const db = Math.abs(S.wrapAngle(Math.atan2(b.y + 0.5 - fm.y, b.x + 0.5 - fm.x) - fAng));
        return da - db;
      });
      for (let i = 0; i < wallCells.length; i++) {
        const c = wallCells[i];
        if (c.idx === busyA || c.idx === busyW) continue;
        if (!canPlaceBlock(col, c.x, c.y, 2)) continue;
        // Same ink guard as pickFarmWallCell: don't convert a wall under dense drawn ink
        const [iu, iv] = S.simToInkUv(c.x + 0.5, c.y + 0.5);
        if (S.sampleInkUv(iu, iv) > S.CFG.sim.blockDamageInkThreshold) continue;
        return { x: c.x, y: c.y, kind: 2, fortifyType: 'farm', farmId: fm.id };
      }
    }
    return null;
  }
  S.pickFarmGateCell = pickFarmGateCell;

  // Summary of a colony's perimeter wall ring: total cells, owned walls/gates on ring,
  // open placeable cells (not under dense drawn ink), and coverage fraction [0..1].
  function getWallRingStats(col) {
    const ring = getColonyWallRing(col);
    const ringLen = ring.length;
    const bg = S.world.blockGrid;
    const bk = S.world.blockKind;
    const ownerVal = col.index + 1;
    const inkThresh = S.CFG.sim.blockDamageInkThreshold;
    let ringOwn = 0;
    let ringOpenPlaceable = 0;
    if (bg && bk) {
      for (let i = 0; i < ringLen; i++) {
        const c = ring[i];
        // HOOK workstream B: wall-like tech kinds count as ring occupancy (no re-wall over them).
        if (bg[c.idx] === ownerVal && (bk[c.idx] === 1 || bk[c.idx] === 2 || bk[c.idx] === 4 || bk[c.idx] === 6 || bk[c.idx] === 7 || bk[c.idx] === 8 || bk[c.idx] === 9)) {
          ringOwn++;
        } else if (canPlaceBlock(col, c.x, c.y, 1)) {
          ringOpenPlaceable++;
        }
      }
    }
    const coverage = ringLen > 0 ? ringOwn / ringLen : 1;
    return { ringLen, ringOwn, ringOpenPlaceable, coverage };
  }

  // Discrete 8-connected midpoint circle around a satellite hub cell (hx, hy).
  function getHubWallRing(hx, hy, radius) {
    const cols = S.world.cols, rows = S.world.rows;
    const R = S.clampNum(Math.round(radius || S.CFG.sim.hubWallRadius || 4), 3, 6);
    const seen = new Set();
    const ring = [];
    const cx = hx | 0, cy = hy | 0;
    const addPt = (nx, ny) => {
      if (nx < 1 || nx >= cols - 1 || ny < 1 || ny >= rows - 1) return;
      const idx = ny * cols + nx;
      if (seen.has(idx)) return;
      seen.add(idx);
      const cellAng = Math.atan2(ny - cy, nx - cx);
      ring.push({ x: nx, y: ny, idx, ang: cellAng });
    };
    let x = R, y = 0, err = 1 - R;
    while (x >= y) {
      addPt(cx + x, cy + y); addPt(cx + y, cy + x);
      addPt(cx - y, cy + x); addPt(cx - x, cy + y);
      addPt(cx - x, cy - y); addPt(cx - y, cy - x);
      addPt(cx + y, cy - x); addPt(cx + x, cy - y);
      y++;
      if (err < 0) err += 2 * y + 1;
      else { x--; err += 2 * (y - x) + 1; }
    }
    ring.sort((a, b) => a.ang - b.ang);
    return ring;
  }

  function isAmpleFoodForFortify(col, antsDeclining = false) {
    if (!col) return false;
    const thresh = Math.max(1, S.CFG.sim.ampleFoodThreshold ?? 40);
    if (col.foodBank < thresh) return false;
    if (antsDeclining || S.isColonyPopDeclining30s(col)) return false;
    return true;
  }

  function getFortificationStats(col) {
    const cols = S.world.cols, rows = S.world.rows;
    const bg = S.world.blockGrid, bk = S.world.blockKind;
    const ownerVal = col.index + 1;
    const mainRing = getColonyWallRing(col);
    const mainRingSet = new Set();
    let mainRingWalls = 0;
    for (let i = 0; i < mainRing.length; i++) {
      mainRingSet.add(mainRing[i].idx);
      if (bg && bk && bg[mainRing[i].idx] === ownerVal && bk[mainRing[i].idx] === 1) mainRingWalls++;
    }
    const hubR = S.clampNum(Math.round(S.CFG.sim.hubWallRadius || 4), 3, 6);
    const hubs = getColonyHubs(col);
    const satHubs = [];
    const hubRingSet = new Set();
    const perHub = [];
    let hubWalls = 0;
    for (let hi = 0; hi < hubs.length; hi++) {
      const h = hubs[hi];
      const dHome = Math.hypot(h.x + 0.5 - col.home.x, h.y + 0.5 - col.home.y);
      if (dHome <= 4.0) continue;
      satHubs.push(h);
      const hRing = getHubWallRing(h.x, h.y, hubR);
      let wc = 0;
      for (let i = 0; i < hRing.length; i++) {
        const idx = hRing[i].idx;
        hubRingSet.add(idx);
        if (bg && bk && bg[idx] === ownerVal && bk[idx] === 1) wc++;
      }
      hubWalls += wc;
      perHub.push({ x: h.x, y: h.y, wallCount: wc, ringLen: hRing.length });
    }
    let branchWalls = 0;
    if (bg && bk) {
      for (const idx of col.blockCells) {
        if (bk[idx] !== 1) continue;
        if (mainRingSet.has(idx) || hubRingSet.has(idx)) continue;
        const bx = idx % cols, by = (idx / cols) | 0;
        const dHome = Math.hypot(bx + 0.5 - col.home.x, by + 0.5 - col.home.y);
        if (dHome <= (S.CFG.sim.wallRingRadius || 11) + 1.5) continue;
        // Orthogonally adjacent to own tendril cell (kind 0)
        const adjTendril =
          (bx > 0 && bg[idx - 1] === ownerVal && bk[idx - 1] === 0) ||
          (bx < cols - 1 && bg[idx + 1] === ownerVal && bk[idx + 1] === 0) ||
          (by > 0 && bg[idx - cols] === ownerVal && bk[idx - cols] === 0) ||
          (by < rows - 1 && bg[idx + cols] === ownerVal && bk[idx + cols] === 0);
        if (adjTendril) branchWalls++;
      }
    }
    return {
      mainRingWalls,
      hubWalls,
      branchWalls,
      satelliteHubs: satHubs.length,
      perHub,
      hubWallsBuilt: col.hubWallsBuilt || 0,
      branchWallsBuilt: col.branchWallsBuilt || 0,
      threatWallsBuilt: col.threatWallsBuilt || 0,
      chokepointWallsBuilt: col.chokepointWallsBuilt || 0,
      farmWallsBuilt: col.farmWallsBuilt || 0,
      farmGatesBuilt: col.farmGatesBuilt || 0,
      ampleFood: isAmpleFoodForFortify(col, false)
    };
  }
  S.getFortificationStats = getFortificationStats;

  // Intelligent contextual wall placement (beyond ring/circle presets):
  // 1. Threat-facing walls: reinforce the windward/exposed side of tendrils, hubs, or home when smoke/ink is high.
  // 2. Chokepoint walls: narrow gaps between own structures near an existing gate to funnel traffic through gates.
  // Never blocks own ant traversal of tendrils, hubs, or gates.
  function pickContextualWallCell(col, busyA = -1, busyW = -1, threatOnly = false) {
    if (!S.world.blockGrid || !S.world.blockKind || col.blockCells.size === 0) return null;
    const cols = S.world.cols, rows = S.world.rows;
    const bg = S.world.blockGrid, bk = S.world.blockKind;
    const ownerVal = col.index + 1;
    const inkThresh = S.CFG.sim.blockDamageInkThreshold;
    const threatSmokeThresh = S.CFG.sim.wallThreatSmokeThresh ?? 0.45;
    const threatInkThresh = S.CFG.sim.wallThreatInkThresh ?? 0.22;
    const hubs = getColonyHubs(col);

    // Collect gates for clearance checks & chokepoint funneling
    const gates = [];
    for (const idx of col.blockCells) {
      if (bk[idx] === 2) gates.push({ x: idx % cols, y: (idx / cols) | 0 });
    }

    const nearGate = (x, y) => {
      for (let i = 0; i < gates.length; i++) {
        if (Math.abs(x - gates[i].x) <= 1 && Math.abs(y - gates[i].y) <= 1) return true;
      }
      return false;
    };
    const nearHubCore = (x, y) => {
      const dH2 = (x + 0.5 - col.home.x) * (x + 0.5 - col.home.x) + (y + 0.5 - col.home.y) * (y + 0.5 - col.home.y);
      if (dH2 <= 4.0) return true;
      for (let i = 0; i < hubs.length; i++) {
        const dx = x - hubs[i].x, dy = y - hubs[i].y;
        if (dx * dx + dy * dy <= 2.25) return true;
      }
      return false;
    };

    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const seen = new Set();
    let bestThreat = null, bestThreatScore = Infinity;
    let bestChoke = null, bestChokeScore = Infinity;

    // Subsample if colony has many blocks to keep O(small)
    const stride = col.blockCells.size > 96 ? Math.ceil(col.blockCells.size / 96) : 1;
    let stepIdx = 0;
    for (const idx of col.blockCells) {
      if ((stepIdx++ % stride) !== 0) continue;
      const k = bk[idx];
      if (k !== 0 && k !== 3 && k !== 1) continue;
      const bx = idx % cols, by = (idx / cols) | 0;

      for (let di = 0; di < 4; di++) {
        const dx = dirs[di][0], dy = dirs[di][1];
        const nx = bx + dx, ny = by + dy;
        if (nx < 1 || nx >= cols - 1 || ny < 1 || ny >= rows - 1) continue;
        const nIdx = ny * cols + nx;
        if (seen.has(nIdx) || nIdx === busyA || nIdx === busyW) continue;
        seen.add(nIdx);
        if (bg[nIdx] !== 0) continue;
        if (!canPlaceBlock(col, nx, ny, 1)) continue;
        if (nearGate(nx, ny) || nearHubCore(nx, ny)) continue;

        const [iu0, iv0] = S.simToInkUv(nx + 0.5, ny + 0.5);
        const inkHere = S.sampleInkUv(iu0, iv0);
        if (inkHere > inkThresh) continue;

        // Count orthogonal own tendril/hub neighbors (never plug tight corridors or 3-sided pockets)
        let orthoStruct = 0, orthoWall = 0;
        if (bg[nIdx - 1] === ownerVal) { if (bk[nIdx - 1] === 1) orthoWall++; else if (bk[nIdx - 1] === 0 || bk[nIdx - 1] === 3) orthoStruct++; }
        if (bg[nIdx + 1] === ownerVal) { if (bk[nIdx + 1] === 1) orthoWall++; else if (bk[nIdx + 1] === 0 || bk[nIdx + 1] === 3) orthoStruct++; }
        if (bg[nIdx - cols] === ownerVal) { if (bk[nIdx - cols] === 1) orthoWall++; else if (bk[nIdx - cols] === 0 || bk[nIdx - cols] === 3) orthoStruct++; }
        if (bg[nIdx + cols] === ownerVal) { if (bk[nIdx + cols] === 1) orthoWall++; else if (bk[nIdx + cols] === 0 || bk[nIdx + cols] === 3) orthoStruct++; }
        if (orthoStruct > 2) continue;

        // 1. Threat-facing check (adjacent to tendril, hub, or existing threat wall, facing high smoke or drawn ink outward)
        if (k === 0 || k === 3 || k === 1) {
          const sx1 = S.clampNum(nx + 0.5 + dx * 2.5, 1, cols - 2);
          const sy1 = S.clampNum(ny + 0.5 + dy * 2.5, 1, rows - 2);
          const sx2 = S.clampNum(nx + 0.5 + dx * 4.5, 1, cols - 2);
          const sy2 = S.clampNum(ny + 0.5 + dy * 4.5, 1, rows - 2);
          const [iu1, iv1] = S.simToInkUv(sx1, sy1);
          const [iu2, iv2] = S.simToInkUv(sx2, sy2);
          const outInk = Math.max(S.sampleInkUv(iu1, iv1), S.sampleInkUv(iu2, iv2));
          const outSmoke = Math.max(S.smokeAt(sx1, sy1, ownerVal), S.smokeAt(sx2, sy2, ownerVal));
          if (outInk >= threatInkThresh || outSmoke >= threatSmokeThresh) {
            // Prefer cells directly shielding tendrils/hubs, or extending a thin shield wall (<=2 ortho walls)
            if (k !== 1 || orthoWall <= 2) {
              const structBonus = (k === 0 || k === 3) ? -1.2 : 0;
              const sc = -(outInk * 6.5 + outSmoke * 3.5) + structBonus - orthoWall * 0.6 + Math.random() * 0.15;
              if (sc < bestThreatScore) {
                bestThreatScore = sc;
                bestThreat = { x: nx, y: ny, kind: 1, fortifyType: 'threat' };
              }
            }
          }
        }

        // 2. Chokepoint check: narrow 1-3 cell gap between own walls/structures near an existing gate
        if (!threatOnly && gates.length > 0 && orthoStruct <= 1 && orthoWall <= 2) {
          let closeToGate = false;
          for (let gi = 0; gi < gates.length; gi++) {
            const gdx = nx - gates[gi].x, gdy = ny - gates[gi].y;
            const gd2 = gdx * gdx + gdy * gdy;
            if (gd2 > 4.0 && gd2 <= 64.0) { closeToGate = true; break; }
          }
          if (closeToGate) {
            const ownAt = (x, y) => (x >= 0 && x < cols && y >= 0 && y < rows && bg[y * cols + x] === ownerVal && (bk[y * cols + x] === 1 || bk[y * cols + x] === 0));
            const pinchH = (ownAt(nx - 1, ny) || ownAt(nx - 2, ny)) && (ownAt(nx + 1, ny) || ownAt(nx + 2, ny));
            const pinchV = (ownAt(nx, ny - 1) || ownAt(nx, ny - 2)) && (ownAt(nx, ny + 1) || ownAt(nx, ny + 2));
            if (pinchH !== pinchV) {
              const sc = -orthoWall * 1.4 + Math.random() * 0.25;
              if (sc < bestChokeScore) {
                bestChokeScore = sc;
                bestChoke = { x: nx, y: ny, kind: 1, fortifyType: 'chokepoint' };
              }
            }
          }
        }
      }
    }
    return bestThreat || (threatOnly ? null : bestChoke);
  }
  S.pickContextualWallCell = pickContextualWallCell;

  // Pick a satellite-hub wall-circle cell or branch-shelter wall cell when food is ample.
  function pickFortificationWallCell(col, busyA = -1, busyW = -1) {
    if (!S.world.blockGrid || !S.world.blockKind) return null;
    const cols = S.world.cols, rows = S.world.rows;
    const bg = S.world.blockGrid, bk = S.world.blockKind;
    const ownerVal = col.index + 1;
    const inkThresh = S.CFG.sim.blockDamageInkThreshold;
    const hubR = S.clampNum(Math.round(S.CFG.sim.hubWallRadius || 4), 3, 6);
    const hubs = getColonyHubs(col);
    const satHubs = [];
    const hubRingSet = new Set();
    for (let hi = 0; hi < hubs.length; hi++) {
      const h = hubs[hi];
      if (Math.hypot(h.x + 0.5 - col.home.x, h.y + 0.5 - col.home.y) > 4.0) satHubs.push(h);
    }

    // 1. Satellite hub circles: prefer the side facing open space / away from home,
    //    leaving clear gate openings facing home and opposite, and never blocking tendril cells.
    let bestHubCell = null;
    let bestHubScore = Infinity;
    for (let hi = 0; hi < satHubs.length; hi++) {
      const h = satHubs[hi];
      const hRing = getHubWallRing(h.x, h.y, hubR);
      const homeAng = Math.atan2(col.home.y - (h.y + 0.5), col.home.x - (h.x + 0.5));
      let existingWalls = 0;
      for (let i = 0; i < hRing.length; i++) {
        hubRingSet.add(hRing[i].idx);
        if (bg[hRing[i].idx] === ownerVal && bk[hRing[i].idx] === 1) existingWalls++;
      }
      // Cap each satellite hub ring at ~60% of circumference so it stays a partial ring with ample openings
      const targetHubWalls = Math.max(4, Math.floor(hRing.length * 0.60));
      if (existingWalls >= targetHubWalls) continue;
      for (let i = 0; i < hRing.length; i++) {
        const c = hRing[i];
        if (c.idx === busyA || c.idx === busyW) continue;
        // Leave home-facing gate opening (±0.60 rad) and outward opening (±0.32 rad)
        if (Math.abs(S.wrapAngle(c.ang - homeAng)) < 0.60) continue;
        if (Math.abs(S.wrapAngle(c.ang - (homeAng + Math.PI))) < 0.32) continue;
        // Never place adjacent to own tendril/hub cells so branch corridors stay completely passable
        if (countSameColonyStructureNeighbors(c.x, c.y, ownerVal) > 0) continue;
        if (!canPlaceBlock(col, c.x, c.y, 1)) continue;
        const [iu, iv] = S.simToInkUv(c.x + 0.5, c.y + 0.5);
        if (S.sampleInkUv(iu, iv) > inkThresh) continue;
        const prev = hRing[(i - 1 + hRing.length) % hRing.length];
        const next = hRing[(i + 1) % hRing.length];
        const adj = ((bg[prev.idx] === ownerVal && bk[prev.idx] === 1) ? 1 : 0)
                  + ((bg[next.idx] === ownerVal && bk[next.idx] === 1) ? 1 : 0);
        // Prefer hubs with fewer walls first, then side away from home, then contiguous arc
        const awayFromHome = Math.cos(c.ang - homeAng); // -1 = away from home (good), +1 = toward home
        const sc = existingWalls * 3.0 + awayFromHome * 1.5 - adj * 1.2 + Math.random() * 0.25;
        if (sc < bestHubScore) {
          bestHubScore = sc;
          bestHubCell = { x: c.x, y: c.y, kind: 1, fortifyType: 'hub', hubIdx: h.idx };
        }
      }
    }

    // 2. Branch walls: place wall cells ADJACENT to tendril cells (never on them) spaced by branchWallSpacing,
    //    capped at maxBranchWalls per colony.
    const maxBranch = Math.max(0, S.CFG.sim.maxBranchWalls ?? 24);
    const spacing = Math.max(2, S.CFG.sim.branchWallSpacing ?? 4);
    const spacing2 = spacing * spacing;
    const mainRingR = (S.CFG.sim.wallRingRadius || 11) + 2.0;
    const mainRing = getColonyWallRing(col);
    const mainRingSet = new Set();
    for (let i = 0; i < mainRing.length; i++) mainRingSet.add(mainRing[i].idx);

    const ownWallPts = [];
    let branchWallCount = 0;
    for (const idx of col.blockCells) {
      if (bk[idx] !== 1) continue;
      const wx = idx % cols, wy = (idx / cols) | 0;
      ownWallPts.push({ x: wx, y: wy });
      if (!mainRingSet.has(idx) && !hubRingSet.has(idx)) {
        const dH = Math.hypot(wx + 0.5 - col.home.x, wy + 0.5 - col.home.y);
        if (dH > (S.CFG.sim.wallRingRadius || 11) + 1.5) {
          const adjT =
            (wx > 0 && bg[idx - 1] === ownerVal && bk[idx - 1] === 0) ||
            (wx < cols - 1 && bg[idx + 1] === ownerVal && bk[idx + 1] === 0) ||
            (wy > 0 && bg[idx - cols] === ownerVal && bk[idx - cols] === 0) ||
            (wy < rows - 1 && bg[idx + cols] === ownerVal && bk[idx + cols] === 0);
          if (adjT) branchWallCount++;
        }
      }
    }

    // Alternate between hub rings and branch walls once at least 1 hub has started, or prefer hub rings when scarce
    if (bestHubCell && (branchWallCount >= maxBranch || Math.random() < 0.65)) {
      return bestHubCell;
    }

    let bestBranchCell = null;
    let bestBranchScore = Infinity;
    if (branchWallCount < maxBranch) {
      const seen = new Set();
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (const idx of col.blockCells) {
        if (bk[idx] !== 0) continue; // tendrils only
        const bx = idx % cols, by = (idx / cols) | 0;
        if (Math.hypot(bx + 0.5 - col.home.x, by + 0.5 - col.home.y) < mainRingR) continue;
        for (let di = 0; di < 4; di++) {
          const nx = bx + dirs[di][0], ny = by + dirs[di][1];
          if (nx < 1 || nx >= cols - 1 || ny < 1 || ny >= rows - 1) continue;
          const nIdx = ny * cols + nx;
          if (seen.has(nIdx) || nIdx === busyA || nIdx === busyW) continue;
          seen.add(nIdx);
          if (mainRingSet.has(nIdx) || hubRingSet.has(nIdx)) continue;
          if (!canPlaceBlock(col, nx, ny, 1)) continue;
          // Do not plug tight tendril pockets: require <= 2 orthogonal tendril/hub neighbors
          let orthoStruct = 0;
          if (bg[nIdx - 1] === ownerVal && (bk[nIdx - 1] === 0 || bk[nIdx - 1] === 3)) orthoStruct++;
          if (bg[nIdx + 1] === ownerVal && (bk[nIdx + 1] === 0 || bk[nIdx + 1] === 3)) orthoStruct++;
          if (bg[nIdx - cols] === ownerVal && (bk[nIdx - cols] === 0 || bk[nIdx - cols] === 3)) orthoStruct++;
          if (bg[nIdx + cols] === ownerVal && (bk[nIdx + cols] === 0 || bk[nIdx + cols] === 3)) orthoStruct++;
          if (orthoStruct > 2) continue;
          // Keep immediate hub doorways clear
          let tooCloseHub = false;
          for (let hi = 0; hi < hubs.length; hi++) {
            const dxH = nx - hubs[hi].x, dyH = ny - hubs[hi].y;
            if (dxH * dxH + dyH * dyH <= 6.25) { tooCloseHub = true; break; }
          }
          if (tooCloseHub) continue;
          // Enforce branchWallSpacing from other own walls
          let tooCloseWall = false;
          for (let wi = 0; wi < ownWallPts.length; wi++) {
            const dxW = nx - ownWallPts[wi].x, dyW = ny - ownWallPts[wi].y;
            if (dxW * dxW + dyW * dyW < spacing2) { tooCloseWall = true; break; }
          }
          if (tooCloseWall) continue;
          const [iu, iv] = S.simToInkUv(nx + 0.5, ny + 0.5);
          if (S.sampleInkUv(iu, iv) > inkThresh) continue;
          const sm = S.smokeAt(nx + 0.5, ny + 0.5, ownerVal);
          const sc = -sm * 2.0 + Math.random() * 0.5;
          if (sc < bestBranchScore) {
            bestBranchScore = sc;
            bestBranchCell = { x: nx, y: ny, kind: 1, fortifyType: 'branch' };
          }
        }
      }
    }
    return bestBranchCell || bestHubCell;
  }

  // Weighted centroid bearing (radians) of reachable food nodes (weight = amount) relative to colony home.
  // Returns null if no active food is known.
  function getColonyFoodBearing(col) {
    const foods = S.world.foods;
    if (!foods || foods.length === 0) return null;
    const ownerVal = col.index + 1;
    const hx = col.home.x, hy = col.home.y;
    const obsThresh = S.CFG.sim.obstacleThreshold + 0.25;
    let sumX = 0, sumY = 0, sumW = 0;
    let allX = 0, allY = 0, allW = 0;
    for (let i = 0; i < foods.length; i++) {
      const fd = foods[i];
      if (fd.amount <= 0) continue;
      const w = fd.amount;
      const dx = fd.x - hx, dy = fd.y - hy;
      allX += dx * w;
      allY += dy * w;
      allW += w;
      if (S.hasWalls && S.wallAtSim(fd.x, fd.y)) continue;
      if (S.smokeAt(fd.x, fd.y, ownerVal) > obsThresh) continue;
      sumX += dx * w;
      sumY += dy * w;
      sumW += w;
    }
    if (sumW > 0 && (sumX * sumX + sumY * sumY > 1e-4)) return Math.atan2(sumY, sumX);
    if (allW > 0 && (allX * allX + allY * allY > 1e-4)) return Math.atan2(allY, allX);
    return null;
  }
  S.getColonyFoodBearing = getColonyFoodBearing;

  function countRingTendrilCrossings(col) {
    const ring = getColonyWallRing(col);
    const bg = S.world.blockGrid, bk = S.world.blockKind;
    const ownerVal = col.index + 1;
    let n = 0;
    if (bg && bk) {
      for (let i = 0; i < ring.length; i++) {
        const idx = ring[i].idx;
        if (bg[idx] === ownerVal && (bk[idx] === 0 || bk[idx] === 3)) n++;
      }
    }
    return n;
  }

  function canPlaceBlock(col, x, y, kind = 0) {
    const cols = S.world.cols, rows = S.world.rows;
    if (!S.world.blockGrid) return false;
    if (x < 1 || x >= cols - 1 || y < 1 || y >= rows - 1) return false;
    const idx = y * cols + x;
    const ownerVal = col.index + 1;
    const curOwner = S.world.blockGrid[idx];
    const distHome = Math.hypot(x + 0.5 - col.home.x, y + 0.5 - col.home.y);
    // HOOK workstream B: tech-kind placement rules.
    // Trap (5): replaces an OWNED floor cell (tendril/hub) — it is a floor overlay, not a blocker.
    if (kind === K_TRAP) {
      if (curOwner !== ownerVal) return false;
      const ck = S.world.blockKind[idx];
      if (ck !== 0 && ck !== K_HUB) return false;
      if (S.hasWalls && S.wallAtSim(x + 0.5, y + 0.5)) return false;
      if (hasFoodAtCell(x, y)) return false;
      return true;
    }
    // Wall-like tech kinds (4,6,7,9,10,11) follow wall rules (exempt from adjacency, wall maxDist).
    if (kind === K_REINF_WALL || kind === K_TURRET || kind === K_WATCH || kind === K_DECOY || kind === K_SMOKESTACK || kind === K_SPORE_EMITTER || kind === K_HATCHERY) {
      if (curOwner !== 0 && !(curOwner === ownerVal && S.world.blockKind[idx] === K_WALL)) return false;
      if (curOwner === 0 && (S.world.blockKind[idx] === 1 || S.world.blockKind[idx] === 2)) return false;
      const maxDist = Math.max(S.CFG.sim.wallMaxDist, S.CFG.sim.wallRingRadius + 1.5, (S.CFG.sim.networkMaxDist || 65) + 6);
      if (distHome > maxDist) return false;
      if (S.hasWalls && S.wallAtSim(x + 0.5, y + 0.5)) return false;
      if (hasFoodAtCell(x, y)) return false;
      return true;
    }
    // One-way gate (8): like a gate — 2-adjacency on the perimeter, blockMaxDist.
    if (kind === K_ONEWAY) {
      if (curOwner !== 0 && !(curOwner === ownerVal && (S.world.blockKind[idx] === K_WALL || S.world.blockKind[idx] === K_GATE))) return false;
      if (curOwner === 0 && (S.world.blockKind[idx] === 1 || S.world.blockKind[idx] === 2)) return false;
      const maxDist = Math.max(S.CFG.sim.blockMaxDist, S.CFG.sim.wallRingRadius + 1.5);
      if (distHome > maxDist) return false;
      if (S.hasWalls && S.wallAtSim(x + 0.5, y + 0.5)) return false;
      if (hasFoodAtCell(x, y)) return false;
      return countSameColonyNeighbors(x, y, ownerVal, false) >= 2;
    }
    const isWallToGate = ((kind === 2 || kind === K_ONEWAY) && curOwner === ownerVal && S.world.blockKind[idx] === 1);
    const isWallToTendril = (
      kind === 0 &&
      curOwner === ownerVal &&
      S.world.blockKind[idx] === 1 &&
      Math.abs(distHome - S.CFG.sim.wallRingRadius) <= 1.5 &&
      countSameColonyStructureNeighbors(x, y, ownerVal) === 1 &&
      countRingTendrilCrossings(col) < 4
    );
    if (curOwner !== 0 && !isWallToGate && !isWallToTendril) return false;
    if (curOwner === 0 && (S.world.blockKind[idx] === 1 || S.world.blockKind[idx] === 2)) return false;
    const maxDist = (kind === 1 || kind === K_REINF_WALL || kind === K_TURRET || kind === K_WATCH || kind === K_DECOY || kind === K_SMOKESTACK || kind === K_SPORE_EMITTER || kind === K_HATCHERY)
      ? Math.max(S.CFG.sim.wallMaxDist, S.CFG.sim.wallRingRadius + 1.5, (S.CFG.sim.networkMaxDist || 65) + 6)
      : (kind === 2 || kind === K_ONEWAY)
          ? (isWallToGate
              // Own-wall→gate conversions inherit the WALL distance limit so farm-enclosure
              // gates beyond blockMaxDist (14) can convert perimeter walls at radius ~13-16.
              ? Math.max(S.CFG.sim.wallMaxDist, S.CFG.sim.wallRingRadius + 1.5)
              : Math.max(S.CFG.sim.blockMaxDist, S.CFG.sim.wallRingRadius + 1.5))
          : Math.max(S.CFG.sim.networkMaxDist || 65, S.CFG.sim.blockMaxDist);
    if (distHome > maxDist) return false;
    if (S.hasWalls && S.wallAtSim(x + 0.5, y + 0.5)) return false;
    if (!isWallToGate && !isWallToTendril && hasFoodAtCell(x, y)) return false;
    // Walls (kind 1) are exempt from adjacency rules so builders can start perimeter/outpost fortifications.
    if (kind === 1) return true;
    // Gates (kind 2) keep the 2-adjacency rule (including walls) so they seat cleanly on the perimeter ring.
    if (kind === 2) return countSameColonyNeighbors(x, y, ownerVal, false) >= 2;
    // Slime-mold tendrils (kind 0) and hubs (kind 3) are intentionally EXEMPT from the old 2-adjacency
    // anti-stick rule because thin 1-cell sticks ARE the point now: they only require >= 1 same-colony
    // structure neighbor (kind 0 or 3) to attach — or 0 if re-seeding the home hub of a living colony.
    if (kind === 3 && distHome <= 2.5 && countColonyStructureCells(col) === 0) return true;
    return countSameColonyStructureNeighbors(x, y, ownerVal) >= 1;
  }
  S.canPlaceBlock = canPlaceBlock;

  // Tendrils (0) & hubs (3) require >= 1 same-colony structure neighbor (1-cell-wide slime-mold attachment);
  // gates (2) follow the 2-adjacency rule on the wall ring; walls (1) are exempt.
  function placeBlockCell(col, x, y, isSeed = false, kind = 0) {
    const cols = S.world.cols, rows = S.world.rows;
    if (!S.world.blockGrid) return false;
    if (x < 0 || x >= cols || y < 0 || y >= rows) return false;
    const idx = y * cols + x;
    const ownerVal = col.index + 1;
    // HOOK workstream B: accept the tech kinds through the same placement path.
    const k = (kind === 1 || kind === 2 || kind === 3 || kind === 4 || kind === 5 || kind === 6 || kind === 7 || kind === 8 || kind === 9 || kind === 10 || kind === 11 || kind === 12) ? kind : 0;
    const isWallToGate = (k === 2 && S.world.blockGrid[idx] === ownerVal && S.world.blockKind[idx] === 1);
    const isWallToTendril = (k === 0 && S.world.blockGrid[idx] === ownerVal && S.world.blockKind[idx] === 1);
    // HOOK workstream B: trap (5) is a FLOOR OVERLAY — it replaces an owned tendril/hub cell
    // (keeps ownership, becomes a trap-kind cell that ants walk on). Handled as its own branch.
    const isTrapOverlay = (k === K_TRAP && S.world.blockGrid[idx] === ownerVal &&
      (S.world.blockKind[idx] === 0 || S.world.blockKind[idx] === K_HUB));
    if (S.world.blockGrid[idx] !== 0 && !isWallToGate && !isWallToTendril && !isTrapOverlay) return false;
    if (S.world.blockGrid[idx] === 0 && (S.world.blockKind[idx] === 1 || S.world.blockKind[idx] === 2)) return false;
    const neighbors = (k === 0 || k === 3)
      ? countSameColonyStructureNeighbors(x, y, ownerVal)
      : countSameColonyNeighbors(x, y, ownerVal, false);
    if (!isSeed) {
      if (k === 2 && neighbors < 2) return false;
      const isHomeHubReseed = (k === 3 && Math.hypot(x + 0.5 - col.home.x, y + 0.5 - col.home.y) <= 2.5 && countColonyStructureCells(col) === 0);
      if ((k === 0 || k === 3) && neighbors < 1 && !isHomeHubReseed) return false;
    }
    const techHp = structureHpForKind(k);
    const hp = techHp >= 0 ? techHp
      : (k === 3) ? Math.max(1, S.CFG.sim.hubHp || 80)
      : (k === 2) ? Math.max(1, S.CFG.sim.gateHp || 90)
      : Math.max(1, S.CFG.sim.blockHp);
    if (isWallToGate || isWallToTendril) {
      col.health -= S.world.blockHp[idx];
      S.antWallCount = Math.max(0, S.antWallCount - 1);
      S.wallFlowDirty = true;
    } else {
      col.blockCells.add(idx);
      col._colBlockVer = (col._colBlockVer || 0) + 1;
    }
    S.world.blockGrid[idx] = ownerVal;
    S.world.blockKind[idx] = k;
    S.world.blockHp[idx] = hp;
    S.world.blockSmokeTime[idx] = 0;
    col.health += hp;
    // HOOK workstream B: trap overlay keeps the cell walkable (no antWallCount/gate increment).
    if (k === K_TRAP) {
      S._solidCoarseDirty = true;
    } else if (k === 1 || k === 4 || k === 6 || k === 7 || k === 9 || k === 10 || k === 11 || k === 12) {
      S.antWallCount++;
      S.wallFlowDirty = true;
      S._solidCoarseDirty = true;
      if (col.wallDeficit > 0) col.wallDeficit--;
    } else if (k === 2 || k === 8) {
      S.antGateCount++;
      S._solidCoarseDirty = true;
      if (col.gateDeficit > 0) col.gateDeficit--;
    }
    // HOOK workstream B: register the placed tech structure in the colony registry.
    if (k === 4 || k === 5 || k === 6 || k === 7 || k === 8 || k === 9 || k === K_SMOKESTACK || k === K_SPORE_EMITTER || k === K_HATCHERY) {
      const ts = getTechState(col);
      if (ts) {
        if (k === 4) ts.counters.reinf++;
        else if (k === 5) ts.traps.push({ idx, x: x + 0.5, y: y + 0.5, hp });
        else if (k === 6) ts.turrets.push({ idx, x: x + 0.5, y: y + 0.5, cd: 0, scanT: Math.random() * 0.35, targetIdx: -1, aimAngle: Math.atan2(y + 0.5 - col.home.y, x + 0.5 - col.home.x) });
        else if (k === 7) ts.watchtowers.push({ idx, x: x + 0.5, y: y + 0.5, pulseT: 0, alertUntil: -1 });
        else if (k === 8) {
          const ownCol = col;
          const ox = x + 0.5 - ownCol.home.x, oy = y + 0.5 - ownCol.home.y;
          const od = Math.hypot(ox, oy) || 1;
          ts.oneways.push({ idx, x: x + 0.5, y: y + 0.5, ux: ox / od, uy: oy / od });
        }
        else if (k === 9) ts.decoys.push({ idx, x: x + 0.5, y: y + 0.5, pulseT: 0 });
        else if (k === K_SMOKESTACK) ts.smokestacks.push({ idx, x: x + 0.5, y: y + 0.5, emitT: Math.random() * (S.CFG.sim.structs.smokestackEmitInterval || 0.5) });
        else if (k === K_SPORE_EMITTER) ts.sporeEmitters.push({ idx, x: x + 0.5, y: y + 0.5, emitT: Math.random() * (S.CFG.sim.structs.sporeEmitterEmitInterval || 2.0) });
        else if (k === K_HATCHERY) ts.hatcheries.push({ idx, x: x + 0.5, y: y + 0.5 });
      }
    }
    if (isWallToGate || isWallToTendril) S._solidCoarseDirty = true;
    S.markBlockGridDirty();
    if (!isSeed) {
      S.blockPlacementLog.push({ colonyIndex: col.index, x, y, kind: k, neighbors, time: S.anim.time });
      if (S.blockPlacementLog.length > 1000) S.blockPlacementLog.shift();
    }
    return true;
  }
  S.placeBlockCell = placeBlockCell;

  // Self-demolition: colonies may remove ONLY their OWN walls (kind 1) to make room for gates/structures.
  // Never removes enemy walls, user-painted walls, or non-wall structures.
  function demolishOwnWallCell(col, x, y) {
    if (!col || !S.world.blockGrid || !S.world.blockKind) return false;
    const cols = S.world.cols, rows = S.world.rows;
    const xi = x | 0, yi = y | 0;
    if (xi < 0 || xi >= cols || yi < 0 || yi >= rows) return false;
    const idx = yi * cols + xi;
    const ownerVal = col.index + 1;
    // HOOK workstream B: reinforce/turret/watch/decoy walls are own-wall variants; plain walls remain kind 1 only.
    if (S.world.blockGrid[idx] !== ownerVal || !isWallKind(S.world.blockKind[idx])) return false;
    const demKind = S.world.blockKind[idx];
    col.health = Math.max(0, col.health - S.world.blockHp[idx]);
    col.blockCells.delete(idx);
    col._colBlockVer = (col._colBlockVer || 0) + 1;
    if (col._tech && (demKind === K_TURRET || demKind === K_WATCH || demKind === K_DECOY || demKind === K_SMOKESTACK || demKind === K_SPORE_EMITTER || demKind === K_HATCHERY)) {
      const ts = col._tech;
      for (let ti = ts.turrets.length - 1; ti >= 0; ti--) if (ts.turrets[ti].idx === idx) ts.turrets.splice(ti, 1);
      for (let ti = ts.watchtowers.length - 1; ti >= 0; ti--) if (ts.watchtowers[ti].idx === idx) ts.watchtowers.splice(ti, 1);
      for (let ti = ts.decoys.length - 1; ti >= 0; ti--) if (ts.decoys[ti].idx === idx) ts.decoys.splice(ti, 1);
      for (let ti = ts.smokestacks.length - 1; ti >= 0; ti--) if (ts.smokestacks[ti].idx === idx) ts.smokestacks.splice(ti, 1);
      for (let ti = ts.sporeEmitters.length - 1; ti >= 0; ti--) if (ts.sporeEmitters[ti].idx === idx) ts.sporeEmitters.splice(ti, 1);
      for (let ti = ts.hatcheries.length - 1; ti >= 0; ti--) if (ts.hatcheries[ti].idx === idx) ts.hatcheries.splice(ti, 1);
    }
    S.world.blockGrid[idx] = 0;
    S.world.blockKind[idx] = 0;
    S.world.blockHp[idx] = 0;
    S.world.blockSmokeTime[idx] = 0;
    S.antWallCount = Math.max(0, S.antWallCount - 1);
    col.demolishCount = (col.demolishCount || 0) + 1;
    S.markBlockGridDirty();
    S.wallFlowDirty = true;
    S._solidCoarseDirty = true;
    S.wake();
    return true;
  }
  S.demolishOwnWallCell = demolishOwnWallCell;

  // Tunneling removal: a forager chewed through an ant-built wall cell. Removes the
  // cell exactly like a decay death (decrement wall count, dirty caches) without the
  // wallDeficit rebuild incentive. Never touches user-drawn walls (wallGrid).
  function destroyTunneledWallCell(col, x, y, idx) {
    if (!col || !S.world.blockGrid || !S.world.blockKind) return false;
    if (idx === undefined) {
      const cols2 = S.world.cols;
      idx = (y | 0) * cols2 + (x | 0);
    }
    if (S.world.blockGrid[idx] === 0 || S.world.blockKind[idx] !== 1) return false;
    col.blockCells.delete(idx);
    col._colBlockVer = (col._colBlockVer || 0) + 1;
    S.world.blockGrid[idx] = 0;
    S.world.blockKind[idx] = 0;
    S.world.blockHp[idx] = 0;
    S.world.blockSmokeTime[idx] = 0;
    S.antWallCount = Math.max(0, S.antWallCount - 1);
    col.tunnelledCount = (col.tunnelledCount || 0) + 1;
    S.markBlockGridDirty();
    S.wallFlowDirty = true;
    S._solidCoarseDirty = true;
    recomputeColonyHealth(col);
    checkColonyConnectivity(col);
    S.wake();
    return true;
  }
  S.destroyTunneledWallCell = destroyTunneledWallCell;

  function seedColonyBlocks(col) {
    if (!S.world.blockGrid) return;
    const cols = S.world.cols, rows = S.world.rows;
    const hx = S.clampNum(Math.round(col.home.x), 1, Math.max(1, cols - 2));
    const hy = S.clampNum(Math.round(col.home.y), 1, Math.max(1, rows - 2));
    // Colony starts with 1 home HUB (kind 3) at the nest; tendrils branch outward from this hub.
    const offsets = [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]];
    let hubX = hx, hubY = hy, placed = false;
    for (let i = 0; i < offsets.length; i++) {
      const cx = hx + offsets[i][0];
      const cy = hy + offsets[i][1];
      if (cx < 1 || cx >= cols - 1 || cy < 1 || cy >= rows - 1) continue;
      if (placeBlockCell(col, cx, cy, true, 3)) {
        hubX = cx; hubY = cy; placed = true;
        break;
      }
    }
    if (placed) {
      const foodAng = getColonyFoodBearing(col);
      seedTendrilTipsFromHub(col, hubX, hubY, hubY * cols + hubX, foodAng, 3);
    }
  }
  S.seedColonyBlocks = seedColonyBlocks;

  // Target gate bearings around the perimeter ring: primary = weighted food bearing,
  // secondary = compass offsets (+90°, +180°, -90°) that don't already have a live gate nearby.
  function getTargetGateBearings(col, foodAng) {
    if (foodAng === null) return [];
    const bk = S.world.blockKind;
    const cols = S.world.cols;
    const hx = col.home.x, hy = col.home.y;
    const existingAngles = [];
    if (bk) {
      for (const idx of col.blockCells) {
        if (bk[idx] === 2) {
          const gx = idx % cols, gy = (idx / cols) | 0;
          existingAngles.push(Math.atan2(gy + 0.5 - hy, gx + 0.5 - hx));
        }
      }
    }
    const maxGates = Math.max(1, S.CFG.sim.maxGatesPerColony || 4);
    if (existingAngles.length >= maxGates) return [];
    const desired = [foodAng, foodAng + Math.PI * 0.5, foodAng + Math.PI, foodAng - Math.PI * 0.5];
    const out = [];
    for (let i = 0; i < desired.length; i++) {
      const ang = S.wrapAngle(desired[i]);
      let covered = false;
      for (let j = 0; j < existingAngles.length; j++) {
        if (Math.abs(S.wrapAngle(existingAngles[j] - ang)) < 0.7) { covered = true; break; }
      }
      if (!covered) out.push(ang);
    }
    return out;
  }

  function hasRingGateCandidate(col, foodAng) {
    const targets = getTargetGateBearings(col, foodAng);
    if (targets.length === 0) return false;
    const ring = getColonyWallRing(col);
    const bg = S.world.blockGrid;
    const bk = S.world.blockKind;
    const ownerVal = col.index + 1;
    const inkThresh = S.CFG.sim.blockDamageInkThreshold;
    const maxAngleDiff = Math.PI * 0.25; // ±45°
    const maxGates = Math.max(1, S.CFG.sim.maxGatesPerColony || 4);
    let ringOwn = 0;
    if (bg && bk) {
      for (let i = 0; i < ring.length; i++) {
        const idx = ring[i].idx;
        // HOOK workstream B: wall-like tech kinds count as ring occupancy.
        if (bg[idx] === ownerVal && (bk[idx] === 1 || bk[idx] === 2 || bk[idx] === 4 || bk[idx] === 6 || bk[idx] === 7 || bk[idx] === 8 || bk[idx] === 9)) ringOwn++;
      }
    }
    // Prefer primary food bearing first when no gate exists; once ring has >= 16 cells, allow fallback compass arcs
    // if the primary bearing is blocked by ink or unavailable so the colony is never left gate-less.
    const checkCount = (targets.length === maxGates && ringOwn < 16) ? 1 : targets.length;
    for (let ti = 0; ti < checkCount; ti++) {
      const targetAng = targets[ti];
      for (let i = 0; i < ring.length; i++) {
        const c = ring[i];
        if (Math.abs(S.wrapAngle(c.ang - targetAng)) > maxAngleDiff) continue;
        if (!canPlaceBlock(col, c.x, c.y, 2)) continue;
        const [iu, iv] = S.simToInkUv(c.x + 0.5, c.y + 0.5);
        if (S.sampleInkUv(iu, iv) > inkThresh) continue;
        return true;
      }
    }
    return false;
  }

  // --- Strategy-driven tech-structure choice (genome levers g[0..8], see genome.js LEVER_KEYS):
  //   0 aggression, 1 defenseInvestment, 2 unitMix, 3 trailTrust, 4 forageRange,
  //   5 expansionDrive, 6 bossResponse, 7 repairUrgency, 8 riskTolerance (high = bold).
  // Small pure lever->score functions with a base floor so no eligible kind is ever
  // zero — mirrors the units.js TECH_ROLE_SCORE / pickTechSpawnRole pattern. Col-local
  // reads only (genome), per DESIGN-RULES Rule 2.
  const TECH_KIND_SCORE = {
    // Turret: defensive core — defense investment + boss response.
    turret: (g) => 0.15 + 0.55 * g[1] + 0.45 * g[6],
    // Watchtower: early vision — trail trust + defense investment.
    watch: (g) => 0.15 + 0.50 * g[3] + 0.50 * g[1],
    // Trap: floor tile — defense investment + aggression.
    trap: (g) => 0.15 + 0.55 * g[1] + 0.45 * g[0],
    // Reinforced wall: stronger perimeter — defense investment + repair urgency.
    reinf_wall: (g) => 0.15 + 0.55 * g[1] + 0.45 * g[7],
    // One-way gate: outward-only escape — aggression + boldness (high riskTolerance = bold).
    oneway: (g) => 0.15 + 0.55 * g[0] + 0.45 * g[8],
    // Decoy beacon: pheromone lure — aggression + boldness (high riskTolerance = bold).
    decoy: (g) => 0.15 + 0.55 * g[0] + 0.45 * g[8],
    // Smokestack: smoke emitter — boldness + aggression (high riskTolerance = bold).
    smokestack: (g) => 0.15 + 0.55 * g[8] + 0.45 * g[0],
    // Spore emitter: local cloud capability — boldness + expansion drive (high riskTolerance = bold).
    spore_emitter: (g) => 0.15 + 0.55 * g[8] + 0.45 * g[5],
    // Field hatchery: broodmother rooting point — expansion drive + aggression.
    hatchery: (g) => 0.15 + 0.55 * g[5] + 0.45 * g[0]
  };
  const TECH_KIND_BLOCK = {
    turret: K_TURRET, watch: K_WATCH, trap: K_TRAP, reinf_wall: K_REINF_WALL,
    oneway: K_ONEWAY, decoy: K_DECOY, smokestack: K_SMOKESTACK,
    spore_emitter: K_SPORE_EMITTER, hatchery: K_HATCHERY
  };

  // Need-based weighting for next structure kind (0=block, 1=wall, 2=gate, 4-9=tech structures).
  function chooseBuildKind(col) {
    const bk = S.world.blockKind;
    const bg = S.world.blockGrid;
    const ownerVal = col.index + 1;
    let gateCount = 0;
    if (bk) {
      for (const idx of col.blockCells) {
        if (bk[idx] === 2) gateCount++;
      }
    }

    // === HOOK workstream B: tech structures — gated, capped, strategy-weighted picks.
    // Only when the core tech engine exists (S.isTechUnlocked) and the colony is established.
    // Among eligible kinds, pick weighted-random by genome score (units.js pattern).
    if (S.isTechUnlocked && col.ants.length >= 60) {
      const g = (col && col.genome) ? col.genome : null;
      const gv = g || new Float32Array(S.K_LEVERS || 9).fill(0.5);
      let total = 0;
      const kinds = [];
      const scores = [];
      for (const name in TECH_KIND_SCORE) {
        if (!canBuildTechKind(col, TECH_KIND_BLOCK[name])) continue;
        const s = Math.max(0.01, TECH_KIND_SCORE[name](gv));
        kinds.push(TECH_KIND_BLOCK[name]);
        scores.push(s);
        total += s;
      }
      if (kinds.length) {
        let r = Math.random() * total;
        for (let i = 0; i < kinds.length; i++) {
          r -= scores[i];
          if (r <= 0) return kinds[i];
        }
        return kinds[kinds.length - 1];
      }
    }
    const hasGate = gateCount > 0;
    const maxGates = Math.max(1, S.CFG.sim.maxGatesPerColony || 4);

    // If a wall was just demolished to open a gate slot, place the gate immediately on this cycle
    if (col.pendingGateTarget && gateCount < maxGates) {
      const pg = col.pendingGateTarget;
      if (canPlaceBlock(col, pg.x, pg.y, 2)) return 2;
      col.pendingGateTarget = null;
    }

    // Check perimeter wall ring status
    const ringStats = getWallRingStats(col);
    const ringOwnWalls = ringStats.ringOwn;
    const ringOpenPlaceable = ringStats.ringOpenPlaceable;
    const ringIncomplete = ringOpenPlaceable > 0;
    const ringPriority = ringIncomplete && ringStats.coverage < 0.90;
    const foodAng = getColonyFoodBearing(col);
    const ringGateReady = gateCount < maxGates && col.ants.length >= 30 && hasRingGateCandidate(col, foodAng);

    // Prioritize placing the primary food-bearing gate as soon as walls reach it, and compass gates as the ring grows
    // or whenever ring coverage is complete and a gate slot is needed (which may trigger own-wall demolition first).
    if (ringGateReady && (!hasGate || col.gateDeficit > 0 || gateCount < 2 || (!ringIncomplete && gateCount < maxGates) || (ringOwnWalls >= 24 && gateCount < 3 ? Math.random() < 0.85 : Math.random() < 0.45))) {
      return 2;
    }

    // Perimeter wall ring has its own dedicated activeWallBuilder track,
    // so activeBuilder prioritizes slime-mold network growth with tactic-biased ring/wall help.
    const wallMult = (S.CFG.sim.tacticsEnabled && col.tactics) ? col.tactics.biases.wallBuildMult : 1.0;
    if (ringPriority) {
      return (Math.random() < S.clampNum(0.15 * wallMult, 0.05, 0.80)) ? 1 : 0;
    }

    // Upkeep priority: if a wall or gate recently decayed, rebuild it promptly
    const repairMult = (S.CFG.sim.tacticsEnabled && col.tactics) ? col.tactics.biases.repairUrgencyMult : 1.0;
    if (col.wallDeficit > 0 && Math.random() < S.clampNum(0.55 * wallMult * repairMult, 0.15, 0.92)) return 1;
    if (col.gateDeficit > 0 && !hasGate && col.ants.length >= 30 && (foodAng === null || ringOwnWalls === 0) && Math.random() < S.clampNum(0.7 * repairMult, 0.2, 0.95)) return 2;

    // Sample smokeAtExact in inner & outer rings around home to detect smoke pressure
    let smokePressure = false;
    const outerR = Math.min(20, Math.max(S.CFG.sim.wallRingRadius + 3, S.CFG.sim.wallMaxDist * 0.72));
    const rings = [8, outerR];
    const pThresh = S.CFG.sim.wallSmokePressureThresh;
    for (let ri = 0; ri < rings.length && !smokePressure; ri++) {
      const ringR = rings[ri];
      for (let k = 0; k < 8; k++) {
        const ang = k * (Math.PI * 0.25);
        const sx = S.clampNum(col.home.x + Math.cos(ang) * ringR, 1, Math.max(1, S.world.cols - 2));
        const sy = S.clampNum(col.home.y + Math.sin(ang) * ringR, 1, Math.max(1, S.world.rows - 2));
        if (S.smokeAtExact(sx, sy) > pThresh) { smokePressure = true; break; }
      }
    }

    // --- Strategy-aware soft fallback probabilities (DESIGN-RULES Rule 2: col-local reads only).
    // Reuses the cached genome biases computed above (genome.js recomputeColonyBiases):
    // wallMult ~ g[1] defenseInvestment, repairMult ~ g[7] repairUrgency. Raw genome
    // reads for aggression g[0] / expansionDrive g[5] carry no tacticsEnabled guard:
    // they are read whenever col.genome exists, with neutral 0.5 defaults only when
    // the genome is absent (the tacticsEnabled guard applies solely to the cached
    // wallBuildMult/repairUrgencyMult reads above).
    // Calibration: neutral genome (wallMult=repairMult=1.05, agg=expD=0.5) approximately
    // reproduces the legacy baselines (0.35 ring/smoke, 0.15 default, 0.12 gate) — exact
    // only when tactics are disabled; with tactics on and a 0.5 genome the values run
    // ~5% above baseline (gateProb ≈ 0.126, wallCut ≈ 0.368). Turtles (high
    // g[1]/g[7]) raise the wall cut, rushers (high g[0]/g[5]) lower it toward network.
    const gB = (col && col.genome) ? col.genome : null;
    const agg = gB ? gB[0] : 0.5;   // aggression
    const expD = gB ? gB[5] : 0.5;  // expansionDrive
    const defBias = 0.5 + 0.5 * wallMult;                 // ~1.0 neutral; turtles > 1
    const repBias = 0.5 + 0.5 * repairMult;               // ~1.0 neutral; repair-urgent > 1
    const rushPenalty = 0.4 * Math.max(0, agg + expD - 1); // 0 neutral; rushers > 0
    // Gate probability: turtles seal more (scaled by defense investment), rushers less.
    const gateProb = S.clampNum(0.12 * wallMult, 0.03, 0.6);
    const baseCut = (ringIncomplete || smokePressure) ? 0.35 : 0.15; // legacy branch baselines
    const wallCut = S.clampNum(baseCut * defBias * repBias * (1 - rushPenalty), 0.03, 0.6);
    const canFallbackGate = (!hasGate && col.ants.length >= 30 && col.blockCells.size >= 4 && (foodAng === null || ringOwnWalls === 0));
    const r = Math.random();
    if (canFallbackGate && r < gateProb) return 2;
    // Wall-vs-network split on an independent roll (the gate check above keeps its own
    // roll, so gate and wall shares stay additive instead of competing on one r).
    const r2 = Math.random();
    if (ringIncomplete) {
      return (r2 < wallCut) ? 1 : 0;
    }
    if (smokePressure) return (r2 < wallCut) ? 1 : 0;
    return (r2 < wallCut) ? 1 : 0;
  }

  function pickBlockPlacementCell(col, kind = 0, ringOnly = false) {
    if (!S.world.blockGrid) return null;
    if (col.blockCells.size === 0 && kind !== 0 && kind !== 3) return null;
    const cols = S.world.cols, rows = S.world.rows;
    const ownerVal = col.index + 1;
    const bk = S.world.blockKind;
    const bg = S.world.blockGrid;
    const inkThresh = S.CFG.sim.blockDamageInkThreshold;
    const checked = new Set();
    const busyA = (col.activeBuilder && col.activeBuilder.building) ? (col.activeBuilder.building.y * cols + col.activeBuilder.building.x) : -1;
    const busyW = (col.activeWallBuilder && col.activeWallBuilder.building) ? (col.activeWallBuilder.building.y * cols + col.activeWallBuilder.building.x) : -1;
    let best = null;
    let bestScore = Infinity;

    if (kind === 1) {
      const obsThresh = S.CFG.sim.obstacleThreshold;
      const ring = getColonyWallRing(col);
      const ringLen = ring.length;

      // Check whether colony already has a gate (so we don't seal the last opening before a gate exists)
      let hasGate = false;
      for (const idx of col.blockCells) {
        if (bk[idx] === 2) { hasGate = true; break; }
      }
      const foodAng = !hasGate ? getColonyFoodBearing(col) : null;

      // Find the ring cell closest to foodAng (if no gate yet) to prefer leaving it for the gate
      let reservedGateRingIdx = -1;
      if (!hasGate && foodAng !== null && ringLen > 0) {
        let bestFoodDiff = Infinity;
        for (let i = 0; i < ringLen; i++) {
          const diff = Math.abs(S.wrapAngle(ring[i].ang - foodAng));
          if (diff < bestFoodDiff) { bestFoodDiff = diff; reservedGateRingIdx = i; }
        }
      }

      // 1. Primary: perimeter wall circle around colony home at radius wallRingRadius.
      // Start on the side facing highest smoke pressure, then extend as an arc and close gaps first.
      let openCount = 0;
      const openIndices = [];
      for (let i = 0; i < ringLen; i++) {
        const c = ring[i];
        if (!canPlaceBlock(col, c.x, c.y, 1)) continue;
        openCount++;
        openIndices.push(i);
      }

      for (let oi = 0; oi < openIndices.length; oi++) {
        const i = openIndices[oi];
        // Never seal the final opening if colony has no gate yet (prevents self-trapping)
        if (!hasGate && openCount === 1) continue;
        // If only this cell is the reserved food-bearing gate slot and other ring cells remain, skip it so gate takes it
        if (!hasGate && i === reservedGateRingIdx && openCount > 1) continue;

        const c = ring[i];
        if (c.idx === busyA || c.idx === busyW) continue;
        // Do not re-wall a cell reserved for a pending gate after self-demolition
        if (col.pendingGateTarget && c.x === col.pendingGateTarget.x && c.y === col.pendingGateTarget.y) continue;
        const nx = c.x, ny = c.y;
        const dxH = nx + 0.5 - col.home.x;
        const dyH = ny + 0.5 - col.home.y;
        const dist = Math.hypot(dxH, dyH);
        const invD = dist > 1e-4 ? 1 / dist : 0;
        const ux = dxH * invD, uy = dyH * invD;
        const smHere = S.smokeAt(nx + 0.5, ny + 0.5, ownerVal);
        const ax = S.clampNum(nx + 0.5 + ux * 3.5, 1, cols - 2);
        const ay = S.clampNum(ny + 0.5 + uy * 3.5, 1, rows - 2);
        const smAhead = S.smokeAt(ax, ay, ownerVal);
        const smokeFront = Math.max(smHere, smAhead);

        // Ring-order adjacency: prioritize closing 1-cell gaps (2 neighbors), then extending active arc (1 neighbor)
        const prev = ring[(i - 1 + ringLen) % ringLen];
        const next = ring[(i + 1) % ringLen];
        const prevOwn = (bg[prev.idx] === ownerVal && (bk[prev.idx] === 1 || bk[prev.idx] === 2)) ? 1 : 0;
        const nextOwn = (bg[next.idx] === ownerVal && (bk[next.idx] === 1 || bk[next.idx] === 2)) ? 1 : 0;
        const ringAdj = prevOwn + nextOwn;

        const arcBonus = ringAdj === 2 ? -6.0 : (ringAdj === 1 ? -2.2 : 0);
        const score = -smokeFront * 4.5 + arcBonus + Math.random() * 0.08;
        if (score < bestScore) {
          bestScore = score;
          best = { x: nx, y: ny, kind: 1 };
        }
      }
      if (best || ringOnly) return best;

      // 1a. Farm enclosure: wall the perimeter of exposed farms outside the home ring
      // (territory defense). O(farms * ~22 perimeter cells); null when no farm is exposed.
      const farmCell = S.pickFarmWallCell(col, busyA, busyW);
      if (farmCell) return farmCell;

      // 1b. Ample-food branch & satellite-hub fortifications before random detached outposts
      if (isAmpleFoodForFortify(col, false)) {
        const fort = pickFortificationWallCell(col, busyA, busyW);
        if (fort) return fort;
      }

      // 2. Fallback: detached-outpost scoring when the whole perimeter ring is complete or blocked
      const maxR = Math.max(4, S.CFG.sim.wallMaxDist);
      const evalWallCell = (nx, ny) => {
        if (nx < 1 || nx >= cols - 1 || ny < 1 || ny >= rows - 1) return;
        const nIdx = ny * cols + nx;
        if (checked.has(nIdx)) return;
        checked.add(nIdx);
        if (!canPlaceBlock(col, nx, ny, 1)) return;
        const [iu, iv] = S.simToInkUv(nx + 0.5, ny + 0.5);
        if (S.sampleInkUv(iu, iv) > inkThresh) return;
        const dxH = nx + 0.5 - col.home.x;
        const dyH = ny + 0.5 - col.home.y;
        const dist = Math.hypot(dxH, dyH);
        const invD = dist > 1e-4 ? 1 / dist : 0;
        const ux = dxH * invD, uy = dyH * invD;
        const smHere = S.smokeAt(nx + 0.5, ny + 0.5, ownerVal);
        const ax = S.clampNum(nx + 0.5 + ux * 3.5, 1, cols - 2);
        const ay = S.clampNum(ny + 0.5 + uy * 3.5, 1, rows - 2);
        const smAhead = S.smokeAt(ax, ay, ownerVal);
        const smokeFront = Math.max(smHere, smAhead);
        let adjWalls = 0;
        for (let wy = -1; wy <= 1; wy++) {
          const yy = ny + wy;
          if (yy < 0 || yy >= rows) continue;
          const rOff = yy * cols;
          for (let wx = -1; wx <= 1; wx++) {
            if (wx === 0 && wy === 0) continue;
            const xx = nx + wx;
            if (xx < 0 || xx >= cols) continue;
            const wi = rOff + xx;
            if (bg[wi] === ownerVal && bk[wi] === 1) adjWalls++;
          }
        }
        const lineBonus = adjWalls === 1 ? -1.1 : (adjWalls === 2 ? -0.55 : (adjWalls >= 3 ? 0.85 : 0));
        const accessPenalty = smHere > obsThresh ? (smHere - obsThresh) * 6.0 : 0;
        const reachBonus = -Math.min(dist, maxR) * 0.06;
        const score = -smokeFront * 4.5 + accessPenalty + lineBonus + reachBonus + Math.random() * 0.35;
        if (score < bestScore) {
          bestScore = score;
          best = { x: nx, y: ny, kind: 1 };
        }
      };

      const ringSteps = [0.30, 0.45, 0.60, 0.74, 0.86, 0.96];
      const angCount = 16;
      const phase = Math.random() * (Math.PI * 2 / angCount);
      for (let ri = 0; ri < ringSteps.length; ri++) {
        const r = Math.max(4, maxR * ringSteps[ri]);
        for (let ai = 0; ai < angCount; ai++) {
          const ang = phase + ai * (Math.PI * 2 / angCount);
          const nx = Math.round(col.home.x + Math.cos(ang) * r);
          const ny = Math.round(col.home.y + Math.sin(ang) * r);
          evalWallCell(nx, ny);
        }
      }
      for (const idx of col.blockCells) {
        const bx = idx % cols;
        const by = (idx / cols) | 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            evalWallCell(bx + dx, by + dy);
          }
        }
      }
      return best;
    }

    // For GATE (kind === 2): place on the perimeter wall ring at the arc facing dominant food bearing
    // (primary gate) and compass offsets (+90°, +180°, -90°) for secondary gates.
    // If the best ring cell is occupied by our own wall, dispatch a self-demolition job first (wallDemolishChance)
    // so the builder clears the wall (~2s, no food cost) and the gate is placed there on the next cycle.
    if (kind === 2) {
      if (col.pendingGateTarget) {
        const pg = col.pendingGateTarget;
        const pgIdx = pg.y * cols + pg.x;
        if (bg[pgIdx] === 0 && canPlaceBlock(col, pg.x, pg.y, 2)) {
          return { x: pg.x, y: pg.y, kind: 2 };
        }
        if (bg[pgIdx] === ownerVal && bk[pgIdx] === 1) {
          return { x: pg.x, y: pg.y, kind: 1, demolish: true, workTime: 0, followKind: 2 };
        }
        col.pendingGateTarget = null;
      }
      const foodAng = getColonyFoodBearing(col);
      if (foodAng !== null) {
        const ring = getColonyWallRing(col);
        let ringWallsPresent = 0;
        let ringOpen = 0;
        for (let i = 0; i < ring.length; i++) {
          const ri = ring[i].idx;
          // HOOK workstream B: wall-like tech kinds count as present walls.
          if (bg[ri] === ownerVal && (bk[ri] === 1 || bk[ri] === 4 || bk[ri] === 6 || bk[ri] === 7 || bk[ri] === 9)) ringWallsPresent++;
          else if (bg[ri] === 0) ringOpen++;
        }
        const targets = getTargetGateBearings(col, foodAng);
        const maxGates = Math.max(1, S.CFG.sim.maxGatesPerColony || 4);
        const checkCount = (targets.length === maxGates && ringWallsPresent < 16) ? 1 : targets.length;
        const maxAngleDiff = Math.PI * 0.25; // ±45° of target bearing
        for (let ti = 0; ti < checkCount && !best; ti++) {
          const targetAng = targets[ti];
          for (let i = 0; i < ring.length; i++) {
            const c = ring[i];
            const angDiff = Math.abs(S.wrapAngle(c.ang - targetAng));
            if (angDiff > maxAngleDiff) continue;
            if (!canPlaceBlock(col, c.x, c.y, 2)) continue;
            const [iu, iv] = S.simToInkUv(c.x + 0.5, c.y + 0.5);
            if (S.sampleInkUv(iu, iv) > inkThresh) continue;
            const isGap = (bg[c.idx] === 0);
            const sm = S.smokeAt(c.x + 0.5, c.y + 0.5, ownerVal);
            const score = angDiff * 6.0 + (isGap ? -0.35 : 0) + sm * 0.4;
            if (score < bestScore) {
              bestScore = score;
              best = { x: c.x, y: c.y, kind: 2 };
            }
          }
        }
        if (best) {
          const bIdx = best.y * cols + best.x;
          if (bg[bIdx] === ownerVal && bk[bIdx] === 1) {
            const demoChance = S.CFG.sim.wallDemolishChance ?? 0.75;
            if (ringOpen === 0 || Math.random() < demoChance) {
              return { x: best.x, y: best.y, kind: 1, demolish: true, workTime: 0, followKind: 2 };
            }
          }
          return best;
        }
        // If ring walls exist but haven't reached the target bearing yet, wait rather than placing on mound
        if (ringWallsPresent > 0) return null;
      }
    }

    // === HOOK workstream B: tech structure placement.
    // Wall-like tech kinds (4/6/7/9/10): score open ring cells (prefer gaps + own-adjacency), else detached near home.
    if (kind === K_REINF_WALL || kind === K_TURRET || kind === K_WATCH || kind === K_DECOY || kind === K_SMOKESTACK || kind === K_SPORE_EMITTER || kind === K_HATCHERY) {
      const ring = getColonyWallRing(col);
      for (let i = 0; i < ring.length; i++) {
        const c = ring[i];
        if (c.idx === busyA || c.idx === busyW) continue;
        if (!canPlaceBlock(col, c.x, c.y, kind)) continue;
        const [iu, iv] = S.simToInkUv(c.x + 0.5, c.y + 0.5);
        if (S.sampleInkUv(iu, iv) > inkThresh) continue;
        const prev = ring[(i - 1 + ring.length) % ring.length];
        const next = ring[(i + 1) % ring.length];
        const prevOwn = (bg[prev.idx] === ownerVal && isWallKind(bk[prev.idx])) ? 1 : 0;
        const nextOwn = (bg[next.idx] === ownerVal && isWallKind(bk[next.idx])) ? 1 : 0;
        const ringAdj = prevOwn + nextOwn;
        const arcBonus = ringAdj === 2 ? -5.0 : (ringAdj === 1 ? -1.8 : 0);
        const score = arcBonus + Math.random() * 0.2;
        if (score < bestScore) { bestScore = score; best = { x: c.x, y: c.y, kind }; }
      }
      if (best) return best;
      // Detached fallback near home (outpost-style, like wall fallback).
      const maxR = Math.max(4, S.CFG.sim.wallMaxDist);
      for (let ri = 0; ri < 3 && !best; ri++) {
        const r = Math.max(4, maxR * (0.45 + ri * 0.25));
        for (let ai = 0; ai < 12 && !best; ai++) {
          const ang = Math.random() * Math.PI * 2;
          const nx = Math.round(col.home.x + Math.cos(ang) * r);
          const ny = Math.round(col.home.y + Math.sin(ang) * r);
          if (nx < 1 || nx >= cols - 1 || ny < 1 || ny >= rows - 1) continue;
          if (!canPlaceBlock(col, nx, ny, kind)) continue;
          const [iu, iv] = S.simToInkUv(nx + 0.5, ny + 0.5);
          if (S.sampleInkUv(iu, iv) > inkThresh) continue;
          best = { x: nx, y: ny, kind };
        }
      }
      return best;
    }
    // One-way gate (8): ring cell near food bearing, or any open ring cell; needs 2 neighbors.
    if (kind === K_ONEWAY) {
      const ring = getColonyWallRing(col);
      const foodAng = getColonyFoodBearing(col);
      for (let i = 0; i < ring.length; i++) {
        const c = ring[i];
        if (c.idx === busyA || c.idx === busyW) continue;
        if (!canPlaceBlock(col, c.x, c.y, kind)) continue;
        const [iu, iv] = S.simToInkUv(c.x + 0.5, c.y + 0.5);
        if (S.sampleInkUv(iu, iv) > inkThresh) continue;
        const angDiff = foodAng !== null ? Math.abs(S.wrapAngle(c.ang - foodAng)) : 0;
        const score = angDiff * 4.0 + Math.random() * 0.3;
        if (score < bestScore) { bestScore = score; best = { x: c.x, y: c.y, kind }; }
      }
      return best;
    }
    // Trap (5): owned floor cells (tendril/hub) near home, prefer low traffic (fewer structure neighbors).
    if (kind === K_TRAP) {
      for (const idx of col.blockCells) {
        if (bk[idx] !== 0 && bk[idx] !== K_HUB) continue;
        const bx = idx % cols;
        const by = (idx / cols) | 0;
        if (bx < 1 || bx >= cols - 1 || by < 1 || by >= rows - 1) continue;
        if (!canPlaceBlock(col, bx, by, kind)) continue;
        const dist = Math.hypot(bx + 0.5 - col.home.x, by + 0.5 - col.home.y);
        if (dist > S.CFG.sim.wallRingRadius + 4) continue;
        const nbrs = countSameColonyNeighbors(bx, by, ownerVal, false);
        const score = dist * 0.2 + nbrs * 0.35 + Math.random() * 0.3;
        if (score < bestScore) { bestScore = score; best = { x: bx, y: by, kind }; }
      }
      return best;
    }

    // For slime-mold network growth (kind 0 tendril or kind 3 hub): grow thin 1-cell branches from active tips
    if (kind === 0 || kind === 3) {
      return pickTendrilPlacementCell(col, busyA, busyW);
    }

    for (const idx of col.blockCells) {
      if (bk[idx] === 1) continue; // normal blocks & fallback gates grow from mound, not detached walls
      const bx = idx % cols;
      const by = (idx / cols) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = by + dy;
        if (ny < 1 || ny >= rows - 1) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = bx + dx;
          if (nx < 1 || nx >= cols - 1) continue;
          const nIdx = ny * cols + nx;
          if (checked.has(nIdx)) continue;
          checked.add(nIdx);
          if (!canPlaceBlock(col, nx, ny, kind)) continue;
          const [iu, iv] = S.simToInkUv(nx + 0.5, ny + 0.5);
          if (S.sampleInkUv(iu, iv) > inkThresh) continue;
          const dist = Math.hypot(nx + 0.5 - col.home.x, ny + 0.5 - col.home.y);
          const nbrs = countSameColonyNeighbors(nx, ny, ownerVal, kind === 0);
          let score;
          if (kind === 2) {
            // Fallback (no food known / no ring walls yet): mound perimeter adjacent to walls and lower smoke
            let adjWalls = 0;
            if (nx > 0 && bg[nIdx - 1] === ownerVal && bk[nIdx - 1] === 1) adjWalls++;
            if (nx < cols - 1 && bg[nIdx + 1] === ownerVal && bk[nIdx + 1] === 1) adjWalls++;
            if (ny > 0 && bg[nIdx - cols] === ownerVal && bk[nIdx - cols] === 1) adjWalls++;
            if (ny < rows - 1 && bg[nIdx + cols] === ownerVal && bk[nIdx + cols] === 1) adjWalls++;
            const sm = S.smokeAt(nx + 0.5, ny + 0.5, ownerVal);
            score = sm * 2.0 - adjWalls * 0.8 + Math.abs(dist - 4.0) * 0.15 + Math.random() * 0.45;
          } else {
            score = dist - nbrs * 0.25 + Math.random() * 0.55;
          }
          if (score < bestScore) {
            bestScore = score;
            best = { x: nx, y: ny, kind };
          }
        }
      }
    }
    return best;
  }
  S.pickBlockPlacementCell = pickBlockPlacementCell;

  function clearColonyBlocks(col, preserveNeutral = false) {
    if (!S.world.blockGrid) return;
    let removedWall = false;
    for (const idx of col.blockCells) {
      const k = S.world.blockKind[idx];
      if (preserveNeutral && (k === 1 || k === 2 || k === 4 || k === 6 || k === 7 || k === 8 || k === 9 || k === 10 || k === 11 || k === 12)) {
        // Colony death: walls (kind 1/4/6/7/9/10) and gates (kind 2/8) remain as neutral/abandoned
        // structures (owner 0). Tendrils (kind 0), hubs (kind 3) and traps (kind 5) are cleared.
        S.world.blockGrid[idx] = 0;
        if (S.world.neutralCells) S.world.neutralCells.add(idx);
        continue;
      }
      if (k === 1 || k === 4 || k === 6 || k === 7 || k === 9 || k === 10 || k === 11 || k === 12) { S.antWallCount = Math.max(0, S.antWallCount - 1); removedWall = true; }
      else if (k === 2 || k === 8) { S.antGateCount = Math.max(0, S.antGateCount - 1); }
      S.world.blockGrid[idx] = 0;
      S.world.blockKind[idx] = 0;
      S.world.blockHp[idx] = 0;
      S.world.blockSmokeTime[idx] = 0;
    }
    // HOOK workstream B: clear the colony's tech structure registry on death/reset.
    if (col._tech) {
      const ts = col._tech;
      ts.traps.length = 0; ts.turrets.length = 0; ts.watchtowers.length = 0;
      ts.oneways.length = 0; ts.decoys.length = 0; ts.labCells.length = 0;
      ts.smokestacks.length = 0;
      ts.sporeEmitters.length = 0;
      ts.hatcheries.length = 0;
      if (ts.labs) ts.labs.length = 0;
      if (col.tech) col.tech.labCell = null;
      // Field mortars owned by this colony decay with it.
      const fs = S.world.fieldMortars;
      for (let i = fs.length - 1; i >= 0; i--) {
        if (fs[i].ownerColId === col.id) {
          fs.splice(i, 1);
          _globalMortarCount = Math.max(0, _globalMortarCount - 1);
        }
      }
    }
    col.blockCells.clear();
    col._colBlockVer = (col._colBlockVer || 0) + 1;
    if (col.tendrilTips) col.tendrilTips.length = 0;
    col.health = 0;
    col.activeBuilder = null;
    col.activeWallBuilder = null;
    col.pendingWallTarget = null;
    col.pendingGateTarget = null;
    S.markBlockGridDirty();
    S._solidCoarseDirty = true;
    if (removedWall) S.wallFlowDirty = true;
  }
  S.clearColonyBlocks = clearColonyBlocks;

  // Convert a neutral wall (kind 1) or neutral gate (kind 2) to colony ownership.
  // Only healers can perform conversion (when options.ant is supplied, non-healers are refused).
  // Restores HP to at least convertRestoreHpFrac (75%) of max HP and deducts convertFoodCost from foodBank.
  function convertNeutralWall(col, x, y, options = {}) {
    if (!col || !S.world.blockGrid || !S.world.blockKind) return { ok: false, reason: 'no_world' };
    if (options.ant && options.ant.role !== 'healer') return { ok: false, reason: 'not_healer' };
    const cols = S.world.cols, rows = S.world.rows;
    const xi = x | 0, yi = y | 0;
    if (xi < 0 || xi >= cols || yi < 0 || yi >= rows) return { ok: false, reason: 'oob' };
    const idx = yi * cols + xi;
    const k = S.world.blockKind[idx];
    if (S.world.blockGrid[idx] !== 0 || (k !== 1 && k !== 2)) return { ok: false, reason: 'not_neutral' };
    const cost = options.free ? 0 : Math.max(0, S.CFG.sim.convertFoodCost ?? 15);
    if ((col.foodBank || 0) < cost) return { ok: false, reason: 'insufficient_food' };
    col.foodBank = Math.max(0, (col.foodBank || 0) - cost);
    if (S.world.neutralCells) S.world.neutralCells.delete(idx);
    const ownerVal = col.index + 1;
    S.world.blockGrid[idx] = ownerVal;
    col.blockCells.add(idx);
    const maxHp = (k === 2) ? Math.max(1, S.CFG.sim.gateHp || 90) : Math.max(1, S.CFG.sim.blockHp || 40);
    const restoreFrac = S.clampNum(S.CFG.sim.convertRestoreHpFrac ?? 0.75, 0.1, 1.0);
    const newHp = Math.max(S.world.blockHp[idx] || 0, maxHp * restoreFrac);
    S.world.blockHp[idx] = newHp;
    S.world.blockSmokeTime[idx] = 0;
    col.health = (col.health || 0) + newHp;
    col.neutralWallsConverted = (col.neutralWallsConverted || 0) + 1;
    S.markBlockGridDirty();
    S._solidCoarseDirty = true;
    return { ok: true, x: xi, y: yi, kind: k, owner: ownerVal, hp: newHp, foodCost: cost };
  }
  S.convertNeutralWall = convertNeutralWall;

  function reindexColonyBlocks() {
    // Remap user-wall ownership after a colony removal (indices shift): drop owners beyond the
    // new colony count. Runs even when world.blockGrid is null (deleteColonyAtPx path).
    let clearedWallOwner = false;
    for (let i = 0; i < S.wallOwner.length; i++) {
      const o = S.wallOwner[i];
      if (o > 0 && o > S.colonies.length) { S.wallOwner[i] = 0; S.wallHp[i] = 0; S._claimedWalls.delete(i); clearedWallOwner = true; }
    }
    if (clearedWallOwner) { S.wallDirty = true; S._unclaimedWallDirty = true; }
    if (!S.world.blockGrid) return;
    for (let i = 0; i < S.colonies.length; i++) {
      const col = S.colonies[i];
      col.index = i;
      const ownerVal = i + 1;
      for (const idx of col.blockCells) S.world.blockGrid[idx] = ownerVal;
    }
    S.markBlockGridDirty();
  }
  S.reindexColonyBlocks = reindexColonyBlocks;

  // Connectivity & split check: floods ONLY structure cells (tendrils kind 0 and hubs kind 3).
  // Walls (kind 1) and gates (kind 2) are exempt from colony-split semantics:
  // detached walls never spawn mutant colonies, and walls/gates decaying never trigger splits.
  function checkColonyConnectivity(col) {
    S._perf.connectivityCalls++;
    if (!S.world.blockGrid || col.blockCells.size === 0) return 0;
    const cols = S.world.cols, rows = S.world.rows;
    const bg = S.world.blockGrid;
    const bk = S.world.blockKind;
    const ownerVal = col.index + 1;
    const visited = new Set();
    const components = [];

    for (const startIdx of col.blockCells) {
      const sk = bk[startIdx];
      if ((sk !== 0 && sk !== 3) || visited.has(startIdx)) continue;
      const comp = [];
      const queue = [startIdx];
      visited.add(startIdx);
      for (let qi = 0; qi < queue.length; qi++) {
        const cur = queue[qi];
        comp.push(cur);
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
      components.push(comp);
    }

    if (components.length === 0) return 0;

    // Helper: choose a hub cell in comp nearest its centroid, or promote centroid-nearest cell to hub (kind 3).
    const chooseOrPromoteHub = (comp) => {
      let sumX = 0, sumY = 0;
      const compHubs = [];
      for (const idx of comp) {
        sumX += (idx % cols);
        sumY += ((idx / cols) | 0);
        if (bk[idx] === 3) compHubs.push(idx);
      }
      const centX = sumX / comp.length;
      const centY = sumY / comp.length;
      const pool = compHubs.length > 0 ? compHubs : comp;
      let bestCell = pool[0], bestD = Infinity;
      for (const idx of pool) {
        const d = Math.hypot((idx % cols) - centX, ((idx / cols) | 0) - centY);
        if (d < bestD) { bestD = d; bestCell = idx; }
      }
      if (compHubs.length === 0) {
        bk[bestCell] = 3;
        S.world.blockHp[bestCell] = Math.max(S.world.blockHp[bestCell], Math.max(1, S.CFG.sim.hubHp || 80));
      }
      return bestCell;
    };

    // Identify parent component containing the home hub/nest cell (within 1.5 cells of col.home).
    const hxRound = S.clampNum(Math.round(col.home.x), 0, cols - 1);
    const hyRound = S.clampNum(Math.round(col.home.y), 0, rows - 1);
    const hxFloor = S.clampNum(col.home.x | 0, 0, cols - 1);
    const hyFloor = S.clampNum(col.home.y | 0, 0, rows - 1);
    const nestIdxA = hyRound * cols + hxRound;
    const nestIdxB = hyFloor * cols + hxFloor;
    let parentCompIdx = -1;
    for (let i = 0; i < components.length; i++) {
      if (components[i].includes(nestIdxA) || components[i].includes(nestIdxB)) {
        parentCompIdx = i;
        break;
      }
    }
    if (parentCompIdx === -1) {
      let bestD = 2.25; // <= 1.5 cells
      for (let i = 0; i < components.length; i++) {
        for (const idx of components[i]) {
          const d2 = ((idx % cols) + 0.5 - col.home.x) ** 2 + (((idx / cols) | 0) + 0.5 - col.home.y) ** 2;
          if (d2 <= bestD) { bestD = d2; parentCompIdx = i; }
        }
      }
    }

    // If the home/nest cell itself was destroyed, transfer the parent colony to its largest surviving component.
    if (parentCompIdx === -1) {
      let largestIdx = 0;
      for (let i = 1; i < components.length; i++) {
        if (components[i].length > components[largestIdx].length) largestIdx = i;
      }
      parentCompIdx = largestIdx;
      const newParentHub = chooseOrPromoteHub(components[parentCompIdx]);
      const phx = newParentHub % cols;
      const phy = (newParentHub / cols) | 0;
      col.home.x = S.clampNum(phx + 0.5, 1, Math.max(1, cols - 2));
      col.home.y = S.clampNum(phy + 0.5, 1, Math.max(1, rows - 2));
    }

    if (components.length <= 1) {
      ensureTendrilTips(col);
      return 0;
    }

    const detached = [];
    for (let i = 0; i < components.length; i++) {
      if (i !== parentCompIdx) detached.push(components[i]);
    }
    // Give priority to largest disconnected components if near colony cap
    detached.sort((a, b) => b.length - a.length);

    let spawnedMutants = 0;
    let absorbedFragments = 0;
    const parentRgb = S.hexToRgb(col.spec.color) || [245, 197, 66];
    const [parentHue] = S.rgbToHsv(parentRgb[0], parentRgb[1], parentRgb[2]);

    for (const comp of detached) {
      for (const idx of comp) {
        col.blockCells.delete(idx);
    col._colBlockVer = (col._colBlockVer || 0) + 1;
        if (col.tech && col.tech.labCell === idx) col.tech.labCell = null;
      }
      if (col._tech) {
        const pts = col._tech;
        const compSet = new Set(comp);
        for (let ti = pts.traps.length - 1; ti >= 0; ti--) if (compSet.has(pts.traps[ti].idx)) pts.traps.splice(ti, 1);
        for (let ti = pts.turrets.length - 1; ti >= 0; ti--) if (compSet.has(pts.turrets[ti].idx)) pts.turrets.splice(ti, 1);
        for (let ti = pts.watchtowers.length - 1; ti >= 0; ti--) if (compSet.has(pts.watchtowers[ti].idx)) pts.watchtowers.splice(ti, 1);
        for (let ti = pts.oneways.length - 1; ti >= 0; ti--) if (compSet.has(pts.oneways[ti].idx)) pts.oneways.splice(ti, 1);
        for (let ti = pts.decoys.length - 1; ti >= 0; ti--) if (compSet.has(pts.decoys[ti].idx)) pts.decoys.splice(ti, 1);
        if (pts.labs) for (let ti = pts.labs.length - 1; ti >= 0; ti--) if (compSet.has(pts.labs[ti].idx)) pts.labs.splice(ti, 1);
      }

      // Cap-aware split: fragments become new colonies only while the world is
      // below MAX_ACTIVE_COLONIES; tiny fragments (below splitMinFragmentCells)
      // never become colonies. Otherwise the fragment is absorbed as NEUTRAL
      // blocks (owner 0, kept kind) that living colonies must physically claim
      // with a worker action — fragmentation becomes a real strategic cost.
      const capReached = S.colonies.length >= S.MAX_ACTIVE_COLONIES;
      const tiny = comp.length < (S.CFG.sim.splitMinFragmentCells ?? 4);
      if (capReached || tiny) {
        for (const idx of comp) {
          S.world.blockGrid[idx] = 0;
          if (S.world.neutralCells) S.world.neutralCells.add(idx);
          const kk = bk[idx];
          if (kk === 1 || kk === 4 || kk === 6 || kk === 7 || kk === 9 || kk === 10 || kk === 11) S.antWallCount = Math.max(0, S.antWallCount - 1);
          else if (kk === 2 || kk === 8) S.antGateCount = Math.max(0, S.antGateCount - 1);
        }
        absorbedFragments++;
        continue;
      }
      {
        const hubCell = chooseOrPromoteHub(comp);
        const bx = hubCell % cols;
        const by = (hubCell / cols) | 0;
        const newIdx = S.colonies.length;
        const mutColor = S.mutateColonyColor(col.spec.color);
        const mutRgb = S.hexToRgb(mutColor) || parentRgb;
        const [mutHue] = S.rgbToHsv(mutRgb[0], mutRgb[1], mutRgb[2]);
        let hueDelta = Math.abs(mutHue - parentHue);
        if (hueDelta > 180) hueDelta = 360 - hueDelta;

        const spec = Object.assign({}, col.spec, {
          name: S.uniqueColonyName(mutColor),
          color: mutColor,
          count: S.CFG.sim.splitterAnts,
          nest: {
            fx: S.clampNum((bx + 0.5) / Math.max(1, cols), 0.03, 0.97),
            fy: S.clampNum((by + 0.5) / Math.max(1, rows), 0.03, 0.97)
          }
        });
        const splitMag = S.clampNum(S.CFG.sim.genomeSplitMutation ?? 0.08, 0.01, 0.5);
        const newCol = S.createColony(spec, newIdx, true, col.genome ? S.genomeMutate(col.genome, splitMag) : null, col.id, (col.gen || 0) + 1);
        // Size-proportional tech inheritance: keep ~1 node per 8 blocks the
        // fragment carries (min 1, capped at the parent's unlocked count).
        newCol._techKeepCount = Math.max(1, Math.min(col.tech ? col.tech.unlocked.size : 1, Math.floor(comp.length / 8)));
        newCol.home.x = S.clampNum(bx + 0.5, 1, Math.max(1, cols - 2));
        newCol.home.y = S.clampNum(by + 0.5, 1, Math.max(1, rows - 2));
        const newOwnerVal = newIdx + 1;
        let compHubCount = 0;
        const nts = getTechState(newCol);
        for (const idx of comp) {
          S.world.blockGrid[idx] = newOwnerVal;
          newCol.blockCells.add(idx);
          newCol._colBlockVer = (newCol._colBlockVer || 0) + 1;
          const ck = bk[idx];
          if (ck === 3) compHubCount++;
          else if (nts && (ck === K_TRAP || ck === K_TURRET || ck === K_WATCH || ck === K_ONEWAY || ck === K_DECOY || ck === K_SMOKESTACK || ck === K_SPORE_EMITTER || ck === K_HATCHERY)) {
            const cx2 = (idx % cols) + 0.5, cy2 = ((idx / cols) | 0) + 0.5;
            if (ck === K_TRAP) nts.traps.push({ idx, x: cx2, y: cy2, hp: S.world.blockHp[idx] || 25 });
            else if (ck === K_TURRET) nts.turrets.push({ idx, x: cx2, y: cy2, cd: 0, scanT: Math.random() * 0.35, targetIdx: -1, aimAngle: Math.atan2(cy2 - newCol.home.y, cx2 - newCol.home.x) });
            else if (ck === K_WATCH) nts.watchtowers.push({ idx, x: cx2, y: cy2, pulseT: 0, alertUntil: -1 });
            else if (ck === K_DECOY) nts.decoys.push({ idx, x: cx2, y: cy2, pulseT: 0 });
            else if (ck === K_SMOKESTACK) nts.smokestacks.push({ idx, x: cx2, y: cy2, emitT: 0 });
            else if (ck === K_SPORE_EMITTER) nts.sporeEmitters.push({ idx, x: cx2, y: cy2, emitT: 0 });
            else if (ck === K_HATCHERY) nts.hatcheries.push({ idx, x: cx2, y: cy2 });
            else if (ck === K_ONEWAY) {
              const ox = cx2 - newCol.home.x, oy = cy2 - newCol.home.y;
              const od = Math.hypot(ox, oy) || 1;
              nts.oneways.push({ idx, x: cx2, y: cy2, ux: ox / od, uy: oy / od });
            }
          }
        }
        // Teleport starter ants directly to the fragment's hub
        for (let ai = 0; ai < newCol.ants.length; ai++) {
          newCol.ants[ai].x = S.clampNum(newCol.home.x + (Math.random() - 0.5) * 2.5, 1, Math.max(1, cols - 2));
          newCol.ants[ai].y = S.clampNum(newCol.home.y + (Math.random() - 0.5) * 2.5, 1, Math.max(1, rows - 2));
        }
        recomputeColonyHealth(newCol);
        ensureTendrilTips(newCol);
        S.colonies.push(newCol);
        spawnedMutants++;
        S._perf.splitEvents++;
        S.colonySplitLog.push({
          time: +S.anim.time.toFixed(2),
          simTime: +S.worldSimTime.toFixed(2),
          parentIndex: col.index,
          childIndex: newIdx,
          parentColor: col.spec.color,
          childColor: mutColor,
          hueDelta: +hueDelta.toFixed(1),
          blockCount: comp.length,
          hubCount: compHubCount,
          antCount: newCol.ants.length
        });
        if (S.colonySplitLog.length > 200) S.colonySplitLog.shift();
        S.pushLiveEvent(col.name + ' split — ' + newCol.name + ' born', mutColor, 'birth');
      }
    }

    ensureTendrilTips(col);
    recomputeColonyHealth(col);
    S.markBlockGridDirty();
    if (spawnedMutants > 0) {
      S.uploadPherAtlas();
      S.updateColonyCapUi();
    }
    if (absorbedFragments > 0) {
      S.pushLiveEvent(col.name + ' fragment absorbed as neutral blocks', col.spec.color, 'birth');
    }
    return spawnedMutants;
  }
  S.checkColonyConnectivity = checkColonyConnectivity;
  // Reusable scratch buffers for O(cols*rows) exact squared Euclidean Distance Transform
  const _EDT_INF = 1e9;
  let _edtRowD2 = null;
  let _edtRowNx = null;
  let _edtRowHas = null;
  let _edtActiveRows = null;
  let _edtV = null;
  let _edtZ = null;

  function ensureStructCoarse(col) {
    const cols = S.world.cols, rows = S.world.rows;
    const cw = Math.max(1, (cols + 3) >> 2);
    const ch = Math.max(1, (rows + 3) >> 2);
    const colBlkVer = col._colBlockVer || 0;
    const needRebuild = !col._structCoarse || col._structCoarseW !== cw || col._structCoarseH !== ch ||
                        col._structCoarseCount !== col.blockCells.size || col._structCoarseColVer !== colBlkVer ||
                        !col._structDist2 || col._structDist2.length !== cols * rows;
    if (!needRebuild) return col._structCoarse;
    if (!col._structCoarse || col._structCoarse.length !== cw * ch) {
      col._structCoarse = new Uint8Array(cw * ch);
    } else {
      col._structCoarse.fill(0);
    }
    const nCells = cols * rows;
    if (!col._structDist2 || col._structDist2.length !== nCells) {
      col._structDist2 = new Uint16Array(nCells);
      col._structNearCell = new Int32Array(nCells);
    }
    col._structCoarseW = cw;
    col._structCoarseH = ch;
    col._structCoarseCount = col.blockCells.size;
    col._structCoarseColVer = colBlkVer;
    col._structCoarseVer = S._blockGridVer;
    const coarse = col._structCoarse;
    let minX = cols, maxX = -1, minY = rows, maxY = -1;
    if (!_edtRowHas || _edtRowHas.length < rows) {
      _edtRowHas = new Uint8Array(rows);
      _edtActiveRows = new Int32Array(rows);
      _edtV = new Int32Array(rows);
      _edtZ = new Float64Array(rows + 2);
    }
    if (!_edtRowD2 || _edtRowD2.length < nCells) {
      _edtRowD2 = new Int32Array(nCells);
      _edtRowNx = new Int32Array(nCells);
    }
    _edtRowHas.fill(0, 0, rows);
    for (const idx of col.blockCells) {
      const bx = idx % cols, by = (idx / cols) | 0;
      coarse[(by >> 2) * cw + (bx >> 2)] = 1;
      _edtRowHas[by] = 1;
      if (bx < minX) minX = bx;
      if (bx > maxX) maxX = bx;
      if (by < minY) minY = by;
      if (by > maxY) maxY = by;
    }
    col._structMinX = minX;
    col._structMaxX = maxX;
    col._structMinY = minY;
    col._structMaxY = maxY;
    const dist2 = col._structDist2;
    const nearCell = col._structNearCell;
    if (col.blockCells.size === 0 || maxX < 0) {
      dist2.fill(65535);
      nearCell.fill(-1);
      return coarse;
    }
    // Exact 2-pass Squared Euclidean Distance Transform restricted to padded bbox [min-14 .. max+14]
    const EDT_PAD = 14;
    const bx0 = minX > EDT_PAD ? minX - EDT_PAD : 0;
    const bx1 = maxX + EDT_PAD < cols ? maxX + EDT_PAD : cols - 1;
    const by0 = minY > EDT_PAD ? minY - EDT_PAD : 0;
    const by1 = maxY + EDT_PAD < rows ? maxY + EDT_PAD : rows - 1;
    col._structEdtX0 = bx0; col._structEdtX1 = bx1;
    col._structEdtY0 = by0; col._structEdtY1 = by1;
    const bg = S.world.blockGrid;
    const ownerVal = col.index + 1;
    let nActRows = 0;
    for (let y = minY; y <= maxY; y++) {
      if (!_edtRowHas[y]) continue;
      _edtActiveRows[nActRows++] = y;
      const ro = y * cols;
      let lastX = -1;
      for (let x = bx0; x <= bx1; x++) {
        if (bg[ro + x] === ownerVal) {
          lastX = x;
          _edtRowD2[ro + x] = 0;
          _edtRowNx[ro + x] = x;
        } else if (lastX >= 0) {
          const dx = x - lastX;
          _edtRowD2[ro + x] = dx * dx;
          _edtRowNx[ro + x] = lastX;
        } else {
          _edtRowD2[ro + x] = _EDT_INF;
          _edtRowNx[ro + x] = -1;
        }
      }
      let nextX = -1;
      for (let x = bx1; x >= bx0; x--) {
        if (bg[ro + x] === ownerVal) {
          nextX = x;
        } else if (nextX >= 0) {
          const dx = nextX - x;
          const d2 = dx * dx;
          if (d2 < _edtRowD2[ro + x]) {
            _edtRowD2[ro + x] = d2;
            _edtRowNx[ro + x] = nextX;
          }
        }
      }
    }
    const v = _edtV, z = _edtZ;
    for (let x = bx0; x <= bx1; x++) {
      let k = 0;
      const q0 = _edtActiveRows[0];
      v[0] = q0;
      z[0] = -Infinity;
      z[1] = Infinity;
      for (let ai = 1; ai < nActRows; ai++) {
        const q = _edtActiveRows[ai];
        const fq = _edtRowD2[q * cols + x];
        const qq = fq + q * q;
        while (true) {
          const vk = v[k];
          const fvk = _edtRowD2[vk * cols + x];
          const s = (qq - (fvk + vk * vk)) / (2 * (q - vk));
          if (s <= z[k]) {
            k--;
            if (k < 0) {
              k = 0;
              v[0] = q;
              z[0] = -Infinity;
              z[1] = Infinity;
              break;
            }
          } else {
            k++;
            v[k] = q;
            z[k] = s;
            z[k + 1] = Infinity;
            break;
          }
        }
      }
      let j = 0;
      for (let p = by0; p <= by1; p++) {
        while (z[j + 1] < p) j++;
        const qs = v[j];
        const dp = p - qs;
        const d2 = dp * dp + _edtRowD2[qs * cols + x];
        const dst = p * cols + x;
        dist2[dst] = d2 < 65535 ? d2 : 65535;
        nearCell[dst] = qs * cols + _edtRowNx[qs * cols + x];
      }
    }
    return coarse;
  }
  S.ensureStructCoarse = ensureStructCoarse;

  const _SQRT_HALF_PAD = 0.707107; // > sqrt(0.5^2 + 0.5^2) = max dist from any point in cell to cell center

  function hasOwnStructureWithin(col, x, y, radius) {
    if (!col || !S.world.blockGrid || col.blockCells.size === 0) return false;
    const cols = S.world.cols, rows = S.world.rows;
    let coarse = col._structCoarse;
    if (!coarse || col._structCoarseColVer !== (col._colBlockVer || 0) ||
        col._structCoarseCount !== col.blockCells.size || !col._structDist2 || col._structDist2.length !== cols * rows) {
      coarse = ensureStructCoarse(col);
    }
    if (x + radius < col._structMinX || x - radius > col._structMaxX + 1 ||
        y + radius < col._structMinY || y - radius > col._structMaxY + 1) return false;
    const r2 = radius * radius;
    // O(1) exact Euclidean distance-field fast path (within padded EDT bbox)
    if (x >= 0 && x < cols && y >= 0 && y < rows) {
      const xi = x | 0, yi = y | 0;
      if (xi >= col._structEdtX0 && xi <= col._structEdtX1 && yi >= col._structEdtY0 && yi <= col._structEdtY1) {
        const idx = yi * cols + xi;
        const cellD2 = col._structDist2[idx];
        const outerR = radius + _SQRT_HALF_PAD;
        if (cellD2 > outerR * outerR) return false;
        const innerR = radius - _SQRT_HALF_PAD;
        if (innerR >= 0 && cellD2 <= innerR * innerR) return true;
        const nIdx = col._structNearCell[idx];
        if (nIdx >= 0) {
          const ndx = (nIdx % cols + 0.5) - x;
          const ndy = (((nIdx / cols) | 0) + 0.5) - y;
          if (ndx * ndx + ndy * ndy <= r2) return true;
        }
      }
    }
    const cw = col._structCoarseW, ch = col._structCoarseH;
    const cx0 = Math.max(0, Math.floor(x - radius) >> 2);
    const cx1 = Math.min(cw - 1, Math.floor(x + radius) >> 2);
    const cy0 = Math.max(0, Math.floor(y - radius) >> 2);
    const cy1 = Math.min(ch - 1, Math.floor(y + radius) >> 2);
    let anyCoarse = false;
    for (let cy = cy0; cy <= cy1 && !anyCoarse; cy++) {
      const ro = cy * cw;
      for (let cx = cx0; cx <= cx1; cx++) {
        if (coarse[ro + cx]) { anyCoarse = true; break; }
      }
    }
    if (!anyCoarse) return false;
    const bg = S.world.blockGrid;
    const ownerVal = col.index + 1;
    const x0 = Math.max(0, Math.floor(x - radius));
    const x1 = Math.min(cols - 1, Math.ceil(x + radius));
    const y0 = Math.max(0, Math.floor(y - radius));
    const y1 = Math.min(rows - 1, Math.ceil(y + radius));
    for (let gy = y0; gy <= y1; gy++) {
      const rowOff = gy * cols;
      const dy = (gy + 0.5) - y;
      const dy2 = dy * dy;
      if (dy2 > r2) continue;
      for (let gx = x0; gx <= x1; gx++) {
        if (bg[rowOff + gx] === ownerVal) {
          const dx = (gx + 0.5) - x;
          if (dx * dx + dy2 <= r2) return true;
        }
      }
    }
    return false;
  }
  S.hasOwnStructureWithin = hasOwnStructureWithin;

  function makeGateEntryObj(gx, gy, hx, hy, ownerVal, thresh) {
    const ogx = gx - hx, ogy = gy - hy;
    const ogd = Math.sqrt(ogx * ogx + ogy * ogy) || 1;
    const ux = ogx / ogd, uy = ogy / ogd;
    return {
      x: gx, y: gy, ux, uy,
      ang: Math.atan2(ogy, ogx),
      exitX: gx + ux * 2.8, exitY: gy + uy * 2.8,
      enterX: gx - ux * 2.8, enterY: gy - uy * 2.8,
      clear: S.smokeAt(gx + ux * 2.5, gy + uy * 2.5, ownerVal) <= thresh
    };
  }

  function refreshColonyNavCaches(col, cols, rows, ownerVal, thresh, forceRebuild) {
    const hx = col.home.x, hy = col.home.y;
    const sz = col.blockCells.size;
    const needRebuild = forceRebuild || col._navVer !== S._blockGridVer || !col._navHubs ||
      col._navBlockCount !== sz || col._navCols !== cols ||
      col._navHomeX !== hx || col._navHomeY !== hy ||
      col._navAntGateCount !== S.antGateCount || col._navAntWallCount !== S.antWallCount;
    if (!needRebuild) {
      const gates = col._navGates;
      if (gates) {
        for (let gi = 0; gi < gates.length; gi++) {
          const g = gates[gi];
          g.clear = S.smokeAt(g.x + g.ux * 2.5, g.y + g.uy * 2.5, ownerVal) <= thresh;
        }
      }
      return;
    }
    const colHubs = col._navHubs || (col._navHubs = []);
    colHubs.length = 0;
    let colGates = null;
    let liveGatePts = null;
    let renderHubPts = null;
    let hasLiveGate = false;
    const bk = S.world.blockKind;
    if (bk) {
      for (const idx of col.blockCells) {
        const k = bk[idx];
        if (k === 3) {
          const hbx = (idx % cols) + 0.5, hby = ((idx / cols) | 0) + 0.5;
          const isHome = ((hbx - hx) * (hbx - hx) + (hby - hy) * (hby - hy)) <= 4.0;
          colHubs.push({ x: hbx, y: hby, isHome });
          if (!renderHubPts) renderHubPts = [];
          renderHubPts.push({ x: hbx, y: hby });
        } else if (k === 2 && S.antGateCount > 0) {
          const gbx = (idx % cols) + 0.5, gby = ((idx / cols) | 0) + 0.5;
          if (!colGates) colGates = [];
          colGates.push(makeGateEntryObj(gbx, gby, hx, hy, ownerVal, thresh));
          if (!liveGatePts) liveGatePts = [];
          liveGatePts.push({ x: gbx, y: gby });
          hasLiveGate = true;
        }
      }
    }
    if (colHubs.length === 0) colHubs.push({ x: hx, y: hy, isHome: true });
    let ringOwnCount = 0;
    if (S.antWallCount > 0 && S.world.blockGrid && sz >= 12) {
      const ring = getColonyWallRing(col);
      const bg = S.world.blockGrid;
      for (let i = 0; i < ring.length; i++) {
        const idx = ring[i].idx;
        // HOOK workstream B: wall-like tech kinds count as ring occupancy.
        if (bg[idx] === ownerVal && (bk[idx] === 1 || bk[idx] === 2 || bk[idx] === 4 || bk[idx] === 6 || bk[idx] === 7 || bk[idx] === 8 || bk[idx] === 9)) ringOwnCount++;
      }
      if (!colGates && ringOwnCount >= 12 && ringOwnCount < ring.length) {
        for (let i = 0; i < ring.length; i++) {
          const c = ring[i];
          if (!isSolidForAnt(c.x + 0.5, c.y + 0.5, ownerVal)) {
            if (!colGates) colGates = [];
            colGates.push(makeGateEntryObj(c.x + 0.5, c.y + 0.5, hx, hy, ownerVal, thresh));
            if (colGates.length >= 4) break;
          }
        }
      }
    }
    col._navGates = colGates;
    col._liveGatePts = liveGatePts;
    col._renderHubPts = renderHubPts;
    col._renderHubVer = S._blockGridVer;
    col._renderHubCols = cols;
    col._hasLiveGate = hasLiveGate;
    col._ringOwnCount = ringOwnCount;
    col._navBlockCount = sz;
    col._navCols = cols;
    col._navVer = S._blockGridVer;
    col._navHomeX = hx;
    col._navHomeY = hy;
    col._navAntGateCount = S.antGateCount;
    col._navAntWallCount = S.antWallCount;
    if (colGates) {
      let gMinX = 1e9, gMaxX = -1e9, gMinY = 1e9, gMaxY = -1e9;
      for (let gi = 0; gi < colGates.length; gi++) {
        const g = colGates[gi];
        if (g.x < gMinX) gMinX = g.x;
        if (g.x > gMaxX) gMaxX = g.x;
        if (g.y < gMinY) gMinY = g.y;
        if (g.y > gMaxY) gMaxY = g.y;
      }
      col._gateMinX = gMinX - 5.0;
      col._gateMaxX = gMaxX + 5.0;
      col._gateMinY = gMinY - 5.0;
      col._gateMaxY = gMaxY + 5.0;
    } else {
      col._gateMinX = 1e9; col._gateMaxX = -1e9; col._gateMinY = 1e9; col._gateMaxY = -1e9;
    }
  }
  S.refreshColonyNavCaches = refreshColonyNavCaches;

  function pickNearestHub(colHubs, ax, ay) {
    const n = colHubs.length;
    let bestH = colHubs[0];
    if (n === 1) return bestH;
    let bestD2 = (bestH.x - ax) * (bestH.x - ax) + (bestH.y - ay) * (bestH.y - ay);
    for (let hi = 1; hi < n; hi++) {
      const h = colHubs[hi];
      const dx = h.x - ax, dy = h.y - ay;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) { bestD2 = d2; bestH = h; }
    }
    return bestH;
  }
  S.pickNearestHub = pickNearestHub;
  // Returns 1 if a non-avoided food was within foodPreR (or carrying), 0 if definitely far from all foods.
  // ---------------------------------------------------------------------------
  // Tunneling: foragers/workers chew through ant-built walls when the detour is
  // long. User-drawn walls (wallGrid) are NEVER tunnelable. No pathfinding: a
  // simple geometric cost estimate decides tunnel-vs-go-around.
  // ---------------------------------------------------------------------------
  function tunnelableWallCellIdx(x, y, cols, rows) {
    if (!S.world.blockGrid || !S.world.blockKind) return -1;
    if (x < 0 || y < 0 || x >= cols || y >= rows) return -1;
    const idx = y * cols + x;
    // kind 1 = ant-built wall (tunnelable); gates (2), structures (0/3) and the wall-like
    // tech kinds (4/6/7/9 — reinforced walls, turrets, watchtowers, decoys) are not tunnelable.
    const k = S.world.blockKind[idx];
    if (k !== 1 && k !== 4 && k !== 6 && k !== 7 && k !== 9) return -1;
    // HOOK workstream B: anti-tunnel — raiders strongly prefer walking around a reinforced wall.
    if (k === 4) return -1;
    if (S.hasWalls && S.wallAtSim(x + 0.5, y + 0.5)) return -1; // user-drawn walls: never tunnel
    return idx;
  }

  function _foodsContains(fd) {
    for (let i = 0; i < S.world.foods.length; i++) if (S.world.foods[i] === fd) return true;
    return false;
  }

  let _tunGoalX = 0, _tunGoalY = 0;
  S._foodInUserWall = new Uint8Array(64);
  S._foodInUserWallLen = 0;
  // Pick the food/farm goal this forager would head to (remembered target first).
  // Zero-alloc: writes coordinates into _tunGoalX/_tunGoalY and returns true if found.
  function _tunnelGoal(col, ant) {
    if (ant.target && ant.target.amount > 0 && _foodsContains(ant.target)) {
      _tunGoalX = ant.target.x;
      _tunGoalY = ant.target.y;
      return true;
    }
    if (ant.carrying) return false;
    let found = false, bestD2 = Infinity;
    const senseR = Math.max(4, S.CFG.sim.tunnelSenseR || 26);
    const senseR2 = senseR * senseR;
    const ax = ant.x, ay = ant.y;
    const foods = S.world.foods;
    const nF = foods.length;
    for (let f = 0; f < nF; f++) {
      const fd = foods[f];
      if (!fd || fd.amount <= 0) continue;
      if (S.hasWalls && (f < S._foodInUserWallLen ? S._foodInUserWall[f] : S.wallAtSim(fd.x, fd.y))) continue;
      const dx = fd.x - ax, dy = fd.y - ay;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2 && d2 <= senseR2) { bestD2 = d2; _tunGoalX = fd.x; _tunGoalY = fd.y; found = true; }
    }
    if (found) return true;
    const fms = col._ownedFarms || S.world.farms;
    if (fms.length > 0) {
      for (let fi = 0; fi < fms.length; fi++) {
        const fm = fms[fi];
        if (fm.ownerColId !== col.id || fm.pool < 1.0 || fm.hp <= 0) continue;
        const dx = fm.x - ax, dy = fm.y - ay;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2 && d2 <= senseR2) { bestD2 = d2; _tunGoalX = fm.x; _tunGoalY = fm.y; found = true; }
      }
    }
    return found;
  }

  // Cost-benefit decision: if a tunnelable ant-wall cell sits between the forager
  // and its goal and the walking detour is long relative to tunneling, tunnel it.
  // Straight-line geometric estimate only (no A*). Returns {x,y,idx} cell to chew.
  function findTunnelTarget(col, ant) {
    if (S.antWallCount === 0 || !S.world.blockGrid || !S.world.blockKind) return null;
    if (ant.role === 'soldier') return null; // only foragers/workers tunnel
    if (!_tunnelGoal(col, ant)) return null;
    const cols = S.world.cols, rows = S.world.rows;
    const ax = ant.x, ay = ant.y;
    const gx = _tunGoalX, gy = _tunGoalY;
    const gdx = gx - ax, gdy = gy - ay;
    const straight2 = gdx * gdx + gdy * gdy;
    if (straight2 < 1.0) return null;
    const straight = Math.sqrt(straight2);
    const invStraight = 1 / straight;
    const dirx = gdx * invStraight, diry = gdy * invStraight;
    // Cheap gate: only scan for tunnels when the straight line to the goal is blocked.
    const probeD = straight < 2.5 ? straight : 2.5;
    const ownerVal = col.index + 1;
    if (!isSolidForAnt(ax + dirx * probeD, ay + diry * probeD, ownerVal)) return null;
    const senseR = Math.max(4, S.CFG.sim.tunnelSenseR || 26);
    const maxD = straight < senseR ? straight : senseR;
    // O(1) bounding-box reject against all ant-built walls (skips corridor scans triggered by user walls)
    if (!S._solidCoarseDirty) {
      if (_antWallMaxX < _antWallMinX) return null;
      const ex = ax + dirx * maxD, ey = ay + diry * maxD;
      const cMinX = (ax < ex ? ax : ex) - 1.5;
      const cMaxX = (ax > ex ? ax : ex) + 1.5;
      const cMinY = (ay < ey ? ay : ey) - 1.5;
      const cMaxY = (ay > ey ? ay : ey) + 1.5;
      if (cMaxX < _antWallMinX || cMinX > _antWallMaxX || cMaxY < _antWallMinY || cMinY > _antWallMaxY) return null;
    }
    const perCell = Math.max(0.05, S.CFG.sim.tunnelPerCellTime || 0.8);
    const detourRatio = Math.max(1.0, S.CFG.sim.tunnelDetourRatio || 1.5);
    const speed = Math.max(1, col.spec.speed || 20);
    // Scan a corridor toward the goal for the nearest tunnelable wall cell.
    const steps = Math.max(2, Math.ceil(maxD));
    const invStepsMaxD = maxD / steps;
    const maxDPlusSq = (maxD + 1.5) * (maxD + 1.5);
    const stepDirX = Math.round(dirx), stepDirY = Math.round(diry);
    const bk = S.world.blockKind;
    const bg = S.world.blockGrid;
    const awMinX = !S._solidCoarseDirty ? _antWallMinX : 0;
    const awMaxX = !S._solidCoarseDirty ? _antWallMaxX : (cols - 1);
    const awMinY = !S._solidCoarseDirty ? _antWallMinY : 0;
    const awMaxY = !S._solidCoarseDirty ? _antWallMaxY : (rows - 1);
    let prevBx = -999, prevBy = -999;
    for (let s = 1; s <= steps; s++) {
      const d = s * invStepsMaxD;
      const bx = (ax + dirx * d) | 0;
      const by = (ay + diry * d) | 0;
      if (bx === prevBx && by === prevBy) continue;
      prevBx = bx; prevBy = by;
      if (bx + 1 < awMinX || bx - 1 > awMaxX || by + 1 < awMinY || by - 1 > awMaxY) continue;
      for (let oy = -1; oy <= 1; oy++) {
        const cy = by + oy;
        if (cy < awMinY || cy > awMaxY) continue;
        const rowOff = cy * cols;
        for (let ox = -1; ox <= 1; ox++) {
          const cx = bx + ox;
          if (cx < awMinX || cx > awMaxX) continue;
          const tIdx = rowOff + cx;
          if (bk[tIdx] !== 1) continue;
          if (S.hasWalls && S.wallAtSim(cx + 0.5, cy + 0.5)) continue;
          // Own-wall tunnel ban (spec §5, lead merge): once the colony has
          // fort_maze/fort_reinforced, its own tech walls are forbidden to chew —
          // ants must use gates/corridors instead. Guarded: inert until
          // raid-intel's ban check exists.
          if (typeof S.raidTunnelBanCheck === 'function' && S.raidTunnelBanCheck(col, tIdx)) continue;
          const wx = cx + 0.5 - ax, wy = cy + 0.5 - ay;
          if (wx * wx + wy * wy > maxDPlusSq) continue;
          // Wall thickness along the goal direction: count consecutive wall cells.
          let thick = 1;
          for (let t = 1; t <= 4; t++) {
            const nx2 = cx + stepDirX * t, ny2 = cy + stepDirY * t;
            if (tunnelableWallCellIdx(nx2, ny2, cols, rows) >= 0) thick++; else break;
          }
          // Cost model: tunnel time (chew all `thick` cells) vs a detour of
          // detourRatio * straight-line distance. Short detour -> go around.
          // Own-colony walls are heavily discouraged: the colony keeps its own
          // fortifications intact as the default path; only a collective decision
          // (a real detour disadvantage or an explicit gate relocation) may chew them.
          const isOwnWall = bg[tIdx] === ownerVal;
          const ownWallMult = isOwnWall ? (S.CFG.sim.ownWallTunnelPenalty ?? 8.0) : 1.0;
          const tunnelTime = thick * perCell * ownWallMult;
          const detourWalk = (straight * detourRatio) / speed;
          if (detourWalk <= tunnelTime) {
            return null; // cheap detour: prefer walking around
          }
          return { x: cx, y: cy, idx: tIdx, thick };
        }
      }
    }
    return null;
  }
  S.findTunnelTarget = findTunnelTarget;

  function handleAntBuilding(col, ant, subDt, cols, ownerVal) {
    let structChanged = false;
    ant.buildTimer += subDt;
    const bx = ant.building.x, by = ant.building.y;
    const bdx = bx + 0.5 - ant.x, bdy = by + 0.5 - ant.y;
    if (ant.building.demolish) {
      const bIdx = by * cols + bx;
      const validOwnWall = !!(S.world.blockGrid && S.world.blockGrid[bIdx] === ownerVal && S.world.blockKind[bIdx] === 1);
      if (!validOwnWall || ant.buildTimer > 35) {
        ant.building = null;
        ant.buildTimer = 0;
        if (col.activeBuilder === ant) col.activeBuilder = null;
      } else if (bdx * bdx + bdy * bdy < 3.24) {
        ant.building.workTime = (ant.building.workTime || 0) + subDt;
        if (ant.building.workTime >= Math.max(0.1, S.CFG.sim.demolishTime ?? 2.0)) {
          if (demolishOwnWallCell(col, bx, by)) {
            structChanged = true;
            col.buildCooldown = Math.min(col.buildCooldown, S.CFG.sim.blockBuildCooldown * 0.4);
            if (ant.building.followKind === 2) {
              col.nextBuildKind = 2;
              col.pendingGateTarget = { x: bx, y: by, kind: 2 };
            } else {
              col.nextBuildKind = null;
            }
          }
          ant.building = null;
          ant.buildTimer = 0;
          if (col.activeBuilder === ant) col.activeBuilder = null;
        }
      }
    } else {
      const bKind = ant.building.kind | 0;
      const bCost = structureCost(bKind);
      const maxBuildTime = (bKind === 1) ? 45 : 35;
      if (bdx * bdx + bdy * bdy < 3.24) {
        const needsAmple = (ant.building.fortifyType === 'hub' || ant.building.fortifyType === 'branch');
        const fortOk = !needsAmple || col.foodBank >= Math.max(1, S.CFG.sim.ampleFoodThreshold ?? 40);
        if (fortOk && col.foodBank >= bCost && canPlaceBlock(col, bx, by, bKind)) {
          if (placeBlockCell(col, bx, by, false, bKind)) {
            structChanged = true;
            col.foodBank -= bCost;
            if (ant.building.fortifyType === 'hub') col.hubWallsBuilt = (col.hubWallsBuilt || 0) + 1;
            else if (ant.building.fortifyType === 'branch') col.branchWallsBuilt = (col.branchWallsBuilt || 0) + 1;
            else if (ant.building.fortifyType === 'threat') col.threatWallsBuilt = (col.threatWallsBuilt || 0) + 1;
            else if (ant.building.fortifyType === 'chokepoint') col.chokepointWallsBuilt = (col.chokepointWallsBuilt || 0) + 1;
            else if (ant.building.fortifyType === 'farm') {
              if (bKind === 2) col.farmGatesBuilt = (col.farmGatesBuilt || 0) + 1;
              else col.farmWallsBuilt = (col.farmWallsBuilt || 0) + 1;
            }
            if (bKind === 0 || bKind === 3) advanceTendrilTip(col, ant.building);
            if (bKind === 2 && col.pendingGateTarget && col.pendingGateTarget.x === bx && col.pendingGateTarget.y === by) {
              col.pendingGateTarget = null;
            }
            if (col.activeWallBuilder === ant) {
              col.wallBuildCooldown = S.CFG.sim.wallBuildCooldown;
              col.pendingWallTarget = null;
            } else {
              col.buildCooldown = (bKind === 1) ? S.CFG.sim.wallBuildCooldown : S.CFG.sim.blockBuildCooldown;
              col.nextBuildKind = null;
            }
            S.wake();
          }
        }
        ant.building = null;
        ant.buildTimer = 0;
        if (col.activeBuilder === ant) col.activeBuilder = null;
        if (col.activeWallBuilder === ant) col.activeWallBuilder = null;
      } else if (ant.buildTimer > maxBuildTime || !canPlaceBlock(col, bx, by, bKind) || col.foodBank < bCost) {
        if (col.activeWallBuilder === ant && ant.buildTimer > maxBuildTime && canPlaceBlock(col, bx, by, 1)) {
          col.pendingWallTarget = { x: bx, y: by, kind: 1 };
        }
        ant.building = null;
        ant.buildTimer = 0;
        if (col.activeBuilder === ant) col.activeBuilder = null;
        if (col.activeWallBuilder === ant) col.activeWallBuilder = null;
      }
    }
    return structChanged;
  }
  S.handleAntBuilding = handleAntBuilding;

  function handleAntDeliveryAndBuild(
    col, ant, dropHub, hx, hy, cols, warOn, antsDeclining, urgentGateNeeded,
    hasLiveGate, ringOwnCount, wallMinBank, pauseWalls, gateReserveAmt, wallCostNow, gateCostNow, popMargin
  ) {
    // Handle seed delivery (normal or black spider seed) -> bank seed for farm planting
    if (ant.carrySeed) {
      const sKind = ant.carrySeed;
      ant.carrySeed = null;
      ant.carrying = false;
      ant.carryAmount = 0;
      ant.raidStolenFrom = null;
      ant.a += Math.PI;
      if (sKind === 'black') {
        col.blackSeeds = (col.blackSeeds || 0) + 1;
        col.totalBlackSeedsBanked = (col.totalBlackSeedsBanked || 0) + 1;
      } else {
        col.seeds = (col.seeds || 0) + 1;
        col.totalSeedsBanked = (col.totalSeedsBanked || 0) + 1;
      }
      // Immediately try to dispatch this worker to plant if no active farm builder
      if (!col.activeFarmBuilder && ant.role === 'worker' && S.world.farms.length < S.MAX_FARMS) {
        const wantBlack = (col.blackSeeds || 0) > 0;
        const spot = S.pickFarmPlacementCell(col);
        if (spot) {
          if (wantBlack) col.blackSeeds--;
          else col.seeds--;
          ant.plantingFarm = { x: spot.x, y: spot.y, isBlack: wantBlack, timer: 0 };
          col.activeFarmBuilder = ant;
        }
      }
      return;
    }
    const deliveredAmt = (ant.carryAmount && ant.carryAmount > 0) ? ant.carryAmount : 1;
    const dropDistFromHome = Math.sqrt((dropHub.x - hx) * (dropHub.x - hx) + (dropHub.y - hy) * (dropHub.y - hy));
    ant.carrying = false;
    ant.carryAmount = 0;
    if (ant.raidStolenFrom != null && col.raidState) {
      col.raidState.deliveredTotal += deliveredAmt;
      col.raidState.trips++;
    }
    ant.raidStolenFrom = null;
    ant.a += Math.PI;
    ant.foodDelivered = (ant.foodDelivered || 0) + deliveredAmt;
    col.foodBank += deliveredAmt;
    col.deliveries = (col.deliveries || 0) + deliveredAmt;
    if (!col._recentDeliveries) col._recentDeliveries = [];
    col._recentDeliveries.push(S.worldSimTime, deliveredAmt);
    if (col._recentDeliveries.length > 400) col._recentDeliveries.splice(0, col._recentDeliveries.length - 200);
    if (!col.deliveryDistBuckets) col.deliveryDistBuckets = { near: 0, mid: 0, far: 0 };
    if (dropDistFromHome <= 5) col.deliveryDistBuckets.near += deliveredAmt;
    else if (dropDistFromHome <= 10) col.deliveryDistBuckets.mid += deliveredAmt;
    else {
      col.deliveryDistBuckets.far += deliveredAmt;
      col.nonHomeHubDeliveries = (col.nonHomeHubDeliveries || 0) + deliveredAmt;
    }
    const canBuild = (col.ants.length >= 60 || col.ants.length >= S.CFG.sim.maxAntsPerColony);
    let buildDispatched = false;
    if (urgentGateNeeded && !col.activeBuilder) {
      col.nextBuildKind = 2;
      col.buildCooldown = 0;
      if (col.foodBank >= gateCostNow) {
        const gateCell = pickBlockPlacementCell(col, 2);
        if (gateCell) {
          ant.building = gateCell;
          ant.buildTimer = 0;
          col.activeBuilder = ant;
          buildDispatched = true;
        }
      }
    }
    const pendingKind = col.activeBuilder ? (col.activeBuilder.building ? col.activeBuilder.building.kind : 0) : 0;
    const inFlightReserve = (col.activeBuilder ? structureCost(pendingKind) : 0) + (col.activeWallBuilder ? wallCostNow : 0);
    const wallTrackReady = (col.wallBuildCooldown <= 0 && !col.activeWallBuilder && !antsDeclining && col.ants.length >= 60);
    const blockTrackReady = (col.buildCooldown <= 0 && !col.activeBuilder && col.ants.length >= 60 && (!antsDeclining || col.ants.length >= 260));
    const nextBlockKind = (col.nextBuildKind !== null) ? col.nextBuildKind : 0;
    const blockReadyBank = blockTrackReady
      ? (S.CFG.sim.foodPerAnt + structureCost(nextBlockKind) + popMargin + gateReserveAmt)
      : 0;
    const wallReadyBank = wallTrackReady ? (wallMinBank + gateReserveAmt) : 0;
    const readyReserve = Math.max(gateReserveAmt, wallReadyBank, blockReadyBank);
    const rInfo = col._raidReadiness;
    const raidWarChestReserve = (
      warOn && S.colonies.length >= 2 && !col.raidState && col.raidCooldown <= 0
      && !antsDeclining && col.ants.length >= 80
      && (col.aggression || 0) >= S.clampNum(S.CFG.sim.raidAggrMin ?? 0.85, 0.05, 1.0)
      && rInfo && rInfo.hasArmyReady && !rInfo.hasBankSurplus
    ) ? rInfo.requiredBank : 0;
    const buildReserve = Math.max(inFlightReserve + readyReserve, raidWarChestReserve);
    const antCap = S.CFG.sim.maxAntsPerColony;
    const underAntCap = !(antCap > 0 && Number.isFinite(antCap)) || col.ants.length < antCap;
    if (underAntCap) {
      const aShare = S.getArcherShare(col);
      const wantsArcher = aShare > 0 && S.countArchers(col) < Math.floor((col.ants.length + 1) * aShare);
      const archerCost = S.getArcherFoodCost();
      if (wantsArcher && col.foodBank >= archerCost + buildReserve) {
        col.foodBank -= archerCost;
        col.spawned++;
        col.ants.push(S.makeAnt(
          col,
          hx + (Math.random() - 0.5) * 3,
          hy + (Math.random() - 0.5) * 3,
          (col.spawned & 1) ? 1 : -1,
          undefined,
          'archer'
        ));
        if (S.noteRoleCountDelta) S.noteRoleCountDelta(col, 'archer', 1);
        S.noteColonyBirth(col);
      } else if (col.foodBank >= S.CFG.sim.foodPerAnt + buildReserve) {
        col.foodBank -= S.CFG.sim.foodPerAnt;
        col.spawned++;
        const spawnedAnt = S.makeAnt(
          col,
          hx + (Math.random() - 0.5) * 3,
          hy + (Math.random() - 0.5) * 3,
          (col.spawned & 1) ? 1 : -1,
          undefined,
          S.pickSpawnRole(col, false)
        );
        col.ants.push(spawnedAnt);
        if (S.noteRoleCountDelta) S.noteRoleCountDelta(col, spawnedAnt.role, 1);
        S.noteColonyBirth(col);
      }
    }
    if (!buildDispatched && !pauseWalls && col.wallBuildCooldown <= 0 && !col.activeWallBuilder && canBuild) {
      if (col.foodBank >= wallMinBank + gateReserveAmt) {
        const pt = col.pendingWallTarget;
        const busyA = (col.activeBuilder && col.activeBuilder.building) ? (col.activeBuilder.building.y * cols + col.activeBuilder.building.x) : -1;
        let ringCell = (pt && canPlaceBlock(col, pt.x, pt.y, 1)) ? pt : null;
        if (!ringCell) {
          const threatCell = pickContextualWallCell(col, busyA, -1, true);
          if (threatCell && (Math.random() < 0.70 || getWallRingStats(col).coverage >= 0.5)) {
            ringCell = threatCell;
          }
        }
        // Phase 1 (maze fix): the ring hard lock is conditional — while the inner
        // ring is still <80% complete the wall track stays ring-only; once the
        // ring is ~complete, fall through to the fortification/outpost scorers
        // (pickBlockPlacementCell ringOnly=false) so walls can extend past r=11.
        // Farm enclosures are exempted from the ring-only lock so exposed farms
        // (beyond the home ring) get defended even while the ring is incomplete.
        if (!ringCell) {
          ringCell = pickBlockPlacementCell(col, 1, getWallRingStats(col).coverage < 0.80);
          if (!ringCell && S.CFG.sim.farmWallEnabled !== false && getWallRingStats(col).coverage >= 0.72) {
            const farmCell = S.pickFarmWallCell(col, busyA, -1);
            if (farmCell) ringCell = farmCell;
          }
        }
        if (isAmpleFoodForFortify(col, antsDeclining)) {
          const ringSt = getWallRingStats(col);
          if (!ringCell || (ringSt.coverage >= 0.72 && Math.random() < 0.55)) {
            const fortCell = pickFortificationWallCell(col, busyA, -1) || pickContextualWallCell(col, busyA, -1, false);
            if (fortCell) ringCell = fortCell;
          }
        }
        // Farm enclosure override: exposed farms outside the home ring get defended before
        // distant fortification work (territory defense priority). Gated on ring coverage
        // (same pattern as the ample-food override above) so the wall builder keeps finishing
        // the home ring while it is still incomplete — farm walls would otherwise starve ring
        // completion (single 3.2s builder slot). Farm enclosures still work once the ring is
        // mostly done.
        if (S.CFG.sim.farmWallEnabled !== false && col.ants.length >= 60 && getWallRingStats(col).coverage >= 0.72) {
          const farmGate = pickFarmGateCell(col, busyA, -1);
          const farmWall = farmGate ? null : S.pickFarmWallCell(col, busyA, -1);
          const farmCell = farmGate || farmWall;
          if (farmCell) ringCell = farmCell;
        }
        if (ringCell) {
          ant.building = ringCell;
          ant.buildTimer = 0;
          col.activeWallBuilder = ant;
          col.pendingWallTarget = null;
          buildDispatched = true;
        }
      }
    }
    if (!buildDispatched && col.buildCooldown <= 0 && !col.activeBuilder && canBuild) {
      if (col.nextBuildKind === null) col.nextBuildKind = chooseBuildKind(col);
      const nk = col.nextBuildKind;
      const nextCost = structureCost(nk);
      const isGate = (nk === 2);
      const urgentGate = (isGate && !hasLiveGate && ringOwnCount >= 12);
      const reqBank = urgentGate
        ? (S.CFG.sim.foodPerAnt + nextCost)
        : (isGate
            ? (col.gateDeficit > 0 && col.ants.length >= 120 ? nextCost : S.CFG.sim.foodPerAnt + nextCost + Math.ceil(popMargin * 0.5))
            : (S.CFG.sim.foodPerAnt + nextCost + popMargin + gateReserveAmt));
      if ((isGate || col.foodBank >= wallMinBank) && col.foodBank >= reqBank) {
        const targetCell = pickBlockPlacementCell(col, nk);
        if (targetCell) {
          ant.building = targetCell;
          ant.buildTimer = 0;
          col.activeBuilder = ant;
        } else {
          col.nextBuildKind = null;
        }
      }
    }
  }
  S.handleAntDeliveryAndBuild = handleAntDeliveryAndBuild;

  function dispatchIdleBuilders(
    col, cols, antsDeclining, urgentGateNeeded, hasLiveGate, ringOwnCount,
    wallMinBank, pauseWalls, gateReserveAmt, gateCostNow, popMargin
  ) {
    // 0a. Dispatch farm planter if colony has banked normal/black seeds
    if (!col.activeFarmBuilder && ((col.blackSeeds || 0) > 0 || (col.seeds || 0) > 0) && S.world.farms.length < S.MAX_FARMS) {
      const wantBlack = (col.blackSeeds || 0) > 0;
      const spot = S.pickFarmPlacementCell(col);
      if (spot) {
        let bestAnt = null, bestD2 = Infinity;
        for (let i = 0; i < col.ants.length; i++) {
          const a = col.ants[i];
          if (a.role !== 'worker' || a.carrying || a.building || a.plantingFarm || a.tendingFarm) continue;
          const dx = spot.x - a.x, dy = spot.y - a.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2) { bestD2 = d2; bestAnt = a; }
        }
        if (bestAnt) {
          if (wantBlack) col.blackSeeds--;
          else col.seeds--;
          bestAnt.plantingFarm = { x: spot.x, y: spot.y, isBlack: wantBlack, timer: 0 };
          col.activeFarmBuilder = bestAnt;
        }
      }
    }
    // 0b. Dispatch farm tenders for owned farms needing tending or repair
    const ownFarmsD = col._ownedFarms || S.world.farms;
    if (ownFarmsD.length > 0 && !col._suppressFarmTending) {
      for (let fi = 0; fi < ownFarmsD.length; fi++) {
        const fm = ownFarmsD[fi];
        if (fm.ownerColId !== col.id) continue;
        if (fm._tendingAnt && !fm._tendingAnt._dead && fm._tendingAnt.tendingFarm === fm) continue;
        fm._tendingAnt = null;
        const needsTend = (fm.untendedTime >= fm.tendInterval * 0.50) || (fm.hp < fm.maxHp * 0.92);
        if (!needsTend) continue;
        let bestAnt = null, bestD2 = 38.0 * 38.0;
        for (let i = 0; i < col.ants.length; i++) {
          const a = col.ants[i];
          if (a.role !== 'worker' || a.carrying || a.building || a.plantingFarm || a.tendingFarm) continue;
          const dx = fm.x - a.x, dy = fm.y - a.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2) { bestD2 = d2; bestAnt = a; }
        }
        if (bestAnt) {
          bestAnt.tendingFarm = fm;
          bestAnt.tendTimer = 0;
          fm._tendingAnt = bestAnt;
        }
      }
    }
    const canBuildNow = (col.ants.length >= 60 || col.ants.length >= S.CFG.sim.maxAntsPerColony);
    if (urgentGateNeeded && !col.activeBuilder) {
      col.nextBuildKind = 2;
      col.buildCooldown = 0;
      if (col.foodBank >= gateCostNow) {
        const gateCell = pickBlockPlacementCell(col, 2);
        if (gateCell) {
          const tx = gateCell.x + 0.5, ty = gateCell.y + 0.5;
          let bestAnt = null, bestD2 = Infinity;
          for (let i = 0; i < col.ants.length; i++) {
            const a = col.ants[i];
            if (a.carrying || a.building || a.guardRole || a.role === 'healer' || (col._aggroEnemies && a.role === 'soldier')) continue;
            const dx = tx - a.x, dy = ty - a.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) { bestD2 = d2; bestAnt = a; }
          }
          if (bestAnt) {
            bestAnt.building = gateCell;
            bestAnt.buildTimer = 0;
            col.activeBuilder = bestAnt;
          }
        }
      }
    }
    if (canBuildNow && !pauseWalls && col.wallBuildCooldown <= 0 && !col.activeWallBuilder) {
      if (col.foodBank >= wallMinBank + gateReserveAmt) {
        const pt = col.pendingWallTarget;
        const busyA = (col.activeBuilder && col.activeBuilder.building) ? (col.activeBuilder.building.y * cols + col.activeBuilder.building.x) : -1;
        let ringCell = (pt && canPlaceBlock(col, pt.x, pt.y, 1)) ? pt : null;
        if (!ringCell) {
          const threatCell = pickContextualWallCell(col, busyA, -1, true);
          if (threatCell && (Math.random() < 0.70 || getWallRingStats(col).coverage >= 0.5)) {
            ringCell = threatCell;
          }
        }
        // Phase 1 (maze fix): the ring hard lock is conditional — while the inner
        // ring is still <80% complete the wall track stays ring-only; once the
        // ring is ~complete, fall through to the fortification/outpost scorers
        // (pickBlockPlacementCell ringOnly=false) so walls can extend past r=11.
        // Farm enclosures are exempted from the ring-only lock so exposed farms
        // (beyond the home ring) get defended even while the ring is incomplete.
        if (!ringCell) {
          ringCell = pickBlockPlacementCell(col, 1, getWallRingStats(col).coverage < 0.80);
          if (!ringCell && S.CFG.sim.farmWallEnabled !== false && getWallRingStats(col).coverage >= 0.72) {
            const farmCell = S.pickFarmWallCell(col, busyA, -1);
            if (farmCell) ringCell = farmCell;
          }
        }
        if (isAmpleFoodForFortify(col, antsDeclining)) {
          const ringSt = getWallRingStats(col);
          if (!ringCell || (ringSt.coverage >= 0.72 && Math.random() < 0.55)) {
            const fortCell = pickFortificationWallCell(col, busyA, -1) || pickContextualWallCell(col, busyA, -1, false);
            if (fortCell) ringCell = fortCell;
          }
        }
        // Farm enclosure override: exposed farms outside the home ring get defended before
        // distant fortification work (territory defense priority). Gated on ring coverage
        // (same pattern as the ample-food override above) so the wall builder keeps finishing
        // the home ring while it is still incomplete — farm walls would otherwise starve ring
        // completion (single 3.2s builder slot). Farm enclosures still work once the ring is
        // mostly done.
        if (S.CFG.sim.farmWallEnabled !== false && col.ants.length >= 60 && getWallRingStats(col).coverage >= 0.72) {
          const farmGate = pickFarmGateCell(col, busyA, -1);
          const farmWall = farmGate ? null : S.pickFarmWallCell(col, busyA, -1);
          const farmCell = farmGate || farmWall;
          if (farmCell) ringCell = farmCell;
        }
        if (ringCell) {
          const tx = ringCell.x + 0.5, ty = ringCell.y + 0.5;
          let bestAnt = null, bestD2 = Infinity;
          for (let i = 0; i < col.ants.length; i++) {
            const a = col.ants[i];
            if (a.carrying || a.building || a.guardRole || a.role === 'healer' || (col._aggroEnemies && a.role === 'soldier')) continue;
            const dx = tx - a.x, dy = ty - a.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) { bestD2 = d2; bestAnt = a; }
          }
          if (bestAnt) {
            bestAnt.building = ringCell;
            bestAnt.buildTimer = 0;
            col.activeWallBuilder = bestAnt;
            col.pendingWallTarget = null;
          }
        }
      }
    }
    if (canBuildNow && col.buildCooldown <= 0 && !col.activeBuilder) {
      if (col.nextBuildKind === null) col.nextBuildKind = chooseBuildKind(col);
      const nk = col.nextBuildKind;
      const nextCost = structureCost(nk);
      const urgentGate = (nk === 2 && !hasLiveGate && ringOwnCount >= 12);
      const refPopCap = (S.CFG.sim.maxAntsPerColony > 0 && Number.isFinite(S.CFG.sim.maxAntsPerColony)) ? S.CFG.sim.maxAntsPerColony : 320;
      const lowPop = col.ants.length < refPopCap * 0.92;
      const isOutpostWall = (nk === 1 && getWallRingStats(col).ringOpenPlaceable === 0);
      const minBank = urgentGate
        ? (S.CFG.sim.foodPerAnt + nextCost)
        : (nk === 2
            ? (col.gateDeficit > 0 && col.ants.length >= 120 ? nextCost : S.CFG.sim.foodPerAnt + nextCost + Math.ceil(popMargin * 0.5))
            : (nk === 0 && lowPop
                ? S.CFG.sim.foodPerAnt * 2 + nextCost + popMargin + gateReserveAmt
                : S.CFG.sim.foodPerAnt + nextCost + popMargin + gateReserveAmt + (isOutpostWall ? 24 : 0)));
      if ((nk === 2 || (!pauseWalls && col.foodBank >= wallMinBank && (!isOutpostWall || !antsDeclining))) && col.foodBank >= minBank) {
        const targetCell = pickBlockPlacementCell(col, nk);
        if (targetCell) {
          const tx = targetCell.x + 0.5, ty = targetCell.y + 0.5;
          let bestAnt = null, bestD2 = Infinity;
          for (let i = 0; i < col.ants.length; i++) {
            const a = col.ants[i];
            if (a.carrying || a.building || a.guardRole || a.role === 'healer' || (col._aggroEnemies && a.role === 'soldier')) continue;
            const dx = tx - a.x, dy = ty - a.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) { bestD2 = d2; bestAnt = a; }
          }
          if (bestAnt) {
            bestAnt.building = targetCell;
            bestAnt.buildTimer = 0;
            col.activeBuilder = bestAnt;
          }
        } else {
          col.nextBuildKind = null;
        }
      }
    }
  }
  S.dispatchIdleBuilders = dispatchIdleBuilders;

  // ================================================================ WALL CLAIMS & HEALING ==
  // Colony ants claim nearby user-drawn walls (wallGrid space) and heal them:
  // - claim radius (~10 cells): an unclaimed user-wall cell becomes owned by the colony whose
  //   ant is nearest within radius (one claim per cell; ownership stable until repainted/erased);
  // - healers restore damaged claimed walls at wallHealRegenPerSec while a healer is near;
  // - any colony ant near a damaged claimed wall passively regen (wallClaimRegenPerSec);
  // - ant-built neutral walls/gates adjacent to a live colony ant convert to that colony
  //   (reuses convertNeutralWall; non-healers use the free path, healers pay convertFoodCost).
  // User walls take no sim damage (they are indestructible), so HP only exists after test damage;
  // regen restores toward wallMaxHp. Bedrock cells are never claimed, healed, or erased.
  // Reusable spatial hash buffers for stepWallClaims (avoids O(wallCells * ants) scans & Array.from allocs)
  let _clHead = new Int32Array(0);
  let _clNearMask = new Uint8Array(0);
  let _clGridW = 0, _clGridH = 0;
  let _clCap = 0;
  let _clNext = new Int32Array(0);
  let _clX = new Float32Array(0);
  let _clY = new Float32Array(0);
  let _clCol = new Uint16Array(0);
  let _clAntIdx = new Int32Array(0);
  let _clIsHealer = new Uint8Array(0);

  function rebuildUnclaimedWallCoarse() {
    S._unclaimedWallCoarse.fill(0);
    _unclaimedWallTotal = 0;
    S._unclaimedWallDirty = false;
    if (!S.hasWalls) return;
    if (S._wallBboxDirty) S.updateWallSimBounds();
    if (S._wallMaxIx < S._wallMinIx) return;
    const wg = S.wallGrid, bg = S.bedrockGrid, wo = S.wallOwner;
    for (let iy = S._wallMinIy; iy <= S._wallMaxIy; iy++) {
      const ro = iy * S.WALL_COLS;
      const byRow = (iy >> S.WALL_CLAIM_BSHIFT) * S.WALL_CLAIM_BW;
      for (let ix = S._wallMinIx; ix <= S._wallMaxIx; ix++) {
        const idx = ro + ix;
        if (wg[idx] && !bg[idx] && !wo[idx]) {
          S._unclaimedWallCoarse[byRow + (ix >> S.WALL_CLAIM_BSHIFT)]++;
          _unclaimedWallTotal++;
        }
      }
    }
  }

  // Structural claim of NEUTRAL block-grid cells (owner 0, kind 0/3/4/6/7/9):
  // a worker must PHYSICALLY work the cell — walk to it, stay adjacent for
  // neutralClaimWorkTime, then the cell flips to that colony. Proximity alone
  // is never enough (user's ruling 2026-12-17). One worker per cell at a time;
  // a second ant can stack on the same cell. Food cost per claim (0 = free).
  function stepNeutralClaims(dt) {
    if (!S.world || !S.world.neutralCells || S.world.neutralCells.size === 0) return;
    if (!S.colonies || S.colonies.length === 0) return;
    const workTime = Math.max(0.5, S.CFG.sim.neutralClaimWorkTime ?? 3.0);
    const reachR2 = 3.24; // same adjacency radius as the build action (~1.8 cells)
    const colsW = S.world.cols, rowsW = S.world.rows;
    const bgW = S.world.blockGrid, bkW = S.world.blockKind;
    // Coarse bucket grid over neutral cells (reuse the wall-claim ant hash).
    const bucketSz = 4.0;
    const invBucket = 1 / bucketSz;
    const gw = Math.max(1, Math.ceil(colsW * invBucket));
    const gh = Math.max(1, Math.ceil(rowsW * invBucket));
    const gwM1 = gw - 1, ghM1 = gh - 1;
    // Collect neutral structural cells into a scratch list (reused across calls).
    if (!stepNeutralClaims._cells) stepNeutralClaims._cells = [];
    const cells = stepNeutralClaims._cells;
    cells.length = 0;
    for (const idx of S.world.neutralCells) {
      if (bgW[idx] !== 0) continue;
      const k = bkW[idx];
      if (k !== 0 && k !== 3 && k !== 4 && k !== 6 && k !== 7 && k !== 9) continue;
      cells.push(idx);
    }
    if (cells.length === 0) return;
    // Bucket cells.
    const head = new Int32Array(gw * gh).fill(-1);
    const next = new Int32Array(cells.length);
    for (let i = 0; i < cells.length; i++) {
      const idx = cells[i];
      const bx = idx % colsW, by = (idx / colsW) | 0;
      let cx = ((bx + 0.5) * invBucket) | 0;
      let cy = ((by + 0.5) * invBucket) | 0;
      if (cx < 0) cx = 0; else if (cx > gwM1) cx = gwM1;
      if (cy < 0) cy = 0; else if (cy > ghM1) cy = ghM1;
      const slot = cy * gw + cx;
      next[i] = head[slot];
      head[slot] = i;
    }
    // For each cell, find the nearest living non-carrying worker within reach.
    for (let i = 0; i < cells.length; i++) {
      const idx = cells[i];
      const bx = idx % colsW, by = (idx / colsW) | 0;
      const sx = bx + 0.5, sy = by + 0.5;
      let cx = (sx * invBucket) | 0;
      let cy = (sy * invBucket) | 0;
      if (cx < 0) cx = 0; else if (cx > gwM1) cx = gwM1;
      if (cy < 0) cy = 0; else if (cy > ghM1) cy = ghM1;
      let bestCi = -1, bestA = null, bestD2 = reachR2;
      for (let qy = (cy > 0 ? cy - 1 : 0); qy <= (cy < ghM1 ? cy + 1 : ghM1); qy++) {
        for (let qx = (cx > 0 ? cx - 1 : 0); qx <= (cx < gwM1 ? cx + 1 : gwM1); qx++) {
          // Scan colonies' ants directly (neutral cells are rare; O(colonies*ants)
          // over a small neighborhood is cheaper than building a full hash).
          for (let ci = 0; ci < S.colonies.length; ci++) {
            const ants = S.colonies[ci].ants;
            for (let ai = 0; ai < ants.length; ai++) {
              const a = ants[ai];
              if (a._dead || a.hp <= 0) continue;
              if (a.role !== 'worker' || a.carrying || a.building) continue;
              const ddx = a.x - sx, ddy = a.y - sy;
              const d2 = ddx * ddx + ddy * ddy;
              if (d2 < bestD2) { bestD2 = d2; bestCi = ci; bestA = a; }
            }
          }
        }
      }
      if (!bestA) continue;
      // Progress bookkeeping on the ant (single cell at a time).
      if (bestA._claimCell !== idx) {
        bestA._claimCell = idx;
        bestA._claimTime = 0;
      }
      bestA._claimTime = (bestA._claimTime || 0) + dt;
      if (bestA._claimTime >= workTime) {
        // Claim the cell for bestCi.
        const colC = S.colonies[bestCi];
        const ownerVal = bestCi + 1;
        bgW[idx] = ownerVal;
        colC.blockCells.add(idx);
        colC._colBlockVer = (colC._colBlockVer || 0) + 1;
        const maxHp = Math.max(1, S.CFG.sim.blockHp || 40);
        S.world.blockHp[idx] = Math.max(S.world.blockHp[idx] || 0, maxHp * 0.6);
        S.world.blockSmokeTime[idx] = 0;
        S.world.neutralCells.delete(idx);
        colC.health = (colC.health || 0) + (S.world.blockHp[idx] || 0);
        bestA._claimCell = null;
        bestA._claimTime = 0;
        S.markBlockGridDirty();
        S._solidCoarseDirty = true;
        S.wake();
      }
    }
  }
  S.stepNeutralClaims = stepNeutralClaims;

  function stepWallClaims(dt) {
    const nCols = S.colonies.length;
    if (nCols === 0) return;
    const claimR = Math.max(1, S.CFG.sim.claimRadius || 10);
    const claimR2 = claimR * claimR;
    const regenPerSec = Math.max(0, S.CFG.sim.wallClaimRegenPerSec || 2.0);
    const healPerSec = Math.max(0, S.CFG.sim.wallHealRegenPerSec || 6.0);
    const healR = Math.max(1, S.CFG.sim.healRadius || 4.0);
    const healR2 = healR * healR;
    const convCost = Math.max(0, S.CFG.sim.convertFoodCost ?? 15);

    if (S.hasWalls && S._unclaimedWallDirty) rebuildUnclaimedWallCoarse();
    const doPass1 = S.hasWalls && _unclaimedWallTotal > 0;
    const doPass2 = S._claimedWalls.size > 0;
    const doPass3 = !!(S.world.neutralCells && S.world.neutralCells.size > 0 && S.antWallCount + S.antGateCount > 0);
    if (!doPass1 && !doPass2 && !doPass3) return;

    // Build reusable ant spatial hash lazily (only when at least one pass actually needs proximity queries)
    const bucketSz = Math.max(2.6, claimR, healR);
    const invBucket = 1 / bucketSz;
    const gw = Math.max(1, Math.ceil(S.world.cols * invBucket));
    const gh = Math.max(1, Math.ceil(S.world.rows * invBucket));
    const gwM1 = gw - 1, ghM1 = gh - 1;
    let hashBuilt = false;
    let ax0 = Infinity, ay0 = Infinity, ax1 = -Infinity, ay1 = -Infinity;

    function ensureClaimAntHash() {
      if (hashBuilt) return;
      hashBuilt = true;
      let totalAnts = 0;
      for (let ci = 0; ci < nCols; ci++) totalAnts += S.colonies[ci].ants.length;
      if (_clGridW !== gw || _clGridH !== gh) {
        _clGridW = gw; _clGridH = gh;
        _clHead = new Int32Array(gw * gh);
        _clNearMask = new Uint8Array(gw * gh);
      }
      if (totalAnts > _clCap) {
        _clCap = Math.max(256, totalAnts * 2);
        _clNext = new Int32Array(_clCap);
        _clX = new Float32Array(_clCap);
        _clY = new Float32Array(_clCap);
        _clCol = new Uint16Array(_clCap);
        _clAntIdx = new Int32Array(_clCap);
        _clIsHealer = new Uint8Array(_clCap);
      }
      _clHead.fill(-1);
      _clNearMask.fill(0);
      let k = 0;
      for (let ci = 0; ci < nCols; ci++) {
        const ants = S.colonies[ci].ants;
        const nA = ants.length;
        for (let ai = 0; ai < nA; ai++) {
          const a = ants[ai];
          if (a._dead || a.hp <= 0) continue;
          const x = a.x, y = a.y;
          if (x < ax0) ax0 = x;
          if (x > ax1) ax1 = x;
          if (y < ay0) ay0 = y;
          if (y > ay1) ay1 = y;
          _clX[k] = x;
          _clY[k] = y;
          _clCol[k] = ci;
          _clAntIdx[k] = ai;
          _clIsHealer[k] = (a.role === 'healer') ? 1 : 0;
          let bx = (x * invBucket) | 0;
          if (bx < 0) bx = 0; else if (bx > gwM1) bx = gwM1;
          let by = (y * invBucket) | 0;
          if (by < 0) by = 0; else if (by > ghM1) by = ghM1;
          const bIdx = by * gw + bx;
          _clNext[k] = _clHead[bIdx];
          _clHead[bIdx] = k;
          k++;
        }
      }
      // 3x3 dilate occupied buckets into _clNearMask so empty 8x8 wall blocks reject in O(1)
      for (let by = 0; by < gh; by++) {
        const ro = by * gw;
        for (let bx = 0; bx < gw; bx++) {
          if (_clHead[ro + bx] === -1) continue;
          const nx0 = bx > 0 ? bx - 1 : 0, nx1 = bx < gwM1 ? bx + 1 : gwM1;
          const ny0 = by > 0 ? by - 1 : 0, ny1 = by < ghM1 ? by + 1 : ghM1;
          for (let ny = ny0; ny <= ny1; ny++) {
            const nro = ny * gw;
            for (let nx = nx0; nx <= nx1; nx++) _clNearMask[nro + nx] = 1;
          }
        }
      }
    }

    const sxStep = S.size.w / (S.WALL_COLS * S.world.cellSize);
    const syStep = S.size.h / (S.WALL_ROWS * S.world.cellSize);

    // Pass 1: claim unclaimed user-wall cells using 8x8 coarse blocks + ant spatial hash.
    if (doPass1) {
      ensureClaimAntHash();
      if (ax1 > ax0 || ay1 > ay0) {
        let gx0 = Math.floor((ax0 - claimR) * S.world.cellSize / S.size.w * S.WALL_COLS);
        let gx1 = Math.ceil((ax1 + claimR) * S.world.cellSize / S.size.w * S.WALL_COLS);
        let gy0 = Math.floor((ay0 - claimR) * S.world.cellSize / S.size.h * S.WALL_ROWS);
        let gy1 = Math.ceil((ay1 + claimR) * S.world.cellSize / S.size.h * S.WALL_ROWS);
        if (gx0 < S._wallMinIx) gx0 = S._wallMinIx;
        if (gx1 > S._wallMaxIx) gx1 = S._wallMaxIx;
        if (gy0 < S._wallMinIy) gy0 = S._wallMinIy;
        if (gy1 > S._wallMaxIy) gy1 = S._wallMaxIy;
        if (gx0 < 0) gx0 = 0;
        if (gx1 >= S.WALL_COLS) gx1 = S.WALL_COLS - 1;
        if (gy0 < 0) gy0 = 0;
        if (gy1 >= S.WALL_ROWS) gy1 = S.WALL_ROWS - 1;
        if (gx0 <= gx1 && gy0 <= gy1) {
          const wg = S.wallGrid, bg = S.bedrockGrid, wo = S.wallOwner;
          const bxStart = gx0 >> S.WALL_CLAIM_BSHIFT, bxEnd = gx1 >> S.WALL_CLAIM_BSHIFT;
          const byStart = gy0 >> S.WALL_CLAIM_BSHIFT, byEnd = gy1 >> S.WALL_CLAIM_BSHIFT;
          for (let cby = byStart; cby <= byEnd; cby++) {
            const cbyRow = cby * S.WALL_CLAIM_BW;
            const iy0 = Math.max(gy0, cby << S.WALL_CLAIM_BSHIFT);
            const iy1 = Math.min(gy1, ((cby + 1) << S.WALL_CLAIM_BSHIFT) - 1);
            let aby0 = (((iy0 + 0.5) * syStep) * invBucket) | 0;
            let aby1 = (((iy1 + 0.5) * syStep) * invBucket) | 0;
            if (aby0 < 0) aby0 = 0; else if (aby0 > ghM1) aby0 = ghM1;
            if (aby1 < 0) aby1 = 0; else if (aby1 > ghM1) aby1 = ghM1;
            for (let cbx = bxStart; cbx <= bxEnd; cbx++) {
              const blkIdx = cbyRow + cbx;
              if (S._unclaimedWallCoarse[blkIdx] === 0) continue;
              const ix0 = Math.max(gx0, cbx << S.WALL_CLAIM_BSHIFT);
              const ix1 = Math.min(gx1, ((cbx + 1) << S.WALL_CLAIM_BSHIFT) - 1);
              let abx0 = (((ix0 + 0.5) * sxStep) * invBucket) | 0;
              let abx1 = (((ix1 + 0.5) * sxStep) * invBucket) | 0;
              if (abx0 < 0) abx0 = 0; else if (abx0 > gwM1) abx0 = gwM1;
              if (abx1 < 0) abx1 = 0; else if (abx1 > gwM1) abx1 = gwM1;
              let nearAnyAnt = false;
              for (let aby = aby0; aby <= aby1 && !nearAnyAnt; aby++) {
                const aro = aby * gw;
                for (let abx = abx0; abx <= abx1; abx++) {
                  if (_clNearMask[aro + abx]) { nearAnyAnt = true; break; }
                }
              }
              if (!nearAnyAnt) continue;
              for (let iy = iy0; iy <= iy1; iy++) {
                const ro = iy * S.WALL_COLS;
                const sy = (iy + 0.5) * syStep;
                let cy = (sy * invBucket) | 0;
                if (cy < 0) cy = 0; else if (cy > ghM1) cy = ghM1;
                const qy0 = cy > 0 ? cy - 1 : 0, qy1 = cy < ghM1 ? cy + 1 : ghM1;
                for (let ix = ix0; ix <= ix1; ix++) {
                  const idx = ro + ix;
                  if (!wg[idx] || bg[idx] || wo[idx]) continue;
                  const sx = (ix + 0.5) * sxStep;
                  let cx = (sx * invBucket) | 0;
                  if (cx < 0) cx = 0; else if (cx > gwM1) cx = gwM1;
                  if (!_clNearMask[cy * gw + cx]) continue;
                  const qx0 = cx > 0 ? cx - 1 : 0, qx1 = cx < gwM1 ? cx + 1 : gwM1;
                  let bestD2 = claimR2, bestOwner = 0;
                  for (let qy = qy0; qy <= qy1; qy++) {
                    const qro = qy * gw;
                    for (let qx = qx0; qx <= qx1; qx++) {
                      for (let j = _clHead[qro + qx]; j !== -1; j = _clNext[j]) {
                        const ddx = _clX[j] - sx, ddy = _clY[j] - sy;
                        const d2 = ddx * ddx + ddy * ddy;
                        if (d2 < bestD2) {
                          bestD2 = d2;
                          bestOwner = _clCol[j] + 1;
                        } else if (d2 === bestD2 && bestOwner > 0) {
                          const own = _clCol[j] + 1;
                          if (own < bestOwner) bestOwner = own;
                        }
                      }
                    }
                  }
                  if (bestOwner > 0) {
                    wo[idx] = bestOwner;
                    S._claimedWalls.add(idx);
                    S.wallDirty = true;
                    if (S._unclaimedWallCoarse[blkIdx] > 0) S._unclaimedWallCoarse[blkIdx]--;
                    if (_unclaimedWallTotal > 0) _unclaimedWallTotal--;
                  }
                }
              }
            }
          }
        }
      }
    }

    // Pass 2: heal damaged claimed user walls (healer boost + worker passive regen).
    if (doPass2) {
      const maxHp = Math.max(1, S.wallMaxHp);
      for (const idx of S._claimedWalls) {
        if (!S.wallGrid[idx] || S.bedrockGrid[idx]) { S._claimedWalls.delete(idx); S.wallOwner[idx] = 0; continue; }
        const hp = S.wallHp[idx];
        if (hp <= 0) { S._claimedWalls.delete(idx); continue; }   // undamaged: nothing to heal
        if (hp >= maxHp - 0.05) { S.wallHp[idx] = 0; S._claimedWalls.delete(idx); S.wallDirty = true; continue; }
        const ownerVal = S.wallOwner[idx];
        if (ownerVal < 1 || ownerVal > nCols) { S.wallOwner[idx] = 0; S.wallHp[idx] = 0; S._claimedWalls.delete(idx); S._unclaimedWallDirty = true; continue; }
        const ownerCi = ownerVal - 1;
        if (!S.colonies[ownerCi]) { S.wallOwner[idx] = 0; S.wallHp[idx] = 0; S._claimedWalls.delete(idx); S._unclaimedWallDirty = true; continue; }
        ensureClaimAntHash();
        const ixw = idx % S.WALL_COLS, iyw = (idx / S.WALL_COLS) | 0;
        const sx = (ixw + 0.5) * sxStep;
        const sy = (iyw + 0.5) * syStep;
        let cx = (sx * invBucket) | 0;
        if (cx < 0) cx = 0; else if (cx > gwM1) cx = gwM1;
        let cy = (sy * invBucket) | 0;
        if (cy < 0) cy = 0; else if (cy > ghM1) cy = ghM1;
        if (!_clNearMask[cy * gw + cx]) continue;
        const qx0 = cx > 0 ? cx - 1 : 0, qx1 = cx < gwM1 ? cx + 1 : gwM1;
        const qy0 = cy > 0 ? cy - 1 : 0, qy1 = cy < ghM1 ? cy + 1 : ghM1;
        let hasAntNear = false, hasHealerNear = false;
        for (let qy = qy0; qy <= qy1 && !(hasAntNear && hasHealerNear); qy++) {
          const qro = qy * gw;
          for (let qx = qx0; qx <= qx1; qx++) {
            for (let j = _clHead[qro + qx]; j !== -1; j = _clNext[j]) {
              if (_clCol[j] !== ownerCi) continue;
              const ddx = _clX[j] - sx, ddy = _clY[j] - sy;
              const d2 = ddx * ddx + ddy * ddy;
              if (d2 <= claimR2) hasAntNear = true;
              if (_clIsHealer[j] && d2 <= healR2) {
                hasHealerNear = true;
                if (hasAntNear) break;
              }
            }
            if (hasAntNear && hasHealerNear) break;
          }
        }
        if (!hasAntNear) continue;   // no colony ant nearby: no regen
        const rate = (hasHealerNear ? healPerSec : regenPerSec) * dt;
        if (rate > 0) {
          const newHp = Math.min(maxHp, hp + rate);
          S.wallHp[idx] = newHp;
          S.wallDirty = true;
          if (newHp >= maxHp - 0.05) { S.wallHp[idx] = 0; S._claimedWalls.delete(idx); }
        }
      }
    }

    // Pass 3: convert ant-built neutral walls/gates adjacent to a live colony ant.
    if (doPass3) {
      let anyCanAfford = false;
      for (let ci = 0; ci < nCols; ci++) {
        if (S.colonies[ci].ants.length > 0 && (S.colonies[ci].foodBank || 0) >= convCost) {
          anyCanAfford = true;
          break;
        }
      }
      if (anyCanAfford) {
        ensureClaimAntHash();
        const convR2 = 2.6 * 2.6;
        const colsW = S.world.cols;
        const bgW = S.world.blockGrid, bkW = S.world.blockKind;
        for (const idx of S.world.neutralCells) {
          if (bgW[idx] !== 0) continue;
          const k = bkW[idx];
          if (k !== 1 && k !== 2) continue;
          // Structural claim (tendril/hub/wall-like tech): a worker must physically
          // work the cell — proximity alone is not enough. See stepNeutralClaims.
          if (k === 0 || k === 3 || k === 4 || k === 6 || k === 7 || k === 9) continue;
          const bx = idx % colsW, by = (idx / colsW) | 0;
          const sx = bx + 0.5, sy = by + 0.5;
          let cx = (sx * invBucket) | 0;
          if (cx < 0) cx = 0; else if (cx > gwM1) cx = gwM1;
          let cy = (sy * invBucket) | 0;
          if (cy < 0) cy = 0; else if (cy > ghM1) cy = ghM1;
          if (!_clNearMask[cy * gw + cx]) continue;
          const qx0 = cx > 0 ? cx - 1 : 0, qx1 = cx < gwM1 ? cx + 1 : gwM1;
          const qy0 = cy > 0 ? cy - 1 : 0, qy1 = cy < ghM1 ? cy + 1 : ghM1;
          let bestCi = nCols, bestAi = 0x7fffffff;
          for (let qy = qy0; qy <= qy1; qy++) {
            const qro = qy * gw;
            for (let qx = qx0; qx <= qx1; qx++) {
              for (let j = _clHead[qro + qx]; j !== -1; j = _clNext[j]) {
                const cIdx = _clCol[j];
                if (cIdx > bestCi) continue;
                const aIdx = _clAntIdx[j];
                if (cIdx === bestCi && aIdx >= bestAi) continue;
                const colC = S.colonies[cIdx];
                if ((colC.foodBank || 0) < convCost) continue;
                const ddx = _clX[j] - sx, ddy = _clY[j] - sy;
                if (ddx * ddx + ddy * ddy <= convR2) {
                  bestCi = cIdx;
                  bestAi = aIdx;
                }
              }
            }
          }
          if (bestCi < nCols) {
            const colC = S.colonies[bestCi];
            const a = colC.ants[bestAi];
            if (a && !a._dead && a.hp > 0) {
              const res = convertNeutralWall(colC, bx, by, a.role === 'healer' ? { ant: a } : { free: true });
              if (res.ok) {
                S.world.neutralCells.delete(idx);
                S.markBlockGridDirty();
                S._solidCoarseDirty = true;
                S.wallFlowDirty = true;
              }
            }
          }
        }
      }
    }
  }

  // === HOOK workstream B: TECH STRUCTURE RUNTIME (turret, traps, watchtower, decoy, mortar, cloud) ===
  // Coarse-cadence updates, O(1)-cached reads, capped counts. Inert until S.isTechUnlocked lands.

  function stepTechStructures(dt, cols, rows) {
    if (!S.isTechUnlocked) return; // core engine not landed: stay completely inert
    syncLabCells();
    stepSporeClouds(dt);
    stepTrapField(dt);
    stepWatchtowersAndDecoys(dt);
    stepSmokestacks(dt);
    stepTurrets(dt, cols, rows);
    stepSporeEmitters(dt);
    stepFieldMortars(dt, cols, rows);
    stepFarmNetwork(dt);
    stepLabDefenses(dt, cols, rows);
    stepBreachCharges(dt, cols, rows);
  }

  // --- Breach Charges (proj_breach): timed shock entry ---
  // A raider of a colony with proj_breach places a charge on an ENEMY wall/gate
  // cell near it. The breached cell becomes non-solid for breachWindowSec, then
  // restores (kind + owner + HP untouched; only solidity is suppressed while a
  // live breach covers the cell). Triggered world effect (capability), not a
  // stat multiplier. Per-raider local decision — no colony-wide communication.
  const _breachCells = []; // {idx, until}
  function breachOpenAt(idx, now) {
    for (let i = 0; i < _breachCells.length; i++) {
      const b = _breachCells[i];
      if (b.idx === idx && b.until > now) return true;
    }
    return false;
  }
  S.breachOpenAt = breachOpenAt;

  function stepBreachCharges(dt, cols, rows) {
    const st = S.CFG.sim.structs;
    const now = S.windowSimTime();
    const windowSec = Math.max(0.5, st.breachWindowSec !== undefined ? st.breachWindowSec : 4.0);
    const cost = Math.max(0, st.breachCostFood !== undefined ? st.breachCostFood : 12);
    const senseR = Math.max(1, st.breachRadius !== undefined ? st.breachRadius : 1.5);
    const senseR2 = senseR * senseR;
    const cooldown = Math.max(1, st.breachCooldown !== undefined ? st.breachCooldown : 6.0);
    // Expire dead entries (cheap: list stays tiny).
    for (let i = _breachCells.length - 1; i >= 0; i--) {
      if (_breachCells[i].until <= now) _breachCells.splice(i, 1);
    }
    const bk = S.world.blockKind, bg = S.world.blockGrid;
    if (!bk || !bg) return;
    for (const col of S.colonies) {
      if (!S.isTechUnlocked(col, 'proj_breach')) continue; // tech gate: only breach-charge colonies
      if ((col.foodBank || 0) < cost) continue;
      const ants = col.ants;
      for (let ai = 0; ai < ants.length; ai++) {
        const a = ants[ai];
        if (a._dead || a.hp <= 0 || !a.raiding) continue;
        if (a._breachCd !== undefined && now - a._breachCd < cooldown) continue;
        // Find the nearest ENEMY wall/gate cell within sense radius (local sense only).
        let hitIdx = -1, bestD2 = Infinity;
        for (const ec of S.colonies) {
          if (ec.id === col.id) continue;
          if (S.areColoniesAllied && S.areColoniesAllied(col, ec)) continue;
          const eOwner = ec.index + 1;
          for (const idx of ec.blockCells) {
            const k = bk[idx];
            if (k !== 1 && k !== 2 && k !== 4 && k !== 8) continue; // wall/reinf/gate/oneway only
            if (bg[idx] !== eOwner) continue;
            if (breachOpenAt(idx, now)) continue; // already open: no point re-charging
            const cx = (idx % cols) + 0.5, cy = ((idx / cols) | 0) + 0.5;
            const dx = cx - a.x, dy = cy - a.y;
            const d2 = dx * dx + dy * dy;
            if (d2 <= senseR2 && d2 < bestD2) { bestD2 = d2; hitIdx = idx; }
          }
        }
        if (hitIdx < 0) continue;
        // Place the charge: spend food, mark the cell open for windowSec.
        col.foodBank -= cost;
        a._breachCd = now;
        _breachCells.push({ idx: hitIdx, until: now + windowSec });
        S._solidCoarseDirty = true;
        S.wake();
      }
    }
  }

  // HOOK workstream B + Art Pass: sync per-colony research lab entities (ts.labs) for
  // entity rendering (Task 3) AND ts.labCells for myco_vault / myco_overclock / myco_traplab defenses.
  function syncLabCells() {
    const cols = S.world.cols;
    const bg = S.world.blockGrid, bk = S.world.blockKind;
    if (!bg || !cols) return;
    for (const col of S.colonies) {
      const ts = getTechState(col);
      if (!ts) continue;
      if (!ts.labs) ts.labs = [];
      const vaulted = _techOn(col, 'myco_vault');
      const overclocked = _techOn(col, 'myco_overclock');
      const trapped = _techOn(col, 'myco_traplab');
      const wantsVault = vaulted || overclocked || trapped;
      const primaryIdx = (col.tech && col.tech.labCell !== null && col.tech.labCell !== undefined) ? col.tech.labCell : -1;
      const flagKey = (vaulted ? 1 : 0) | (overclocked ? 2 : 0) | (trapped ? 4 : 0);
      if (ts._labVer === S._blockGridVer && ts._labPrimary === primaryIdx && ts._labFlags === flagKey) continue;
      ts._labVer = S._blockGridVer;
      ts._labPrimary = primaryIdx;
      ts._labFlags = flagKey;

      const ownerVal = col.index + 1;
      ts.labs.length = 0;
      if (primaryIdx >= 0 && col.blockCells.has(primaryIdx) && bg[primaryIdx] === ownerVal) {
        ts.labs.push({
          idx: primaryIdx,
          x: (primaryIdx % cols) + 0.5,
          y: ((primaryIdx / cols) | 0) + 0.5,
          vaulted,
          overclocked,
          trapped,
          isVat: false
        });
      }

      if (wantsVault) {
        ts.labCells.length = 0;
        if (primaryIdx >= 0 && col.blockCells.has(primaryIdx) && bg[primaryIdx] === ownerVal) {
          ts.labCells.push(primaryIdx);
        }
        let vatAdded = false;
        for (const idx of col.blockCells) {
          if (bk[idx] === K_HUB && bg[idx] === ownerVal) {
            if (idx !== primaryIdx) ts.labCells.push(idx);
            // Myco Vat (myco_overclock): render a second distributed lab entity at a satellite hub
            if (overclocked && !vatAdded && idx !== primaryIdx) {
              const hx = (idx % cols) + 0.5, hy = ((idx / cols) | 0) + 0.5;
              const dHome = Math.hypot(hx - col.home.x, hy - col.home.y);
              if (dHome > 4.0) {
                ts.labs.push({ idx, x: hx, y: hy, vaulted, overclocked, trapped, isVat: true });
                vatAdded = true;
              }
            }
          }
        }
      } else {
        ts.labCells.length = 0;
      }
    }
  }

  // --- Traps (fort_traps): damage + slow enemy ants crossing owned floor tiles ---
  // Slow contract: this step stamps ant._trapSlowUntil (a sim-time deadline). The movement
  // owner (units.js, workstream C) should multiply its per-ant step by S.trapSlowMult(col, ant)
  // when that stamp is live. The helper below is the single source of truth for the factor; it
  // is inert (returns 1) until a stamp is live, so wiring it is a one-line, crash-safe change.
  function stepTrapField(dt) {
    const st = S.CFG.sim.structs;
    const touchR2 = st.trapTouchRadius * st.trapTouchRadius;
    const dmg = st.trapDamagePerSec;
    const now = S.windowSimTime();
    for (const col of S.colonies) {
      const ts = col._tech;
      if (!ts || ts.traps.length === 0) continue;
      // Enemies = ants of other colonies (raiders/visitors) crossing the colony's floor.
      for (const other of S.colonies) {
        if (other.id === col.id) continue;
        for (let ai = 0; ai < other.ants.length; ai++) {
          const a = other.ants[ai];
          if (a._dead || a.hp <= 0) continue;
          for (let ti = 0; ti < ts.traps.length; ti++) {
            const t = ts.traps[ti];
            const dx = a.x - t.x, dy = a.y - t.y;
            if (dx * dx + dy * dy > touchR2) continue;
            a.hp -= dmg * dt;
            if (a.hp <= 0) { a.hp = 0; a._dead = true; }
            a._trapSlowUntil = now + 0.5; // slow stamp; read via S.trapSlowMult by the movement owner
            break; // one trap per ant per tick is enough
          }
        }
      }
    }
  }
  // Single source of truth for the trap slow factor. Inert (returns 1) until a stamp is live.
  S.trapSlowMult = function (col, ant) {
    return (ant && ant._trapSlowUntil && S.windowSimTime() < ant._trapSlowUntil)
      ? S.CFG.sim.structs.trapSlowFactor : 1;
  };

  // --- Watchtower (fort_watchtower): early vision + wide alarm relay ---
  function stepWatchtowersAndDecoys(dt) {
    const st = S.CFG.sim.structs;
    const alarmDeposit = st.watchtowerAlarmDeposit;
    const alarmInterval = st.watchtowerAlarmInterval;
    const decoyDeposit = st.decoyLureDeposit;
    const decoyInterval = st.decoyDepositInterval;
    for (const col of S.colonies) {
      const ts = col._tech;
      if (!ts) continue;
      const now = S.windowSimTime();
      // Watchtowers: relay alarm when enemies are visible in vision radius.
      for (const w of ts.watchtowers) {
        w.pulseT -= dt;
        if (w.pulseT > 0) continue;
        w.pulseT = alarmInterval;
        let enemiesNear = false;
        for (const other of S.colonies) {
          if (other.id === col.id || other.ants.length === 0) continue;
          for (let ai = 0; ai < other.ants.length; ai++) {
            const a = other.ants[ai];
            if (a._dead || a.hp <= 0) continue;
            const dx = a.x - w.x, dy = a.y - w.y;
            if (dx * dx + dy * dy <= st.watchtowerVisionRadius * st.watchtowerVisionRadius) { enemiesNear = true; break; }
          }
          if (enemiesNear) break;
        }
        if (enemiesNear) {
          w.alertUntil = now + alarmInterval * 1.4;
          // Relay: deposit alarm at the tower so the colony's alarm field spreads outward.
          if (S.depositAlarmPulse) S.depositAlarmPulse(col, w.x | 0, w.y | 0, alarmDeposit);
        }
      }
      // Decoy beacons: pull raiders by depositing a strong lure into the colony's RETURN pheromone
      // (raiders follow food/return trails toward the beacon), plus an alarm pulse so the colony
      // reacts. The lure decays with the normal pheromone evaporation.
      for (const d of ts.decoys) {
        d.pulseT -= dt;
        if (d.pulseT > 0) continue;
        d.pulseT = decoyInterval;
        if (col.pher) {
          const xi = d.x | 0, yi = d.y | 0;
          const gi = yi * S.world.cols + xi;
          if (col.pher[gi] !== undefined) {
            col.pher[gi] = Math.min(255, col.pher[gi] + decoyDeposit);
            // Expand the active box so the deposit survives the next diffusion pass.
            if (!col._retBox) col._retBox = new Int32Array([S.world.cols, -1, S.world.rows, -1]);
            const rb = col._retBox;
            if (rb[1] < rb[0]) { rb[0] = xi; rb[1] = xi; rb[2] = yi; rb[3] = yi; }
            else {
              if (xi < rb[0]) rb[0] = xi;
              if (xi > rb[1]) rb[1] = xi;
              if (yi < rb[2]) rb[2] = yi;
              if (yi > rb[3]) rb[3] = yi;
            }
          }
        }
      }
      void now;
    }
  }

  // --- Smokestack (smoke_stack): emits smoke into the ink grid ---
  // Reuses the same paintInkPx path as the user's smoke brush (paintStroke) —
  // zero shader work; ink is sampled by FIELD_FS and smokeAt already.
  // Emission rate + radius + gain are configurable in CFG.sim.structs.
  // (The removed "Chimney Overdrive" stat multipliers were cut as a Rule-1
  //  violation — smokestacks always run at base values now.)
  function stepSmokestacks(dt) {
    const st = S.CFG.sim.structs;
    const emitInterval = Math.max(0.05, st.smokestackEmitInterval || 0.5);
    const gain = st.smokestackEmitGain !== undefined ? st.smokestackEmitGain : 0.35;
    const emitR = Math.max(1, (st.smokestackEmitRadiusCells || 2.5) * S.world.cellSize);
    for (const col of S.colonies) {
      const ts = col._tech;
      if (!ts || ts.smokestacks.length === 0) continue;
      for (const s of ts.smokestacks) {
        s.emitT = (s.emitT || 0) - dt;
        if (s.emitT > 0) continue;
        s.emitT = emitInterval;
        if (!S.paintInkPx) continue;
        const px = s.x * S.world.cellSize;
        const py = S.size.h - s.y * S.world.cellSize;
        S.paintInkPx(px, py, emitR, gain * S.CFG.drawSmokeGain);
        S.hasInk = true;
        S.inkDirty = true;
        S.wake();
      }
    }
  }

  // --- Spore emitter (smoke_spore): real structure that spawns a LOCAL spore cloud
  // on an interval — but ONLY when an enemy ant is sensed within sporeEmitterEmitRadiusCells.
  // No enemy nearby = no cloud (never a passive buff). Clouds are local world objects
  // (turret LOS blockers); no colony-wide communication is involved.
  function stepSporeEmitters(dt) {
    const st = S.CFG.sim.structs;
    const emitInterval = Math.max(0.2, st.sporeEmitterEmitInterval || 2.0);
    const senseR = Math.max(1, st.sporeEmitterEmitRadiusCells || 10);
    const senseR2 = senseR * senseR;
    for (const col of S.colonies) {
      const ts = col._tech;
      if (!ts || ts.sporeEmitters.length === 0) continue;
      for (const em of ts.sporeEmitters) {
        em.emitT = (em.emitT || 0) - dt;
        if (em.emitT > 0) continue;
        em.emitT = emitInterval;
        // Local enemy sense: enemies = ants of other (non-allied) colonies within senseR.
        let enemyNear = false;
        for (const other of S.colonies) {
          if (other.id === col.id) continue;
          if (S.areColoniesAllied && S.areColoniesAllied(col, other)) continue;
          for (let ai = 0; ai < other.ants.length; ai++) {
            const a = other.ants[ai];
            if (a._dead || a.hp <= 0) continue;
            const dx = a.x - em.x, dy = a.y - em.y;
            if (dx * dx + dy * dy <= senseR2) { enemyNear = true; break; }
          }
          if (enemyNear) break;
        }
        if (!enemyNear) continue; // no cloud without a local threat
        spawnSporeCloud(col, em.x, em.y, st.cloudRadius);
        S.wake();
      }
    }
  }

  // --- Turret (fort_turret): LOS-gated auto-attack, coarse tick, spatial-hash pre-filter ---
  function stepTurrets(dt, cols, rows) {
    const st = S.CFG.sim.structs;
    const range = st.turretRange;
    const range2 = range * range;
    const tick = st.turretTickInterval;
    for (const col of S.colonies) {
      const ts = col._tech;
      if (!ts || ts.turrets.length === 0) continue;
      const dmg = st.turretDamagePerShot;
      const ownerVal = col.index + 1;
      for (const t of ts.turrets) {
        t.cd -= dt;
        t.scanT -= dt;
        if (t.scanT > 0) continue;
        t.scanT = tick;
        // Coarse enemy pre-filter via the 2x2 packed CSR spatial hash when available.
        let enemyFound = null;
        if (S.CFG.sim.warEnabled && S.warPackW > 0 && S.warPackH > 0 && S.warCount > 0 && S.colonies.length >= 2) {
          const pw = S.warPackW, ph = S.warPackH, pwM1 = pw - 1, phM1 = ph - 1;
          const invP = 1 / S.WAR_PACK_CELL;
          const pr = Math.max(1, Math.ceil(range * invP));
          let pcx = (t.x * invP) | 0; if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
          let pcy = (t.y * invP) | 0; if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
          const ci = col.index;
          const alliedMask = ci < 31 ? S.warAlliedMask[ci] : 0;
          const enemyMask = ci < 31 ? ~((1 << ci) | alliedMask) : -1;
          const px0 = pcx > pr ? pcx - pr : 0, px1 = pcx + pr < pwM1 ? pcx + pr : pwM1;
          const py0 = pcy > pr ? pcy - pr : 0, py1 = pcy + pr < phM1 ? pcy + pr : phM1;
          const warCellMask = S.warCellMask, warCellRunStart = S.warCellRunStart, warCellRunEnd = S.warCellRunEnd;
          const warRunCol = S.warRunCol, warRunStart = S.warRunStart, warRunEnd = S.warRunEnd;
          const warPackX = S.warPackX, warPackY = S.warPackY, warPackWi = S.warPackWi, warAlive = S.warAlive;
          for (let py = py0; py <= py1 && !enemyFound; py++) {
            const pRow = py * pw;
            for (let px = px0; px <= px1 && !enemyFound; px++) {
              const c = pRow + px;
              if ((warCellMask[c] & enemyMask) === 0) continue;
              for (let r = warCellRunStart[c], rEnd = warCellRunEnd[c]; r < rEnd && !enemyFound; r++) {
                const eci = warRunCol[r];
                if (eci === ci) continue;
                if (eci < 31 ? (((alliedMask >>> eci) & 1) !== 0) : S.areColoniesAllied(col, S.colonies[eci])) continue;
                for (let k = warRunStart[r], kEnd = warRunEnd[r]; k < kEnd; k++) {
                  const wIdx = warPackWi[k];
                  if (!warAlive[wIdx]) continue;
                  const dx = warPackX[k] - t.x, dy = warPackY[k] - t.y;
                  if (dx * dx + dy * dy <= range2) {
                    const eAnt = S.warAntRef[wIdx];
                    if (eAnt && !eAnt._dead && eAnt.hp > 0) { enemyFound = eAnt; break; }
                  }
                }
              }
            }
          }
        } else {
          // Direct scan fallback only when war hash is unavailable.
          for (const other of S.colonies) {
            if (other.id === col.id) continue;
            if (S.areColoniesAllied(col, other)) continue;
            for (let ai = 0; ai < other.ants.length; ai++) {
              const a = other.ants[ai];
              if (a._dead || a.hp <= 0) continue;
              const dx = a.x - t.x, dy = a.y - t.y;
              if (dx * dx + dy * dy <= range2) { enemyFound = a; break; }
            }
            if (enemyFound) break;
          }
        }
        if (!enemyFound) continue;
        t.aimAngle = Math.atan2(enemyFound.y - t.y, enemyFound.x - t.x);
        if (t.cd > 0) continue;
        // LOS: cannot shoot through walls (user wallGrid OR ant walls) or spore clouds.
        if (turretLosBlocked(t.x, t.y, enemyFound.x, enemyFound.y, ownerVal)) continue;
        t.cd = st.turretCooldown;
        enemyFound.hp -= dmg;
        if (enemyFound.hp <= 0) { enemyFound.hp = 0; enemyFound._dead = true; }
        // VFX: reuse the acid-projection visual (uAcidProjs). Spawn a short-lived projectile that
        // renders on its way to the target; the archer system removes it at maxAge without
        // applying damage (damage is applied directly above).
        if (S.acidProjectiles && S.acidProjectiles.length < S.MAX_ACID_PROJS) {
          const dx = enemyFound.x - t.x, dy = enemyFound.y - t.y;
          const dist = Math.hypot(dx, dy) || 1;
          S.acidProjectiles.push({
            x: t.x, y: t.y,
            vx: (dx / dist) * 18, vy: (dy / dist) * 18,
            tx: enemyFound.x, ty: enemyFound.y,
            colId: col.id, colIdx: col.index,
            shooter: null,
            targetType: 'vfx', targetRef: null, targetIdx: -1, targetColId: null,
            age: 0, maxAge: 0.14
          });
        }
      }
    }
  }

  function turretLosBlocked(x0, y0, x1, y1, ownerVal) {
    // Spore clouds break LOS.
    if (sporeCloudAt((x0 + x1) * 0.5, (y0 + y1) * 0.5)) return true;
    if (sporeCloudAt(x0, y0)) return true;
    if (sporeCloudAt(x1, y1)) return true;
    // User-drawn walls.
    if (S.hasWalls) {
      const steps = 6;
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        if (S.wallAtSim(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)) return true;
      }
    }
    // Ant-built walls/gates along the path.
    if (S.world.blockGrid && S.antWallCount > 0) {
      const bg = S.world.blockGrid;
      const steps = 6;
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        const px = (x0 + (x1 - x0) * t) | 0;
        const py = (y0 + (y1 - y0) * t) | 0;
        if (px < 0 || py < 0 || px >= S.world.cols || py >= S.world.rows) continue;
        const idx = py * S.world.cols + px;
        if (bg[idx] !== 0 && isSolidStructKind(S.world.blockKind[idx])) return true;
      }
    }
    return false;
  }

  // --- Acid mortar (proj_mortar): FORWARD-deployed field structure, high-arc shells ---
  function deployMortar(col, x, y) {
    if (!col || !S.CFG.sim.structs) return false;
    const st = S.CFG.sim.structs;
    recountFieldStructs();
    if (_globalMortarCount >= st.maxMortarsGlobal) return false;
    let mine = 0;
    for (const m of S.world.fieldMortars) if (m.kind === 'mortar' && m.ownerColId === col.id) mine++;
    if (mine >= st.maxMortarsPerColony) return false;
    if (col.foodBank < (st.mortarCostFood || 0)) return false;
    col.foodBank -= (st.mortarCostFood || 0);
    const m = {
      kind: 'mortar',
      ownerColId: col.id,
      ownerColIdx: col.index,
      x: S.clampNum(x, 1, Math.max(1, S.world.cols - 1)),
      y: S.clampNum(y, 1, Math.max(1, S.world.rows - 1)),
      hp: st.mortarHp,
      maxHp: st.mortarHp,
      cd: 0.6,
      deployT: S.windowSimTime()
    };
    S.world.fieldMortars.push(m);
    _globalMortarCount++;
    const ts = getTechState(col);
    if (ts) ts.mortars.push(m);
    return true;
  }

  function stepFieldMortars(dt, cols, rows) {
    const st = S.CFG.sim.structs;
    const fs = S.world.fieldMortars;
    for (let i = fs.length - 1; i >= 0; i--) {
      const m = fs[i];
      if (m.hp <= 0) {
        const owner = S.findLivingColonyById(m.ownerColId);
        if (owner) {
          const ts = owner._tech;
          if (ts) { const mi = ts.mortars.indexOf(m); if (mi >= 0) ts.mortars.splice(mi, 1); }
        }
        fs.splice(i, 1);
        _globalMortarCount = Math.max(0, _globalMortarCount - 1);
        continue;
      }
      // Auto-decay: owner's raid ended + delay, or owner dead.
      const owner = S.findLivingColonyById(m.ownerColId);
      if (!owner || owner.ants.length === 0) {
        m.hp -= 40 * dt; // decays fast once the owner is gone
        if (m.hp <= 0) continue;
      } else {
        const ts = getTechState(owner);
        const now = S.windowSimTime();
        if (owner.raidState) {
          // Raid active: reset the decay anchor.
          ts.raidEndedAt = -1;
        } else {
          // No raid: stamp the end time once, then decay after the delay.
          if (ts.raidEndedAt < 0) ts.raidEndedAt = now;
          if ((now - ts.raidEndedAt) > st.mortarDecayDelay) {
            m.hp -= 25 * dt;
            if (m.hp <= 0) continue;
          }
        }
      }
      m.cd -= dt;
      if (m.cd > 0) continue;
      m.cd = st.mortarCooldown;
      // Find nearest enemy in range (ignores walls — high arc).
      let best = null, bestD2 = st.mortarRange * st.mortarRange;
      for (const other of S.colonies) {
        if (other.id === m.ownerColId) continue;
        if (other.ants.length === 0) continue;
        for (let ai = 0; ai < other.ants.length; ai++) {
          const a = other.ants[ai];
          if (a._dead || a.hp <= 0) continue;
          const dx = a.x - m.x, dy = a.y - m.y;
          const d2 = dx * dx + dy * dy;
          if (d2 <= bestD2) { bestD2 = d2; best = a; }
        }
      }
      if (!best) continue;
      // High-arc shell: register a tracer that ignores LOS (uAcidProjs VFX). Splash on impact.
      const ix = best.x, iy = best.y;
      if (S.acidProjectiles && S.acidProjectiles.length < S.MAX_ACID_PROJS) {
        const dx = ix - m.x, dy = iy - m.y;
        const dist = Math.hypot(dx, dy) || 1;
        S.acidProjectiles.push({
          x: m.x, y: m.y,
          vx: (dx / dist) * 12, vy: (dy / dist) * 12,
          tx: ix, ty: iy,
          colId: m.ownerColId, colIdx: m.ownerColIdx,
          shooter: null,
          targetType: 'vfx', targetRef: null, targetIdx: -1, targetColId: null,
          age: 0, maxAge: 0.4
        });
      }
      // Splash damage.
      const sr2 = st.mortarSplashRadius * st.mortarSplashRadius;
      for (const other of S.colonies) {
        if (other.id === m.ownerColId) continue;
        for (let ai = 0; ai < other.ants.length; ai++) {
          const a = other.ants[ai];
          if (a._dead || a.hp <= 0) continue;
          const dx = a.x - ix, dy = a.y - iy;
          if (dx * dx + dy * dy <= sr2) {
            a.hp -= st.mortarDamage;
            if (a.hp <= 0) { a.hp = 0; a._dead = true; }
          }
        }
      }
    }
  }

  // Damage to field structures (called from combat when a raider hits the mortar cell).
  function damageFieldStruct(x, y, dmg, hitColId) {
    const fs = S.world.fieldMortars;
    for (const m of fs) {
      if (m.kind !== 'mortar') continue;
      const dx = x - m.x, dy = y - m.y;
      if (dx * dx + dy * dy > 1.44) continue; // ~1.2 cell radius
      m.hp -= dmg;
      if (m.hp <= 0) {
        m.hp = 0;
        S.pushLiveEvent('acid mortar destroyed', null, 'war');
      }
      return true;
    }
    return false;
  }

  // --- Farm network (myco_farmnet): connected farms share storage ---
  function stepFarmNetwork(dt) {
    if (!_techOnAny(S.colonies, 'myco_farmnet')) return;
    const st = S.CFG.sim.structs;
    const rate = st.farmnetBalanceRate;
    const linkR2 = st.farmnetLinkRadius * st.farmnetLinkRadius;
    const farms = S.world.farms;
    if (farms.length < 2) return;
    // Group farms by owning colony; within a colony, farms within linkR of any hub are "connected".
    for (let i = 0; i < farms.length; i++) {
      const f = farms[i];
      if (f.hp <= 0) continue;
      const owner = S.findLivingColonyById(f.ownerColId);
      if (!owner) continue;
      // Find connected partner farms (same colony, near a shared hub).
      let bestPartner = null, bestD2 = Infinity;
      for (let j = 0; j < farms.length; j++) {
        if (i === j) continue;
        const g = farms[j];
        if (g.hp <= 0 || g.ownerColId !== f.ownerColId) continue;
        const dx = f.x - g.x, dy = f.y - g.y;
        const d2 = dx * dx + dy * dy;
        if (d2 <= linkR2 && d2 < bestD2) { bestD2 = d2; bestPartner = g; }
      }
      if (!bestPartner) continue;
      // Balance pools toward equality.
      const diff = f.pool - bestPartner.pool;
      if (diff > 1) {
        const move = Math.min(diff * rate * dt, diff * 0.5);
        f.pool -= move;
        bestPartner.pool += move;
      }
    }
  }
  function _techOnAny(cols, node) {
    if (!S.isTechUnlocked) return false;
    for (const col of cols) if (S.isTechUnlocked(col, node)) return true;
    return false;
  }

  // --- Lab defenses (myco_vault / myco_overclock / myco_traplab) ---
  function stepLabDefenses(dt, cols, rows) {
    // Volatile spores (myco_traplab): burst when raiders hit a vaulted lab cell.
    const st = S.CFG.sim.structs;
    if (!_techOnAny(S.colonies, 'myco_traplab')) return;
    for (const col of S.colonies) {
      const ts = col._tech;
      if (!ts || ts.labCells.length === 0) continue;
      for (const other of S.colonies) {
        if (other.id === col.id) continue;
        for (let ai = 0; ai < other.ants.length; ai++) {
          const a = other.ants[ai];
          if (a._dead || a.hp <= 0) continue;
          for (const idx of ts.labCells) {
            const lx = (idx % cols) + 0.5, ly = ((idx / cols) | 0) + 0.5;
            const dx = a.x - lx, dy = a.y - ly;
            if (dx * dx + dy * dy > st.volatileBurstRadius * st.volatileBurstRadius) continue;
            if (!a._volatileCd || (S.windowSimTime() - a._volatileCd) > st.volatileBurstCooldown) {
              a._volatileCd = S.windowSimTime();
              // Burst: damage all raiders in radius.
              for (const o2 of S.colonies) {
                if (o2.id === col.id) continue;
                for (let bj = 0; bj < o2.ants.length; bj++) {
                  const b = o2.ants[bj];
                  if (b._dead || b.hp <= 0) continue;
                  const bdx = b.x - lx, bdy = b.y - ly;
                  if (bdx * bdx + bdy * bdy <= st.volatileBurstRadius * st.volatileBurstRadius) {
                    b.hp -= st.volatileBurstDamage;
                    if (b.hp <= 0) { b.hp = 0; b._dead = true; }
                  }
                }
              }
              spawnSporeCloud(col, lx, ly, st.volatileBurstRadius);
            }
          }
        }
      }
    }
  }

  function stepBlockDamageAndDecay(dt, cols, rows, structDmgMap) {
    const _tBlk0 = performance.now();
    stepWallClaims(dt);   // colony wall claiming + healing on user-drawn walls (wallGrid space)
    let _totalBlocks = 0;
    if (S.world.blockGrid) {
      const smokeDelay = S.CFG.sim.blockSmokeDelay;
      const hpDecay = S.CFG.sim.blockHpDecay;
      const inkThresh = S.CFG.sim.blockDamageInkThreshold;
      const wallDecay = S.CFG.sim.wallDecayRate;
      const gateDecay = S.CFG.sim.gateDecayRate;
      const wallShield = S.CFG.sim.wallSmokeShield;
      const bk = S.world.blockKind;
      const snapshot = S.colonies.slice();
      for (let si = 0; si < snapshot.length; si++) {
        const col = snapshot[si];
        if (col.blockCells.size === 0) continue;
        const ownerVal = col.index + 1;
        let damaged = false;
        let deadCells = null;
        for (const idx of col.blockCells) {
          const kind = bk[idx];
          let loss = structDmgMap ? (structDmgMap.get(idx) || 0) : 0;
          // HOOK workstream B: wall-like tech kinds decay like walls; traps decay slowly; others unchanged.
          if (kind === 1 || kind === 4 || kind === 6 || kind === 7 || kind === 9 || kind === 10 || kind === 11 || kind === 12) loss += wallDecay * dt;
          else if (kind === 2 || kind === 8) loss += gateDecay * dt;
          else if (kind === 5) loss += wallDecay * 0.5 * dt;

          const bx = idx % cols;
          const by = (idx / cols) | 0;
          let inkHere = 0;
          if (S.hasInk) {
            const cx = bx + 0.5, cy = by + 0.5;
            if (cx >= S._inkSimX0 && cx <= S._inkSimX1 && cy >= S._inkSimY0 && cy <= S._inkSimY1) {
              inkHere = S.sampleInkUv(cx * S._inkSimScaleX + S._inkSimOffX, cy * S._inkSimScaleY + S._inkSimOffY);
            }
          }
          if (inkHere > inkThresh) {
            const st = S.world.blockSmokeTime[idx] + dt;
            S.world.blockSmokeTime[idx] = st;
            if (st > smokeDelay) {
              const onRing = Math.abs(Math.sqrt((bx - col.home.x) * (bx - col.home.x) + (by - col.home.y) * (by - col.home.y)) - S.CFG.sim.wallRingRadius) <= 1.5;
              const shielded = (kind === 1 || kind === 4 || kind === 6 || kind === 7 || kind === 9 || kind === 10 || kind === 11 || kind === 12)
                ? (countAdjacentSameColonyRingWalls(bx, by, ownerVal) >= (onRing ? 1 : 2))
                : hasAdjacentSameColonyWall(bx, by, ownerVal);
              loss += hpDecay * (shielded ? wallShield : 1.0) * dt;
            }
          } else if (S.world.blockSmokeTime[idx] > 0) {
            const ns = S.world.blockSmokeTime[idx] - dt * 2;
            S.world.blockSmokeTime[idx] = ns > 0 ? ns : 0;
          }

          if (loss > 0) {
            const nhp = S.world.blockHp[idx] - loss;
            damaged = true;
            if (nhp <= 0) {
              if (!deadCells) deadCells = [];
              deadCells.push(idx);
            } else {
              S.world.blockHp[idx] = nhp;
              // HOOK workstream B: keep trap registry HP in sync (traps are chewable by enemies standing on them).
              if (kind === 5) {
                const ts = col._tech;
                if (ts) for (const t of ts.traps) if (t.idx === idx) t.hp = nhp;
              }
            }
          }
        }
        if (deadCells) {
          let wallDied = false;
          let structureBlockDied = false;
          for (let di = 0; di < deadCells.length; di++) {
            const idx = deadCells[di];
            const k = bk[idx];
            if (k === 0 || k === 3) {
              structureBlockDied = true;
            } else if (k === 1 || k === 4 || k === 6 || k === 7 || k === 9 || k === 10 || k === 11 || k === 12) {
              S.antWallCount = Math.max(0, S.antWallCount - 1);
              col.wallDeficit = Math.min(3, (col.wallDeficit || 0) + 1);
              wallDied = true;
            } else if (k === 2 || k === 8) {
              S.antGateCount = Math.max(0, S.antGateCount - 1);
              col.gateDeficit = Math.min(2, (col.gateDeficit || 0) + 1);
              col.buildCooldown = Math.min(col.buildCooldown, S.CFG.sim.wallBuildCooldown);
              col.nextBuildKind = 2;
            }
            // HOOK workstream B: remove the dead cell from the colony's tech registry.
            const ts = col._tech;
            if (ts) {
              for (let ti = ts.traps.length - 1; ti >= 0; ti--) if (ts.traps[ti].idx === idx) ts.traps.splice(ti, 1);
              for (let ti = ts.turrets.length - 1; ti >= 0; ti--) if (ts.turrets[ti].idx === idx) ts.turrets.splice(ti, 1);
              for (let ti = ts.watchtowers.length - 1; ti >= 0; ti--) if (ts.watchtowers[ti].idx === idx) ts.watchtowers.splice(ti, 1);
              for (let ti = ts.oneways.length - 1; ti >= 0; ti--) if (ts.oneways[ti].idx === idx) ts.oneways.splice(ti, 1);
              for (let ti = ts.decoys.length - 1; ti >= 0; ti--) if (ts.decoys[ti].idx === idx) ts.decoys.splice(ti, 1);
              for (let ti = ts.smokestacks.length - 1; ti >= 0; ti--) if (ts.smokestacks[ti].idx === idx) ts.smokestacks.splice(ti, 1);
              for (let ti = ts.sporeEmitters.length - 1; ti >= 0; ti--) if (ts.sporeEmitters[ti].idx === idx) ts.sporeEmitters.splice(ti, 1);
              for (let ti = ts.hatcheries.length - 1; ti >= 0; ti--) if (ts.hatcheries[ti].idx === idx) ts.hatcheries.splice(ti, 1);
              if (ts.labs) for (let ti = ts.labs.length - 1; ti >= 0; ti--) if (ts.labs[ti].idx === idx) ts.labs.splice(ti, 1);
            }
            if (col.tech && col.tech.labCell === idx) col.tech.labCell = null;
            col.blockCells.delete(idx);
    col._colBlockVer = (col._colBlockVer || 0) + 1;
            S.world.blockGrid[idx] = 0;
            bk[idx] = 0;
            S.world.blockHp[idx] = 0;
            S.world.blockSmokeTime[idx] = 0;
          }
          if (wallDied) S.wallFlowDirty = true;
          S.markBlockGridDirty();
          S._solidCoarseDirty = true;
          recomputeColonyHealth(col);
          if (structureBlockDied) checkColonyConnectivity(col);
        } else if (damaged) {
          recomputeColonyHealth(col);
        }
        _totalBlocks += col.blockCells.size;
      }

      if (S.world.neutralCells && S.world.neutralCells.size > 0) {
        const neutralDecay = Math.max(0, S.CFG.sim.neutralWallDecay !== undefined ? S.CFG.sim.neutralWallDecay : wallDecay * 0.5);
        let deadNeutral = null;
        for (const idx of S.world.neutralCells) {
          const kind = bk[idx];
          // HOOK workstream B: neutral wall-like/gate-like tech kinds decay like their base kinds.
          if (S.world.blockGrid[idx] !== 0 || (kind !== 1 && kind !== 2 && kind !== 4 && kind !== 6 && kind !== 7 && kind !== 8 && kind !== 9)) {
            if (!deadNeutral) deadNeutral = [];
            deadNeutral.push(idx);
            continue;
          }
          let loss = structDmgMap ? (structDmgMap.get(idx) || 0) : 0;
          loss += neutralDecay * dt;
          const bx = idx % cols;
          const by = (idx / cols) | 0;
          let inkHere = 0;
          if (S.hasInk) {
            const cx = bx + 0.5, cy = by + 0.5;
            if (cx >= S._inkSimX0 && cx <= S._inkSimX1 && cy >= S._inkSimY0 && cy <= S._inkSimY1) {
              inkHere = S.sampleInkUv(cx * S._inkSimScaleX + S._inkSimOffX, cy * S._inkSimScaleY + S._inkSimOffY);
            }
          }
          if (inkHere > inkThresh) {
            const st = S.world.blockSmokeTime[idx] + dt;
            S.world.blockSmokeTime[idx] = st;
            if (st > smokeDelay) loss += hpDecay * dt;
          } else if (S.world.blockSmokeTime[idx] > 0) {
            const ns = S.world.blockSmokeTime[idx] - dt * 2;
            S.world.blockSmokeTime[idx] = ns > 0 ? ns : 0;
          }
          if (loss > 0) {
            const nhp = S.world.blockHp[idx] - loss;
            if (nhp <= 0) {
              if (!deadNeutral) deadNeutral = [];
              deadNeutral.push(idx);
            } else {
              S.world.blockHp[idx] = nhp;
            }
          }
        }
        if (deadNeutral) {
          let neutralWallDied = false;
          for (let di = 0; di < deadNeutral.length; di++) {
            const idx = deadNeutral[di];
            S.world.neutralCells.delete(idx);
            if (S.world.blockGrid[idx] === 0) {
              const k = bk[idx];
              if (k === 1 || k === 4 || k === 6 || k === 7 || k === 9 || k === 10 || k === 11 || k === 12) { S.antWallCount = Math.max(0, S.antWallCount - 1); neutralWallDied = true; }
              else if (k === 2 || k === 8) { S.antGateCount = Math.max(0, S.antGateCount - 1); }
              bk[idx] = 0;
              S.world.blockHp[idx] = 0;
              S.world.blockSmokeTime[idx] = 0;
            }
          }
          if (neutralWallDied) S.wallFlowDirty = true;
          S.markBlockGridDirty();
          S._solidCoarseDirty = true;
        }
        _totalBlocks += S.world.neutralCells.size;
      }
    }
    S._perf.blockDamageMs += performance.now() - _tBlk0;
    S._perf.blockCount = _totalBlocks;
    // HOOK workstream B: drive the tech-structure runtime from this existing per-frame call
    // (main.js is owned by another workstream and must not be edited). Inert until the core
    // tech engine lands — stepTechStructures early-returns when S.isTechUnlocked is absent.
    stepTechStructures(dt, cols, rows);
  }
  S.stepBlockDamageAndDecay = stepBlockDamageAndDecay;
  S.deployMortar = deployMortar;
  S.damageFieldStruct = damageFieldStruct;
})();
