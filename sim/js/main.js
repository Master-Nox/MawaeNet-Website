/* ==========================================================================
   MawaeNet Sim — main.js
   Simulation step orchestrators (stepSim, stepSimScaled), window.smokeWorld API export, and startup bootstrap.
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;
  if (!S || !S.glOk) return;

  // Coarse 4x4 structure-presence acceleration grid + tight bounding box per colony
  let _simStepStamp = 0;

  function stepSim(dt) {
    const _tStep0 = performance.now();
    const scaledDt = dt * S.CFG.sim.simSpeed;
    if (scaledDt <= 0) return;
    const maxChunk = 0.25;
    if (scaledDt > maxChunk) {
      const chunks = Math.min(24, Math.ceil(scaledDt / maxChunk));
      const chunkDt = scaledDt / chunks;
      // At high simSpeed (chunks >= 4), batch pheromone diffusion across 2 chunks (exact exponential decay, mixAmt well below 0.9)
      const batchPher = chunks >= 4;
      let accPherDt = 0;
      for (let c = 0; c < chunks; c++) {
        accPherDt += chunkDt;
        const doPher = !batchPher || (c & 1) === 1 || c === chunks - 1;
        stepSimScaled(chunkDt, c === 0, c === chunks - 1, doPher ? accPherDt : 0, batchPher ? (c & 1) : -1);
        if (doPher) accPherDt = 0;
      }
      S._perf.stepSimMs += performance.now() - _tStep0;
      return;
    }
    stepSimScaled(scaledDt, true, true, scaledDt, -1);
    S._perf.stepSimMs += performance.now() - _tStep0;
  }
  S.stepSim = stepSim;

  function stepSimScaled(dt, isFirstChunk, isLastChunk, pherDt, idleParity) {
    if (pherDt === undefined) pherDt = dt;
    if (idleParity === undefined) idleParity = -1;
    _simStepStamp++;
    S.refreshSimCoordCache();
    S.ensureSolidCoarse();
    const cols = S.world.cols, rows = S.world.rows;
    const thresh = S.CFG.sim.obstacleThreshold;
    const obsDist = S.CFG.sim.obstacleSenseDist;
    const obsStrength = S.CFG.sim.obstacleStrength;

    if (isFirstChunk) {
      const _tSmoke0 = performance.now();
      S.updateSmokeCache(S.anim.time);
      S._perf.updateSmokeCacheMs += performance.now() - _tSmoke0;
    }

    S.stepFoodRegrowAndRelocate(dt, cols, rows, thresh);
    S.stepSpawnersAndFarms(dt, cols, rows, thresh);
    S.worldSimTime += dt;

    const warOn = !!S.CFG.sim.warEnabled;
    const maxAntHp = Math.max(1, S.CFG.sim.antMaxHp);
    const hpRegen = Math.max(0, S.CFG.sim.antHpRegen);
    const engR = Math.max(0.1, S.CFG.sim.engageRadius);
    const engR2 = engR * engR;
    const chaseTimeout = Math.max(0.5, S.CFG.sim.chaseTimeout || 4.0);
    const targetCooldown = Math.max(0.5, S.CFG.sim.targetCooldown || 8.0);

    for (let ci = 0; ci < S.colonies.length; ci++) {
      const col = S.colonies[ci];
      S.enforceRoleQuota(col);
      col._intruders = null;
      col._defendEnemyStructs = null;
      col._contestedNodes = null;
      col._hasRing = (S.antWallCount > 0 && col.blockCells.size >= 16);
      col._defendR = S.getDefendOuterRadius(col);
      col._defendR2 = col._defendR * col._defendR;
      if (col.blockCells.size > 0) S.ensureStructCoarse(col);
    }

    if (S.colonyAggro.size > 0) {
      for (const [k, rem] of S.colonyAggro.entries()) {
        const nr = rem - dt;
        if (nr <= 0) S.colonyAggro.delete(k);
        else S.colonyAggro.set(k, nr);
      }
    }

    // FEATURE 4c: attribute nest damage to the last attacking colony. When a
    // colony's nest HP crosses a damage threshold, record who hit it last.
    if (S.colNestDmgAccum.size > 0) {
      for (const [defId, dmgAcc] of S.colNestDmgAccum.entries()) {
        if (dmgAcc >= 1) {
          const defCol = S.colonies.find((c) => c.id === defId);
          if (defCol) {
            const last = S.colLastAttacker.get(defId);
            if (last && last.attackerId !== defId) {
              defCol._lastNestAttackerId = last.attackerId;
              defCol._lastNestAttackerAt = last.at;
            }
          }
        }
      }
      S.colNestDmgAccum.clear();
    }

    // FEATURE 4c: colony-vs-colony annihilation detection. Aggro keys are
    // "defenderId:attackerId"; when the defender drops out of the map entirely
    // (destroyed this step) while an attacker remains, that's a kill.
    if (S.colonyAggro.size > 0) {
      for (let ci = S.colonies.length - 1; ci >= 0; ci--) {
        const col = S.colonies[ci];
        const pfx = col.id + ':';
        for (const [k, rem] of S.colonyAggro.entries()) {
          if (!k.startsWith(pfx) || rem > 0) continue;
          const atkId = parseInt(k.slice(pfx.length), 10);
          const atk = S.colonies.find((c) => c.id === atkId);
          if (!atk || atk.ants.length === 0) continue;
          if (!col._killVs) col._killVs = new Map();
          if (S.worldSimTime - (col._killVs.get(atkId) ?? -999) < 60.0) continue;
          col._killVs.set(atkId, S.worldSimTime);
          S.pushLiveEvent(col.name + ' destroyed ' + atk.name, S.colColorOf(atk), 'war');
        }
      }
    }

    let structDmgMap = null;
    const _tWar0 = performance.now();
    if (warOn && S.colonies.length >= 2) {
      const wi = S.stepWarHashAndMasks(cols, rows);
      if (pherDt > 0) S.stepWarIntrusionAndContention(pherDt, cols, rows, wi);
      structDmgMap = S.stepWarClusterAndCombat(dt, cols, rows, wi, maxAntHp, hpRegen, engR, engR2, pherDt > 0);
      if (typeof S.stepSmokeBlight === 'function') S.stepSmokeBlight(dt);
    } else {
      S.stepWarSingleColonyRegen(dt, maxAntHp, hpRegen);
    }
    structDmgMap = S.stepWarTargeting(dt, cols, rows, warOn, engR, chaseTimeout, targetCooldown, maxAntHp, structDmgMap, idleParity);
    structDmgMap = S.stepBossSpiderAndAlliances(dt, cols, rows, warOn, structDmgMap);
    structDmgMap = S.stepArchersAndProjectiles(dt, cols, rows, warOn, structDmgMap);
    S.stepColonyLearning();
    const _warDt = performance.now() - _tWar0;
    S._perf.combatMs += _warDt;
    S._perf.antLoopMs += _warDt;

    if (pherDt > 0 && S.colonies.length > 1) S.updateUnifiedPherMap();

    let _totalAnts = 0;
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const col = S.colonies[ci];
      if (pherDt > 0) S.stepColonyPheromones(col, pherDt, cols, rows);

      if (pherDt > 0) {
        const _tSep0 = performance.now();
        S.computeWarriorSpacing(col, cols, rows);
        const _sepDt = performance.now() - _tSep0;
        S._perf.spacingMs += _sepDt;
        S._perf.combatMs += _sepDt;
      }

      S.stepColonyAnts(col, dt, cols, rows, thresh, obsDist, obsStrength, warOn, engR);
      _totalAnts += col.ants.length;
    }
    S._perf.antCount = _totalAnts;

    S.stepBlockDamageAndDecay(dt, cols, rows, structDmgMap);
    if (typeof S.stepNeutralClaims === 'function') S.stepNeutralClaims(dt);
    S.stepColonyDeathsAndRespawns(dt, cols, rows);

    if (isLastChunk && (S.frameCount % Math.max(1, S.CFG.sim.pherUploadEvery)) === 0) {
      S.uploadPherAtlas();
    }
  }

  function simActive() {
    if (S.bossState.boss || S.bossState.minis.length > 0 || S.acidProjectiles.length > 0 || S.acidSplats.length > 0) return true;
    if (S.pendingRespawns.length > 0 || S.pendingFoodRespawns.length > 0) return true;
    for (const c of S.colonies) if (c.ants.length > 0 || c.nestHp <= 0) return true;
    return false;
  }
  S.simActive = simActive;

  // Public devtools / page hooks
  window.smokeRipple = (x, y, s) => S.spawnRipple(x, y, s);
  window.smokeFood = (x, y) => S.spawnFood(x, y);
  // Test/dev hooks: plant a farm directly at a sim-space position (bypasses seed banking)
  window.smokePlantFarm = (colIdx, x, y, isBlack) => {
    const col = S.colonies[colIdx];
    return col ? S.plantFarm(col, x, y, !!isBlack) : null;
  };
  window.smokeFarmMetrics = () => ({ ...S._farmMetrics });
  window.smokeWorld = {
    world: S.world,
    colonies: S.colonies,
    cfg: S.CFG,
    casteVisuals: {
      workerRadiusCss: 4.2,
      healerRadiusCss: 3.7,
      soldierBodyRadiusCss: 4.75,
      soldierWedgeTipCss: 6.4,
      archerBodyRadiusCss: 4.35,
      archerBowTipCss: 7.55,
      healerPulseHz: 1.5,
      bitLayout: {
        z: 'colorSlot (0..31) + angleOrPhaseBin (0..127) * 64',
        w: 'isArcher*64 + isRaider*32 + isGuard*16 + isSoldier*8 + isHealer*4 + carry*2 + dmgFrac*0.99'
      }
    },
    smokeAt: S.smokeAt,
    smokeAtExact: S.smokeAtExact,
    wallAtSim: S.wallAtSim,
    stepSim,
    advectInk: S.advectInk,
    uploadPherAtlas: S.uploadPherAtlas,
    setTool: S.setTool,
    getTool: () => S.activeTool,
    togglePause: S.togglePause,
    get paused() { return S.simPaused; },
    placeColony: S.placeColonyAtPx,
    deleteColony: S.deleteColonyAtPx,
    getColonyColor: () => S.colonyColor,
    setColonyColor: S.setColonyColor,
    paint: (x, y) => S.paintStroke(x, y, x, y),   // devtools brush (css px)
    paintStroke: S.paintStroke,
    eraseStroke: S.eraseStroke,
    paintWallStroke: S.paintWallStroke,
    eraseWallStroke: S.eraseWallStroke,
    paintBedrockStroke: S.paintBedrockStroke,
    eraseBedrockStroke: S.eraseBedrockStroke,
    paintFoodStroke: S.paintFoodStroke,
    placeFoodAtPx: S.placeFoodAtPx,
    pendingRespawns: S.pendingRespawns,
    pendingFoodRespawns: S.pendingFoodRespawns,
    foods: () => S.world.foods.map((f) => ({ x: f.x, y: f.y, amount: f.amount, maxAmount: f.maxAmount })),
    inkSum: () => { let s = 0; for (const v of S.inkGrid) s += v; return s; },
    eraseSum: () => { let s = 0; for (const v of S.eraseGrid) s += v; return s; },
    eraseExtent: () => {
      let minX = S.INK_COLS, maxX = -1, minY = S.INK_ROWS, maxY = -1, count = 0;
      for (let gy = 0; gy < S.INK_ROWS; gy++) {
        const row = gy * S.INK_COLS;
        for (let gx = 0; gx < S.INK_COLS; gx++) {
          if (S.eraseGrid[row + gx] > 0) {
            if (gx < minX) minX = gx;
            if (gx > maxX) maxX = gx;
            if (gy < minY) minY = gy;
            if (gy > maxY) maxY = gy;
            count++;
          }
        }
      }
      if (count === 0) return { count: 0, cols: 0, rows: 0, minX: -1, maxX: -1, minY: -1, maxY: -1 };
      return { count, cols: maxX - minX + 1, rows: maxY - minY + 1, minX, maxX, minY, maxY };
    },
    regrowErase: (dt) => { const changed = S.regrowErase(dt); if (changed) S.uploadInkTex(); return changed; },
    wallSum: () => { let s = 0; for (let i = 0; i < S.wallGrid.length; i++) if (S.wallGrid[i]) s++; return s; },
    // --- Wall claim/bedrock test surface (dev/verification) ---
    wallGrid: () => S.wallGrid,
    bedrockGrid: () => S.bedrockGrid,
    wallOwner: () => S.wallOwner,
    wallHp: () => S.wallHp,
    bedrockSum: () => { let s = 0; for (let i = 0; i < S.bedrockGrid.length; i++) if (S.bedrockGrid[i]) s++; return s; },
    claimedWallSum: () => { let s = 0; for (let i = 0; i < S.wallOwner.length; i++) if (S.wallOwner[i] && S.wallGrid[i]) s++; return s; },
    claimedWallCells: () => Array.from(S._claimedWalls),
    wallMaxHp: () => S.wallMaxHp,
    setWallMaxHp: (v) => { S.wallMaxHp = Math.max(1, v | 0); },
    damageUserWallCell: (ix, iy, dmg) => {
      if (ix < 0 || ix >= S.WALL_COLS || iy < 0 || iy >= S.WALL_ROWS) return false;
      const idx = iy * S.WALL_COLS + ix;
      if (!S.wallGrid[idx] || S.bedrockGrid[idx]) return false;
      const maxHp = Math.max(1, S.wallMaxHp);
      const cur = S.wallHp[idx] > 0 ? S.wallHp[idx] : maxHp;
      S.wallHp[idx] = Math.max(0, cur - Math.max(0, Number(dmg) || 0));
      if (S.wallHp[idx] > 0 && S.wallHp[idx] < maxHp - 0.1) S._claimedWalls.add(idx);
      S.wallDirty = true;
      return true;
    },
    claimWallCell: (ix, iy, colIdx) => {
      if (ix < 0 || ix >= S.WALL_COLS || iy < 0 || iy >= S.WALL_ROWS) return false;
      const idx = iy * S.WALL_COLS + ix;
      if (!S.wallGrid[idx] || S.bedrockGrid[idx]) return false;
      S.wallOwner[idx] = Math.max(1, (colIdx | 0) + 1);
      S._claimedWalls.add(idx);
      S.wallDirty = true;
      S._unclaimedWallDirty = true;
      return true;
    },
    paintWallCellPx: (px, py, radiusCss, kind = 0) => S.paintWallPx(px, py, Math.max(3, radiusCss), kind),
    paintBedrockStroke: S.paintBedrockStroke,
    // sim coords -> wallGrid cell index (inverse of paintWallPx mapping), for tests.
    // Sim y is y-up (sim y=0 bottom); wall rows are y-down (row 0 = bottom of screen).
    wallFromSim: (sx, sy) => {
      const ix = Math.floor(sx * S.world.cellSize / S.size.w * S.WALL_COLS);
      const iy = Math.floor(sy * S.world.cellSize / S.size.h * S.WALL_ROWS);
      if (ix < 0 || ix >= S.WALL_COLS || iy < 0 || iy >= S.WALL_ROWS) return -1;
      return iy * S.WALL_COLS + ix;
    },
    // paint a wall/bedrock dab at sim coords (test helper)
    paintWallAtSim: (sx, sy, kind = 0) => {
      const wx = sx * S.world.cellSize, wy = S.size.h - sy * S.world.cellSize;
      S.paintWallPx(wx, wy, Math.max(3, 4), kind);
    },
    colonyIndex: (col) => (col ? col.index : -1),
    colonyHealth: (i) => (S.colonies[i] ? S.colonies[i].health : 0),
    nestHp: (i) => (S.colonies[i] ? S.colonies[i].nestHp : 0),
    damageNest: (colIdx, amount) => {
      const col = S.colonies[colIdx];
      if (!col) return false;
      const dmg = Math.max(0, Number(amount) || 0);
      col.nestHp = Math.max(0, col.nestHp - dmg);
      S.wake();
      return col.nestHp;
    },
    colonyAggro: () => {
      const out = {};
      for (const [k, v] of S.colonyAggro.entries()) out[k] = +v.toFixed(2);
      return out;
    },
    events: () => S.liveEvents.slice(),
    liveEvents: () => S.liveEvents.slice(),
    warState: (colonyIdx) => {
      const readOne = (col) => {
        if (!col) return null;
        return S.buildWarSnapshot(col);
      };
      if (colonyIdx === undefined) return S.colonies.map(readOne);
      return readOne(S.colonies[colonyIdx]);
    },
    roleCounts: (colonyIdx) => {
      const col = S.colonies[colonyIdx];
      if (!col) return { workers: 0, soldiers: 0, healers: 0, total: 0, maxSoldiers: 0, maxHealers: 0 };
      const soldiers = S.countSoldiers(col);
      const healers = S.countHealers(col);
      const total = col.ants.length;
      return {
        workers: total - soldiers - healers,
        soldiers,
        healers,
        total,
        maxSoldiers: Math.floor(total * S.clampNum(S.CFG.sim.warriorShare, 0, 1)),
        maxHealers: Math.floor(total * S.getHealerShare())
      };
    },
    healerStats: (colonyIdx) => {
      const readOne = (col) => {
        if (!col) return null;
        let healers = 0, activeHealing = 0, fleeing = 0;
        for (let i = 0; i < col.ants.length; i++) {
          const a = col.ants[i];
          if (a.role === 'healer') {
            healers++;
            if (a.healBeam) activeHealing++;
            if (a.healerFleeing) fleeing++;
          }
        }
        const hAnt = col.healsAntHp || 0;
        const hNest = col.healsNestHp || 0;
        const hStruct = col.healsStructHp || 0;
        return {
          healers,
          maxHealers: Math.floor(col.ants.length * S.getHealerShare()),
          activeHealing,
          fleeing,
          healsAntHp: +hAnt.toFixed(2),
          healsNestHp: +hNest.toFixed(2),
          healsStructHp: +hStruct.toFixed(2),
          totalHpHealed: +(hAnt + hNest + hStruct).toFixed(2),
          healFoodSpent: +(col.healFoodSpent || 0).toFixed(3),
          activeBeams: col._healBeams ? col._healBeams.length : 0
        };
      };
      if (colonyIdx === undefined) return S.colonies.map(readOne);
      return readOne(S.colonies[colonyIdx]);
    },
    deliveries: (colonyIdx) => (S.colonies[colonyIdx] ? (S.colonies[colonyIdx].deliveries || 0) : 0),
    combatStats: (colonyIdx) => {
      const col = S.colonies[colonyIdx];
      if (!col) return null;
      const soldiers = S.countSoldiers(col);
      const healers = S.countHealers(col);
      const total = col.ants.length;
      const aggro = {};
      const pfx = col.id + ':';
      for (const [k, v] of S.colonyAggro.entries()) {
        if (k.startsWith(pfx)) aggro[k] = +v.toFixed(2);
      }
      return {
        id: col.id,
        ants: total,
        workers: total - soldiers - healers,
        soldiers,
        healers,
        maxSoldiers: Math.floor(total * S.clampNum(S.CFG.sim.warriorShare, 0, 1)),
        maxHealers: Math.floor(total * S.getHealerShare()),
        combatDeaths: col.combatDeaths || 0,
        damageDealt: +(col.damageDealt || 0).toFixed(1),
        damageTaken: +(col.damageTaken || 0).toFixed(1),
        deliveries: col.deliveries || 0,
        nestHp: col.nestHp,
        maxNestHp: col.maxNestHp,
        capitalTransfers: col.capitalTransfers || 0,
        maxCapitalTransfers: Math.max(0, S.CFG.sim.maxCapitalTransfers !== undefined ? S.CFG.sim.maxCapitalTransfers : 2),
        raidGraceRemaining: +(col.raidGraceRemaining || 0).toFixed(2),
        home: { x: +col.home.x.toFixed(2), y: +col.home.y.toFixed(2) },
        aggro
      };
    },
    poolCombatStats: () => Object.assign({}, S._lastPoolCombatStats),
    renderSyncStats: () => ({
      simTotal: S._lastRenderSync.simTotal,
      renderedTotal: S._lastRenderSync.renderedTotal,
      perColony: S._lastRenderSync.perColony.map((c) => Object.assign({}, c))
    }),
    spawnRespawnedColony: S.spawnRespawnedColony,
    raidingState: (colonyIdx) => {
      const readOne = (col) => {
        if (!col) return null;
        let activeRaiders = 0, carryingStolen = 0;
        for (let i = 0; i < col.ants.length; i++) {
          if (col.ants[i].raiding) activeRaiders++;
          if (col.ants[i].carrying && col.ants[i].raidStolenFrom != null) carryingStolen++;
        }
        const rs = col.raidState;
        return {
          raiding: !!rs,
          targetId: rs ? rs.targetId : null,
          targetIndex: rs ? S.colonies.findIndex((c) => c.id === rs.targetId) : -1,
          remaining: rs ? +rs.remaining.toFixed(2) : 0,
          elapsed: rs ? +rs.elapsed.toFixed(2) : 0,
          cooldown: +(col.raidCooldown || 0).toFixed(2),
          raidGraceRemaining: +(col.raidGraceRemaining || 0).toFixed(2),
          activeRaiders,
          carryingStolen,
          raidCount: col.raidCount || 0,
          stolenTotal: rs ? +rs.stolenTotal.toFixed(2) : 0,
          deliveredTotal: rs ? +rs.deliveredTotal.toFixed(2) : 0,
          totalFoodStolen: +(col.raidFoodStolen || 0).toFixed(2),
          reason: rs ? (rs.reason || 'starve') : null,
          lastRaidTrigger: col.lastRaidTrigger ? Object.assign({}, col.lastRaidTrigger) : null,
          readiness: S.getRaidReadiness(col)
        };
      };
      if (colonyIdx === undefined) return S.colonies.map(readOne);
      return readOne(S.colonies[colonyIdx]);
    },
    raidReadiness: (colonyIdx) => {
      if (colonyIdx === undefined) return S.colonies.map((c) => S.getRaidReadiness(c));
      return S.colonies[colonyIdx] ? S.getRaidReadiness(S.colonies[colonyIdx]) : null;
    },
    aggression: (colonyIdx) => {
      if (colonyIdx === undefined) return S.colonies.map((c) => +(c.aggression || 0).toFixed(4));
      return S.colonies[colonyIdx] ? +(S.colonies[colonyIdx].aggression || 0).toFixed(4) : 0;
    },
    guardStats: (colonyIdx) => {
      const readOne = (col) => {
        if (!col) return null;
        const hx = col.home.x, hy = col.home.y;
        const guards = [];
        let patrolling = 0, guarding = 0, retreating = 0;
        for (let i = 0; i < col.ants.length; i++) {
          const a = col.ants[i];
          if (a.role === 'soldier' && a.guardRole) {
            if (a.guardState === 'guard') guarding++;
            else if (a.guardState === 'retreat') retreating++;
            else patrolling++;
            guards.push({
              id: a.id,
              x: +a.x.toFixed(2),
              y: +a.y.toFixed(2),
              distFromHome: +Math.hypot(a.x - hx, a.y - hy).toFixed(2),
              state: a.guardState || 'patrol',
              hasNode: !!(a.guardNode && a.guardNode.amount > 0),
              hasTarget: !!(a.combatTarget && !a.combatTarget._dead && a.combatTarget.hp > 0)
            });
          }
        }
        return {
          squadSize: guards.length,
          targetSquadSize: Math.min(Math.max(0, S.CFG.sim.guardSquadSize ?? 8), S.countSoldiers(col)),
          patrolling,
          guarding,
          retreating,
          hasReturnTrail: !!col._hasReturnTrail,
          guards
        };
      };
      if (colonyIdx === undefined) return S.colonies.map(readOne);
      return readOne(S.colonies[colonyIdx]);
    },
    fortificationStats: (colonyIdx) => {
      if (colonyIdx === undefined) return S.colonies.map((c) => S.getFortificationStats(c));
      return S.colonies[colonyIdx] ? S.getFortificationStats(S.colonies[colonyIdx]) : null;
    },
    defenseStats: (colonyIdx) => {
      const readOne = (col) => {
        if (!col) return null;
        const soldiers = [];
        let engaged = 0, followingHelp = 0, retreatingFromLeash = 0;
        for (let i = 0; i < col.ants.length; i++) {
          const a = col.ants[i];
          if (a.role === 'soldier') {
            soldiers.push(a);
            if (a.combatTarget && !a.combatTarget._dead && a.combatTarget.hp > 0) engaged++;
            if (a.helpTarget && a.helpTimer > 0) followingHelp++;
            if (a.leashRetreatTimer > 0) retreatingFromLeash++;
          }
        }
        let nnSum = 0, nnCount = 0;
        for (let i = 0; i < soldiers.length; i++) {
          let bestD2 = Infinity;
          for (let j = 0; j < soldiers.length; j++) {
            if (i === j) continue;
            const dx = soldiers[i].x - soldiers[j].x, dy = soldiers[i].y - soldiers[j].y;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) bestD2 = d2;
          }
          if (bestD2 < Infinity) { nnSum += Math.sqrt(bestD2); nnCount++; }
        }
        return {
          soldiers: soldiers.length,
          engaged,
          followingHelp,
          helpBeacons: col._helpBeacons ? col._helpBeacons.length : 0,
          helpActive: !!col.helpActive,
          meanNearestSoldierDist: nnCount > 0 ? +(nnSum / nnCount).toFixed(3) : 0,
          retreatingFromLeash,
          leashDisengages: col.leashDisengages || 0,
          lastLeashDisengage: col.lastLeashDisengage ? Object.assign({}, col.lastLeashDisengage) : null
        };
      };
      if (colonyIdx === undefined) return S.colonies.map(readOne);
      return readOne(S.colonies[colonyIdx]);
    },
    depositHelp: (colonyIdx, x, y, amount = 200) => {
      const col = S.colonies[colonyIdx];
      if (!col) return false;
      const ok = S.depositHelpPulse(col, x, y, amount);
      if (ok) { S.uploadPherAtlas(); S.wake(); }
      return ok;
    },
    pickContextualWall: (colonyIdx, threatOnly = false) => {
      const col = S.colonies[colonyIdx];
      return col ? S.pickContextualWallCell(col, -1, -1, threatOnly) : null;
    },
    foodContentionStats: () => S.world.foods.map((fd, idx) => ({
      index: idx,
      x: +fd.x.toFixed(2),
      y: +fd.y.toFixed(2),
      amount: +fd.amount.toFixed(1),
      activeUsers: fd.lastUsers ? fd.lastUsers.length : 0,
      contested: !!(fd.contestedBy && fd.contestedBy.length >= 2),
      contestedBy: fd.contestedBy ? fd.contestedBy.slice() : [],
      contestedUntil: +(fd.contestedUntil || 0).toFixed(2),
      totalCombatEvents: fd.totalCombatEvents || 0,
      totalDeaths: fd.totalDeaths || 0,
      skirmishActive: !!fd.skirmishActive,
      skirmishUntil: +(fd.skirmishUntil || 0).toFixed(2),
      recentClashes: fd.clashTimes ? fd.clashTimes.length : 0,
      soldiersNear: fd._soldiersNear ? Object.assign({}, fd._soldiersNear) : {}
    })),
    get simTime() { return S.worldSimTime; },
    decayingStructures: () => S.antWallCount + S.antGateCount,
    structureCounts: (colonyIdx) => {
      let tendrils = 0, hubs = 0, walls = 0, gates = 0;
      const bk = S.world.blockKind;
      const list = (colonyIdx === undefined) ? S.colonies : (S.colonies[colonyIdx] ? [S.colonies[colonyIdx]] : []);
      for (const col of list) {
        for (const idx of col.blockCells) {
          const k = bk ? bk[idx] : 0;
          if (k === 1) walls++;
          else if (k === 2) gates++;
          else if (k === 3) hubs++;
          else tendrils++;
        }
      }
      const blocks = tendrils + hubs;
      return { blocks, tendrils, hubs, walls, gates, total: blocks + walls + gates };
    },
    hubs: (colonyIdx) => {
      const out = [];
      const cols = S.world.cols;
      const bk = S.world.blockKind;
      const list = (colonyIdx === undefined) ? S.colonies : (S.colonies[colonyIdx] ? [S.colonies[colonyIdx]] : []);
      for (const col of list) {
        for (const idx of col.blockCells) {
          if (bk && bk[idx] === 3) {
            const x = idx % cols, y = (idx / cols) | 0;
            const d = Math.hypot(x + 0.5 - col.home.x, y + 0.5 - col.home.y);
            out.push({ x, y, hp: S.world.blockHp[idx], distFromHome: +d.toFixed(2), isHome: d <= 2.0, colonyIndex: col.index });
          }
        }
      }
      return out;
    },
    networkStats: (colonyIdx) => {
      const col = S.colonies[colonyIdx];
      if (!col) return null;
      const cols = S.world.cols;
      const bk = S.world.blockKind;
      let tendrils = 0, hubs = 0, maxDistFromHome = 0, maxTendrilLen = 0;
      const hubPts = [];
      for (const idx of col.blockCells) {
        const k = bk ? bk[idx] : 0;
        if (k === 3) {
          hubs++;
          hubPts.push({ x: idx % cols, y: (idx / cols) | 0 });
        } else if (k === 0) {
          tendrils++;
        }
        if (k === 0 || k === 3) {
          const x = idx % cols, y = (idx / cols) | 0;
          const d = Math.hypot(x + 0.5 - col.home.x, y + 0.5 - col.home.y);
          if (d > maxDistFromHome) maxDistFromHome = d;
        }
      }
      if (col.tendrilTips) {
        for (const tip of col.tendrilTips) {
          const ox = tip.originHubIdx % cols, oy = (tip.originHubIdx / cols) | 0;
          const d = Math.hypot(tip.x - ox, tip.y - oy);
          if (d > maxTendrilLen) maxTendrilLen = d;
          if ((tip.length || 0) > maxTendrilLen) maxTendrilLen = tip.length;
        }
      }
      // Also measure max distance of any tendril cell from its nearest hub
      let maxCellFromNearestHub = 0;
      for (const idx of col.blockCells) {
        if (bk && bk[idx] === 0) {
          const x = idx % cols, y = (idx / cols) | 0;
          let best = Infinity;
          for (let i = 0; i < hubPts.length; i++) {
            const d = Math.hypot(x - hubPts[i].x, y - hubPts[i].y);
            if (d < best) best = d;
          }
          if (best < Infinity && best > maxCellFromNearestHub) maxCellFromNearestHub = best;
        }
      }
      return {
        tendrils,
        hubs,
        structureCells: tendrils + hubs,
        activeTips: col.tendrilTips ? col.tendrilTips.length : 0,
        branchSpawns: col.branchSpawns || 0,
        tendrilNulls: col._tendrilNullCount || 0,
        maxDistFromHome: +maxDistFromHome.toFixed(2),
        maxTendrilLen: +Math.max(maxTendrilLen, maxCellFromNearestHub).toFixed(2),
        deliveries: col.deliveries || 0,
        nonHomeHubDeliveries: col.nonHomeHubDeliveries || 0,
        deliveryDistBuckets: col.deliveryDistBuckets ? Object.assign({}, col.deliveryDistBuckets) : { near: 0, mid: 0, far: 0 }
      };
    },
    splitLog: () => S.colonySplitLog.slice(),
    blocks: (colonyIdx) => {
      const out = [];
      const cols = S.world.cols;
      const bk = S.world.blockKind;
      const list = (colonyIdx === undefined) ? S.colonies : (S.colonies[colonyIdx] ? [S.colonies[colonyIdx]] : []);
      for (const col of list) {
        for (const idx of col.blockCells) {
          out.push({
            x: idx % cols,
            y: (idx / cols) | 0,
            kind: bk ? bk[idx] : 0,
            hp: S.world.blockHp[idx],
            smokeTime: S.world.blockSmokeTime[idx],
            colonyIndex: col.index
          });
        }
      }
      return out;
    },
    blockCount: (colonyIdx) => {
      if (colonyIdx !== undefined) return S.colonies[colonyIdx] ? S.colonies[colonyIdx].blockCells.size : 0;
      let total = 0;
      for (const c of S.colonies) total += c.blockCells.size;
      return total;
    },
    blockPlacementLog: () => S.blockPlacementLog.slice(),
    forcePlaceBlock: (colonyIdx, x, y, bypassRule = false, kind = 0) => {
      const col = S.colonies[colonyIdx];
      if (!col) return false;
      if (x === undefined || y === undefined) {
        const cell = S.pickBlockPlacementCell(col, kind);
        if (!cell) return false;
        const ok = S.placeBlockCell(col, cell.x, cell.y, false, cell.kind);
        if (ok) {
          if (cell.kind === 0 || cell.kind === 3) S.advanceTendrilTip(col, cell);
          S.wake();
        }
        return ok;
      }
      const ok = S.placeBlockCell(col, x | 0, y | 0, !!bypassRule, kind);
      if (ok) S.wake();
      return ok;
    },
    setAntPos: (colIdx, antIdx, x, y, angle) => {
      const col = S.colonies[colIdx];
      if (!col || !col.ants[antIdx]) return false;
      const ant = col.ants[antIdx];
      ant.x = S.clampNum(x, 1, Math.max(1, S.world.cols - 2));
      ant.y = S.clampNum(y, 1, Math.max(1, S.world.rows - 2));
      if (angle !== undefined) ant.a = angle;
      return true;
    },
    canPlaceBlock: (colonyIdx, x, y, kind = 0) => (S.colonies[colonyIdx] ? S.canPlaceBlock(S.colonies[colonyIdx], x | 0, y | 0, kind) : false),
    demolishWall: (colonyIdx, x, y) => (S.colonies[colonyIdx] ? S.demolishOwnWallCell(S.colonies[colonyIdx], x | 0, y | 0) : false),
    convertNeutralWall: (colonyIdx, x, y, antIdx) => {
      const col = S.colonies[colonyIdx];
      if (!col) return { ok: false, reason: 'no_colony' };
      const opts = {};
      if (antIdx !== undefined && antIdx !== null) {
        const ant = col.ants[antIdx];
        if (!ant) return { ok: false, reason: 'no_ant' };
        opts.ant = ant;
      }
      const res = S.convertNeutralWall(col, x, y, opts);
      if (res.ok) S.wake();
      return res;
    },
    neutralWalls: () => {
      const out = [];
      const cols = S.world.cols;
      if (S.world.neutralCells && S.world.blockGrid && S.world.blockKind) {
        for (const idx of S.world.neutralCells) {
          out.push({
            x: idx % cols,
            y: (idx / cols) | 0,
            kind: S.world.blockKind[idx],
            owner: S.world.blockGrid[idx],
            hp: +S.world.blockHp[idx].toFixed(3)
          });
        }
      }
      return out;
    },
    depositAlarm: (colonyIdx, x, y, amount = S.CFG.sim.alarmDeposit) => {
      const col = S.colonies[colonyIdx];
      if (!col) return false;
      const ok = S.depositAlarmPulse(col, x, y, amount);
      if (ok) { S.uploadPherAtlas(); S.wake(); }
      return ok;
    },
    pheromoneStats: (colonyIdx, thresh = 1.0) => {
      const readOne = (col) => {
        if (!col) return null;
        let exitCells = 0, returnCells = 0, alarmCells = 0;
        let exitSum = 0, returnSum = 0, alarmSum = 0;
        let maxExit = 0, maxReturn = 0, maxAlarm = 0;
        const n = col.pher.length;
        const pR = col.pher, pE = col.pherExit, pA = col.pherAlarm;
        for (let i = 0; i < n; i++) {
          const rv = pR[i];
          if (rv > thresh) { returnCells++; returnSum += rv; if (rv > maxReturn) maxReturn = rv; }
          if (pE) {
            const ev = pE[i];
            if (ev > thresh) { exitCells++; exitSum += ev; if (ev > maxExit) maxExit = ev; }
          }
          if (pA) {
            const av = pA[i];
            if (av > thresh) { alarmCells++; alarmSum += av; if (av > maxAlarm) maxAlarm = av; }
          }
        }
        return {
          exitCells, returnCells, alarmCells,
          exitSum: +exitSum.toFixed(1), returnSum: +returnSum.toFixed(1), alarmSum: +alarmSum.toFixed(1),
          maxExit: +maxExit.toFixed(1), maxReturn: +maxReturn.toFixed(1), maxAlarm: +maxAlarm.toFixed(1),
          alarmActive: !!col.alarmActive
        };
      };
      if (colonyIdx === undefined) return S.colonies.map(readOne);
      return readOne(S.colonies[colonyIdx]);
    },
    pherMapInfo: () => ({
      unified: true,
      gpuTextureCount: 1,
      renderPass: 'Pass 3a (NEST_FS uPherVis)',
      channelsPacked: ['return', 'exit', 'alarm', 'help'],
      cols: S.world.pherMap ? S.world.pherMap.cols : S.world.cols,
      rows: S.world.pherMap ? S.world.pherMap.rows : S.world.rows,
      format: 'RGBA8 (RGB=colony-tinted return+exit, A=alarm+help)',
      fieldSmokeInjected: false
    }),
    foreignPherAt: (colonyIdx, x, y) => (S.colonies[colonyIdx] ? +S.foreignPherNormAt(S.colonies[colonyIdx], S.world.cols, S.world.rows, x, y).toFixed(4) : 0),
    wallRingCells: (colonyIdx) => (S.colonies[colonyIdx] ? S.getColonyWallRing(S.colonies[colonyIdx]).map((c) => ({ x: c.x, y: c.y, ang: c.ang })) : []),
    foodBearing: (colonyIdx) => (S.colonies[colonyIdx] ? S.getColonyFoodBearing(S.colonies[colonyIdx]) : null),
    checkColonyConnectivity: (i) => (S.colonies[i] ? S.checkColonyConnectivity(S.colonies[i]) : 0),
    inkAtPx: (px, py) => { const [u, v] = S.cssToInkUv(px, py); return S.sampleInkUv(u, v); },
    inkAtSim: (sx, sy) => { const [u, v] = S.simToInkUv(sx, sy); return S.sampleInkUv(u, v); },
    eraseAtPx: (px, py) => { const [u, v] = S.cssToInkUv(px, py); return S.sampleEraseUv(u, v); },
    get advectCount() { return S.advectCount; },
    get time() { return S.anim.time; },
    // Additive camera & inspector hooks
    get cam() { return { x: S.cam.x, y: S.cam.y, zoom: S.cam.zoom }; },
    getCamera: () => ({ x: S.cam.x, y: S.cam.y, zoom: S.cam.zoom }),
    setCamera: S.setCamera,
    resetCamera: S.resetCamera,
    zoomAt: S.zoomAtScreenPx,
    screenToWorld: S.screenToWorldPx,
    worldToScreen: S.worldPxToScreen,
    simToScreen: S.simToScreen,
    screenToSim: S.screenToSim,
    selectAnt: S.selectAntById,
    selectColony: S.selectColonyByIndex,
    clearSelection: S.clearInspectorSelection,
    inspectorState: S.getInspectorState,
    setInspectorOpen: S.setInspectorOpen,
    paneState: S.getPaneState,
    showLeaderboard: S.showLeaderboard,
    showColonyInspector: S.selectColonyByIndex,
    showAntInspector: S.selectAntById,
    respawnSchedulerState: () => ({
      colonies: S.colonies.length,
      cap: S.getRespawnColonyCap(),
      aboveCap: S.colonies.length > S.getRespawnColonyCap(),
      pending: S.pendingRespawns.length,
      pendingTimers: S.pendingRespawns.map((p) => ({ id: p.id, remaining: +p.remaining.toFixed(2) })),
      skippedScheduleAboveCap: S._respawnStats.skippedScheduleAboveCap,
      skippedFireAboveCap: S._respawnStats.skippedFireAboveCap,
      scheduled: S._respawnStats.scheduled,
      spawned: S._respawnStats.spawned
    }),
    _perf: S._perf,
    perfTracker: S.getPerfTrackerSnapshot,
    setPerfTrackerOpen: S.setPerfTrackerOpen,
    colorName: S.colorName,
    archerStats: () => Object.assign({}, S._archerStats, {
      activeProjectiles: S.acidProjectiles.length,
      activeSplats: S.acidSplats.length,
      totalArchers: S.colonies.reduce((s, c) => s + S.countArchers(c), 0)
    }),
    acidProjectiles: () => S.acidProjectiles.map((p) => ({ x: p.x, y: p.y, tx: p.tx, ty: p.ty, targetType: p.targetType, colId: p.colId })),
    spawnBossSpider: (opts) => {
      const b = S.spawnBossSpider(opts || {});
      return b ? { id: b.id, x: +b.x.toFixed(2), y: +b.y.toFixed(2), hp: b.hp, maxHp: b.maxHp, scale: b.scale, state: b.state, provoked: b.provoked } : null;
    },
    placeSpiderAtScreen: (sx, sy) => {
      const b = S.placeSpiderAtScreenPx(sx, sy);
      return b ? { id: b.id, x: +b.x.toFixed(2), y: +b.y.toFixed(2), hp: b.hp, maxHp: b.maxHp, scale: b.scale, state: b.state, provoked: b.provoked } : null;
    },
    damageBossSpider: (dmg, colIdx = 0) => {
      if (!S.bossState.boss) return false;
      const col = S.colonies[colIdx] || null;
      S.applyBossDamage(S.bossState.boss, Number(dmg) || 0, col, null);
      S.wake();
      return true;
    },
    bossState: () => ({
      active: !!S.bossState.boss,
      boss: S.bossState.boss ? {
        id: S.bossState.boss.id,
        x: +S.bossState.boss.x.toFixed(2),
        y: +S.bossState.boss.y.toFixed(2),
        hp: +S.bossState.boss.hp.toFixed(1),
        maxHp: S.bossState.boss.maxHp,
        scale: +(S.bossState.boss.scale || 1).toFixed(3),
        state: S.bossState.boss.state,
        provoked: S.bossState.boss.provoked,
        vengeful: !!S.bossState.boss.vengeful,
        grievances: S.bossState.boss.grievances ? Array.from(S.bossState.boss.grievances.entries()).map(([cid, g]) => ({ colId: cid, dmg: +g.toFixed(1) })) : [],
        provokeTimer: +S.bossState.boss.provokeTimer.toFixed(2),
        stompCount: S.bossState.boss.stompCount,
        biteCount: S.bossState.boss.biteCount,
        biteState: S.bossState.boss.biteState,
        spawnedMinisTotal: S.bossState.boss.spawnedMinisTotal,
        lifetime: +S.bossState.boss.lifetime.toFixed(2)
      } : null,
      minis: S.bossState.minis.map((m) => ({
        id: m.id,
        x: +m.x.toFixed(2),
        y: +m.y.toFixed(2),
        hp: +m.hp.toFixed(1),
        maxHp: m.maxHp,
        provoked: m.provoked
      })),
      cooldown: +S.bossState.cooldown.toFixed(2),
      windowTimer: +S.bossState.windowTimer.toFixed(2),
      totalSpawns: S.bossState.totalSpawns,
      totalKills: S.bossState.totalKills,
      lastFoodDrop: S.bossState.lastFoodDrop
    }),
    allianceState: () => ({
      active: S.bossState.alliance.active,
      colonyIds: S.bossState.alliance.colonyIds.slice(),
      colonyNames: S.bossState.alliance.colonyIds.map((id) => {
        const c = S.findLivingColonyById(id);
        return c ? c.name : ('#' + id);
      }),
      formedAt: +S.bossState.alliance.formedAt.toFixed(2),
      dissolvedAt: +S.bossState.alliance.dissolvedAt.toFixed(2),
      totalStrength: S.bossState.alliance.totalStrength,
      requiredStrength: S.bossState.alliance.requiredStrength,
      attackingColonyIds: S.colonies.filter((c) => c._bossAttack).map((c) => c.id)
    }),
    hoveredColony: () => S.getHoveredColonyIndex(),
    setHoveredColony: (idxOrNull) => {
      if (idxOrNull === null || idxOrNull === undefined || idxOrNull < 0) {
        S.hoveredColonyId = null;
      } else if (S.colonies[idxOrNull]) {
        S.hoveredColonyId = S.colonies[idxOrNull].id;
      } else {
        S.hoveredColonyId = null;
      }
      S.wake();
      return S.getHoveredColonyIndex();
    },
    tacticsState: (colonyIdx) => {
      const readOne = (col) => {
        if (!col || !col.genome) return null;
        const biases = {};
        for (const k of Object.keys(col.tactics.biases)) biases[k] = +col.tactics.biases[k].toFixed(4);
        const genome = {};
        for (let i = 0; i < S.K_LEVERS; i++) genome[S.LEVER_KEYS[i]] = +col.genome[i].toFixed(4);
        const L = col.learn || {};
        return {
          colonyId: col.id,
          name: col.name,
          enabled: !!S.CFG.sim.tacticsEnabled,
          genome,
          biases,
          fitnessEMA: +(col.fitnessEMA || 0).toFixed(3),
          parentId: col.parentId,
          gen: col.gen || 0,
          sigma: +(L.sigma || 0).toFixed(3),
          trials: L.trials || 0,
          accepted: L.accepted || 0,
          history: (L.history || []).slice(-24)
        };
      };
      if (colonyIdx === undefined) return S.colonies.map(readOne);
      return readOne(S.colonies[colonyIdx]);
    },
    recordTacticOutcome: (colonyIdx, reward, reason = 'manual') => {
      const col = S.colonies[colonyIdx];
      return col ? S.recordColonyOutcomePulse(col, reward, reason) : false;
    },
    farmStats: (colonyIdx) => {
      const serFarm = (fm) => ({
        id: fm.id,
        ownerColId: fm.ownerColId,
        ownerColIdx: fm.ownerColIdx,
        x: +fm.x.toFixed(2),
        y: +fm.y.toFixed(2),
        isBlack: fm.isBlack,
        hp: +fm.hp.toFixed(2),
        maxHp: fm.maxHp,
        pool: +fm.pool.toFixed(2),
        poolMax: fm.poolMax,
        foodPerSec: fm.foodPerSec,
        foodValue: fm.foodValue,
        tendInterval: fm.tendInterval,
        witherTime: fm.witherTime,
        untendedTime: +fm.untendedTime.toFixed(2),
        productivity: +fm.productivity.toFixed(3),
        tendCount: fm.tendCount || 0,
        producedTotal: +(fm.producedTotal || 0).toFixed(2),
        harvestedTotal: +(fm.harvestedTotal || 0).toFixed(2),
        stolenTotal: +(fm.stolenTotal || 0).toFixed(2),
        repairedTotal: +(fm.repairedTotal || 0).toFixed(2),
        threatened: !!fm._threatened
      });
      const readCol = (col) => {
        if (!col) return null;
        const owned = S.world.farms.filter((fm) => fm.ownerColId === col.id);
        let normalCount = 0, blackCount = 0, totalProduced = 0, totalHarvested = 0, totalStolen = 0, totalTends = 0, totalRepaired = 0;
        for (const fm of owned) {
          if (fm.isBlack) blackCount++; else normalCount++;
          totalProduced += fm.producedTotal || 0;
          totalHarvested += fm.harvestedTotal || 0;
          totalStolen += fm.stolenTotal || 0;
          totalTends += fm.tendCount || 0;
          totalRepaired += fm.repairedTotal || 0;
        }
        return {
          colonyId: col.id,
          name: col.name,
          count: owned.length,
          normalCount,
          blackCount,
          seedsBanked: col.seeds || 0,
          blackSeedsBanked: col.blackSeeds || 0,
          totalSeedsBanked: col.totalSeedsBanked || 0,
          totalBlackSeedsBanked: col.totalBlackSeedsBanked || 0,
          totalProduced: +totalProduced.toFixed(2),
          totalHarvested: +totalHarvested.toFixed(2),
          totalStolen: +totalStolen.toFixed(2),
          totalTends,
          totalRepaired: +totalRepaired.toFixed(2),
          withered: col.farmsWithered || 0,
          destroyed: col.farmsDestroyed || 0,
          farms: owned.map(serFarm)
        };
      };
      if (colonyIdx !== undefined && colonyIdx !== null) return readCol(S.colonies[colonyIdx]);
      const allFarms = S.world.farms.map(serFarm);
      return {
        totalFarms: allFarms.length,
        normalFarms: allFarms.filter((f) => !f.isBlack).length,
        blackFarms: allFarms.filter((f) => f.isBlack).length,
        planted: S._farmMetrics.planted,
        blackPlanted: S._farmMetrics.blackPlanted,
        withered: S._farmMetrics.withered,
        destroyed: S._farmMetrics.destroyed,
        totalTends: S._farmMetrics.totalTends,
        totalRepairs: S._farmMetrics.totalRepairs,
        farms: allFarms,
        perColony: S.colonies.map(readCol)
      };
    },
    seedStats: () => {
      let carriersNormal = 0, carriersBlack = 0, totalSeedsBanked = 0, totalBlackSeedsBanked = 0;
      for (const col of S.colonies) {
        totalSeedsBanked += col.totalSeedsBanked || 0;
        totalBlackSeedsBanked += col.totalBlackSeedsBanked || 0;
        for (const a of col.ants) {
          if (a.carrySeed === 'black') carriersBlack++;
          else if (a.carrySeed === 'normal') carriersNormal++;
        }
      }
      return {
        spawnerCount: S.world.spawners.length,
        spawners: S.world.spawners.map((sp) => ({
          id: sp.id,
          x: +sp.x.toFixed(2),
          y: +sp.y.toFixed(2),
          hasFood: !!(sp.foodRef && sp.foodRef.amount > 0),
          foodAmount: sp.foodRef ? +sp.foodRef.amount.toFixed(1) : 0,
          seedCooldown: +sp.seedCooldown.toFixed(2),
          totalFoodGrown: +sp.totalFoodGrown.toFixed(1),
          totalSeedsYielded: sp.totalSeedsYielded || 0
        })),
        looseSeedCount: S.world.seeds.length,
        normalLooseSeeds: S.world.seeds.filter((s) => !s.isBlack).length,
        blackLooseSeeds: S.world.seeds.filter((s) => s.isBlack).length,
        looseSeeds: S.world.seeds.map((s) => ({ id: s.id, x: +s.x.toFixed(2), y: +s.y.toFixed(2), isBlack: s.isBlack, age: +s.age.toFixed(2) })),
        carriersNormal,
        carriersBlack,
        totalSeedsBanked,
        totalBlackSeedsBanked
      };
    },
    spawnSeedAt: (x, y, isBlack = false) => {
      const sd = S.spawnLooseSeed(Number(x), Number(y), !!isBlack);
      S.wake();
      return sd ? { id: sd.id, x: +sd.x.toFixed(2), y: +sd.y.toFixed(2), isBlack: sd.isBlack } : null;
    },
    plantFarmAt: (colonyIdx, x, y, isBlack = false) => {
      const col = S.colonies[colonyIdx];
      if (!col) return null;
      const fm = S.plantFarm(col, Number(x), Number(y), !!isBlack);
      S.wake();
      return fm ? { id: fm.id, x: +fm.x.toFixed(2), y: +fm.y.toFixed(2), isBlack: fm.isBlack, hp: fm.hp } : null;
    },
    _dbg: () => ({ inkGainLoc: !!S.fieldProg.uniforms.uInkGain, gainVal: S.CFG.drawSmokeGain })
  };

  S.resize();
  S.updateColonyCapUi();
  if (S.readPerfTrackerPref()) S.setPerfTrackerOpen(true, false);
})();
