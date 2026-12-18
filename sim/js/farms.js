/* ==========================================================================
   MawaeNet Sim — farms.js
   Seed spawners, loose seeds, and colony farm placement/growth/harvesting.
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;
  if (!S || !S.glOk) return;
  let nextSpawnerId = 1;
  let nextSeedId = 1;
  let nextFarmId = 1;
  const _farmMetrics = { planted: 0, blackPlanted: 0, withered: 0, destroyed: 0, totalTends: 0, totalRepairs: 0 };
  S._farmMetrics = _farmMetrics;

  function findSpawnerById(spId) {
    for (let i = 0; i < S.world.spawners.length; i++) {
      if (S.world.spawners[i].id === spId) return S.world.spawners[i];
    }
    return null;
  }
  S.findSpawnerById = findSpawnerById;

  function spawnFoodForSpawner(sp, initAmount = null) {
    if (!sp) return null;
    if (S.world.foods.length >= S.MAX_FOODS) {
      // Remove oldest non-spawner food first if full
      let rmIdx = S.world.foods.findIndex((f) => f.spawnerId == null);
      if (rmIdx === -1) rmIdx = 0;
      S.world.foods.splice(rmIdx, 1);
    }
    const amt = initAmount !== null ? initAmount : S.CFG.sim.foodAmount;
    const fd = {
      x: sp.x,
      y: sp.y,
      amount: amt,
      maxAmount: S.CFG.sim.foodAmount,
      seed: sp.seed,
      spawnerId: sp.id,
      natural: false, // spawner food never withers (only natural random spawns do)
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
    };
    S.world.foods.push(fd);
    sp.foodRef = fd;
    return fd;
  }

  function spawnSeedSpawner(x, y) {
    if (S.world.spawners.length >= S.MAX_SPAWNERS) return null;
    const cols = S.world.cols, rows = S.world.rows;
    const margin = Math.min(6, Math.floor(Math.min(cols, rows) * 0.2));
    let sx, sy;
    if (x !== undefined && y !== undefined) {
      sx = S.clampNum(x, margin, Math.max(margin, cols - margin));
      sy = S.clampNum(y, margin, Math.max(margin, rows - margin));
    } else {
      let bestX = margin, bestY = margin, bestSm = Infinity;
      for (let tries = 0; tries < 56; tries++) {
        const cx = margin + Math.random() * Math.max(1, cols - margin * 2);
        const cy = margin + Math.random() * Math.max(1, rows - margin * 2);
        let tooClose = false;
        for (const c of S.colonies) {
          if (Math.hypot(cx - c.home.x, cy - c.home.y) < 12) { tooClose = true; break; }
        }
        if (!tooClose) {
          for (const osp of S.world.spawners) {
            if (Math.hypot(cx - osp.x, cy - osp.y) < 10) { tooClose = true; break; }
          }
        }
        if (tooClose) continue;
        const sm = S.world.smokeGrid ? S.smokeAt(cx, cy) : 0;
        if (sm < bestSm) { bestSm = sm; bestX = cx; bestY = cy; }
        if (sm < S.CFG.sim.obstacleThreshold) { sx = cx; sy = cy; break; }
      }
      if (sx === undefined) { sx = bestX; sy = bestY; }
    }
    const sp = {
      id: nextSpawnerId++,
      x: sx,
      y: sy,
      seed: Math.random() * Math.PI * 2,
      foodRef: null,
      regrowTimer: 0,
      seedCooldown: 0,
      smokeTime: 0,
      totalFoodGrown: 0,
      totalSeedsYielded: 0
    };
    S.world.spawners.push(sp);
    spawnFoodForSpawner(sp, S.CFG.sim.foodAmount);
    return sp;
  }
  S.spawnSeedSpawner = spawnSeedSpawner;

  function spawnLooseSeed(x, y, isBlack = false) {
    if (S.world.seeds.length >= S.MAX_SEEDS) {
      // Never evict a black seed for a normal seed
      const rmIdx = S.world.seeds.findIndex((s) => !s.isBlack);
      if (rmIdx !== -1) S.world.seeds.splice(rmIdx, 1);
      else if (isBlack) S.world.seeds.shift();
      else return null;
    }
    const cols = S.world.cols, rows = S.world.rows;
    const sd = {
      id: nextSeedId++,
      x: S.clampNum(x, 2, Math.max(2, cols - 2)),
      y: S.clampNum(y, 2, Math.max(2, rows - 2)),
      isBlack: !!isBlack,
      age: 0,
      seed: Math.random() * Math.PI * 2
    };
    S.world.seeds.push(sd);
    return sd;
  }
  S.spawnLooseSeed = spawnLooseSeed;

  function dropAntSeedIfAny(ant) {
    if (!ant || !ant.carrySeed) return;
    spawnLooseSeed(ant.x, ant.y, ant.carrySeed === 'black');
    ant.carrySeed = null;
  }
  S.dropAntSeedIfAny = dropAntSeedIfAny;

  function countColonyFarmsAndPending(col) {
    if (!col) return 0;
    let n = (col.seeds || 0) + (col.blackSeeds || 0) + (col.activeFarmBuilder ? 1 : 0);
    for (let i = 0; i < S.world.farms.length; i++) {
      if (S.world.farms[i].ownerColId === col.id) n++;
    }
    return n;
  }
  S.countColonyFarmsAndPending = countColonyFarmsAndPending;

  // Rectangular farm plot geometry: footprint in sim cells and center-to-center spacing rules.
  function farmDims(isBlack) {
    const w = Math.max(2, Math.round(S.CFG.sim.farmSizeW || 4));
    const h = Math.max(2, Math.round(S.CFG.sim.farmSizeH || 3));
    return isBlack ? { w: Math.max(2, w - 1), h: Math.max(2, h - 1) } : { w, h };
  }
  function farmMinSpacing() {
    return Math.max(4, S.CFG.sim.farmMinSpacing || 9);
  }
  // True if the w x h rectangular plot centered on (cx, cy) is clear for planting.
  function farmSpotClear(cx, cy, w, h) {
    const cols = S.world.cols, rows = S.world.rows;
    const thresh = S.CFG.sim.obstacleThreshold;
    const bg = S.world.blockGrid;
    const x0 = cx - w / 2, y0 = cy - h / 2;
    const x1 = cx + w / 2, y1 = cy + h / 2;
    if (x0 < 2 || y0 < 2 || x1 > cols - 2 || y1 > rows - 2) return false;
    const minSep = farmMinSpacing();
    const minSep2 = minSep * minSep;
    for (let fi = 0; fi < S.world.farms.length; fi++) {
      const ef = S.world.farms[fi];
      const ed = farmDims(ef.isBlack);
      const need = (minSep + (ed.w + w) * 0.25);
      const dx = cx - ef.x, dy = cy - ef.y;
      if (dx * dx + dy * dy < need * need) return false;
    }
    const spSep = Math.max(4, S.CFG.sim.farmSpacingFromSpawner || 6);
    for (let si = 0; si < S.world.spawners.length; si++) {
      const sp = S.world.spawners[si];
      const dx = cx - sp.x, dy = cy - sp.y;
      if (dx * dx + dy * dy < spSep * spSep) return false;
    }
    for (let gy = y0 | 0; gy < y1; gy++) {
      for (let gx = x0 | 0; gx < x1; gx++) {
        const fx = gx + 0.5, fy = gy + 0.5;
        if (bg && bg[gy * cols + gx] !== 0) return false;
        if (S.wallAtSim(fx, fy)) return false;
        if (S.world.smokeGrid && S.smokeAt(fx, fy) > thresh * 0.92) return false;
      }
    }
    return true;
  }

  function pickFarmPlacementCell(col) {
    if (!col) return null;
    const cols = S.world.cols, rows = S.world.rows;
    const thresh = S.CFG.sim.obstacleThreshold;
    const hubs = S.getColonyHubs(col);
    const anchors = hubs.length > 0 ? hubs : [{ x: col.home.x, y: col.home.y }];
    const radii = [6.5, 8.5, 10.5, 13.0, 5.2];
    const bg = S.world.blockGrid;
    const dims = farmDims(false);
    for (let ai = 0; ai < anchors.length; ai++) {
      const anc = anchors[ai];
      const baseAng = Math.random() * Math.PI * 2;
      for (let ri = 0; ri < radii.length; ri++) {
        const rad = radii[ri];
        for (let k = 0; k < 16; k++) {
          const ang = baseAng + (k / 16) * Math.PI * 2;
          const fx = anc.x + Math.cos(ang) * rad;
          const fy = anc.y + Math.sin(ang) * rad;
          const gx = fx | 0, gy = fy | 0;
          if (gx < 3 || gy < 3 || gx >= cols - 3 || gy >= rows - 3) continue;
          if (bg && bg[gy * cols + gx] !== 0) continue;
          if (S.wallAtSim(fx, fy)) continue;
          if (S.world.smokeGrid && S.smokeAt(fx, fy) > thresh * 0.92) continue;
          // Not too close to colony home center
          const dhx = fx - col.home.x, dhy = fy - col.home.y;
          if (dhx * dhx + dhy * dhy < 20.25) continue; // >= 4.5 cells
          // Rectangular plot must fit clear, with min spacing to other farms/spawners
          if (!farmSpotClear(fx, fy, dims.w, dims.h)) continue;
          return { x: gx + 0.5, y: gy + 0.5 };
        }
      }
    }
    return null;
  }
  S.pickFarmPlacementCell = pickFarmPlacementCell;

  // myco_overclock (Myco Vat): colonies with the node grow a DISTINCT vat-farm
  // variant (isVat) — a new farm TYPE with its own render, not a stat buff.
  // Farm output rates are unchanged (DESIGN-RULES Rule 1: capability only).
  function _colonyWantsVatFarm(col) {
    return !!(col && S.isTechUnlocked && S.isTechUnlocked(col, 'myco_overclock'));
  }
  S.colonyWantsVatFarm = _colonyWantsVatFarm;

  function plantFarm(col, x, y, isBlack = false) {
    if (!col || S.world.farms.length >= S.MAX_FARMS) return null;
    const cols = S.world.cols, rows = S.world.rows;
    const dims = farmDims(isBlack);
    const wCells = dims.w, hCells = dims.h;
    const fx = S.clampNum(x, wCells / 2 + 1.5, Math.max(wCells / 2 + 1.5, cols - wCells / 2 - 1.5));
    const fy = S.clampNum(y, hCells / 2 + 1.5, Math.max(hCells / 2 + 1.5, rows - hCells / 2 - 1.5));
    const isVat = !isBlack && _colonyWantsVatFarm(col);
    const maxHp = Math.max(10, Math.round((isBlack ? (S.CFG.sim.blackFarmHp || 75) : (S.CFG.sim.farmHp || 60)) * (wCells * hCells) / 12));
    const poolMax = Math.max(10, Math.round((isBlack ? (S.CFG.sim.blackFarmPoolMax || 80) : (S.CFG.sim.farmPoolMax || 60)) * (wCells * hCells) / 12));
    // Per-cell food output: bigger farm = more food, but bigger footprint to tend.
    const foodPerSec = Math.max(0.2, (isBlack ? (S.CFG.sim.blackFarmFoodPerSec || 4.0) : (S.CFG.sim.farmFoodPerSec || 2.0)) * (wCells * hCells) / 12);
    const foodValue = Math.max(1.0, isBlack ? (S.CFG.sim.blackFoodValue || 2.0) : 1.0);
    const tendInterval = Math.max(5.0, isBlack ? (S.CFG.sim.blackFarmTendInterval || 22.0) : (S.CFG.sim.farmTendInterval || 45.0));
    const witherTime = Math.max(tendInterval + 5.0, isBlack ? (S.CFG.sim.blackFarmWitherTime || 65.0) : (S.CFG.sim.farmWitherTime || 120.0));
    const farm = {
      id: nextFarmId++,
      ownerColId: col.id,
      ownerColIdx: col.index,
      x: fx,
      y: fy,
      w: wCells,
      h: hCells,
      isBlack: !!isBlack,
      isVat: isVat,
      hp: maxHp,
      maxHp,
      pool: isBlack ? 8 : 5,
      poolMax,
      foodPerSec,
      foodValue,
      tendInterval,
      witherTime,
      untendedTime: 0,
      productivity: 1.0,
      tendCount: 0,
      lastTendedAt: S.worldSimTime,
      createdAt: S.worldSimTime,
      producedTotal: 0,
      harvestedTotal: 0,
      stolenTotal: 0,
      repairedTotal: 0,
      seed: Math.random() * Math.PI * 2,
      _tendingAnt: null,
      _threatened: false,
      _threatEnemies: null,
      _lastThreatTime: -999,
      _lastThreatBeacon: -999
    };
    S.world.farms.push(farm);
    if (col._ownedFarms) col._ownedFarms.push(farm);
    _farmMetrics.planted++;
    if (isBlack) _farmMetrics.blackPlanted++;
    return farm;
  }
  S.plantFarm = plantFarm;

  function stepSpawnersAndFarms(dt, cols, rows, thresh) {
    // 1. Step natural seed spawners
    const spRate = Math.max(0, S.CFG.sim.spawnerFoodRate ?? S.CFG.sim.foodRegrow ?? 7.0);
    const spDelay = Math.max(1.0, S.CFG.sim.spawnerRegrowDelay ?? 25.0);
    const margin = Math.min(6, Math.floor(Math.min(cols, rows) * 0.2));
    for (let i = 0; i < S.world.spawners.length; i++) {
      const sp = S.world.spawners[i];
      if (sp.seedCooldown > 0) sp.seedCooldown = Math.max(0, sp.seedCooldown - dt);
      // Relocate spawner if buried in sustained dense smoke >= 10s
      if (S.world.smokeGrid && S.smokeAt(sp.x, sp.y) > thresh) {
        sp.smokeTime = (sp.smokeTime || 0) + dt;
        if (sp.smokeTime >= 10.0) {
          let bestX = sp.x, bestY = sp.y, bestSm = S.smokeAt(sp.x, sp.y);
          for (let tries = 0; tries < 48; tries++) {
            const cx = margin + Math.random() * Math.max(1, cols - margin * 2);
            const cy = margin + Math.random() * Math.max(1, rows - margin * 2);
            let tooClose = false;
            for (let ci = 0; ci < S.colonies.length; ci++) {
              const c = S.colonies[ci];
              const dx = cx - c.home.x, dy = cy - c.home.y;
              if (dx * dx + dy * dy < 144.0) { tooClose = true; break; }
            }
            if (tooClose) continue;
            const sm = S.smokeAt(cx, cy);
            if (sm < bestSm) { bestSm = sm; bestX = cx; bestY = cy; }
            if (sm < thresh * 0.85) { bestX = cx; bestY = cy; bestSm = sm; break; }
          }
          if (bestSm < thresh) {
            sp.x = bestX;
            sp.y = bestY;
            sp.smokeTime = 0;
            if (sp.foodRef && sp.foodRef.amount > 0) {
              sp.foodRef.x = sp.x;
              sp.foodRef.y = sp.y;
            }
          }
        }
      } else if (sp.smokeTime > 0) {
        sp.smokeTime = Math.max(0, sp.smokeTime - dt * 2);
      }

      // Check linked food blob
      const fd = sp.foodRef;
      const foodAlive = !!(fd && fd.amount > 0 && S.world.foods.indexOf(fd) !== -1);
      if (foodAlive) {
        fd.x = sp.x;
        fd.y = sp.y;
        sp.regrowTimer = 0;
        if (spRate > 0 && fd.amount < fd.maxAmount) {
          const grown = Math.min(fd.maxAmount - fd.amount, spRate * dt);
          fd.amount += grown;
          sp.totalFoodGrown += grown;
        }
      } else {
        sp.foodRef = null;
        sp.regrowTimer += dt;
        if (sp.regrowTimer >= spDelay) {
          sp.regrowTimer = 0;
          spawnFoodForSpawner(sp, S.CFG.sim.foodAmount);
        }
      }
    }

    // 2. Age loose seeds
    for (let i = 0; i < S.world.seeds.length; i++) {
      S.world.seeds[i].age += dt;
    }

    // 3. Step ant-built farms (production, neglect decay, withering, destruction) & refresh per-colony _ownedFarms
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const c = S.colonies[ci];
      if (!c._ownedFarms) c._ownedFarms = [];
      else c._ownedFarms.length = 0;
    }
    for (let i = S.world.farms.length - 1; i >= 0; i--) {
      const fm = S.world.farms[i];
      const owner = S.findLivingColonyById(fm.ownerColId);
      if (owner) fm.ownerColIdx = owner.index;
      // Clear stale tender reference
      if (fm._tendingAnt && (fm._tendingAnt._dead || fm._tendingAnt.tendingFarm !== fm)) {
        fm._tendingAnt = null;
      }
      // Destroyed by enemy chewing
      if (fm.hp <= 0) {
        if (fm._tendingAnt) { fm._tendingAnt.tendingFarm = null; fm._tendingAnt = null; }
        if (owner) owner.farmsDestroyed = (owner.farmsDestroyed || 0) + 1;
        _farmMetrics.destroyed++;
        if (fm.isBlack) S.pushLiveEvent(S.colNameOf(owner) + "'s black farm was destroyed", S.colColorOf(owner), 'farm');
        S.world.farms.splice(i, 1);
        continue;
      }
      // Advance untended timer (paused while actively being tended in-range)
      const activelyTended = !!(fm._tendingAnt && ((fm._tendingAnt.x - fm.x) ** 2 + (fm._tendingAnt.y - fm.y) ** 2) <= (S.CFG.sim.farmTendRadius || 3.0) ** 2);
      if (!activelyTended) {
        fm.untendedTime += dt;
      }
      if (fm.untendedTime <= fm.tendInterval) {
        fm.productivity = 1.0;
      } else {
        const span = Math.max(1.0, fm.witherTime - fm.tendInterval);
        fm.productivity = S.clampNum(1.0 - (fm.untendedTime - fm.tendInterval) / span, 0, 1);
      }
      // Wither & die under prolonged neglect
      if (fm.untendedTime >= fm.witherTime) {
        if (fm._tendingAnt) { fm._tendingAnt.tendingFarm = null; fm._tendingAnt = null; }
        if (owner) owner.farmsWithered = (owner.farmsWithered || 0) + 1;
        _farmMetrics.withered++;
        S.world.farms.splice(i, 1);
        continue;
      }
      // Produce food into local harvestable pool
      if (fm.productivity > 0 && fm.pool < fm.poolMax) {
        const prod = Math.min(fm.poolMax - fm.pool, fm.foodPerSec * fm.productivity * dt);
        fm.pool += prod;
        fm.producedTotal += prod;
      }
      if (owner && owner._ownedFarms) owner._ownedFarms.push(fm);
    }
  }
  S.stepSpawnersAndFarms = stepSpawnersAndFarms;
})();
