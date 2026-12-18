/* ==========================================================================
   MawaeNet Sim — raid-intel.js
   Raid-intelligence & war workstream: aggro, raid readiness/targeting, war spatial hash, clustering, combat & targeting.
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;
  if (!S || !S.glOk) return;
  const colonyAggro = new Map();
  S.colonyAggro = colonyAggro;
  // FEATURE 4c: colony-vs-colony kill attribution. When a colony's aggro entries
  // all expire while it still has ants, the last colony that damaged it is the
  // killer. Tracked in triggerAggro + structDmgMap application.
  const colLastAttacker = new Map();
  S.colLastAttacker = colLastAttacker;
  const colNestDmgAccum = new Map();
  S.colNestDmgAccum = colNestDmgAccum;
  function recordNestDamageSource(defenderId, attackerId) {
    if (!defenderId || !attackerId || defenderId === attackerId) return;
    colLastAttacker.set(defenderId, { attackerId, at: S.worldSimTime });
    colNestDmgAccum.set(defenderId, (colNestDmgAccum.get(defenderId) || 0) + 1);
  }
  function aggroKey(defenderId, attackerId) {
    return defenderId + ':' + attackerId;
  }
  S.aggroKey = aggroKey;
  function getAggroWindow() {
    const w = S.CFG.sim.aggroWindow;
    return Math.max(1, (w !== undefined && w > 0) ? w : (S.CFG.sim.aggroCooldown || 20));
  }
  function triggerAggro(defenderCol, attackerCol) {
    if (!defenderCol || !attackerCol || defenderCol.id === attackerCol.id) return;
    if (S.areColoniesAllied(defenderCol, attackerCol)) return;
    colonyAggro.set(aggroKey(defenderCol.id, attackerCol.id), getAggroWindow());
    recordNestDamageSource(defenderCol.id, attackerCol.id);
  }
  S.triggerAggro = triggerAggro;
  let _impAlertStamp = new Uint32Array(0);
  let _impAlertTickId = 0;
  let _impAlertSimT = -1;
  function triggerImpactAggro(defenderCol, attackerCol, ix, iy) {
    if (!defenderCol) return;
    if (attackerCol && defenderCol.id !== attackerCol.id && !S.areColoniesAllied(defenderCol, attackerCol)) {
      triggerAggro(defenderCol, attackerCol);
    }
    // Coalesce duplicate impacts per (colony, 4x4 cell) on the same sim-time step in O(1) BEFORE heavy pulse fills
    const nowT = S.worldSimTime;
    const gw = S.warGridW || 1, gh = S.warGridH || 1;
    const stride = gw * gh;
    const ci = defenderCol.index;
    const needStamp = (ci + 1) * stride;
    if (_impAlertStamp.length < needStamp) {
      _impAlertStamp = new Uint32Array(Math.max(needStamp, 32 * stride));
      _impAlertTickId = 0;
    }
    if (_impAlertSimT !== nowT) {
      _impAlertSimT = nowT;
      _impAlertTickId++;
      if (_impAlertTickId >= 0xFFFFFFFE) { _impAlertStamp.fill(0); _impAlertTickId = 1; }
    }
    let b4x = (ix / WAR_CELL) | 0; if (b4x < 0) b4x = 0; else if (b4x >= gw) b4x = gw - 1;
    let b4y = (iy / WAR_CELL) | 0; if (b4y < 0) b4y = 0; else if (b4y >= gh) b4y = gh - 1;
    const sIdx = ci * stride + b4y * gw + b4x;
    if (_impAlertStamp[sIdx] === _impAlertTickId) return;
    _impAlertStamp[sIdx] = _impAlertTickId;
    const helpR = Math.max(4.0, S.CFG.sim.helpCallRadius ?? 12.0);
    const helpDur = Math.max(2.0, S.CFG.sim.helpFollowTime ?? 8.0);
    S.depositAlarmPulse(defenderCol, ix, iy, S.CFG.sim.alarmDeposit || 180);
    S.depositHelpPulse(defenderCol, ix, iy, S.CFG.sim.helpDeposit || 200, helpR);
    // Directly alert nearby defending soldiers & archers using 2x2 packed CSR (local spatial scan)
    const alertR = helpR * 1.65;
    const alertR2 = alertR * alertR;
    if (S.warPackW > 0 && S.warPackH > 0 && S.warCount > 0) {
      const pw = S.warPackW, ph = S.warPackH, pwM1 = pw - 1, phM1 = ph - 1;
      const invP = 1 / WAR_PACK_CELL;
      const pr = Math.max(1, Math.ceil(alertR * invP));
      let pcx = (ix * invP) | 0; if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
      let pcy = (iy * invP) | 0; if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
      const px0 = pcx > pr ? pcx - pr : 0, px1 = pcx + pr < pwM1 ? pcx + pr : pwM1;
      const py0 = pcy > pr ? pcy - pr : 0, py1 = pcy + pr < phM1 ? pcy + pr : phM1;
      const colBit = ci < 31 ? (1 << ci) : -1;
      const warCellMask = S.warCellMask, warCellRunStart = S.warCellRunStart, warCellRunEnd = S.warCellRunEnd;
      const warRunCol = S.warRunCol, warRunStart = S.warRunStart, warRunEnd = S.warRunEnd;
      const warPackX = S.warPackX, warPackY = S.warPackY, warPackWi = S.warPackWi, warAlive = S.warAlive, warPackRole = S.warPackRole;
      for (let py = py0; py <= py1; py++) {
        const pRow = py * pw;
        for (let px = px0; px <= px1; px++) {
          const c = pRow + px;
          if ((warCellMask[c] & colBit) === 0) continue;
          for (let r = warCellRunStart[c], rEnd = warCellRunEnd[c]; r < rEnd; r++) {
            if (warRunCol[r] !== ci) continue;
            for (let k = warRunStart[r], kEnd = warRunEnd[r]; k < kEnd; k++) {
              if (warPackRole[k] === 0) continue;
              const wIdx = warPackWi[k];
              if (!warAlive[wIdx]) continue;
              const dx = warPackX[k] - ix, dy = warPackY[k] - iy;
              if (dx * dx + dy * dy > alertR2) continue;
              const a = S.warAntRef[wIdx];
              if (a._dead || a.building) continue;
              if (!a.combatTarget || a.combatTarget._dead || a.combatTarget.hp <= 0) {
                if (a.helpTarget) { a.helpTarget.x = ix; a.helpTarget.y = iy; }
                else a.helpTarget = { x: ix, y: iy };
                if ((a.helpTimer || 0) < helpDur) a.helpTimer = helpDur;
              }
            }
            break;
          }
        }
      }
    } else {
      const ants = defenderCol.ants;
      for (let i = 0; i < ants.length; i++) {
        const a = ants[i];
        if ((a.role !== 'soldier' && a.role !== 'archer') || a._dead || a.building) continue;
        const dx = a.x - ix, dy = a.y - iy;
        if (dx * dx + dy * dy <= alertR2) {
          if (!a.combatTarget || a.combatTarget._dead || a.combatTarget.hp <= 0) {
            if (a.helpTarget) { a.helpTarget.x = ix; a.helpTarget.y = iy; }
            else a.helpTarget = { x: ix, y: iy };
            if ((a.helpTimer || 0) < helpDur) a.helpTimer = helpDur;
          }
        }
      }
    }
  }
  S.triggerImpactAggro = triggerImpactAggro;
  function getAggroRemaining(defenderCol, attackerCol) {
    if (!defenderCol || !attackerCol || defenderCol.id === attackerCol.id) return 0;
    return colonyAggro.get(aggroKey(defenderCol.id, attackerCol.id)) || 0;
  }
  function clearColonyAggro(colId) {
    const pfx = colId + ':';
    const sfx = ':' + colId;
    for (const k of colonyAggro.keys()) {
      if (k.startsWith(pfx) || k.endsWith(sfx)) colonyAggro.delete(k);
    }
  }
  S.clearColonyAggro = clearColonyAggro;
  function getDefendOuterRadius(col) {
    const defR = Math.max(4, S.CFG.sim.defendRadius || 10);
    if (col && col._hasRing) {
      return Math.max(4, S.CFG.sim.wallRingRadius) + Math.max(2, defR * 0.4);
    }
    return defR + 2;
  }
  S.getDefendOuterRadius = getDefendOuterRadius;
  function hasActiveAggro(col) {
    if (!col) return false;
    if (col.raidState) return true;
    if (col._intruders && col._intruders.length > 0) return true;
    if (col._aggroEnemies && col._aggroEnemies.length > 0) return true;
    if (colonyAggro.size > 0) {
      const pfx = col.id + ':';
      for (const [k, v] of colonyAggro.entries()) {
        if (v > 0 && k.startsWith(pfx)) return true;
      }
    }
    return false;
  }
  S.hasActiveAggro = hasActiveAggro;
  function getStarveBankThreshold() {
    const t = S.CFG.sim.starveBankThreshold;
    return Math.max(1, (t !== undefined && t !== null) ? t : S.CFG.sim.foodPerAnt);
  }
  S.getStarveBankThreshold = getStarveBankThreshold;
  function isColonyPopDeclining30s(col) {
    const hist = col.popHistory;
    if (!hist || hist.length < 2) return false;
    const now = col.simTime || 0;
    let ref = null;
    for (let i = hist.length - 1; i >= 0; i--) {
      if (now - hist[i].t >= 25.0) {
        ref = hist[i];
        break;
      }
    }
    if (!ref) return false;
    return col.ants.length < ref.n - Math.max(1, Math.floor(ref.n * 0.02));
  }
  S.isColonyPopDeclining30s = isColonyPopDeclining30s;
  function colonyFoodWealth(targetCol) {
    let wealth = Math.max(0, targetCol.foodBank || 0);
    const foods = S.world.foods;
    const nearR = Math.max(24, (S.CFG.sim.wallRingRadius || 11) + 14);
    const nearR2 = nearR * nearR;
    const thresh = S.CFG.sim.obstacleThreshold;
    const hx = targetCol.home.x, hy = targetCol.home.y;
    for (let f = 0; f < foods.length; f++) {
      const fd = foods[f];
      if (fd.amount <= 0) continue;
      const dx = fd.x - hx, dy = fd.y - hy;
      if (dx * dx + dy * dy <= nearR2) {
        if (!S.world.smokeGrid || S.smokeAt(fd.x, fd.y) <= thresh) {
          wealth += fd.amount;
        }
      }
    }
    // Owned farms add high raid value (black farms weighted highest)
    const wNorm = Math.max(1.0, S.CFG.sim.farmRaidWeightNormal ?? 2.2);
    const wBlack = Math.max(wNorm, S.CFG.sim.farmRaidWeightBlack ?? 5.0);
    const ownFarms = targetCol._ownedFarms || S.world.farms;
    for (let fi = 0; fi < ownFarms.length; fi++) {
      const fm = ownFarms[fi];
      if (fm.ownerColId !== targetCol.id || fm.hp <= 0) continue;
      if (fm.isBlack) {
        wealth += (fm.pool * (fm.foodValue || 2.0) + 90) * wBlack;
      } else {
        wealth += (fm.pool + 40) * wNorm;
      }
    }
    return wealth;
  }
  function pickBestEnemyFarmForRaid(targetCol, refX, refY) {
    if (!targetCol) return null;
    const ownFarms = targetCol._ownedFarms || S.world.farms;
    if (ownFarms.length === 0) return null;
    const wNorm = Math.max(1.0, S.CFG.sim.farmRaidWeightNormal ?? 2.2);
    const wBlack = Math.max(wNorm, S.CFG.sim.farmRaidWeightBlack ?? 5.0);
    let bestFm = null, bestScore = -Infinity;
    for (let fi = 0; fi < ownFarms.length; fi++) {
      const fm = ownFarms[fi];
      if (fm.ownerColId !== targetCol.id || fm.hp <= 0) continue;
      const weight = fm.isBlack ? wBlack : wNorm;
      const poolBonus = 1.0 + (fm.pool * (fm.foodValue || 1.0)) * 0.04;
      const dist = Math.hypot(fm.x - refX, fm.y - refY);
      const score = (weight * 100.0 * poolBonus) / (dist + 18.0);
      if (score > bestScore) { bestScore = score; bestFm = fm; }
    }
    return bestFm;
  }
  S.pickBestEnemyFarmForRaid = pickBestEnemyFarmForRaid;
  S.pickRaidObjective = pickRaidObjective;
  function pickRaidTarget(col) {
    const minWealth = Math.max(1, S.CFG.sim.raidTargetThreshold || 20);
    const hx = col.home.x, hy = col.home.y;
    let best = null, bestScore = -Infinity;
    for (let i = 0; i < S.colonies.length; i++) {
      const ec = S.colonies[i];
      if (ec.id === col.id || ec.ants.length === 0) continue;
      const w = colonyFoodWealth(ec);
      if (w <= minWealth) continue;
      const dist = Math.hypot(ec.home.x - hx, ec.home.y - hy);
      const score = w / (dist + 25.0);
      if (score > bestScore) { bestScore = score; best = ec; }
    }
    return best;
  }
  function getRaidReadiness(col) {
    if (!col) {
      return {
        foodBank: 0, requiredBank: 0, hasBankSurplus: false,
        soldiers: 0, maxSoldiers: 0, requiredSoldiers: 1, requiredStarveSoldiers: 1,
        hasArmyReady: false, hasStarveArmy: false, ready: false
      };
    }
    const foodPerAnt = Math.max(1, S.CFG.sim.foodPerAnt || 8);
    const antCount = col.ants.length;
    const share = S.clampNum(S.CFG.sim.warriorShare, 0, 1);
    const maxSoldiers = Math.max(1, Math.floor(antCount * share));
    const soldiers = S.countSoldiers(col);
    const bankReserveFactor = Math.max(0, S.CFG.sim.raidBankReserve ?? 1.2);
    const armyReadiness = S.clampNum(S.CFG.sim.raidArmyReadiness ?? 0.6, 0, 1);
    const starveArmyMin = S.clampNum(S.CFG.sim.raidStarveArmyMin ?? 0.3, 0, 1);
    const ampleThresh = Math.max(1, S.CFG.sim.ampleFoodThreshold ?? 40);
    // Population-scaled surplus food bank requirement: scales with foodPerAnt, population, and raidBankReserve
    // (capped to an achievable war-chest above active population/building needs so raids remain viable).
    const popNeedUnits = 4 + antCount * 0.05;
    const requiredBank = Math.round(Math.max(ampleThresh, foodPerAnt * popNeedUnits) * bankReserveFactor);
    const requiredSoldiers = Math.max(8, Math.ceil(maxSoldiers * armyReadiness));
    const requiredStarveSoldiers = Math.max(6, Math.ceil(maxSoldiers * starveArmyMin));
    const hasBankSurplus = (col.foodBank >= requiredBank);
    const hasArmyReady = (soldiers >= requiredSoldiers);
    const hasStarveArmy = (soldiers >= requiredStarveSoldiers);
    return {
      foodBank: +col.foodBank.toFixed(2),
      requiredBank,
      hasBankSurplus,
      soldiers,
      maxSoldiers,
      requiredSoldiers,
      requiredStarveSoldiers,
      hasArmyReady,
      hasStarveArmy,
      ready: hasBankSurplus && hasArmyReady
    };
  }
  S.getRaidReadiness = getRaidReadiness;
  function isPointInEnemySafeZone(col, tx, ty, safeR2) {
    if (!col || safeR2 <= 0) return false;
    for (let i = 0; i < S.colonies.length; i++) {
      const ec = S.colonies[i];
      if (ec.id === col.id || ec.ants.length === 0) continue;
      const dx = tx - ec.home.x, dy = ty - ec.home.y;
      if (dx * dx + dy * dy <= safeR2) return true;
      const hubs = ec._hubPts;
      if (hubs) {
        for (let hi = 0; hi < hubs.length; hi++) {
          const hdx = tx - hubs[hi].x, hdy = ty - hubs[hi].y;
          if (hdx * hdx + hdy * hdy <= safeR2) return true;
        }
      }
    }
    return false;
  }
  function isDefendZoneExceptionXY(col, tx, ty) {
    if (!col) return false;
    const dx = tx - col.home.x, dy = ty - col.home.y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= col._defendR2) return true;
    if (col._nestThreatened && d2 <= (col._defendR + 4.0) * (col._defendR + 4.0)) return true;
    const structCheckR = Math.max(2.5, (S.CFG.sim.structureAttackRadius || 1.2) + 1.5);
    if (S.hasOwnStructureWithin(col, tx, ty, structCheckR)) return true;
    const ownFarms = col._ownedFarms || S.world.farms;
    if (ownFarms.length > 0) {
      const fgR = Math.max(3.0, S.CFG.sim.farmGuardRadius ?? 8.0);
      const fgR2 = fgR * fgR;
      for (let fi = 0; fi < ownFarms.length; fi++) {
        const fm = ownFarms[fi];
        if (fm.ownerColId !== col.id || fm.hp <= 0) continue;
        const fdx = tx - fm.x, fdy = ty - fm.y;
        if (fdx * fdx + fdy * fdy <= fgR2) return true;
      }
    }
    return false;
  }
  function isDefendZoneException(col, tgt) {
    if (!col || !tgt) return false;
    return isDefendZoneExceptionXY(col, tgt.x, tgt.y);
  }
  // ==========================================================================
  // === HOOK: RAID-INTEL WORKSTREAM (spec §5/§6/§7) — raid intelligence ====
  // Stage-2 objective targeting, defense-reward helpers, threat-bearing
  // histogram, peacetime baffle mazes, wall-hug slide + own-wall tunnel-ban
  // hooks (units.js/structures.js call these behind guards), and the
  // anti-snowball blueprint-discount / respawn-seeding hooks.
  // Parallel-core coordination: every `col.tech` / `S.isTechUnlocked` /
  // `stealResearchPoints` usage is feature-guarded; nothing in this block
  // assumes the core tech engine exists yet.
  // ==========================================================================
  function riCfg() {
    return (S.CFG && S.CFG.sim && S.CFG.sim.raidIntel) || null;
  }
  function riEnabled() {
    const c = riCfg();
    if (!c || c.enabled === false) return false;
    if (S.CFG && S.CFG.sim && S.CFG.sim.techEnabled === false) return false;
    return true;
  }
  // ---------------------------------------------------------------------
  // Phase 2.2 helpers: assume breach cost + turret exposure near an objective.
  // Cheap O(turrets) scan; called only at raid-intent time (not per frame).
  // ---------------------------------------------------------------------
  function raidBreachCostNear(x, y) {
    // Count wall/gate cells that would block a straight line from a raider entry
    // point to the objective. Uses blockGrid/blockKind; 0 = no walls near.
    if (!S.world || !S.world.blockGrid || !S.world.blockKind) return 0;
    const bg = S.world.blockGrid, bk = S.world.blockKind;
    const cols = S.world.cols, rows = S.world.rows;
    const cx = x | 0, cy = y | 0;
    const r = 2; // small scan radius around the objective cell
    let count = 0;
    for (let dy = -r; dy <= r; dy++) {
      const ny = cy + dy;
      if (ny < 0 || ny >= rows) continue;
      for (let dx = -r; dx <= r; dx++) {
        const nx = cx + dx;
        if (nx < 0 || nx >= cols) continue;
        const idx = ny * cols + nx;
        const b = bg[idx];
        if (b === 0) continue; // open
        const k = bk[idx];
        if (k === 1 || k === 2) count++; // wall or gate
      }
    }
    return count;
  }
  function raidTurretNearPenalty(x, y) {
    // Count enemy turrets within objTurretAggroR of the objective. O(turrets) scan.
    if (!S.colonies) return 0;
    const ri = riCfg() || {};
    const aggroR = ri.objTurretAggroR !== undefined ? ri.objTurretAggroR : 14.0;
    const aggroR2 = aggroR * aggroR;
    let count = 0;
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const col = S.colonies[ci];
      if (!col._tech || !col._tech.turrets) continue;
      const ts = col._tech.turrets;
      for (let ti = 0; ti < ts.length; ti++) {
        const t = ts[ti];
        const dx = t.x - x, dy = t.y - y;
        if (dx * dx + dy * dy <= aggroR2) count++;
      }
    }
    return count;
  }
  S.raidBreachCostNear = raidBreachCostNear;
  S.raidTurretNearPenalty = raidTurretNearPenalty;
  // ---------------------------------------------------------------------
  // Stage-2 raid objective (spec §6): pick the target INSIDE the victim.
  // Score = value + confidence * depthBonus - wallAndTurretExposure.
  // ---------------------------------------------------------------------
  // Fallback combat strength until spider.js exports getColonyCombatStrength
  // (same soldier+archer HP sum the spec requires Leaders/Archers to count in).
  function _fallbackCombatStrength(col) {
    let hp = 0;
    const ants = col && col.ants;
    if (!ants) return 0;
    for (let i = 0; i < ants.length; i++) {
      const a = ants[i];
      if (!a._dead && a.hp > 0 && (a.role === 'soldier' || a.role === 'archer')) hp += a.hp;
    }
    return hp;
  }
  function colonyCombatStrength(col) {
    if (typeof S.getColonyCombatStrength === 'function') {
      try { return S.getColonyCombatStrength(col); } catch (_) { /* fall through */ }
    }
    return _fallbackCombatStrength(col);
  }

  function pickRaidObjective(attCol, vicCol) {
    const c = riCfg();
    if (!riEnabled() || !attCol || !vicCol) return null;
    const aggressionLever = S.clampNum(
      (attCol.tactics && attCol.tactics.biases && attCol.tactics.biases.raidAggrMult) || 1.0,
      S.clampNum(c.aggressionLeverMin !== undefined ? c.aggressionLeverMin : 0.6, 0.1, 3),
      S.clampNum(c.aggressionLeverMax !== undefined ? c.aggressionLeverMax : 1.5, 0.1, 3)
    );
    const attStr = colonyCombatStrength(attCol);
    const defStr = colonyCombatStrength(vicCol);
    const confidence = S.clampNum(Math.log2(Math.max(0.01, attStr) / Math.max(1, defStr)) * aggressionLever, 0, 1);
    const cand = [];
    // outer_farm: nearest healthy owned farm (outer perimeter = cheapest target)
    const farms = vicCol._ownedFarms || S.world.farms;
    let bestFarm = null, bestFarmD2 = Infinity;
    for (let fi = 0; fi < farms.length; fi++) {
      const fm = farms[fi];
      if (fm.ownerColId !== vicCol.id || fm.hp <= 0) continue;
      const d2 = (fm.x - vicCol.home.x) * (fm.x - vicCol.home.x) + (fm.y - vicCol.home.y) * (fm.y - vicCol.home.y);
      if (d2 < bestFarmD2) { bestFarmD2 = d2; bestFarm = fm; }
    }
    if (bestFarm) cand.push({ type: 'farm', x: bestFarm.x, y: bestFarm.y, farm: bestFarm });
    // research_lab: the Research Lab is a DEFAULT building (auto-placed at
    // colony start, not a tech node), so the victim always has one. Guard on
    // lab presence instead of the removed myco_lab unlock flag.
    if (vicCol.tech && vicCol.tech.labCell !== null && vicCol.tech.labCell !== undefined) {
      const hubs = vicCol._hubPts;
      if (hubs && hubs.length > 0) {
        let h0 = hubs[0], hd2 = Infinity;
        for (let hi = 0; hi < hubs.length; hi++) {
          const d2 = (hubs[hi].x - vicCol.home.x) ** 2 + (hubs[hi].y - vicCol.home.y) ** 2;
          if (d2 < hd2) { hd2 = d2; h0 = hubs[hi]; }
        }
        cand.push({ type: 'lab', x: h0.x, y: h0.y });
      }
    }
    // core_nest: always a candidate (deepest, most valuable)
    cand.push({ type: 'core', x: vicCol.home.x, y: vicCol.home.y });
    let best = null, bestScore = -Infinity;
    for (let i = 0; i < cand.length; i++) {
      const cd = cand[i];
      const value = cd.type === 'core' ? (c.objValueCore !== undefined ? c.objValueCore : 2.2)
        : cd.type === 'lab' ? (c.objValueLab !== undefined ? c.objValueLab : 1.5)
        : (c.objValueFarm !== undefined ? c.objValueFarm : 1.0);
      const depthBonus = cd.type === 'core' ? (c.objDepthBonusCore !== undefined ? c.objDepthBonusCore : 0.5)
        : cd.type === 'lab' ? (c.objDepthBonusLab !== undefined ? c.objDepthBonusLab : 0.25)
        : (c.objDepthBonusFarm !== undefined ? c.objDepthBonusFarm : 0.0);
      const distHome = Math.hypot(cd.x - vicCol.home.x, cd.y - vicCol.home.y);
      const exposure = Math.min(
        c.objExposureMax !== undefined ? c.objExposureMax : 1.2,
        distHome * (c.objExposurePerCell !== undefined ? c.objExposurePerCell : 0.02)
      );
      let score;
      if (c.rewardDepthEnabled === false) {
        // Legacy scorer (kept for rollback): value + confidence*depthBonus - exposure.
        score = value + confidence * depthBonus - exposure;
      } else {
        // Phase 2.2: REWARD-VS-DEPTH scoring. Expected plunder/food prize weighted
        // against effective path depth, turret exposure and assumed breach cost.
        // Weak raids (low confidence) skip deep mazes; strong raids push deep when
        // the prize justifies the attrition.
        let prize = 0;
        if (cd.type === 'core') {
          prize = Math.min(
            c.objCorePrizeCap !== undefined ? c.objCorePrizeCap : 2.0,
            (c.objValuePerFoodCore !== undefined ? c.objValuePerFoodCore : 0.05) *
            Math.max(0, Math.min(120, vicCol.foodBank || 0))
          );
        } else if (cd.type === 'farm') {
          const fm = cd.farm;
          prize = Math.min(
            c.objFarmPrizeCap !== undefined ? c.objFarmPrizeCap : 1.4,
            (c.objValuePerFoodFarm !== undefined ? c.objValuePerFoodFarm : 0.02) *
            ((fm && fm.pool > 0) ? fm.pool * (fm.foodValue || 1.0) : 1.0)
          );
        }
        const breach = S.raidBreachCostNear(cd.x, cd.y);
        const turretPen = S.raidTurretNearPenalty(cd.x, cd.y);
        let sc = (value + prize) * (1.0 + (c.objConfWeight !== undefined ? c.objConfWeight : 1.0) * confidence * depthBonus);
        sc -= distHome * (c.objPathWeight !== undefined ? c.objPathWeight : 0.10);
        // proj_breach (Breach Charges): demolition tech lowers the path-attrition
        // penalty so raiders push through walled objectives more readily.
        const breachW = (c.objBreachCost !== undefined ? c.objBreachCost : 0.35)
          * (typeof S.isTechUnlocked === 'function' && S.isTechUnlocked(attCol, 'proj_breach')
             ? (c.objBreachTechMult !== undefined ? c.objBreachTechMult : 0.55)
             : 1.0);
        sc -= breach * breachW;
        sc -= turretPen * (c.objTurretNearPenalty !== undefined ? c.objTurretNearPenalty : 0.6);
        // Weak raids skip deep mazes: the deep prize is discounted until the
        // attacker is confident enough to absorb turret/breach attrition.
        const minRatio = c.objMinPrizeRatio !== undefined ? c.objMinPrizeRatio : 0.30;
        if (confidence < minRatio) {
          if (cd.type === 'core') sc -= (c.objDeepSkipCore !== undefined ? c.objDeepSkipCore : 1.2);
          else if (cd.type === 'lab') sc -= (c.objDeepSkipLab !== undefined ? c.objDeepSkipLab : 0.6);
        }
        score = sc - exposure * 0.5;
      }
      if (score > bestScore) { bestScore = score; best = cd; }
    }
    if (!best) return null;
    return {
      objectiveType: best.type,
      objectiveX: +best.x.toFixed(2),
      objectiveY: +best.y.toFixed(2),
      confidence: +confidence.toFixed(3),
      attackerStrength: Math.round(attStr),
      defenderStrength: Math.round(defStr)
    };
  }

  // ---------------------------------------------------------------------
  // Defense-reward helpers (spec §6): mobilized HP bookkeeping.
  // ---------------------------------------------------------------------
  function raidMobilizeMaintenance(col) {
    const rs = col.raidState;
    if (!rs) return;
    let hp = 0;
    const ants = col.ants;
    for (let i = 0; i < ants.length; i++) {
      const a = ants[i];
      if (a.raiding && !a._dead && a.hp > 0) hp += a.hp;
    }
    rs.mobilizedHp = hp;
  }

  // ---------------------------------------------------------------------
  // Phase 2.3: MID-RAID LOCAL per-ant re-evaluation. STRICT CONSTRAINT: no
  // colony-wide broadcast/message — each raider decides ALONE from its own
  // local state (attrition, remaining loot, local path cost). Cadenced per-ant
  // tick (raidReevalInterval), O(1) per ant. Abort = peel off toward home;
  // the colony-level raid mobilization loop never re-recruits it.
  // ---------------------------------------------------------------------
  function raidAntReevaluate(col, ant, dt) {
    if (!riEnabled()) return;
    const ri = riCfg();
    if (!ri || ri.raidReevalEnabled === false) return;
    if (!ant || ant._dead || !ant.raiding || ant.building) return;
    const interval = Math.max(2.0, ri.raidReevalInterval !== undefined ? ri.raidReevalInterval : 6.0);
    if ((ant._raidReevalT === undefined) || ant._raidReevalT <= 0) {
      ant._raidReevalT = interval;
    }
    ant._raidReevalT -= dt;
    if (ant._raidReevalT > 0) return;
    ant._raidReevalT = interval;

    const rs = col.raidState;
    if (!rs) { ant.raiding = false; return; }
    const tCol = S.findLivingColonyById(rs.targetId);
    if (!tCol) { ant.raiding = false; return; } // victim gone: abort (local decision)

    const maxHp = ant._maxHp || Math.max(1, S.CFG.sim.antMaxHp || 32); // per-ant cost-scaled ceiling for attrition thresholds
    const hpFracNoCarry = ri.raidReevalHpFrac !== undefined ? ri.raidReevalHpFrac : 0.22;
    const hpFracCarry = ri.raidReevalCarryHpFrac !== undefined ? ri.raidReevalCarryHpFrac : 0.12;
    const timeFrac = ri.raidReevalTimeFrac !== undefined ? ri.raidReevalTimeFrac : 0.75;
    const raidDur = Math.max(5, rs.remaining !== undefined ? rs.remaining + rs.elapsed : (S.CFG.sim.raidDuration || 45));

    // LOCAL attrition: the raider's own HP only (ant-local state; no colony
    // broadcast, no pheromone). Under-fire is sensed LOCALLY: a nearby enemy
    // soldier within contact range counts as "under fire" from the raider's own
    // perspective (O(1) via the war hash is overkill here; a cheap radius check
    // against the victim's soldiers is enough and strictly local).
    let underFire = false;
    const ufR = 6.0, ufR2 = ufR * ufR;
    const tas = tCol.ants;
    for (let ti = 0; ti < tas.length; ti++) {
      const e = tas[ti];
      if (e._dead || e.hp <= 0 || e.role !== 'soldier') continue;
      const edx = e.x - ant.x, edy = e.y - ant.y;
      if (edx * edx + edy * edy <= ufR2) { underFire = true; break; }
    }
    if (underFire) ant._raidUnderFire = (ant._raidUnderFire || 0) + 1;
    else ant._raidUnderFire = 0;

    // Abort triggers — all from LOCAL state only, no colony broadcast:
    // 1. Attrition: HP below the carry-aware threshold, or under fire 2 checks
    //    running. A wounded raider peels OFF the objective and heads for the
    //    victim colony edge (keeps pressure, stops feeding the turret kill zone).
    const hpThresh = maxHp * (ant.carrying ? hpFracCarry : hpFracNoCarry);
    if (ant.hp <= hpThresh || ant._raidUnderFire >= 2) {
      ant.raiding = false;
      ant._raidAbort = 'attrition';
      ant.raidObjectiveX = tCol.home.x;
      ant.raidObjectiveY = tCol.home.y;
      ant.leashRetreatTimer = 0;
      return;
    }
    // 2. Time: raid window nearly exhausted and no loot in hand -> abort to the
    //    victim edge (same as attrition: local decision, no broadcast).
    if (!ant.carrying && rs.elapsed >= timeFrac * raidDur) {
      ant.raiding = false;
      ant._raidAbort = 'timeout';
      ant.raidObjectiveX = tCol.home.x;
      ant.raidObjectiveY = tCol.home.y;
      ant.leashRetreatTimer = 0;
      return;
    }
    // 3. LOCAL path cost: objective cell now walled-in (maze grew) -> the walk
    //    detour beats chewing; keep raiding but re-point at an open corridor
    //    near the objective if one is locally visible (O(1) probes).
    const oi = rs.objectiveX, oj = rs.objectiveY;
    if (oi !== null && oi !== undefined && oj !== null && oj !== undefined) {
      const ddx = oi - ant.x, ddy = oj - ant.y;
      const dd = Math.hypot(ddx, ddy);
      if (dd > 1.0) {
        const px = ant.x + (ddx / dd) * 1.2, py = ant.y + (ddy / dd) * 1.2;
        if (S.isSolidForAnt(px, py, tCol.index + 1)) {
          // Wall right ahead: probe a short tangent for an open corridor first.
          const tx = -ddy / dd, ty = ddx / dd;
          let found = false;
          for (let s = 0; s < 2 && !found; s++) {
            const sgn = s === 0 ? 1 : -1;
            for (let probe = 1; probe <= 2 && !found; probe++) {
              const qx = px + tx * sgn * probe, qy = py + ty * sgn * probe;
              if (!S.isSolidForAnt(qx, qy, tCol.index + 1)) {
                ant.raidObjectiveX = qx;
                ant.raidObjectiveY = qy;
                found = true;
              }
            }
          }
        }
      }
    }
    ant._raidReevals = (ant._raidReevals || 0) + 1;
  }
  S.raidAntReevaluate = raidAntReevaluate;

  // (d) Phase 2.1: chewer exposure. A wall-chewing raider is a slow, stationary
  //     target — emit a LOCAL help pulse around it so nearby defenders converge
  //     and turrets get firing solutions on it. Throttled per-ant (one pulse per
  //     chew window); strictly local radius, no colony broadcast.
  function raidChewerExposure(ant, defCol) {
    if (!riEnabled() || !ant || ant._dead) return;
    const c = riCfg();
    if (c.chewExposureEnabled === false) return;
    const now = S.worldSimTime;
    if (ant._chewExposeT !== undefined && now - ant._chewExposeT < 2.0) return;
    ant._chewExposeT = now;
    if (defCol && !defCol._dead) S.depositHelpPulse(defCol, ant.x, ant.y, 130, 10.0);
  }
  S.raidChewerExposure = raidChewerExposure;

  // ---------------------------------------------------------------------
  // Guarded hooks for units.js (raider steering) & structures.js (tunneling)
  // owned by PARALLEL subagents. They call these behind `typeof` guards;
  // after merge the lead wires the call sites.
  // ---------------------------------------------------------------------
  // (a) RAIDER OBJECTIVE STEERING — units.js should call this at the top of
  //     steerRaiderAnt; when it returns true, use ant.raidObjectiveX/Y as the
  //     raider's goal instead of unconditionally re-targeting farms.
  function raidObjectiveSteer(ant, raidTargetCol) {
    if (!riEnabled() || !raidTargetCol || !raidTargetCol.raidState) return false;
    const rs = raidTargetCol.raidState;
    if (rs.objectiveX === undefined || rs.objectiveY === undefined) return false;
    const dx = rs.objectiveX - ant.x, dy = rs.objectiveY - ant.y;
    if (dx * dx + dy * dy < 1.0) return false; // arrived: normal behavior resumes
    ant.raidObjectiveX = rs.objectiveX;
    ant.raidObjectiveY = rs.objectiveY;
    return true;
  }
  S.raidObjectiveSteer = raidObjectiveSteer;

  // (a2) DECOY LURE (fort_decoy): per-ant LOCAL pull. A raider inside the
  //     victim's decoyLureRadius of an enemy decoy beacon steers toward it.
  //     This is local pheromone/lure steering (DESIGN-RULES Rule 2: no
  //     colony-wide broadcast — each raider decides from its own position),
  //     and it respects the decoy's existing pheromone deposit untouched.
  //     Returns {x,y} lure goal, or null when no decoy is in range.
  function raidDecoyLure(ant, raidTargetCol) {
    if (!riEnabled() || !ant || ant._dead || !raidTargetCol || raidTargetCol._dead) return null;
    const ts = raidTargetCol._tech;
    if (!ts || !ts.decoys || ts.decoys.length === 0) return null;
    const st = (S.CFG && S.CFG.sim && S.CFG.sim.structs) || {};
    const lureR = Math.max(2, st.decoyLureRadius !== undefined ? st.decoyLureRadius : 26);
    const lureR2 = lureR * lureR;
    let best = null, bestD2 = Infinity;
    for (let i = 0; i < ts.decoys.length; i++) {
      const d = ts.decoys[i];
      const dx = d.x - ant.x, dy = d.y - ant.y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= lureR2 && d2 < bestD2) { bestD2 = d2; best = d; }
    }
    if (!best) return null;
    return { x: best.x, y: best.y };
  }
  S.raidDecoyLure = raidDecoyLure;

  // (b) WALL-HUG TANGENT SLIDE (spec §5 + Phase 2.1): when a raider is blocked
  //     by an enemy wall, probe left/right along the wall for a gap/corridor
  //     within sight for up to wallHugMaxTime. Phase 2.1: the slide is now
  //     GOAL-DIRECTED — of the open tangent sides, pick the one that makes the
  //     most progress toward the raider's objective, so raiders follow open
  //     maze corridors instead of random-hugging and then chewing. Only chew if
  //     boxed in. Returns {x,y} slide goal, or null => caller should chew.
  function raidWallHugSlide(ant, ownerVal, dt) {
    if (!riEnabled()) return null;
    const c = riCfg();
    if (c.wallHugEnabled === false) return null;
    if (ant._wallHugT === undefined) ant._wallHugT = 0;
    if (ant._wallHugT <= 0) {
      if (!ant.raiding) return null;
      ant._wallHugT = c.wallHugMaxTime !== undefined ? c.wallHugMaxTime : 3.5;
    }
    // dt-based decay: caller passes the substep dt so the wall-hug window is
    // measured in sim seconds, not per-call counts (lead merge fix).
    ant._wallHugT -= (dt > 0 ? dt : 0.05);
    if (ant._wallHugT <= 0) { ant._wallHugT = 0; return null; } // gave up: chew
    const probeD = c.wallHugProbeDist !== undefined ? c.wallHugProbeDist : 2.5;
    // Tangent basis perpendicular to the ant's facing direction.
    const fx = Math.cos(ant.a), fy = Math.sin(ant.a);
    const tx = -fy, ty = fx;
    // Goal direction for progress scoring (objective set by raidObjectiveSteer /
    // re-eval; fallback: no scoring, random side).
    const gx = ant.raidObjectiveX, gy = ant.raidObjectiveY;
    const hasGoal = (gx !== undefined && gx !== null && gy !== undefined && gy !== null);
    let bestGoal = null, bestScore = -Infinity;
    for (let s = -1; s <= 1; s += 2) {
      const bx = tx * s, by = ty * s;
      const bl = Math.hypot(bx, by) || 1;
      const px = ant.x + (bx / bl) * probeD, py = ant.y + (by / bl) * probeD;
      if (S.isSolidForAnt(px, py, ownerVal)) continue; // this side is also blocked
      let score;
      if (hasGoal) {
        // Prefer the side whose probe point is CLOSER to the objective: this is
        // the corridor-following term that makes open-maze walking beat chewing.
        score = -Math.hypot(px - gx, py - gy);
      } else {
        score = Math.random();
      }
      if (score > bestScore) { bestScore = score; bestGoal = { x: px, y: py }; }
    }
    return bestGoal; // null => boxed in: caller chews
  }
  S.raidWallHugSlide = raidWallHugSlide;

  // (c) OWN-WALL TUNNEL BAN (spec §5): structures.js tunnelableWallCellIdx
  //     should call this after computing idx; return true to forbid. Ban applies
  //     to the colony's OWN fort_maze/fort_reinforced walls (future kinds 4/5,
  //     or kind 1 while fort_maze/fort_reinforced are unlocked) — workers use
  //     gates/corridors instead. Enemy walls and plain own perimeter walls
  //     stay tunnelable (the existing ownWallTunnelPenalty still discourages).
  function raidTunnelBanCheck(col, idx) {
    if (!riEnabled()) return false;
    const c = riCfg();
    if (c.ownWallTunnelBan === false) return false;
    if (!col || idx < 0 || !S.world.blockGrid) return false;
    const ownerVal = col.index + 1;
    if (S.world.blockGrid[idx] !== ownerVal) return false; // enemy/neutral walls allowed
    if (!S.world.blockKind) return false;
    const k = S.world.blockKind[idx];
    if (k === 4 || k === 5) return true; // fort_maze / fort_reinforced (future kinds)
    if (k === 1 && (typeof S.isTechUnlocked === 'function' && (S.isTechUnlocked(col, 'fort_maze') || S.isTechUnlocked(col, 'fort_reinforced')))) return true;
    return false;
  }
  S.raidTunnelBanCheck = raidTunnelBanCheck;

  // ---------------------------------------------------------------------
  // Threat-bearing histogram (spec §5): 8 bins per colony, O(1) update per
  // intruder detection, coarse decay on the war cadence.
  // ---------------------------------------------------------------------
  function threatBinUpdate(col, x, y) {
    if (!riEnabled()) return;
    if (!col._threatBins) {
      col._threatBins = new Float32Array(8);
      col._threatBinTotal = 0;
    }
    let bi = Math.round(Math.atan2(y - col.home.y, x - col.home.x) / (Math.PI / 4)) & 7;
    if (bi < 0) bi += 8;
    col._threatBins[bi] += 1;
    col._threatBinTotal = (col._threatBinTotal || 0) + 1;
    if (col._threatBinTotal > 512) {
      // coarse renormalize (rare): halve everything, keeps bins O(1)-update
      for (let i = 0; i < 8; i++) col._threatBins[i] *= 0.5;
      col._threatBinTotal *= 0.5;
    }
  }
  function threatBinsDecay(col, dt) {
    if (!col._threatBins) return;
    const f = Math.exp(-dt * 0.05);
    let tot = 0;
    for (let i = 0; i < 8; i++) { col._threatBins[i] *= f; tot += col._threatBins[i]; }
    col._threatBinTotal = tot;
  }
  function hottestThreatBin(col) {
    const b = col._threatBins;
    if (!b) return -1;
    let bi = -1, bv = 0;
    for (let i = 0; i < 8; i++) if (b[i] > bv) { bv = b[i]; bi = i; }
    return bi;
  }

  // ---------------------------------------------------------------------
  // Proactive peacetime baffle mazes (spec §5): fort_maze unlocked + peacetime
  // => build wings perpendicular to the hottest threat bearing. Phase 3: the
  // anchor set now spans the colony's OWNED structures (gate/turret/wall/hub/
  // tendril cells), so wings can be placed across interior territory, not just
  // 2-4 cells off a ring gate. Two tiers per attempt: SHALLOW wings stay
  // ring-hugging (offset 2-4 out from the anchor, 3-5 cells) and DEEP wings run
  // further out (offset 4-10, 4-7 cells) and are aimed TOWARD the hottest threat
  // bearing so they screen the approach. Every placement passes cheap O(1)
  // clearance guards (no BFS): muzzle radius, foraging-corridor clearance around
  // food/farm/nest cells, a diagonal-seal/density entombment check, and a
  // territory-radius bound. Builds during PEACETIME only (never mid-raid).
  // ---------------------------------------------------------------------
  function baffleAnchorCells(col) {
    // Anchors span all owned structural cells: gates (2), turrets (6), walls (1),
    // hubs (3) and tendrils (0) — i.e. the colony's territory, not just its ring.
    const out = [];
    if (!S.world.blockGrid || !S.world.blockKind) return out;
    for (const idx of col.blockCells) {
      const k = S.world.blockKind[idx];
      if (k === 0 || k === 1 || k === 2 || k === 3 || k === 6) out.push(idx);
    }
    return out;
  }
  // Phase 3 connectivity guard (cheap, no BFS): keep a foraging corridor clear
  // around every food/farm cell AND the nest core, so placement can never fully
  // enclose a food/farm/nest region. Bounded scans (foods/farms arrays capped at
  // MAX_FOODS/MAX_FARMS=32 each + 1 home) => flat per-cell cost, no per-cell BFS.
  function baffleCorridorClear(col, x, y, clearR) {
    const cr2 = clearR * clearR;
    const px = x + 0.5, py = y + 0.5;
    const foods = S.world.foods;
    for (let i = 0; i < foods.length; i++) {
      const fd = foods[i];
      if (fd.amount <= 0) continue;
      const dx = fd.x - px, dy = fd.y - py;
      if (dx * dx + dy * dy < cr2) return false;
    }
    const farms = S.world.farms;
    for (let i = 0; i < farms.length; i++) {
      const fm = farms[i];
      const dx = fm.x - px, dy = fm.y - py;
      if (dx * dx + dy * dy < cr2) return false;
    }
    // Nest core: never wall within clearR of home (keeps the hub reachable).
    const hx = col.home.x - px, hy = col.home.y - py;
    return hx * hx + hy * hy >= cr2;
  }
  // Phase 3 anti-entombment seal check: reject a wall cell that would complete a
  // diagonal corner seal around an adjacent solid cell (N+E+NE, N+W+NW, S+E+SE,
  // S+W+SW patterns) or grow a dense >=6-solid pocket. O(1) 3x3 scan.
  function baffleSealOk(x, y) {
    const cols = S.world.cols, rows = S.world.rows, bg = S.world.blockGrid;
    if (y < 1 || y >= rows - 1 || x < 1 || x >= cols - 1) return false;
    const oN = bg[(y - 1) * cols + x] !== 0;
    const oS = bg[(y + 1) * cols + x] !== 0;
    const oW = bg[y * cols + x - 1] !== 0;
    const oE = bg[y * cols + x + 1] !== 0;
    const dNW = bg[(y - 1) * cols + x - 1] !== 0;
    const dNE = bg[(y - 1) * cols + x + 1] !== 0;
    const dSW = bg[(y + 1) * cols + x - 1] !== 0;
    const dSE = bg[(y + 1) * cols + x + 1] !== 0;
    // Diagonal-corner seals: placing here would fully enclose the diagonal pocket.
    if (oN && oE && dNE) return false;
    if (oN && oW && dNW) return false;
    if (oS && oE && dSE) return false;
    if (oS && oW && dSW) return false;
    // Density: a >=6-solid 3x3 neighborhood means we are filling an already
    // crowded pocket; stop before it becomes an enclosure.
    let solid = 0;
    if (oN) solid++; if (oS) solid++; if (oW) solid++; if (oE) solid++;
    if (dNW) solid++; if (dNE) solid++; if (dSW) solid++; if (dSE) solid++;
    return solid < 6;
  }
  function baffleCellOk(col, x, y, muzzleR, anchors) {
    const cols = S.world.cols, rows = S.world.rows;
    if (x < 1 || y < 1 || x >= cols - 1 || y >= rows - 1) return false;
    const idx = y * cols + x;
    if (S.world.blockGrid[idx] !== 0) return false; // must be empty
    if (S.world.blockKind[idx] === 1 || S.world.blockKind[idx] === 2) return false;
    if (S.hasWalls && S.wallAtSim(x + 0.5, y + 0.5)) return false;
    // Outside every own GATE/TURRET muzzle only (anchors span all owned cells for
    // wing placement, but the muzzle keep-clear applies just to firing structures).
    const bk = S.world.blockKind;
    for (let ai = 0; ai < anchors.length; ai++) {
      const k = bk[anchors[ai]];
      if (k !== 2 && k !== 6) continue;
      const ax = (anchors[ai] % cols) + 0.5, ay = ((anchors[ai] / cols) | 0) + 0.5;
      const dx = x + 0.5 - ax, dy = y + 0.5 - ay;
      if (dx * dx + dy * dy < muzzleR * muzzleR) return false;
    }
    return true;
  }
  function stepBaffleMazes(dt) {
    if (!riEnabled()) return;
    const c = riCfg();
    if (c.baffleEnabled === false) return;
    const interval = Math.max(2.0, c.baffleBuildInterval !== undefined ? c.baffleBuildInterval : 20.0);
    const muzzleR = Math.max(1.5, c.baffleTurretMuzzleR !== undefined ? c.baffleTurretMuzzleR : 2.0);
    const maxCells = Math.max(1, c.baffleMaxPerColony !== undefined ? c.baffleMaxPerColony : 6);
    const minLen = Math.max(2, c.baffleMinLen !== undefined ? c.baffleMinLen : 3);
    const maxLen = Math.max(minLen, c.baffleMaxLen !== undefined ? c.baffleMaxLen : 5);
    const offMin = Math.max(1, c.baffleOffsetMin !== undefined ? c.baffleOffsetMin : 2);
    const offMax = Math.max(offMin, c.baffleOffsetMax !== undefined ? c.baffleOffsetMax : 4);
    // Phase 3: deep interior tier knobs.
    const deepEnabled = c.baffleDeepEnabled !== false;
    const deepOffMin = Math.max(offMax + 1, c.baffleDeepOffsetMin !== undefined ? c.baffleDeepOffsetMin : 4);
    const deepOffMax = Math.max(deepOffMin, c.baffleDeepOffsetMax !== undefined ? c.baffleDeepOffsetMax : 10);
    const deepLenMin = Math.max(minLen, c.baffleMinLenDeep !== undefined ? c.baffleMinLenDeep : 4);
    const deepLenMax = Math.max(deepLenMin, c.baffleMaxLenDeep !== undefined ? c.baffleMaxLenDeep : 7);
    const deepChance = Math.min(1, Math.max(0, c.baffleDeepChance !== undefined ? c.baffleDeepChance : 0.55));
    const clearR = Math.max(2, c.baffleCorridorClearR !== undefined ? c.baffleCorridorClearR : 3);
    const terrR = Math.max(S.CFG.sim.wallRingRadius || 11, S.CFG.sim.wallMaxDist || 28);
    const terrR2 = terrR * terrR;
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const col = S.colonies[ci];
      if (!col._threatBins) continue;
      if (typeof S.isTechUnlocked !== 'function' || !S.isTechUnlocked(col, 'fort_maze')) continue;       // core engine guard
      if (col.raidState) continue;                          // PEACETIME only
      col._baffleTimer = (col._baffleTimer || 0) + dt;
      if (col._baffleTimer < interval) continue;
      col._baffleTimer = 0;
      // Phase 1: liveness-correct cap. baffleMaxPerColony means MAX LIVE baffle
      // cells per colony (config.js comment). col._baffleIdx tracks placed cell
      // indices; swept against the block grid here (set size <= cap, so O(cap)
      // per attempt — no unbounded growth). A colony that loses baffles
      // (chewed/decayed/demolished) may rebuild up to the cap, but can never
      // exceed baffleMaxPerColony LIVE cells, so gate relaxation cannot cause
      // runaway wall spam. col._baffleBuilt stays as a monotonic diagnostic.
      const baffleIdx = col._baffleIdx || (col._baffleIdx = new Set());
      const ownerVal = col.index + 1;
      let liveCells = 0;
      for (const bidx of Array.from(baffleIdx)) {
        if (S.world.blockGrid[bidx] === ownerVal && S.world.blockKind[bidx] === 1) liveCells++;
        else baffleIdx.delete(bidx);
      }
      const room = maxCells - liveCells;
      if (room <= 0) continue;
      const bi = hottestThreatBin(col);
      if (bi < 0) continue;
      const anchors = baffleAnchorCells(col);
      if (anchors.length === 0) continue;
      const cols = S.world.cols;
      const bearing = bi * (Math.PI / 4);
      const ux = Math.cos(bearing), uy = Math.sin(bearing);
      const px = -uy, py = ux; // perpendicular: wing runs across the threat path
      // Phase 3: decide the tier FIRST, then pick the anchor that fits it.
      const deep = deepEnabled && Math.random() < deepChance;
      // Deterministic anchor choice. Shallow: nearest anchor to the hottest
      // bearing ray (ring-hugging). Deep: the anchor FARTHEST along the threat
      // bearing (the ring wall on the threat side) so the wing extends past the
      // ring into open territory instead of stacking near the nest.
      let anchor = anchors[0], bestScore = Infinity;
      for (let ai = 0; ai < anchors.length; ai++) {
        const ax = (anchors[ai] % cols) + 0.5, ay = ((anchors[ai] / cols) | 0) + 0.5;
        const dx = ax - col.home.x, dy = ay - col.home.y;
        const along = dx * ux + dy * uy;
        const across = Math.abs(dx * px + dy * py);
        const sc = deep ? (-along + across * 0.5)
                        : (across * 2 + Math.abs(along - (S.CFG.sim.wallRingRadius || 11)) * 0.1);
        if (sc < bestScore) { bestScore = sc; anchor = anchors[ai]; }
      }
      const axc = anchor % cols, ayc = (anchor / cols) | 0;
      // Phase 3: deep wings are anchored across OWNED territory and extend AWAY
      // from home through the anchor (threat side); shallow wings keep the
      // original anchor-facing outward geometry (ring-hugging).
      let fx, fy, offset, wMin, wMax;
      if (deep) {
        // Face AWAY from home through the anchor (threat side): the wing is
        // placed past the anchor, screening the colony's owned territory.
        fx = (axc + 0.5) - col.home.x;
        fy = (ayc + 0.5) - col.home.y;
        const fl = Math.hypot(fx, fy) || 1;
        fx /= fl; fy /= fl;
        offset = deepOffMin + Math.floor(Math.random() * (deepOffMax - deepOffMin + 1));
        wMin = deepLenMin; wMax = deepLenMax;
      } else {
        // Anchor facing = direction from home through the anchor (threat side).
        const fdx = axc + 0.5 - col.home.x, fdy = ayc + 0.5 - col.home.y;
        const fl = Math.hypot(fdx, fdy) || 1;
        fx = fdx / fl; fy = fdy / fl;
        offset = offMin + Math.floor(Math.random() * (offMax - offMin + 1));
        wMin = minLen; wMax = maxLen;
      }
      const wingLen = wMin + Math.floor(Math.random() * (wMax - wMin + 1));
      let placed = 0;
      for (let s = 0; s < wingLen && placed < room; s++) {
        const t = s - ((wingLen - 1) / 2); // centered wing
        const cx = Math.round(axc + fx * offset + px * t);
        const cy = Math.round(ayc + fy * offset + py * t);
        if (!baffleCellOk(col, cx, cy, muzzleR, anchors)) continue;
        // Phase 3 connectivity guards (cheap, O(1) per cell, no BFS):
        // foraging corridor + hub ray + diagonal-seal/density + territory bound.
        if (!baffleCorridorClear(col, cx, cy, clearR)) continue;
        if (!baffleSealOk(cx, cy)) continue;
        const tdx = cx + 0.5 - col.home.x, tdy = cy + 0.5 - col.home.y;
        if (tdx * tdx + tdy * tdy > terrR2) continue;
        if (S.placeBlockCell(col, cx, cy, false, 1)) {
          placed++;
          col._baffleBuilt = (col._baffleBuilt || 0) + 1;
          if (deep) col._baffleDeep = (col._baffleDeep || 0) + 1;
          baffleIdx.add(cy * cols + cx);
        }
      }
    }
  }
  // ---------------------------------------------------------------------
  // Anti-snowball hooks (spec §7). The core tech engine owns researchPts;
  // these are guarded application points the lead wires after merge.
  // ---------------------------------------------------------------------
  // (d) Blueprint-steal discount: when raiders steal research from the victim,
  //     apply +50% discount to the victim's ALREADY-UNLOCKED nodes (catch-up).
  //     Core calls this with the victim colony; returns the cost multiplier
  //     (0.5 = unlocked nodes cost half) and stores the window on the colony.
  function applyBlueprintDiscount(victimCol, unlockedSet) {
    if (!riEnabled() || !victimCol) return 1.0;
    const unlocked = (unlockedSet && unlockedSet.size !== undefined)
      ? unlockedSet
      : (victimCol.tech && victimCol.tech.unlocked) || null;
    if (!unlocked || unlocked.size === 0) return 1.0;
    // Store a transient discount multiplier the core cost function reads.
    victimCol._blueprintDiscountUntil = S.worldSimTime + 120.0; // 2-min catch-up window
    victimCol._blueprintDiscount = 0.5; // +50% cheaper on unlocked nodes
    return 0.5;
  }
  S.applyBlueprintDiscount = applyBlueprintDiscount;
  // (e) Respawn tech seeding: on respawn in a mature world, seed a fresh colony
  //     with min(2, medianUnlockedDepth) random low-tier nodes. Core calls this
  //     right after createColony; guarded no-op until col.tech exists.
  function seedRespawnTech(newCol) {
    if (!riEnabled() || !newCol) return 0;
    const t = newCol.tech;
    if (!t || !t.unlocked || typeof t.unlocked.has !== 'function') return 0; // core guard
    const depths = [];
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const ct = S.colonies[ci].tech;
      if (!ct || !ct.unlocked) continue;
      let d = 0;
      for (const id of ct.unlocked) {
        if (typeof S.techDepthOf === 'function') { try { d = Math.max(d, S.techDepthOf(id)); } catch (_) {} }
      }
      depths.push(d);
    }
    if (depths.length === 0) return 0;
    depths.sort((a, b) => a - b);
    const medDepth = depths[depths.length >> 1];
    const seedN = Math.min(2, medDepth);
    let seeded = 0;
    for (let i = 0; i < seedN; i++) {
      // Root-tier techs (depth 1). myco_lab is NOT here: the Research Lab is a
      // default building, not a tech node.
      const lowTier = ['fort_watchtower', 'proj_sappers', 'brood_scout'];
      const pick = lowTier[(Math.random() * lowTier.length) | 0];
      if (!t.unlocked.has(pick)) { t.unlocked.add(pick); seeded++; }
    }
    return seeded;
  }
  S.seedRespawnTech = seedRespawnTech;

  function endColonyRaid(col, applyCooldown = true) {
    if (col.raidState) {
      const rs = col.raidState;
      // Record raid outcome feedback as genome fitness pulses (attacker & defender).
      // FIX (spec §6): previously recordColonyOutcomePulse was called TWICE per outcome
      // and nest-HP loss (>15%) awarded a POSITIVE +0.80 total (raided_retaliate +
      // raidFailed). Now: exactly ONE pulse per outcome, nest-HP loss is NEGATIVE, and
      // the defender's survived_raid pulse scales with how much HP the raid mobilized.
      if (S.CFG.sim.tacticsEnabled) {
        const ri = S.CFG.sim.raidIntel || {};
        const cap = S.clampNum(ri.pulseCap !== undefined ? ri.pulseCap : 1.5, -1.5, 1.5);
        const succeeded = (rs.deliveredTotal >= 10 || rs.stolenTotal >= 15);
        if (succeeded) {
          S.recordColonyOutcomePulse(col, S.clampNum(ri.pulseAttackSuccess !== undefined ? ri.pulseAttackSuccess : 0.55, -cap, cap), 'raid_success');
        } else {
          S.recordColonyOutcomePulse(col, -S.clampNum(ri.pulseAttackFail !== undefined ? ri.pulseAttackFail : 0.40, 0, cap), 'raid_failed');
        }
        const defCol = S.findLivingColonyById(rs.targetId);
        if (defCol) {
          // Phase 2.4: an un-successful raid = repelled (outcome-based, feeds
          // the defender genome's "raid repels" term).
          if (!succeeded) defCol._defRaidRepels = (defCol._defRaidRepels || 0) + 1;
          const nestLostFrac = 1.0 - S.clampNum(defCol.nestHp / Math.max(1, defCol.maxNestHp), 0, 1);
          if (nestLostFrac > (1.0 - S.clampNum(ri.pulseNestHpFrac !== undefined ? ri.pulseNestHpFrac : 0.85, 0, 1))) {
            // Defender lost >15% nest HP to the raid: NEGATIVE fitness pulse (bug fix).
            S.recordColonyOutcomePulse(defCol, -S.clampNum(ri.pulseNestLoss !== undefined ? ri.pulseNestLoss : 0.55, 0, cap), 'raided_nest_loss');
          } else {
            // Survived: scale by how much combat HP the raid actually mobilized against
            // the colony at raid start — defending a 5x raid is worth more than a nibble.
            const survBase = S.clampNum(ri.pulseSurviveBase !== undefined ? ri.pulseSurviveBase : 0.20, 0, cap);
            const survScale = S.clampNum(ri.pulseSurviveScale !== undefined ? ri.pulseSurviveScale : 0.80, 0, cap);
            const mobilized = Math.max(0, rs.mobilizedHp || 0);
            const defStrAtStart = Math.max(1, rs.defenderStrengthAtStart || 1);
            const ratio = S.clampNum(mobilized / defStrAtStart, 0, 1.5);
            const pulse = S.clampNum(survBase + survScale * ratio, -cap, cap);
            S.recordColonyOutcomePulse(defCol, pulse, 'survived_raid');
          }
        }
      }
      col.raidState = null;
      // Reset raid-announcement flags so the next raid on any target re-announces once.
      if (col._raidAnnounced) col._raidAnnounced.clear();
      if (applyCooldown) col.raidCooldown = Math.max(0, S.CFG.sim.raidCooldown || 140);
    }
    const ants = col.ants;
    for (let i = 0; i < ants.length; i++) ants[i].raiding = false;
  }
  S.endColonyRaid = endColonyRaid;
  function isTargetOnCooldown(ant, enemyId, nowSim) {
    const cd = ant.targetCooldowns;
    if (!cd) return false;
    const exp = cd.get(enemyId);
    if (exp === undefined) return false;
    if (nowSim >= exp) {
      cd.delete(enemyId);
      if (cd.size === 0) ant.targetCooldowns = null;
      return false;
    }
    return true;
  }
  function addTargetCooldown(ant, enemyId, expireSim) {
    if (!ant.targetCooldowns) ant.targetCooldowns = new Map();
    ant.targetCooldowns.set(enemyId, expireSim);
  }

  const WAR_CELL = 4;
  S.WAR_CELL = WAR_CELL;
  S.warGridW = 0;
  S.warGridH = 0;
  S.warBucketColMask = new Int32Array(0);
  let warBucketNbMask = new Int32Array(0);
  S.warBucketNbMask = warBucketNbMask;
  S.warBucketRangeMask = new Int32Array(0);
  let warBucketRowTmp = new Int32Array(0);
  S.warRangeRad = 0;
  S.warCount = 0;
  S.warAlliedMask = new Int32Array(32);
  // Packed 2x2 colony-run CSR spatial grid for cache-friendly O(enemies) scanning
  const WAR_PACK_CELL = 2;
  S.WAR_PACK_CELL = WAR_PACK_CELL;
  S.warPackW = 0;
  S.warPackH = 0;
  S.warCellMask = new Int32Array(0);
  S.warCellSoldierMask = new Int32Array(0);
  S.warCellRunStart = new Int32Array(0);
  S.warCellRunEnd = new Int32Array(0);
  let _packCellAntCnt = new Int32Array(0);
  let _packCellAntWrite = new Int32Array(0);
  let _packCellRunCnt = new Int32Array(0);
  let _packCellRunWrite = new Int32Array(0);
  let _packCellLastCol = new Int16Array(0);
  let _activePackCells = new Int32Array(0);
  let _nActivePackCells = 0;
  let _regenAnts = new Int32Array(1024);
  let _nRegenAnts = 0;
  let _countedFoodMask = new Uint8Array(64);
  const _alarmSolCells = new Int32Array(256);
  S._warHashTick = 0;
  let _packRunCap = 2048;
  S.warRunCol = new Int16Array(_packRunCap);
  S.warRunStart = new Int32Array(_packRunCap);
  S.warRunEnd = new Int32Array(_packRunCap);
  let _packRunSingleRoot = new Int32Array(_packRunCap);
  let warCap = 1024;
  S.warX = new Float32Array(warCap);
  S.warY = new Float32Array(warCap);
  S.warCol = new Int16Array(warCap);
  S.warHp = new Float32Array(warCap);
  S.warMaxHp = new Float32Array(warCap);
  S.warId = new Int32Array(warCap);
  S.warAlarmReady = new Float32Array(warCap);
  let _colHasDead = new Uint8Array(64);
  S.warInSmoke = new Int8Array(warCap);
  S.warAlive = new Uint8Array(warCap);
  S.warPackX = new Float32Array(warCap);
  S.warPackY = new Float32Array(warCap);
  S.warPackWi = new Int32Array(warCap);
  S.warPackRole = new Uint8Array(warCap);
  let _antPackCell = new Int32Array(warCap);
  S._warSmokeVer = -1;
  let _warSafeMask = new Int32Array(warCap);
  let _wtCache = new Uint8Array(warCap);
  let _safePtX = new Float32Array(64);
  let _safePtY = new Float32Array(64);
  let _safePtCol = new Int16Array(64);
  let warRole = new Uint8Array(warCap);
  S.warAntRef = new Array(warCap);
  let warParent = new Int32Array(warCap);
  let warRank = new Uint8Array(warCap);
  let warRootToGrp = new Int32Array(warCap);
  let warAntGrp = new Int32Array(warCap);
  // Reusable group combat typed arrays (eliminates 6-7 allocations per sim tick)
  let _grpCap = 1024;
  let _grpSoldiers = new Int32Array(_grpCap);
  let _grpCol = new Int32Array(_grpCap);
  let _grpOutContacts = new Int32Array(_grpCap);
  let _grpInDmg = new Float32Array(_grpCap);
  let _grpOutDmg = new Float32Array(_grpCap);
  let _grpContactedBySoldiers = new Uint8Array(_grpCap);
  const _seenPairsSet = new Set();
  let _pairStamp = null;
  let _pairStampCur = 0;
  const _pairGsA = [];
  const _pairGsB = [];
  S._lastPoolCombatStats = { groups: 0, contactPairs: 0, damagedGroups: 0 };
  function ensureGrpBuffers(n) {
    if (n > _grpCap) {
      while (_grpCap < n) _grpCap *= 2;
      _grpSoldiers = new Int32Array(_grpCap);
      _grpCol = new Int32Array(_grpCap);
      _grpOutContacts = new Int32Array(_grpCap);
      _grpInDmg = new Float32Array(_grpCap);
      _grpOutDmg = new Float32Array(_grpCap);
      _grpContactedBySoldiers = new Uint8Array(_grpCap);
    }
    _grpSoldiers.fill(0, 0, n);
    _grpOutContacts.fill(0, 0, n);
    _grpInDmg.fill(0, 0, n);
    _grpContactedBySoldiers.fill(0, 0, n);
  }

  function ufFind(x) {
    while (warParent[x] !== x) {
      warParent[x] = warParent[warParent[x]];
      x = warParent[x];
    }
    return x;
  }
  function ufUnion(a, b) {
    let ra = ufFind(a), rb = ufFind(b);
    if (ra === rb) return;
    if (warRank[ra] < warRank[rb]) { const t = ra; ra = rb; rb = t; }
    warParent[rb] = ra;
    if (warRank[ra] === warRank[rb]) warRank[ra]++;
  }

  function ensureWarBuffers(cols, rows, neededAnts) {
    const gw = Math.max(1, Math.ceil(cols / WAR_CELL));
    const gh = Math.max(1, Math.ceil(rows / WAR_CELL));
    if (gw !== S.warGridW || gh !== S.warGridH) {
      S.warGridW = gw;
      S.warGridH = gh;
      S.warBucketColMask = new Int32Array(gw * gh);
      warBucketNbMask = new Int32Array(gw * gh);
      S.warBucketNbMask = warBucketNbMask;
      S.warBucketRangeMask = new Int32Array(gw * gh);
      warBucketRowTmp = new Int32Array(gw * gh);
    }
    const pw = Math.max(1, Math.ceil(cols / WAR_PACK_CELL));
    const ph = Math.max(1, Math.ceil(rows / WAR_PACK_CELL));
    if (pw !== S.warPackW || ph !== S.warPackH) {
      S.warPackW = pw;
      S.warPackH = ph;
      const nPc = pw * ph;
      S.warCellMask = new Int32Array(nPc);
      S.warCellSoldierMask = new Int32Array(nPc);
      S.warCellRunStart = new Int32Array(nPc);
      S.warCellRunEnd = new Int32Array(nPc);
      _packCellAntCnt = new Int32Array(nPc);
      _packCellAntWrite = new Int32Array(nPc);
      _packCellRunCnt = new Int32Array(nPc);
      _packCellRunWrite = new Int32Array(nPc);
      _packCellLastCol = new Int16Array(nPc);
      _activePackCells = new Int32Array(nPc);
    }
    if (neededAnts > warCap) {
      while (warCap < neededAnts) warCap *= 2;
      S.warX = new Float32Array(warCap);
      S.warY = new Float32Array(warCap);
      S.warCol = new Int16Array(warCap);
      S.warHp = new Float32Array(warCap);
      S.warMaxHp = new Float32Array(warCap);
      S.warId = new Int32Array(warCap);
      S.warAlarmReady = new Float32Array(warCap);
      S.warInSmoke = new Int8Array(warCap);
      S.warAlive = new Uint8Array(warCap);
      S.warPackX = new Float32Array(warCap);
      S.warPackY = new Float32Array(warCap);
      S.warPackWi = new Int32Array(warCap);
      S.warPackRole = new Uint8Array(warCap);
      _antPackCell = new Int32Array(warCap);
      _regenAnts = new Int32Array(warCap);
      _warSafeMask = new Int32Array(warCap);
      _wtCache = new Uint8Array(warCap);
      warRole = new Uint8Array(warCap);
      S.warAntRef = new Array(warCap);
      warParent = new Int32Array(warCap);
      warRank = new Uint8Array(warCap);
      warRootToGrp = new Int32Array(warCap);
      warAntGrp = new Int32Array(warCap);
    }
  }

  function isEnemySolidAt(x, y, ownerVal) {
    if ((S.antWallCount > 0 || S.antGateCount > 0) && S.world.blockGrid) {
      const xi = x | 0, yi = y | 0;
      if (xi >= 0 && yi >= 0 && xi < S.world.cols && yi < S.world.rows) {
        const idx = yi * S.world.cols + xi;
        const bOwner = S.world.blockGrid[idx];
        if (bOwner > 0 && bOwner !== ownerVal) {
          const kind = S.world.blockKind[idx];
          if (kind === 1 || kind === 2) return true;
        }
      }
    }
    return false;
  }

  function segmentHitsEnemySolid(x0, y0, x1, y1, ownerVal) {
    if (S.antWallCount === 0 && S.antGateCount === 0) return false;
    if (isEnemySolidAt(x1, y1, ownerVal)) return true;
    if (isEnemySolidAt((x0 + x1) * 0.5, (y0 + y1) * 0.5, ownerVal)) return true;
    return false;
  }
  S.segmentHitsEnemySolid = segmentHitsEnemySolid;

  function addColonyAggression(col, delta) {
    if (!col || !delta) return;
    col.aggression = S.clampNum((col.aggression || 0) + delta, 0, 1);
  }
  let _defHomeX = new Float32Array(32);
  let _defHomeY = new Float32Array(32);
  let _defR2Arr = new Float32Array(32);
  let _defHasBlk = new Uint8Array(32);
  let _defMinX = new Float32Array(32);
  let _defMaxX = new Float32Array(32);
  let _defMinY = new Float32Array(32);
  let _defMaxY = new Float32Array(32);
  let _nestDmgByCol = new Float32Array(32);
  let _nestThreatened = new Uint8Array(32);
  let _grpMemHead = new Int32Array(1024);
  let _grpMemNext = new Int32Array(1024);
  const _grpSortBuf = [];
  const _damagedGrpList = [];
  const _foodNearAnts = [];
  const _foodDistinctCols = [];
  const _foodSeenColIds = new Set();
  const _countedFoodNodes = new Set();
  const _killNotifiedCols = new Set();

  function stepWarHashAndMasks(cols, rows) {
    const _tWh0 = performance.now();
    let totalW = 0;
    const nCol = S.colonies.length;
    for (let ci = 0; ci < nCol; ci++) totalW += S.colonies[ci].ants.length;
    ensureWarBuffers(cols, rows, totalW);
    S.warBucketColMask.fill(0);
    const pw = S.warPackW, ph = S.warPackH;
    const pwM1 = pw - 1, phM1 = ph - 1;
    const nPc = pw * ph;
    S.warCellMask.fill(0);
    S.warCellSoldierMask.fill(0);
    _packCellAntCnt.fill(0);
    _packCellRunCnt.fill(0);
    _packCellLastCol.fill(-1);

    let wi = 0;
    const gw = S.warGridW, gh = S.warGridH;
    const gwM1 = gw - 1, ghM1 = gh - 1;
    const invWarCell = 1 / WAR_CELL;
    const invPackCell = 1 / WAR_PACK_CELL;
    const warCellMask = S.warCellMask;
    const warCellSoldierMask = S.warCellSoldierMask;
    const warAlive = S.warAlive;
    const warX = S.warX, warY = S.warY, warCol = S.warCol, warAntRef = S.warAntRef;
    const warHp = S.warHp, warMaxHp = S.warMaxHp, warId = S.warId, warAlarmReady = S.warAlarmReady;
    const warInSmoke = S.warInSmoke, warBucketColMask = S.warBucketColMask;
    const hashTick = ++S._warHashTick;
    const maxAntHpNow = Math.max(1, S.CFG.sim.antMaxHp);
    if (_colHasDead.length < nCol) _colHasDead = new Uint8Array(nCol * 2);
    _colHasDead.fill(0, 0, nCol);
    let nRegen = 0;
    for (let ci = 0; ci < nCol; ci++) {
      const col = S.colonies[ci];
      col._wiStart = wi;
      const colBit = ci < 31 ? (1 << ci) : (1 << 31);
      const ants = col.ants;
      const nA = ants.length;
      const sols = col._soldiers || (col._soldiers = []);
      const archs = col._archers || (col._archers = []);
      const guards = col._guards || (col._guards = []);
      sols.length = 0;
      archs.length = 0;
      guards.length = 0;
      let cntH = 0;
      let cntTech = 0;
      let hasDeadCol = 0;
      for (let ai = 0; ai < nA; ai++) {
        const a = ants[ai];
        const ax = a.x, ay = a.y;
        const role = a.role;
        const isSol = (role === 'soldier') ? 1 : 0;
        if (isSol) {
          sols.push(a);
          if (a.guardRole && a.guardState === 'guard' && a.guardNode && a.guardNode.amount > 0) guards.push(a);
        } else if (role === 'archer') {
          archs.push(a);
        } else if (role === 'healer') {
          cntH++;
        } else if (role !== 'worker') {
          cntTech++;
        }
        const ahp = a.hp;
        warX[wi] = ax;
        warY[wi] = ay;
        warCol[wi] = ci;
        warHp[wi] = ahp;
        warMaxHp[wi] = a._maxHp || maxAntHpNow;
        warId[wi] = a.id;
        warAlarmReady[wi] = a._alarmReadyAt || 0;
        warRole[wi] = isSol ? 1 : (role === 'archer' ? 2 : 0);
        warAntRef[wi] = a;
        a._wi = wi;
        const alive = (!a._dead && ahp > 0) ? 1 : 0;
        warAlive[wi] = alive;
        if (!alive) hasDeadCol = 1;
        else if (ahp < maxAntHpNow) _regenAnts[nRegen++] = wi;
        let px = ax >= 0 ? ((ax | 0) >> 1) : 0;
        if (px > pwM1) px = pwM1;
        let py = ay >= 0 ? ((ay | 0) >> 1) : 0;
        if (py > phM1) py = phM1;
        const pIdx = py * pw + px;
        _antPackCell[wi] = pIdx;
        _packCellAntCnt[pIdx]++;
        if (_packCellLastCol[pIdx] !== ci) {
          _packCellLastCol[pIdx] = ci;
          _packCellRunCnt[pIdx]++;
        }
        warCellMask[pIdx] |= colBit;
        if (isSol) warCellSoldierMask[pIdx] |= colBit;
        wi++;
      }
      _colHasDead[ci] = hasDeadCol;
      col._wiEnd = wi;
      col._roleListsTick = hashTick;
      col._cntRoleTick = hashTick;
      col._cntSoldiers = sols.length;
      col._cntArchers = archs.length;
      col._cntHealers = cntH;
      col._cntTechUnits = cntTech;
      col._cntRoleLen = nA;
    }
    _nRegenAnts = nRegen;
    warInSmoke.fill(-1, 0, wi);
    // Build packed 2x2 colony-run CSR buffers + compact active-cell list + 4x4 warBucketColMask from active 2x2 cells!
    let antOff = 0, runOff = 0, nAct = 0;
    const warCellRunStart = S.warCellRunStart;
    const warCellRunEnd = S.warCellRunEnd;
    for (let c = 0; c < nPc; c++) {
      const cnt = _packCellAntCnt[c];
      _packCellAntWrite[c] = antOff;
      antOff += cnt;
      warCellRunStart[c] = runOff;
      _packCellRunWrite[c] = runOff;
      runOff += _packCellRunCnt[c];
      warCellRunEnd[c] = runOff;
      if (cnt > 0) {
        _activePackCells[nAct++] = c;
        const py = (c / pw) | 0;
        const px = c - py * pw;
        const b4y = py >> 1, b4x = px >> 1;
        warBucketColMask[(b4y < gh ? b4y : ghM1) * gw + (b4x < gw ? b4x : gwM1)] |= warCellMask[c];
      }
    }
    _nActivePackCells = nAct;
    if (runOff > _packRunCap) {
      while (_packRunCap < runOff) _packRunCap *= 2;
      S.warRunCol = new Int16Array(_packRunCap);
      S.warRunStart = new Int32Array(_packRunCap);
      S.warRunEnd = new Int32Array(_packRunCap);
      _packRunSingleRoot = new Int32Array(_packRunCap);
    }
    _packCellLastCol.fill(-1);
    const warPackX = S.warPackX, warPackY = S.warPackY, warPackWi = S.warPackWi, warPackRole = S.warPackRole;
    const warRunCol = S.warRunCol, warRunStart = S.warRunStart, warRunEnd = S.warRunEnd;
    for (let i = 0; i < wi; i++) {
      const c = _antPackCell[i];
      const ci = S.warCol[i];
      const pos = _packCellAntWrite[c]++;
      warPackX[pos] = S.warX[i];
      warPackY[pos] = S.warY[i];
      warPackWi[pos] = i;
      warPackRole[pos] = warRole[i];
      if (_packCellLastCol[c] !== ci) {
        _packCellLastCol[c] = ci;
        const r = _packCellRunWrite[c]++;
        warRunCol[r] = ci;
        warRunStart[r] = pos;
        warRunEnd[r] = pos + 1;
      } else {
        warRunEnd[_packCellRunWrite[c] - 1] = pos + 1;
      }
    }
    // Precompute 3x3 neighborhood colony bitmask AND separable radius-R range bitmask
    // so peaceful ants skip O(k^2) clustering AND peaceful soldiers/healers skip 49-bucket scans in O(1).
    const pRangeRad = Math.max(
      1,
      Math.ceil((Math.max(1.5, S.CFG.sim.personalAggroRadius ?? 5.0) * 2.0) / WAR_CELL),
      Math.ceil(Math.max(1.5, S.CFG.sim.healerFleeRadius ?? 6.0) / WAR_CELL)
    );
    S.warRangeRad = pRangeRad;
    for (let by = 0; by < gh; by++) {
      const ro = by * gw;
      for (let bx = 0; bx < gw; bx++) {
        let m3 = S.warBucketColMask[ro + bx];
        if (bx > 0) m3 |= S.warBucketColMask[ro + bx - 1];
        if (bx + 1 < gw) m3 |= S.warBucketColMask[ro + bx + 1];
        warBucketNbMask[ro + bx] = m3;
        let mR = 0;
        const rx0 = bx > pRangeRad ? bx - pRangeRad : 0;
        const rx1 = bx + pRangeRad < gw ? bx + pRangeRad : gwM1;
        for (let nx = rx0; nx <= rx1; nx++) mR |= S.warBucketColMask[ro + nx];
        warBucketRowTmp[ro + bx] = mR;
      }
    }
    for (let by = 0; by < gh; by++) {
      const ro = by * gw;
      const ry0 = by > pRangeRad ? by - pRangeRad : 0;
      const ry1 = by + pRangeRad < gh ? by + pRangeRad : ghM1;
      for (let bx = 0; bx < gw; bx++) {
        let mR = 0;
        for (let ny = ry0; ny <= ry1; ny++) mR |= warBucketRowTmp[ny * gw + bx];
        S.warBucketRangeMask[ro + bx] = mR;
      }
    }
    for (let by = 0; by < gh; by++) {
      const ro = by * gw;
      for (let bx = 0; bx < gw; bx++) warBucketRowTmp[ro + bx] = warBucketNbMask[ro + bx];
    }
    for (let by = 0; by < gh; by++) {
      const ro = by * gw;
      const roU = (by > 0 ? by - 1 : 0) * gw;
      const roD = (by + 1 < gh ? by + 1 : ghM1) * gw;
      for (let bx = 0; bx < gw; bx++) {
        warBucketNbMask[ro + bx] = warBucketRowTmp[ro + bx] | warBucketRowTmp[roU + bx] | warBucketRowTmp[roD + bx];
      }
    }
    S.warCount = wi;
    S._warSmokeVer = S._blockGridVer;
    if (S.warAlliedMask.length < nCol) S.warAlliedMask = new Int32Array(Math.max(32, nCol * 2));
    for (let ci = 0; ci < nCol; ci++) {
      let am = 0;
      const colA = S.colonies[ci];
      for (let cj = 0; cj < nCol; cj++) {
        if (cj !== ci && cj < 31 && S.areColoniesAllied(colA, S.colonies[cj])) {
          am |= (1 << cj);
        }
      }
      S.warAlliedMask[ci] = am;
    }
    S._perf.warHashMs += performance.now() - _tWh0;
    return wi;
  }
  S.stepWarHashAndMasks = stepWarHashAndMasks;

  function stepWarIntrusionAndContention(dt, cols, rows, wi) {
    const _tWi0 = performance.now();
    const gw = S.warGridW, gh = S.warGridH;
    const gwM1 = gw - 1, ghM1 = gh - 1;
    const invWarCell = 1 / WAR_CELL;
    const nCol = S.colonies.length;
    const foods = S.world.foods;

    // 1. Defensive intrusion detection (spatial-inverted over 2x2 packed CSR grid: O(territory cells) instead of O(wi * nCol))
    const personalAggroR = Math.max(1.5, S.CFG.sim.personalAggroRadius ?? 5.0);
    const pw = S.warPackW, ph = S.warPackH, pwM1 = pw - 1, phM1 = ph - 1;
    const invPackCell = 1 / WAR_PACK_CELL;
    const warCellMask = S.warCellMask;
    const warCellRunStart = S.warCellRunStart, warCellRunEnd = S.warCellRunEnd;
    const warRunCol = S.warRunCol, warRunStart = S.warRunStart, warRunEnd = S.warRunEnd;
    const warPackX = S.warPackX, warPackY = S.warPackY, warPackWi = S.warPackWi, warPackRole = S.warPackRole;
    const warAlive = S.warAlive, warAlliedMask = S.warAlliedMask;
    for (let cj = 0; cj < nCol; cj++) {
      const defCol = S.colonies[cj];
      const hx = defCol.home.x, hy = defCol.home.y;
      const defR = defCol._defendR;
      const defR2 = defCol._defendR2;
      const hasBlk = defCol.blockCells.size > 0;
      let qMinX = hx - defR, qMaxX = hx + defR;
      let qMinY = hy - defR, qMaxY = hy + defR;
      let sMinX = 0, sMaxX = -1, sMinY = 0, sMaxY = -1;
      if (hasBlk) {
        sMinX = defCol._structMinX - personalAggroR;
        sMaxX = defCol._structMaxX + 1 + personalAggroR;
        sMinY = defCol._structMinY - personalAggroR;
        sMaxY = defCol._structMaxY + 1 + personalAggroR;
        if (sMinX < qMinX) qMinX = sMinX;
        if (sMaxX > qMaxX) qMaxX = sMaxX;
        if (sMinY < qMinY) qMinY = sMinY;
        if (sMaxY > qMaxY) qMaxY = sMaxY;
      }
      let px0 = (qMinX * invPackCell) | 0; if (px0 < 0) px0 = 0;
      let px1 = (qMaxX * invPackCell) | 0; if (px1 > pwM1) px1 = pwM1;
      let py0 = (qMinY * invPackCell) | 0; if (py0 < 0) py0 = 0;
      let py1 = (qMaxY * invPackCell) | 0; if (py1 > phM1) py1 = phM1;
      const colBit = cj < 31 ? (1 << cj) : 0;
      const otherMask = cj < 31 ? ~colBit : -1;
      for (let py = py0; py <= py1; py++) {
        const pRow = py * pw;
        for (let px = px0; px <= px1; px++) {
          const c = pRow + px;
          if ((warCellMask[c] & otherMask) === 0) continue;
          for (let r = warCellRunStart[c], rEnd = warCellRunEnd[c]; r < rEnd; r++) {
            const ci = warRunCol[r];
            if (ci === cj) continue;
            const atkCol = S.colonies[ci];
            for (let k = warRunStart[r], kEnd = warRunEnd[r]; k < kEnd; k++) {
              const ax = warPackX[k], ay = warPackY[k];
              const dx = ax - hx, dy = ay - hy;
              const nearHome = (dx * dx + dy * dy <= defR2);
              let nearStruct = false;
              if (!nearHome && hasBlk && ax >= sMinX && ax <= sMaxX && ay >= sMinY && ay <= sMaxY) {
                nearStruct = S.hasOwnStructureWithin(defCol, ax, ay, personalAggroR);
              }
              if (nearHome || nearStruct) {
                triggerAggro(defCol, atkCol);
                if (!defCol._intruders) defCol._intruders = [];
                defCol._intruders.push(S.warAntRef[warPackWi[k]]);
                defCol.lastThreatAngle = Math.atan2(dy, dx);
                threatBinUpdate(defCol, ax, ay);
              }
            }
          }
        }
      }
    }

    // 1a. Owned-farm threat detection (LOCAL farm-defense aggro, no telepathy) & enemy farm chewing (2x2 packed CSR)
    for (let ci = 0; ci < nCol; ci++) S.colonies[ci]._threatenedFarms = null;
    if (S.world.farms.length > 0) {
      const farmGuardR = Math.max(3.0, S.CFG.sim.farmGuardRadius ?? 8.0);
      const farmGuardR2 = farmGuardR * farmGuardR;
      const farmAggroRange = Math.max(farmGuardR, S.CFG.sim.farmGuardAggroRange ?? 22.0);
      const farmPackRad = Math.max(1, Math.ceil(farmGuardR / WAR_PACK_CELL));
      const farmChewR = Math.max(2.0, (S.CFG.sim.structureAttackRadius || 1.2) + 1.2);
      const farmChewR2 = farmChewR * farmChewR;
      const farmChewDps = Math.max(0.5, S.CFG.sim.structureDamagePerSec || 4.0);
      const farmChewCap = farmChewDps * 5.0 * dt;
      for (let fi = 0; fi < S.world.farms.length; fi++) {
        const fm = S.world.farms[fi];
        fm._threatened = false;
        fm._threatEnemies = null;
        if (fm.hp <= 0) continue;
        const ownerCol = S.findLivingColonyById(fm.ownerColId);
        const ownerIdx = ownerCol ? ownerCol.index : -1;
        const alliedMask = (ownerIdx >= 0 && ownerIdx < 31) ? warAlliedMask[ownerIdx] : 0;
        const enemyMask = (ownerIdx >= 0 && ownerIdx < 31) ? ~((1 << ownerIdx) | alliedMask) : -1;
        let pcx = (fm.x * invPackCell) | 0;
        if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
        let pcy = (fm.y * invPackCell) | 0;
        if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
        const px0 = pcx > farmPackRad ? pcx - farmPackRad : 0;
        const px1 = pcx + farmPackRad < pwM1 ? pcx + farmPackRad : pwM1;
        const py0 = pcy > farmPackRad ? pcy - farmPackRad : 0;
        const py1 = pcy + farmPackRad < phM1 ? pcy + farmPackRad : phM1;
        let chewDmg = 0;
        for (let py = py0; py <= py1; py++) {
          const pRow = py * pw;
          for (let px = px0; px <= px1; px++) {
            const c = pRow + px;
            if ((warCellMask[c] & enemyMask) === 0) continue;
            for (let r = warCellRunStart[c], rEnd = warCellRunEnd[c]; r < rEnd; r++) {
              const eci = warRunCol[r];
              if (eci === ownerIdx) continue;
              const ec = S.colonies[eci];
              if (ec.id === fm.ownerColId) continue;
              if (ownerCol && (eci < 31 && ownerIdx < 31 ? (((alliedMask >>> eci) & 1) !== 0) : S.areColoniesAllied(ownerCol, ec))) continue;
              for (let k = warRunStart[r], kEnd = warRunEnd[r]; k < kEnd; k++) {
                const wIdx = warPackWi[k];
                if (!warAlive[wIdx]) continue;
                const dx = warPackX[k] - fm.x, dy = warPackY[k] - fm.y;
                const d2 = dx * dx + dy * dy;
                if (d2 > farmGuardR2) continue;
                const eAnt = S.warAntRef[wIdx];
                if (eAnt._dead || eAnt.hp <= 0) continue;
                fm._threatened = true;
                fm._lastThreatTime = S.worldSimTime;
                if (!fm._threatEnemies) fm._threatEnemies = [];
                fm._threatEnemies.push(eAnt);
                if (ownerCol) triggerAggro(ownerCol, ec);
                if (warPackRole[k] === 1 && d2 <= farmChewR2) {
                  chewDmg += farmChewDps * dt;
                  eAnt.damageDealt = (eAnt.damageDealt || 0) + farmChewDps * dt;
                }
              }
            }
          }
        }
        if (chewDmg > 0) {
          fm.hp = Math.max(0, fm.hp - Math.min(farmChewCap, chewDmg));
        }
        if (fm._threatened && ownerCol) {
          if (!ownerCol._threatenedFarms) ownerCol._threatenedFarms = [];
          ownerCol._threatenedFarms.push(fm);
          if ((S.worldSimTime - (fm._lastThreatBeacon || -999)) >= 1.0) {
            fm._lastThreatBeacon = S.worldSimTime;
            S.depositHelpPulse(ownerCol, fm.x, fm.y, fm.isBlack ? 220 : 160, farmAggroRange);
          }
        }
      }
    }

    // 1b. Food-node contention detection (2x2 packed CSR)
    const foodWin = Math.max(1.0, S.CFG.sim.foodContentionWindow ?? 10.0);
    const foodCutoff = S.worldSimTime - foodWin;
    const foodContendR = Math.max(4.0, S.CFG.sim.foodContentionRadius ?? 6.5);
    const foodContendR2 = foodContendR * foodContendR;
    const nodeAggroR = Math.max(S.CFG.sim.defendRadius || 10.0, 12.0);
    const nodeAggroR2 = nodeAggroR * nodeAggroR;
    const nodePackRad = Math.max(1, Math.ceil(nodeAggroR / WAR_PACK_CELL));
    const aggrEpisodeGain = Math.max(0, S.CFG.sim.aggressionGainEpisode ?? 0.04);
    const skirmishWin = Math.max(5.0, S.CFG.sim.skirmishWindow ?? 60.0);
    const skirmishDrawR = Math.max(5.0, S.CFG.sim.skirmishDrawRadius ?? 15.0);
    const skirmishMinClashes = Math.max(1, Math.round(S.CFG.sim.skirmishMinClashes ?? 2));
    const skirmishCutoff = S.worldSimTime - skirmishWin;
    for (let f = 0; f < foods.length; f++) {
      const fd = foods[f];
      if (!fd.lastUsers) fd.lastUsers = [];
      while (fd.lastUsers.length > 0 && fd.lastUsers[0].time < foodCutoff) {
        fd.lastUsers.shift();
      }
      if (!fd.clashTimes) fd.clashTimes = [];
      while (fd.clashTimes.length > 0 && fd.clashTimes[0] < skirmishCutoff) {
        fd.clashTimes.shift();
      }
      const sNear = {};
      let pcx = (fd.x * invPackCell) | 0;
      if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
      let pcy = (fd.y * invPackCell) | 0;
      if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
      const px0 = pcx > nodePackRad ? pcx - nodePackRad : 0;
      const px1 = pcx + nodePackRad < pwM1 ? pcx + nodePackRad : pwM1;
      const py0 = pcy > nodePackRad ? pcy - nodePackRad : 0;
      const py1 = pcy + nodePackRad < phM1 ? pcy + nodePackRad : phM1;
      _foodNearAnts.length = 0;
      for (let py = py0; py <= py1; py++) {
        const pMinY = py * WAR_PACK_CELL, pMaxY = pMinY + WAR_PACK_CELL;
        const pdy = fd.y < pMinY ? (pMinY - fd.y) : (fd.y > pMaxY ? (fd.y - pMaxY) : 0);
        const pdy2 = pdy * pdy;
        if (pdy2 > nodeAggroR2) continue;
        const pRow = py * pw;
        for (let px = px0; px <= px1; px++) {
          const c = pRow + px;
          const r0 = warCellRunStart[c], r1 = warCellRunEnd[c];
          if (r0 === r1) continue;
          const pMinX = px * WAR_PACK_CELL, pMaxX = pMinX + WAR_PACK_CELL;
          const pdx = fd.x < pMinX ? (pMinX - fd.x) : (fd.x > pMaxX ? (fd.x - pMaxX) : 0);
          if (pdx * pdx + pdy2 > nodeAggroR2) continue;
          for (let r = r0; r < r1; r++) {
            const cid = S.colonies[warRunCol[r]].id;
            let solCnt = 0;
            for (let k = warRunStart[r], kEnd = warRunEnd[r]; k < kEnd; k++) {
              const dx = warPackX[k] - fd.x, dy = warPackY[k] - fd.y;
              const d2 = dx * dx + dy * dy;
              if (d2 <= nodeAggroR2) {
                _foodNearAnts.push(warPackWi[k]);
                if (d2 <= foodContendR2 && warPackRole[k] === 1) solCnt++;
              }
            }
            if (solCnt > 0) sNear[cid] = (sNear[cid] || 0) + solCnt;
          }
        }
      }
      fd._soldiersNear = sNear;

      _foodDistinctCols.length = 0;
      _foodSeenColIds.clear();
      const lu = fd.lastUsers;
      for (let u = 0; u < lu.length; u++) {
        const cid = lu[u].colonyId;
        if (_foodSeenColIds.has(cid)) continue;
        const cObj = S.findLivingColonyById(cid);
        if (cObj) {
          _foodSeenColIds.add(cid);
          _foodDistinctCols.push(cObj);
        }
      }
      if (_foodDistinctCols.length >= 2) {
        const cb = new Array(_foodDistinctCols.length);
        for (let a = 0; a < _foodDistinctCols.length; a++) cb[a] = _foodDistinctCols[a].id;
        fd.contestedBy = cb;
        fd.skirmishCols = cb.slice();
        fd.lastContentionTime = S.worldSimTime;
        for (let a = 0; a < _foodDistinctCols.length; a++) {
          for (let b = a + 1; b < _foodDistinctCols.length; b++) {
            triggerAggro(_foodDistinctCols[a], _foodDistinctCols[b]);
            triggerAggro(_foodDistinctCols[b], _foodDistinctCols[a]);
            threatBinUpdate(_foodDistinctCols[a], fd.x, fd.y);
            threatBinUpdate(_foodDistinctCols[b], fd.x, fd.y);
          }
        }
        for (let a = 0; a < _foodDistinctCols.length; a++) {
          const cA = _foodDistinctCols[a];
          const enemies = [];
          for (let ni = 0; ni < _foodNearAnts.length; ni++) {
            const j = _foodNearAnts[ni];
            const ec = S.colonies[S.warCol[j]];
            if (ec.id !== cA.id && _foodSeenColIds.has(ec.id)) {
              enemies.push(S.warAntRef[j]);
            }
          }
          if (!cA._contestedNodes) cA._contestedNodes = [];
          cA._contestedNodes.push({ fd, enemies });
        }
      } else if (fd.contestedBy && fd.contestedBy.length >= 2) {
        if ((fd.contestedDeaths || 0) > 0 && aggrEpisodeGain > 0) {
          for (let k = 0; k < fd.contestedBy.length; k++) {
            const cObj = S.findLivingColonyById(fd.contestedBy[k]);
            if (cObj) addColonyAggression(cObj, aggrEpisodeGain);
          }
        }
        fd.contestedBy = null;
        fd.contestedDeaths = 0;
        fd.contestedDeathsByCol = null;
      }
      if (fd.amount > 0 && fd.clashTimes.length >= skirmishMinClashes && S.worldSimTime <= (fd.skirmishUntil || 0)) {
        fd.skirmishActive = true;
      } else if (fd.amount <= 0 || S.worldSimTime > (fd.skirmishUntil || 0)) {
        fd.skirmishActive = false;
        if (!fd.contestedBy || fd.contestedBy.length < 2) fd.skirmishCols = null;
      }
      const shouldDrawSkirmish = fd.amount > 0 && (fd.skirmishActive || (fd.contestedBy && fd.contestedBy.length >= 2));
      if (shouldDrawSkirmish && (S.worldSimTime - (fd._lastSkirmishBeacon || -999)) >= 1.0) {
        fd._lastSkirmishBeacon = S.worldSimTime;
        const drawCols = (fd.contestedBy && fd.contestedBy.length >= 2) ? fd.contestedBy : fd.skirmishCols;
        if (drawCols && drawCols.length >= 2) {
          const pulseAmt = fd.skirmishActive ? Math.max(120, S.CFG.sim.helpDeposit ?? 200) : Math.max(80, (S.CFG.sim.helpDeposit ?? 200) * 0.65);
          for (let k = 0; k < drawCols.length; k++) {
            const cObj = S.findLivingColonyById(drawCols[k]);
            if (cObj && !cObj._nestThreatened) {
              S.depositHelpPulse(cObj, fd.x, fd.y, pulseAmt, skirmishDrawR);
            }
          }
        }
      }
    }

    // 1c. Trail-guard enemy detection at guarded food nodes (uses compact col._guards list + 2x2 packed CSR)
    const guardEngR = 8.0;
    const guardEngR2 = guardEngR * guardEngR;
    const guardPackRad = Math.max(1, Math.ceil(guardEngR / WAR_PACK_CELL));
    for (let ci = 0; ci < nCol; ci++) {
      const col = S.colonies[ci];
      const guards = col._guards;
      if (!guards || guards.length === 0) continue;
      const alliedMask = ci < 31 ? warAlliedMask[ci] : 0;
      const enemyMask = ci < 31 ? ~((1 << ci) | alliedMask) : -1;
      for (let gi = 0; gi < guards.length; gi++) {
        const ant = guards[gi];
        if (ant.combatTarget && !ant.combatTarget._dead && ant.combatTarget.hp > 0) continue;
        const nx = ant.guardNode.x, ny = ant.guardNode.y;
        let pcx = (nx * invPackCell) | 0;
        if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
        let pcy = (ny * invPackCell) | 0;
        if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
        const px0 = pcx > guardPackRad ? pcx - guardPackRad : 0;
        const px1 = pcx + guardPackRad < pwM1 ? pcx + guardPackRad : pwM1;
        const py0 = pcy > guardPackRad ? pcy - guardPackRad : 0;
        const py1 = pcy + guardPackRad < phM1 ? pcy + guardPackRad : phM1;
        let bestE = null, bestECol = null, bestED2 = Infinity;
        for (let py = py0; py <= py1; py++) {
          const pRow = py * pw;
          for (let px = px0; px <= px1; px++) {
            const c = pRow + px;
            if ((warCellMask[c] & enemyMask) === 0) continue;
            for (let r = warCellRunStart[c], rEnd = warCellRunEnd[c]; r < rEnd; r++) {
              const eci = warRunCol[r];
              if (eci === ci) continue;
              if (eci < 31 ? (((alliedMask >>> eci) & 1) !== 0) : S.areColoniesAllied(col, S.colonies[eci])) continue;
              const ec = S.colonies[eci];
              for (let k = warRunStart[r], kEnd = warRunEnd[r]; k < kEnd; k++) {
                const wIdx = warPackWi[k];
                if (!warAlive[wIdx]) continue;
                const dxN = warPackX[k] - nx, dyN = warPackY[k] - ny;
                if (dxN * dxN + dyN * dyN > guardEngR2) continue;
                const e = S.warAntRef[wIdx];
                if (e._dead || e.hp <= 0 || isTargetOnCooldown(ant, e.id, S.worldSimTime)) continue;
                const dxA = warPackX[k] - ant.x, dyA = warPackY[k] - ant.y;
                const d2 = dxA * dxA + dyA * dyA;
                if (d2 < bestED2) { bestED2 = d2; bestE = e; bestECol = ec; }
              }
            }
          }
        }
        if (bestE && bestECol) {
          triggerAggro(col, bestECol);
          ant.combatTarget = bestE;
          ant.chaseOrigin = { x: ant.x, y: ant.y };
          ant.chaseTime = 0;
          ant.leashRetreatTimer = 0;
        }
      }
    }
    S._perf.warIntrusionMs += performance.now() - _tWi0;
  }
  S.stepWarIntrusionAndContention = stepWarIntrusionAndContention;

  // --- SMOKE slice 2: Smoke Blight (smoke_blight) ---
  // Enemy ants standing in dense smoke take damage over time. Colony-symmetric
  // and cadenced: for every colony that researched the node, every non-allied
  // enemy ant gets ONE smokeAt check per cadence window. Density scales the
  // DPS; a pulse timestamp (_smokeBlightT) drives the mandatory visual.
  // The ownerVal hook is NOT the nullification mechanism for raw smoke (the
  // field has no owner — owner ruling #2), so blight applies to ANY ant in
  // dense smoke, including the researcher's own ants. The mandatory visual
  // (pulsing tint) makes the exposure legible.
  S._smokeBlightT = 0;
  let _blightCnt = new Int32Array(32);
  function stepSmokeBlight(dt) {
    const st = S.CFG.sim;
    const cad = Math.max(0.1, st.smokeBlightCadence || 0.5);
    S._smokeBlightT = (S._smokeBlightT || 0) + dt;
    if (S._smokeBlightT < cad) return;
    S._smokeBlightT = 0;
    const tickDt = cad;
    const dps = Math.max(0, st.smokeBlightDps || 0);
    if (dps <= 0) return;
    const nCol = S.colonies.length;
    if (nCol < 2 || typeof S.isTechUnlocked !== 'function') return;
    if (_blightCnt.length < nCol) _blightCnt = new Int32Array(nCol);
    _blightCnt.fill(0, 0, nCol);
    let anyBlight = false;
    for (let ci = 0; ci < nCol; ci++) {
      const col = S.colonies[ci];
      if (!S.isTechUnlocked(col, 'smoke_blight')) continue;
      for (let cj = 0; cj < nCol; cj++) {
        if (cj === ci) continue;
        if (S.areColoniesAllied(col, S.colonies[cj])) continue;
        _blightCnt[cj]++;
        anyBlight = true;
      }
    }
    if (!anyBlight) return;
    const thresh = st.obstacleThreshold;
    const densGain = Math.max(0, st.smokeBlightDensityGain !== undefined ? st.smokeBlightDensityGain : 2.2);
    const cols = S.world.cols, rows = S.world.rows;
    const bakedSmoke = S.ensureBakedSmoke();
    const smokeCoarse = S._smokeCoarse;
    const scW = S._smokeCoarseW || 0;
    const nowT = S.worldSimTime || 0;
    const wHp = S.warHp, wAl = S.warAlive, wCnt = S.warCount || 0;
    for (let cj = 0; cj < nCol; cj++) {
      const bCnt = _blightCnt[cj];
      if (bCnt <= 0) continue;
      const ecol = S.colonies[cj];
      const eAnts = ecol.ants;
      const baseTickDmg = dps * tickDt * bCnt;
      for (let ai = 0; ai < eAnts.length; ai++) {
        const a = eAnts[ai];
        if (a._dead || a.hp <= 0) continue;
        const ax = a.x, ay = a.y;
        const xi = ax | 0, yi = ay | 0;
        let dens;
        if (bakedSmoke && xi >= 0 && yi >= 0 && xi < cols && yi < rows) {
          if (smokeCoarse && (smokeCoarse[(yi >> 2) * scW + (xi >> 2)] & 1) === 0) continue;
          dens = bakedSmoke[yi * cols + xi];
        } else {
          dens = S.smokeAt(ax, ay);
        }
        if (dens <= thresh) continue;
        const ex = dens - thresh;
        const scale = 1 + densGain * (ex < 2.0 ? ex : 2.0);
        const dmg = baseTickDmg * scale;
        a.hp -= dmg;
        a.damageTaken = (a.damageTaken || 0) + dmg;
        a._smokeBlightT = nowT;
        if (a.hp <= 0) {
          a.hp = 0;
          a._dead = true;
          if (a._wi >= 0 && a._wi < wCnt) {
            if (wHp) wHp[a._wi] = 0;
            if (wAl) wAl[a._wi] = 0;
          }
        } else if (a._wi >= 0 && a._wi < wCnt && wHp) {
          wHp[a._wi] = a.hp;
        }
      }
    }
  }
  S.stepSmokeBlight = stepSmokeBlight;

  function recordFoodClashForContact(ax, ay, ciA, ciB, foods, nF, foodContendR2, nowSimT, skirmishMinClashes, skirmishExp) {
    let added = 0;
    for (let f = 0; f < nF; f++) {
      if (_countedFoodMask[f]) continue;
      const fd = foods[f];
      const dx = ax - fd.x, dy = ay - fd.y;
      if (dx * dx + dy * dy <= foodContendR2) {
        fd.totalCombatEvents = (fd.totalCombatEvents || 0) + 1;
        if (nowSimT - (fd._lastClashRecord || -999) >= 0.5) {
          fd._lastClashRecord = nowSimT;
          if (!fd.clashTimes) fd.clashTimes = [];
          fd.clashTimes.push(nowSimT);
          if (fd.clashTimes.length >= skirmishMinClashes) {
            fd.skirmishUntil = Math.max(fd.skirmishUntil || 0, nowSimT + skirmishExp);
            fd.skirmishActive = true;
          }
          const cA = S.colonies[ciA], cB = S.colonies[ciB];
          if (cA && cB && cA.id !== cB.id) {
            if (!fd.skirmishCols) fd.skirmishCols = [cA.id, cB.id];
            else {
              if (fd.skirmishCols.indexOf(cA.id) === -1) fd.skirmishCols.push(cA.id);
              if (fd.skirmishCols.indexOf(cB.id) === -1) fd.skirmishCols.push(cB.id);
            }
          }
        }
        _countedFoodMask[f] = 1;
        added++;
      }
    }
    return added;
  }

  function stepWarClusterAndCombat(dt, cols, rows, wi, maxAntHp, hpRegen, engR, engR2, doAlarm) {
    if (doAlarm === undefined) doAlarm = true;
    const _tWc0 = performance.now();
    const gw = S.warGridW, gh = S.warGridH;
    const gwM1 = gw - 1, ghM1 = gh - 1;
    const nCol = S.colonies.length;
    const foods = S.world.foods;
    const nF = foods.length;
    let structDmgMap = null;

    const alarmSenseR = Math.max(engR, S.CFG.sim.alarmSenseRadius || 4.0);
    const alarmSenseR2 = alarmSenseR * alarmSenseR;
    const alarmDepAmt = Math.max(0, S.CFG.sim.alarmDeposit || 180);
    const alarmCd = Math.max(0.5, S.CFG.sim.alarmCooldown || 5.0);
    const searchCells = Math.max(1, Math.ceil(alarmSenseR / WAR_CELL));
    const dmgRate = Math.max(0, S.CFG.sim.antDamagePerSec);
    const groupDpsCap = Math.max(dmgRate, S.CFG.sim.groupDpsCap || (dmgRate * 2));
    const groupAdvScale = Math.max(0, S.CFG.sim.groupAdvScale !== undefined ? S.CFG.sim.groupAdvScale : 0.30);
    const groupAdvMax = Math.max(1.0, S.CFG.sim.groupAdvMax !== undefined ? S.CFG.sim.groupAdvMax : 1.80);
    const foodContendR = Math.max(4.0, S.CFG.sim.foodContentionRadius ?? 6.5);
    const foodContendR2 = foodContendR * foodContendR;
    const skirmishExp = Math.max(5.0, S.CFG.sim.skirmishExpiry ?? 30.0);
    const skirmishMinClashes = Math.max(1, Math.round(S.CFG.sim.skirmishMinClashes ?? 2));

    const nowSimT = S.worldSimTime;
    const hashTick = S._warHashTick;
    for (let i = 0; i < wi; i++) {
      warParent[i] = i;
      warRank[i] = 0;
      warRootToGrp[i] = -1;
    }

    const pw = S.warPackW, ph = S.warPackH;
    const pwM1 = pw - 1, phM1 = ph - 1;
    const nPc = pw * ph;
    const invPackCell = 1 / WAR_PACK_CELL;
    const warCellMask = S.warCellMask;
    const warCellSoldierMask = S.warCellSoldierMask;
    const warCellRunStart = S.warCellRunStart;
    const warCellRunEnd = S.warCellRunEnd;
    const warRunCol = S.warRunCol;
    const warRunStart = S.warRunStart;
    const warRunEnd = S.warRunEnd;
    const warPackX = S.warPackX;
    const warPackY = S.warPackY;
    const warPackWi = S.warPackWi;
    const warPackRole = S.warPackRole;
    const warAlive = S.warAlive;
    const warAlliedMask = S.warAlliedMask;
    const useQuadFast = (engR >= 1.4142136); // 1x1 cell diagonal = sqrt(2) <= engR => O(1) intra-quadrant union
    const engCellRad = Math.max(1, Math.ceil(engR / WAR_PACK_CELL));
    const totalRuns = nPc > 0 ? warCellRunEnd[nPc - 1] : 0;
    _packRunSingleRoot.fill(-1, 0, totalRuns);

    // Phase 1: Same-colony clustering FIRST (Pass 1A intra-cell + Pass 1B cross-cell)
    for (let aci = 0; aci < _nActivePackCells; aci++) {
      const c = _activePackCells[aci];
      const py = (c / pw) | 0;
      const px = c - py * pw;
      const r0 = warCellRunStart[c], r1 = warCellRunEnd[c];
      const b4y = py >> 1, b4x = px >> 1;
      const nb4Mask = warBucketNbMask[(b4y < gh ? b4y : ghM1) * gw + (b4x < gw ? b4x : gwM1)];
      for (let r = r0; r < r1; r++) {
        const ci = warRunCol[r];
        if (searchCells === 1 && ci < 31 && (nb4Mask & ~(1 << ci)) === 0) continue;
        const k0 = warRunStart[r], k1 = warRunEnd[r];
        const kLen = k1 - k0;
        if (kLen <= 1) {
          _packRunSingleRoot[r] = warPackWi[k0];
          continue;
        }
        if (useQuadFast) {
          let qr0 = -1, qr1 = -1, qr2 = -1, qr3 = -1;
          for (let k = k0; k < k1; k++) {
            const wIdx = warPackWi[k];
            const q = (((warPackY[k] | 0) & 1) << 1) | ((warPackX[k] | 0) & 1);
            if (q === 0) { if (qr0 === -1) qr0 = wIdx; else ufUnion(qr0, wIdx); }
            else if (q === 1) { if (qr1 === -1) qr1 = wIdx; else ufUnion(qr1, wIdx); }
            else if (q === 2) { if (qr2 === -1) qr2 = wIdx; else ufUnion(qr2, wIdx); }
            else { if (qr3 === -1) qr3 = wIdx; else ufUnion(qr3, wIdx); }
          }
          let nQuads = (qr0 !== -1 ? 1 : 0) + (qr1 !== -1 ? 1 : 0) + (qr2 !== -1 ? 1 : 0) + (qr3 !== -1 ? 1 : 0);
          if (nQuads > 1) {
            for (let kA = k0; kA < k1; kA++) {
              const wA = warPackWi[kA];
              const rA = ufFind(wA);
              const ax = warPackX[kA], ay = warPackY[kA];
              for (let kB = kA + 1; kB < k1; kB++) {
                const wB = warPackWi[kB];
                if (ufFind(wB) === rA) continue;
                const dx = warPackX[kB] - ax, dy = warPackY[kB] - ay;
                if (dx * dx + dy * dy <= engR2) {
                  ufUnion(wA, wB);
                  if (--nQuads <= 1) break;
                }
              }
              if (nQuads <= 1) break;
            }
          }
          if (nQuads <= 1) _packRunSingleRoot[r] = ufFind(warPackWi[k0]);
        } else {
          for (let kA = k0; kA < k1; kA++) {
            const wA = warPackWi[kA];
            const ax = warPackX[kA], ay = warPackY[kA];
            for (let kB = kA + 1; kB < k1; kB++) {
              const wB = warPackWi[kB];
              if (ufFind(wA) === ufFind(wB)) continue;
              const dx = warPackX[kB] - ax, dy = warPackY[kB] - ay;
              if (dx * dx + dy * dy <= engR2) ufUnion(wA, wB);
            }
          }
        }
      }
    }

    // Pass 1B: Forward-neighbor cross-cell same-colony clustering
    for (let aci = 0; aci < _nActivePackCells; aci++) {
      const c = _activePackCells[aci];
      const py = (c / pw) | 0;
      const px = c - py * pw;
      const r0 = warCellRunStart[c], r1 = warCellRunEnd[c];
      const b4y = py >> 1, b4x = px >> 1;
      const nb4Mask = warBucketNbMask[(b4y < gh ? b4y : ghM1) * gw + (b4x < gw ? b4x : gwM1)];
      const cMask = warCellMask[c];
      const cMinX = px * WAR_PACK_CELL, cMaxX = cMinX + WAR_PACK_CELL;
      const cMinY = py * WAR_PACK_CELL, cMaxY = cMinY + WAR_PACK_CELL;
      const ny1 = py + engCellRad < phM1 ? py + engCellRad : phM1;
      const nxMin = px > engCellRad ? px - engCellRad : 0;
      const nxMax = px + engCellRad < pwM1 ? px + engCellRad : pwM1;
      for (let ny = py; ny <= ny1; ny++) {
        const nRow = ny * pw;
        const nMinY = ny * WAR_PACK_CELL, nMaxY = nMinY + WAR_PACK_CELL;
        const nx0 = (ny === py) ? (px + 1) : nxMin;
        for (let nx = nx0; nx <= nxMax; nx++) {
          const nc = nRow + nx;
          if ((cMask & warCellMask[nc]) === 0) continue; // no shared colony!
          const nr0 = warCellRunStart[nc], nr1 = warCellRunEnd[nc];
          if (nr0 === nr1) continue;
          const nMinX = nx * WAR_PACK_CELL, nMaxX = nMinX + WAR_PACK_CELL;
          const gxDist = nMinX > cMaxX ? (nMinX - cMaxX) : (cMinX > nMaxX ? (cMinX - nMaxX) : 0);
          const gyDist = nMinY > cMaxY ? (nMinY - cMaxY) : 0;
          if (gxDist * gxDist + gyDist * gyDist > engR2) continue;
          const n4y = ny >> 1, n4x = nx >> 1;
          const nNb4Mask = warBucketNbMask[(n4y < gh ? n4y : ghM1) * gw + (n4x < gw ? n4x : gwM1)];
          // Merge-join sorted colony runs (runs in each cell are in strictly ascending colony index!)
          let rA = r0, rB = nr0;
          while (rA < r1 && rB < nr1) {
            const ciA = warRunCol[rA], ciB = warRunCol[rB];
            if (ciA < ciB) { rA++; continue; }
            if (ciB < ciA) { rB++; continue; }
            const colBitA = ciA < 31 ? (1 << ciA) : 0;
            const activeA = !(searchCells === 1 && ciA < 31 && (nb4Mask & ~colBitA) === 0);
            const activeB = !(searchCells === 1 && ciA < 31 && (nNb4Mask & ~colBitA) === 0);
            if (activeA || activeB) {
              const srA = _packRunSingleRoot[rA], srB = _packRunSingleRoot[rB];
              if (srA === -1 || srB === -1 || ufFind(srA) !== ufFind(srB)) {
                const kA0 = warRunStart[rA], kA1 = warRunEnd[rA];
                const kB0 = warRunStart[rB], kB1 = warRunEnd[rB];
                let mergedSingle = false;
                for (let kA = kA0; kA < kA1; kA++) {
                  const ax = warPackX[kA], ay = warPackY[kA];
                  const adx = ax < nMinX ? (nMinX - ax) : (ax > nMaxX ? (ax - nMaxX) : 0);
                  const ady = ay < nMinY ? (nMinY - ay) : (ay > nMaxY ? (ay - nMaxY) : 0);
                  if (adx * adx + ady * ady > engR2) continue;
                  const wA = warPackWi[kA];
                  const rootA = ufFind(wA);
                  for (let kB = kB0; kB < kB1; kB++) {
                    const wB = warPackWi[kB];
                    if (ufFind(wB) === rootA) continue;
                    const dx = warPackX[kB] - ax, dy = warPackY[kB] - ay;
                    if (dx * dx + dy * dy <= engR2) {
                      ufUnion(wA, wB);
                      if (srA !== -1 && srB !== -1) { mergedSingle = true; break; }
                    }
                  }
                  if (mergedSingle) break;
                }
              }
            }
            rA++; rB++;
          }
        }
      }
    }

    // Assign group IDs to all ants and map single-root runs to group IDs in-place
    let numGroups = 0;
    for (let i = 0; i < wi; i++) {
      const r = ufFind(i);
      let g = warRootToGrp[r];
      if (g === -1) {
        g = numGroups++;
        warRootToGrp[r] = g;
      }
      warAntGrp[i] = g;
    }
    for (let r = 0; r < totalRuns; r++) {
      const sr = _packRunSingleRoot[r];
      if (sr !== -1) _packRunSingleRoot[r] = warAntGrp[sr];
    }

    ensureGrpBuffers(numGroups);
    const grpSoldiers = _grpSoldiers;
    const grpCol = _grpCol;
    const grpOutContacts = _grpOutContacts;
    const grpInDmg = _grpInDmg;
    const grpContactedBySoldiers = _grpContactedBySoldiers;

    for (let i = 0; i < wi; i++) {
      const g = warAntGrp[i];
      grpCol[g] = S.warCol[i];
      if (warRole[i] === 1) grpSoldiers[g]++;
    }

    // Phase 2: Opposing-colony unique group-contact discovery + food skirmish checks (O(1) stamp table for numGroups <= 512!)
    const usePairStamp = (numGroups <= 512);
    let pairStamp = null;
    let pairStampCur = 0;
    if (usePairStamp) {
      const needPairs = numGroups * numGroups;
      if (!_pairStamp || _pairStamp.length < needPairs) {
        _pairStamp = new Uint32Array(Math.max(needPairs, 65536));
        _pairStampCur = 0;
      }
      _pairStampCur++;
      if (_pairStampCur >= 0xFFFFFFFE) { _pairStamp.fill(0); _pairStampCur = 1; }
      pairStamp = _pairStamp;
      pairStampCur = _pairStampCur;
    } else {
      _seenPairsSet.clear();
    }
    _pairGsA.length = 0;
    _pairGsB.length = 0;
    const seenPairs = _seenPairsSet;
    const pairGsA = _pairGsA;
    const pairGsB = _pairGsB;
    if (nF > 0) {
      if (_countedFoodMask.length < nF) _countedFoodMask = new Uint8Array(nF * 2);
      _countedFoodMask.fill(0, 0, nF);
    }
    let countedFoods = 0;

    if (numGroups > 1) {
      for (let aci = 0; aci < _nActivePackCells; aci++) {
        const c = _activePackCells[aci];
        const py = (c / pw) | 0;
        const px = c - py * pw;
        const b4y = py >> 1, b4x = px >> 1;
        const nb4Mask = warBucketNbMask[(b4y < gh ? b4y : ghM1) * gw + (b4x < gw ? b4x : gwM1)];
        const r0 = warCellRunStart[c], r1 = warCellRunEnd[c];
        // Quick skip if cell only has 1 colony AND its 4x4 neighborhood has only that colony
        if (r1 - r0 === 1) {
          const onlyCi = warRunCol[r0];
          if (searchCells === 1 && onlyCi < 31 && (nb4Mask & ~(1 << onlyCi)) === 0) continue;
        }
        const cMinX = px * WAR_PACK_CELL, cMaxX = cMinX + WAR_PACK_CELL;
        const cMinY = py * WAR_PACK_CELL, cMaxY = cMinY + WAR_PACK_CELL;
        let cellNearFood = false;
        if (countedFoods < nF) {
          for (let f = 0; f < nF; f++) {
            if (_countedFoodMask[f]) continue;
            const fd = foods[f];
            if (fd.x >= cMinX - foodContendR && fd.x <= cMaxX + foodContendR &&
                fd.y >= cMinY - foodContendR && fd.y <= cMaxY + foodContendR) {
              cellNearFood = true;
              break;
            }
          }
        }
        // 2A. Intra-cell opposing-colony runs (r1 - r0 >= 2)
        if (r1 - r0 >= 2) {
          for (let rA = r0; rA < r1; rA++) {
            const ciA = warRunCol[rA];
            const amA = ciA < 31 ? warAlliedMask[ciA] : 0;
            const gRunA = _packRunSingleRoot[rA];
            const kA0 = warRunStart[rA], kA1 = warRunEnd[rA];
            for (let rB = rA + 1; rB < r1; rB++) {
              const ciB = warRunCol[rB];
              if (ciB < 31 ? (((amA >>> ciB) & 1) !== 0) : S.areColoniesAllied(S.colonies[ciA], S.colonies[ciB])) continue;
              const gRunB = _packRunSingleRoot[rB];
              const kB0 = warRunStart[rB], kB1 = warRunEnd[rB];
              if (gRunA !== -1 && gRunB !== -1) {
                let g0 = gRunA, g1 = gRunB;
                if (g0 > g1) { const t = g0; g0 = g1; g1 = t; }
                const key = g0 * numGroups + g1;
                let seen = usePairStamp ? (pairStamp[key] === pairStampCur) : seenPairs.has(key);
                if (seen && !cellNearFood) continue;
                let found = false;
                for (let kA = kA0; kA < kA1; kA++) {
                  const ax = warPackX[kA], ay = warPackY[kA];
                  for (let kB = kB0; kB < kB1; kB++) {
                    const dx = warPackX[kB] - ax, dy = warPackY[kB] - ay;
                    if (dx * dx + dy * dy <= engR2) {
                      if (!seen) {
                        seen = true;
                        if (usePairStamp) pairStamp[key] = pairStampCur; else seenPairs.add(key);
                        pairGsA.push(g0);
                        pairGsB.push(g1);
                        if (grpSoldiers[g0] > 0) { grpOutContacts[g0]++; grpContactedBySoldiers[g1] = 1; }
                        if (grpSoldiers[g1] > 0) { grpOutContacts[g1]++; grpContactedBySoldiers[g0] = 1; }
                      }
                      if (cellNearFood && countedFoods < nF) {
                        const add = recordFoodClashForContact(ax, ay, ciA, ciB, foods, nF, foodContendR2, nowSimT, skirmishMinClashes, skirmishExp);
                        if (add > 0) {
                          countedFoods += add;
                          cellNearFood = false;
                          if (countedFoods < nF) {
                            for (let f = 0; f < nF; f++) {
                              if (_countedFoodMask[f]) continue;
                              const fd = foods[f];
                              if (fd.x >= cMinX - foodContendR && fd.x <= cMaxX + foodContendR &&
                                  fd.y >= cMinY - foodContendR && fd.y <= cMaxY + foodContendR) { cellNearFood = true; break; }
                            }
                          }
                        }
                      }
                      if (!cellNearFood) { found = true; break; }
                      break; // this kA already checked against food
                    }
                  }
                  if (found) break;
                }
              } else {
                for (let kA = kA0; kA < kA1; kA++) {
                  const ax = warPackX[kA], ay = warPackY[kA];
                  const gA = warAntGrp[warPackWi[kA]];
                  for (let kB = kB0; kB < kB1; kB++) {
                    const gB = warAntGrp[warPackWi[kB]];
                    let g0 = gA, g1 = gB;
                    if (g0 > g1) { const t = g0; g0 = g1; g1 = t; }
                    const key = g0 * numGroups + g1;
                    const seen = usePairStamp ? (pairStamp[key] === pairStampCur) : seenPairs.has(key);
                    if (seen && !cellNearFood) continue;
                    const dx = warPackX[kB] - ax, dy = warPackY[kB] - ay;
                    if (dx * dx + dy * dy <= engR2) {
                      if (!seen) {
                        if (usePairStamp) pairStamp[key] = pairStampCur; else seenPairs.add(key);
                        pairGsA.push(g0);
                        pairGsB.push(g1);
                        if (grpSoldiers[g0] > 0) { grpOutContacts[g0]++; grpContactedBySoldiers[g1] = 1; }
                        if (grpSoldiers[g1] > 0) { grpOutContacts[g1]++; grpContactedBySoldiers[g0] = 1; }
                      }
                      if (cellNearFood && countedFoods < nF) {
                        const add = recordFoodClashForContact(ax, ay, ciA, ciB, foods, nF, foodContendR2, nowSimT, skirmishMinClashes, skirmishExp);
                        if (add > 0) {
                          countedFoods += add;
                          cellNearFood = false;
                          if (countedFoods < nF) {
                            for (let f = 0; f < nF; f++) {
                              if (_countedFoodMask[f]) continue;
                              const fd = foods[f];
                              if (fd.x >= cMinX - foodContendR && fd.x <= cMaxX + foodContendR &&
                                  fd.y >= cMinY - foodContendR && fd.y <= cMaxY + foodContendR) { cellNearFood = true; break; }
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
        // 2B. Forward-neighbor cross-cell opposing-colony runs
        const ny1 = py + engCellRad < phM1 ? py + engCellRad : phM1;
        const nxMin = px > engCellRad ? px - engCellRad : 0;
        const nxMax = px + engCellRad < pwM1 ? px + engCellRad : pwM1;
        for (let ny = py; ny <= ny1; ny++) {
          const nRow = ny * pw;
          const nMinY = ny * WAR_PACK_CELL, nMaxY = nMinY + WAR_PACK_CELL;
          const nx0 = (ny === py) ? (px + 1) : nxMin;
          for (let nx = nx0; nx <= nxMax; nx++) {
            const nc = nRow + nx;
            const nr0 = warCellRunStart[nc], nr1 = warCellRunEnd[nc];
            if (nr0 === nr1) continue;
            const nMinX = nx * WAR_PACK_CELL, nMaxX = nMinX + WAR_PACK_CELL;
            const gxDist = nMinX > cMaxX ? (nMinX - cMaxX) : (cMinX > nMaxX ? (cMinX - nMaxX) : 0);
            const gyDist = nMinY > cMaxY ? (nMinY - cMaxY) : 0;
            if (gxDist * gxDist + gyDist * gyDist > engR2) continue;
            for (let rA = r0; rA < r1; rA++) {
              const ciA = warRunCol[rA];
              const amA = ciA < 31 ? warAlliedMask[ciA] : 0;
              const gRunA = _packRunSingleRoot[rA];
              const kA0 = warRunStart[rA], kA1 = warRunEnd[rA];
              for (let rB = nr0; rB < nr1; rB++) {
                const ciB = warRunCol[rB];
                if (ciA === ciB) continue;
                if (ciB < 31 ? (((amA >>> ciB) & 1) !== 0) : S.areColoniesAllied(S.colonies[ciA], S.colonies[ciB])) continue;
                const gRunB = _packRunSingleRoot[rB];
                const kB0 = warRunStart[rB], kB1 = warRunEnd[rB];
                if (gRunA !== -1 && gRunB !== -1) {
                  let g0 = gRunA, g1 = gRunB;
                  if (g0 > g1) { const t = g0; g0 = g1; g1 = t; }
                  const key = g0 * numGroups + g1;
                  let seen = usePairStamp ? (pairStamp[key] === pairStampCur) : seenPairs.has(key);
                  if (seen && !cellNearFood) continue;
                  let found = false;
                  for (let kA = kA0; kA < kA1; kA++) {
                    const ax = warPackX[kA], ay = warPackY[kA];
                    const adx = ax < nMinX ? (nMinX - ax) : (ax > nMaxX ? (ax - nMaxX) : 0);
                    const ady = ay < nMinY ? (nMinY - ay) : (ay > nMaxY ? (ay - nMaxY) : 0);
                    if (adx * adx + ady * ady > engR2) continue;
                    for (let kB = kB0; kB < kB1; kB++) {
                      const dx = warPackX[kB] - ax, dy = warPackY[kB] - ay;
                      if (dx * dx + dy * dy <= engR2) {
                        if (!seen) {
                          seen = true;
                          if (usePairStamp) pairStamp[key] = pairStampCur; else seenPairs.add(key);
                          pairGsA.push(g0);
                          pairGsB.push(g1);
                          if (grpSoldiers[g0] > 0) { grpOutContacts[g0]++; grpContactedBySoldiers[g1] = 1; }
                          if (grpSoldiers[g1] > 0) { grpOutContacts[g1]++; grpContactedBySoldiers[g0] = 1; }
                        }
                        if (cellNearFood && countedFoods < nF) {
                          const add = recordFoodClashForContact(ax, ay, ciA, ciB, foods, nF, foodContendR2, nowSimT, skirmishMinClashes, skirmishExp);
                          if (add > 0) {
                            countedFoods += add;
                            cellNearFood = false;
                            if (countedFoods < nF) {
                              for (let f = 0; f < nF; f++) {
                                if (_countedFoodMask[f]) continue;
                                const fd = foods[f];
                                if (fd.x >= cMinX - foodContendR && fd.x <= cMaxX + foodContendR &&
                                    fd.y >= cMinY - foodContendR && fd.y <= cMaxY + foodContendR) { cellNearFood = true; break; }
                              }
                            }
                          }
                        }
                        if (!cellNearFood) { found = true; break; }
                        break;
                      }
                    }
                    if (found) break;
                  }
                } else {
                  for (let kA = kA0; kA < kA1; kA++) {
                    const ax = warPackX[kA], ay = warPackY[kA];
                    const adx = ax < nMinX ? (nMinX - ax) : (ax > nMaxX ? (ax - nMaxX) : 0);
                    const ady = ay < nMinY ? (nMinY - ay) : (ay > nMaxY ? (ay - nMaxY) : 0);
                    if (adx * adx + ady * ady > engR2) continue;
                    const gA = warAntGrp[warPackWi[kA]];
                    for (let kB = kB0; kB < kB1; kB++) {
                      const gB = warAntGrp[warPackWi[kB]];
                      let g0 = gA, g1 = gB;
                      if (g0 > g1) { const t = g0; g0 = g1; g1 = t; }
                      const key = g0 * numGroups + g1;
                      const seen = usePairStamp ? (pairStamp[key] === pairStampCur) : seenPairs.has(key);
                      if (seen && !cellNearFood) continue;
                      const dx = warPackX[kB] - ax, dy = warPackY[kB] - ay;
                      if (dx * dx + dy * dy <= engR2) {
                        if (!seen) {
                          if (usePairStamp) pairStamp[key] = pairStampCur; else seenPairs.add(key);
                          pairGsA.push(g0);
                          pairGsB.push(g1);
                          if (grpSoldiers[g0] > 0) { grpOutContacts[g0]++; grpContactedBySoldiers[g1] = 1; }
                          if (grpSoldiers[g1] > 0) { grpOutContacts[g1]++; grpContactedBySoldiers[g0] = 1; }
                        }
                        if (cellNearFood && countedFoods < nF) {
                          const add = recordFoodClashForContact(ax, ay, ciA, ciB, foods, nF, foodContendR2, nowSimT, skirmishMinClashes, skirmishExp);
                          if (add > 0) {
                            countedFoods += add;
                            cellNearFood = false;
                            if (countedFoods < nF) {
                              for (let f = 0; f < nF; f++) {
                                if (_countedFoodMask[f]) continue;
                                const fd = foods[f];
                                if (fd.x >= cMinX - foodContendR && fd.x <= cMaxX + foodContendR &&
                                    fd.y >= cMinY - foodContendR && fd.y <= cMaxY + foodContendR) { cellNearFood = true; break; }
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    const uniquePairCount = pairGsA.length;
    if (uniquePairCount > 0) {
      _grpOutDmg.fill(0, 0, numGroups);
      const grpOutDmg = _grpOutDmg;
      for (let p = 0; p < uniquePairCount; p++) {
        const gA = pairGsA[p], gB = pairGsB[p];
        const sA = grpSoldiers[gA], sB = grpSoldiers[gB];
        const effSA = sA > 0 ? (sA / Math.max(1, grpOutContacts[gA])) : 0;
        const effSB = sB > 0 ? (sB / Math.max(1, grpOutContacts[gB])) : 0;
        if (sA > 0 && dmgRate > 0) {
          const advA = Math.min(groupAdvMax, 1.0 + groupAdvScale * Math.log2(Math.max(1.0, effSA / Math.max(1.0, effSB))));
          const dpsA = Math.min(dmgRate * effSA, groupDpsCap * advA, dmgRate * Math.sqrt(effSA) * advA);
          const dmgA = dpsA * dt;
          grpInDmg[gB] += dmgA;
          grpOutDmg[gA] += dmgA;
          S.colonies[grpCol[gA]].damageDealt = (S.colonies[grpCol[gA]].damageDealt || 0) + dmgA;
        }
        if (sB > 0 && dmgRate > 0) {
          const advB = Math.min(groupAdvMax, 1.0 + groupAdvScale * Math.log2(Math.max(1.0, effSB / Math.max(1.0, effSA))));
          const dpsB = Math.min(dmgRate * effSB, groupDpsCap * advB, dmgRate * Math.sqrt(effSB) * advB);
          const dmgB = dpsB * dt;
          grpInDmg[gA] += dmgB;
          grpOutDmg[gB] += dmgB;
          S.colonies[grpCol[gB]].damageDealt = (S.colonies[grpCol[gB]].damageDealt || 0) + dmgB;
        }
      }
      let colOutMask = 0;
      const useColMask = (S.colonies.length < 31);
      for (let g = 0; g < numGroups; g++) {
        if (grpOutDmg[g] > 0 && grpSoldiers[g] > 0) {
          grpOutDmg[g] /= grpSoldiers[g];
          if (useColMask) colOutMask |= (1 << grpCol[g]);
        }
      }
      const nColOut = S.colonies.length;
      const hashTickOut = S._warHashTick;
      for (let ci = 0; ci < nColOut; ci++) {
        if (useColMask && ((colOutMask >>> ci) & 1) === 0) continue;
        const col = S.colonies[ci];
        if (col._soldiers && col._roleListsTick === hashTickOut) {
          const sols = col._soldiers;
          for (let si = 0; si < sols.length; si++) {
            const ant = sols[si];
            const perSol = grpOutDmg[warAntGrp[ant._wi]];
            if (perSol > 0) ant.damageDealt = (ant.damageDealt || 0) + perSol;
          }
        } else {
          for (let i = col._wiStart, iEnd = col._wiEnd; i < iEnd; i++) {
            if (warRole[i] !== 1) continue;
            const perSol = grpOutDmg[warAntGrp[i]];
            if (perSol > 0) {
              const ant = S.warAntRef[i];
              ant.damageDealt = (ant.damageDealt || 0) + perSol;
            }
          }
        }
      }
    }

    // Pass C: Alarm sensing — pre-filter neighbor cells with enemy soldiers ONCE per (cell, colony) run,
    // and check warAlarmReady[wIdx] from flat Float32Array (ZERO warAntRef pointer chases unless saw===1!)
    const warAlarmReady = S.warAlarmReady;
    const warHp = S.warHp;
    const warId = S.warId;
    if (doAlarm && alarmDepAmt > 0) {
      const alarmPackRad = Math.max(1, Math.ceil(alarmSenseR / WAR_PACK_CELL));
      const alarmSolCells = _alarmSolCells;
      for (let aci = 0; aci < _nActivePackCells; aci++) {
        const c = _activePackCells[aci];
        const pcy = (c / pw) | 0;
        const pcx = c - pcy * pw;
        const b4y = pcy >> 1, b4x = pcx >> 1;
        const nb4Mask = warBucketNbMask[(b4y < gh ? b4y : ghM1) * gw + (b4x < gw ? b4x : gwM1)];
        const px0 = pcx > alarmPackRad ? pcx - alarmPackRad : 0;
        const px1 = pcx + alarmPackRad < pwM1 ? pcx + alarmPackRad : pwM1;
        const py0 = pcy > alarmPackRad ? pcy - alarmPackRad : 0;
        const py1 = pcy + alarmPackRad < phM1 ? pcy + alarmPackRad : phM1;
        for (let r = warCellRunStart[c], rEnd = warCellRunEnd[c]; r < rEnd; r++) {
          const ci = warRunCol[r];
          const colBit = ci < 31 ? (1 << ci) : 0;
          const alliedMask = ci < 31 ? warAlliedMask[ci] : 0;
          const enemyMask = ci < 31 ? ~(colBit | alliedMask) : -1;
          if (searchCells === 1 && ci < 31 && (nb4Mask & enemyMask) === 0) continue;
          const rk0 = warRunStart[r], rk1 = warRunEnd[r];
          // 95% of ants in melee are on 5s alarm cooldown — check if ANY ant in run is ready BEFORE scanning 25 neighbor cells!
          let anyReady = false;
          for (let k = rk0; k < rk1; k++) {
            if (warAlarmReady[warPackWi[k]] <= nowSimT) { anyReady = true; break; }
          }
          if (!anyReady) continue;
          let nSolCells = 0;
          for (let py = py0; py <= py1; py++) {
            const pRow = py * pw;
            for (let px = px0; px <= px1; px++) {
              const nc = pRow + px;
              if ((warCellSoldierMask[nc] & enemyMask) !== 0) {
                alarmSolCells[nSolCells++] = nc;
              }
            }
          }
          if (nSolCells === 0) continue;
          const col = S.colonies[ci];
          for (let k = rk0; k < rk1; k++) {
            const wIdx = warPackWi[k];
            if (warAlarmReady[wIdx] > nowSimT) continue;
            const ax = warPackX[k], ay = warPackY[k];
            let saw = 0;
            for (let sci = 0; sci < nSolCells && !saw; sci++) {
              const nc = alarmSolCells[sci];
              const ny = (nc / pw) | 0;
              const nx = nc - ny * pw;
              const pMinY = ny * WAR_PACK_CELL, pMaxY = pMinY + WAR_PACK_CELL;
              const pdy = ay < pMinY ? (pMinY - ay) : (ay > pMaxY ? (ay - pMaxY) : 0);
              const pMinX = nx * WAR_PACK_CELL, pMaxX = pMinX + WAR_PACK_CELL;
              const pdx = ax < pMinX ? (pMinX - ax) : (ax > pMaxX ? (ax - pMaxX) : 0);
              if (pdx * pdx + pdy * pdy > alarmSenseR2) continue;
              for (let nr = warCellRunStart[nc], nrEnd = warCellRunEnd[nc]; nr < nrEnd && !saw; nr++) {
                const eci = warRunCol[nr];
                if (eci === ci) continue;
                if (eci < 31 ? (((alliedMask >>> eci) & 1) !== 0) : S.areColoniesAllied(col, S.colonies[eci])) continue;
                for (let nk = warRunStart[nr], nkEnd = warRunEnd[nr]; nk < nkEnd; nk++) {
                  if (warPackRole[nk] !== 1) continue;
                  const dx = warPackX[nk] - ax, dy = warPackY[nk] - ay;
                  if (dx * dx + dy * dy <= alarmSenseR2) { saw = 1; break; }
                }
              }
            }
            if (saw) {
              S.depositAlarmPulse(col, ax, ay, alarmDepAmt);
              const nextAl = nowSimT + alarmCd;
              warAlarmReady[wIdx] = nextAl;
              S.warAntRef[wIdx]._alarmReadyAt = nextAl;
            }
          }
        }
      }
    }

    // 3. Structure & nest core siege damage (soldiers only, contact-adjacent only)
    const bg = S.world.blockGrid;
    const bk = S.world.blockKind;
    const structR = Math.max(0.5, S.CFG.sim.structureAttackRadius);
    const structR2 = structR * structR;
    const structDmg = Math.max(0, S.CFG.sim.structureDamagePerSec) * dt;
    const nestR = Math.max(0.5, S.CFG.sim.nestAttackRadius);
    const nestR2 = nestR * nestR;
    const nestDpsCap = Math.max(0, S.CFG.sim.nestDpsCap !== undefined ? S.CFG.sim.nestDpsCap : 14.0);
    const nestSafeR = Math.max(2.0, S.CFG.sim.nestRegenSafeRadius !== undefined ? S.CFG.sim.nestRegenSafeRadius : 8.0);
    const nestSafeR2 = nestSafeR * nestSafeR;
    if (_nestDmgByCol.length < nCol) {
      _nestDmgByCol = new Float32Array(nCol * 2);
      _nestThreatened = new Uint8Array(nCol * 2);
    }
    const nestDmgByCol = _nestDmgByCol;
    const nestThreatened = _nestThreatened;
    nestDmgByCol.fill(0, 0, nCol);
    nestThreatened.fill(0, 0, nCol);

    const hasNeutralCells = !!(S.world.neutralCells && S.world.neutralCells.size > 0);
    const colsM1 = cols - 1, rowsM1 = rows - 1;
    let totalBlocksAny = hasNeutralCells ? 1 : 0;
    if (!totalBlocksAny) {
      for (let ci = 0; ci < nCol; ci++) {
        if (S.colonies[ci].blockCells.size > 0) { totalBlocksAny = 1; break; }
      }
    }
    // 3A. Structure chewing: iterate ONLY active 2x2 pack cells whose 4x4 blockCoarseMask has enemy blocks!
    if (totalBlocksAny && structDmg > 0 && bg && bk) {
      const blockCoarse = typeof S.ensureBlockCoarse === 'function' ? S.ensureBlockCoarse() : null;
      const bcW = S._blockCoarseW || 0, bcH = S._blockCoarseH || 0;
      const bcWM1 = bcW - 1, bcHM1 = bcH - 1;
      for (let aci = 0; aci < _nActivePackCells; aci++) {
        const c = _activePackCells[aci];
        if (warCellSoldierMask[c] === 0) continue;
        const pcy = (c / pw) | 0;
        const pcx = c - pcy * pw;
        let bMask = -1;
        if (blockCoarse !== null) {
          const b4x = pcx >> 1, b4y = pcy >> 1;
          bMask = blockCoarse[(b4y < bcH ? b4y : bcHM1) * bcW + (b4x < bcW ? b4x : bcWM1)];
          if (bMask === 0) continue; // ZERO blocks near this 2x2 cell!
        }
        for (let r = warCellRunStart[c], rEnd = warCellRunEnd[c]; r < rEnd; r++) {
          const ci = warRunCol[r];
          if (ci < 31 && blockCoarse !== null && (bMask & ~(1 << ci)) === 0) continue; // only own blocks nearby!
          const col = S.colonies[ci];
          const ownerVal = col.index + 1;
          for (let k = warRunStart[r], kEnd = warRunEnd[r]; k < kEnd; k++) {
            if (warPackRole[k] !== 1) continue;
            const ax = warPackX[k], ay = warPackY[k];
            const gx = ax | 0, gy = ay | 0;
            let bestIdx = -1, bestD2 = Infinity, bestIsGate = false;
            let bestOwnerVal = 0;
            const ny0 = gy > 0 ? gy - 1 : 0, ny1 = gy < rowsM1 ? gy + 1 : rowsM1;
            const nx0 = gx > 0 ? gx - 1 : 0, nx1 = gx < colsM1 ? gx + 1 : colsM1;
            for (let ny = ny0; ny <= ny1; ny++) {
              const rowOff = ny * cols;
              const ddy = (ny + 0.5) - ay;
              const ddy2 = ddy * ddy;
              if (ddy2 > structR2) continue;
              for (let nx = nx0; nx <= nx1; nx++) {
                const idx = rowOff + nx;
                const bOwner = bg[idx];
                if (bOwner === ownerVal) continue;
                if (bOwner === 0 && !hasNeutralCells) continue;
                const bKind = bk[idx];
                if (bOwner === 0 && bKind !== 1 && bKind !== 2) continue;
                const ddx = (nx + 0.5) - ax;
                const d2 = ddx * ddx + ddy2;
                if (d2 > structR2) continue;
                const isGate = (bKind === 2);
                if (bestIdx === -1 || (isGate && !bestIsGate) || (isGate === bestIsGate && d2 < bestD2)) {
                  bestIdx = idx;
                  bestD2 = d2;
                  bestIsGate = isGate;
                  bestOwnerVal = bOwner;
                }
              }
            }
            if (bestIdx !== -1) {
              const ant = S.warAntRef[warPackWi[k]];
              if (!structDmgMap) structDmgMap = new Map();
              const prevD = structDmgMap.get(bestIdx) || 0;
              structDmgMap.set(bestIdx, Math.min(structDmg * 5, prevD + structDmg));
              ant.damageDealt = (ant.damageDealt || 0) + structDmg;
              const kb = bk[bestIdx];
              if (kb === 1 || kb === 2) ant._hitSolidTick = hashTick;
              if (bestOwnerVal > 0) {
                const targetCol = S.colonies[bestOwnerVal - 1];
                if (targetCol) {
                  triggerAggro(targetCol, col);
                  targetCol.lastThreatAngle = Math.atan2(ay - targetCol.home.y, ax - targetCol.home.x);
                  threatBinUpdate(targetCol, ax, ay);
                  raidChewerExposure(ant, targetCol);
                }
              }
            }
          }
        }
      }
    }
    // 3B. Nest threat & siege: spatial-inverted via 2x2 packed CSR around each colony's home!
    const nestPackRad = Math.max(1, Math.ceil(nestSafeR / WAR_PACK_CELL));
    for (let cj = 0; cj < nCol; cj++) {
      const ec = S.colonies[cj];
      const hx = ec.home.x, hy = ec.home.y;
      let pcx = (hx * invPackCell) | 0; if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
      let pcy = (hy * invPackCell) | 0; if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
      const px0 = pcx > nestPackRad ? pcx - nestPackRad : 0;
      const px1 = pcx + nestPackRad < pwM1 ? pcx + nestPackRad : pwM1;
      const py0 = pcy > nestPackRad ? pcy - nestPackRad : 0;
      const py1 = pcy + nestPackRad < phM1 ? pcy + nestPackRad : phM1;
      const enemySolMask = cj < 31 ? ~(1 << cj) : -1;
      for (let py = py0; py <= py1; py++) {
        const pRow = py * pw;
        for (let px = px0; px <= px1; px++) {
          const c = pRow + px;
          if ((warCellSoldierMask[c] & enemySolMask) === 0) continue;
          for (let r = warCellRunStart[c], rEnd = warCellRunEnd[c]; r < rEnd; r++) {
            const ci = warRunCol[r];
            if (ci === cj) continue;
            const col = S.colonies[ci];
            const ownerVal = col.index + 1;
            for (let k = warRunStart[r], kEnd = warRunEnd[r]; k < kEnd; k++) {
              if (warPackRole[k] !== 1) continue;
              const ax = warPackX[k], ay = warPackY[k];
              const sdx = hx - ax, sdy = hy - ay;
              const sd2 = sdx * sdx + sdy * sdy;
              if (sd2 <= nestSafeR2) {
                nestThreatened[cj] = 1;
                if (structDmg > 0 && sd2 <= nestR2) {
                  const ant = S.warAntRef[warPackWi[k]];
                  if (ant._hitSolidTick !== hashTick && !S.segmentHitsSolidForAnt(ax, ay, hx, hy, ownerVal)) {
                    nestDmgByCol[cj] += structDmg;
                    ant.damageDealt = (ant.damageDealt || 0) + structDmg;
                    triggerAggro(ec, col);
                    ec.lastThreatAngle = Math.atan2(ay - hy, ax - hx);
                    threatBinUpdate(ec, ax, ay);
                    ec._defUnderFireDmg = (ec._defUnderFireDmg || 0) + structDmg;
                  }
                }
              }
            }
          }
        }
      }
    }

    // Apply capped nest core DPS & nest HP regen when safe and fed
    const nestRegenRate = Math.max(0, S.CFG.sim.nestHpRegen !== undefined ? S.CFG.sim.nestHpRegen : 1.5);
    for (let cj = 0; cj < nCol; cj++) {
      const col = S.colonies[cj];
      col._nestThreatened = !!nestThreatened[cj];
      if (nestDmgByCol[cj] > 0) {
        const capped = Math.min(nestDmgByCol[cj], nestDpsCap * dt);
        col.nestHp = Math.max(0, col.nestHp - capped);
      } else if (!nestThreatened[cj] && col.nestHp > 0 && col.nestHp < col.maxNestHp && col.foodBank > 0 && nestRegenRate > 0) {
        col.nestHp = Math.min(col.maxNestHp, col.nestHp + nestRegenRate * dt);
      }
    }

    // 4. Apply pooled melee damage (weakest-first via zero-alloc CSR linked lists), out-of-contact regen, & prune dead ants
    const helpDepAmt = Math.max(0, S.CFG.sim.helpDeposit ?? 200);
    if (_grpMemHead.length < numGroups) {
      let sz = _grpMemHead.length;
      while (sz < numGroups) sz *= 2;
      _grpMemHead = new Int32Array(sz);
    }
    if (_grpMemNext.length < wi) {
      let sz = _grpMemNext.length;
      while (sz < wi) sz *= 2;
      _grpMemNext = new Int32Array(sz);
    }
    _damagedGrpList.length = 0;
    for (let g = 0; g < numGroups; g++) {
      if (grpInDmg[g] > 0) {
        _grpMemHead[g] = -1;
        _damagedGrpList.push(g);
      }
    }
    const damagedGroupCount = _damagedGrpList.length;
    if (damagedGroupCount > 0) {
      for (let i = 0; i < wi; i++) {
        const g = warAntGrp[i];
        if (grpInDmg[g] > 0) {
          _grpMemNext[i] = _grpMemHead[g];
          _grpMemHead[g] = i;
        }
      }
      const riActive = riEnabled();
      const ri24b = riActive ? riCfg() : null;
      const ufR = (ri24b && ri24b.defUnderFireR !== undefined) ? ri24b.defUnderFireR : 16.0;
      const ufR2 = ufR * ufR;
      for (let di = 0; di < damagedGroupCount; di++) {
        const g = _damagedGrpList[di];
        _grpSortBuf.length = 0;
        for (let m = _grpMemHead[g]; m !== -1; m = _grpMemNext[m]) {
          _grpSortBuf.push(m);
        }
        let mLen = _grpSortBuf.length;
        let rem = grpInDmg[g];
        // Exact weakest-first selection reading ONLY flat warHp[] / warId[] typed arrays (zero warAntRef pointer chases!)
        while (rem > 1e-7 && mLen > 0) {
          let bestPos = 0;
          let idx = _grpSortBuf[0];
          if (mLen > 1) {
            let bestHp = warHp[idx], bestId = warId[idx];
            for (let ii = 1; ii < mLen; ii++) {
              const candIdx = _grpSortBuf[ii];
              const cHp = warHp[candIdx];
              if (cHp < bestHp || (cHp === bestHp && warId[candIdx] < bestId)) {
                bestHp = cHp; bestId = warId[candIdx]; bestPos = ii; idx = candIdx;
              }
            }
            mLen--;
            if (bestPos !== mLen) _grpSortBuf[bestPos] = _grpSortBuf[mLen];
          } else {
            mLen = 0;
          }
          const ant = S.warAntRef[idx];
          const take = ant.hp < rem ? ant.hp : rem;
          ant.hp -= take;
          warHp[idx] = ant.hp;
          ant.damageTaken = (ant.damageTaken || 0) + take;
          rem -= take;
          const victimCi = S.warCol[idx];
          if (ant.hp <= 0) _colHasDead[victimCi] = 1;
          const victimCol = S.colonies[victimCi];
          victimCol.damageTaken = (victimCol.damageTaken || 0) + take;
          if (take > 0 && riActive) {
            const vhx = victimCol.home.x - ant.x, vhy = victimCol.home.y - ant.y;
            if (vhx * vhx + vhy * vhy <= ufR2) {
              victimCol._defUnderFireDmg = (victimCol._defUnderFireDmg || 0) + take;
            }
          }
          if (warAlarmReady[idx] <= nowSimT && alarmDepAmt > 0) {
            S.depositAlarmPulse(victimCol, S.warX[idx], S.warY[idx], alarmDepAmt);
            const nextAl = nowSimT + alarmCd;
            warAlarmReady[idx] = nextAl;
            ant._alarmReadyAt = nextAl;
          }
          if (ant.role === 'soldier' && take > 0 && helpDepAmt > 0) {
            S.depositHelpPulse(victimCol, S.warX[idx], S.warY[idx], helpDepAmt);
          }
        }
      }
    }
    if (hpRegen > 0 && _nRegenAnts > 0) {
      const regenGain = hpRegen * dt;
      for (let ri = 0; ri < _nRegenAnts; ri++) {
        const i = _regenAnts[ri];
        const g = warAntGrp[i];
        if (grpInDmg[g] <= 0 && grpContactedBySoldiers[g] === 0 && S.colonies[S.warCol[i]].foodBank > 0) {
          const curHp = warHp[i];
          if (curHp < maxAntHp) {
            const nh = curHp + regenGain;
            const clamped = nh < maxAntHp ? nh : maxAntHp;
            warHp[i] = clamped;
            S.warAntRef[i].hp = clamped;
          }
        }
      }
    }
    S._lastPoolCombatStats.groups = numGroups;
    S._lastPoolCombatStats.contactPairs = uniquePairCount;
    S._lastPoolCombatStats.damagedGroups = damagedGroupCount;

    const aggrKill = Math.max(0, S.CFG.sim.aggressionGain ?? 0.08);
    const aggrCont = Math.max(0, S.CFG.sim.aggressionGainContested ?? 0.06);
    const backoffDur = Math.max(1.0, S.CFG.sim.foodContentionBackoff ?? 15.0);
    const kr2 = (engR + 1.5) * (engR + 1.5);
    const killerMaxD2 = (engR + 3.0) * (engR + 3.0);
    const killPackRad = Math.max(1, Math.ceil((engR + 3.0) / WAR_PACK_CELL));
    const riOnKill = riEnabled();
    const ri24k = riOnKill ? riCfg() : null;
    const tkR = ri24k && ri24k.defTurretKillR !== undefined ? ri24k.defTurretKillR : 14.0;
    const tkR2 = tkR * tkR;
    for (let ci = 0; ci < nCol; ci++) {
      if (_colHasDead[ci] === 0) continue;
      const col = S.colonies[ci];
      const ants = col.ants;
      const killEnemyMask = ci < 31 ? ~(1 << ci) : -1;
      const wiBase = col._wiStart;
      const canUseWarHp = (col._wiEnd - wiBase === ants.length);
      for (let ai = ants.length - 1; ai >= 0; ai--) {
        if (canUseWarHp && warHp[wiBase + ai] > 0) continue;
        const ant = ants[ai];
        if (ant.hp <= 0) {
          ant._dead = true;
          if (ant._wi >= 0 && ant._wi < wi) warAlive[ant._wi] = 0;
          ant.combatTarget = null;
          if (col.activeBuilder === ant) col.activeBuilder = null;
          if (col.activeWallBuilder === ant) {
            if (ant.building && S.canPlaceBlock(col, ant.building.x, ant.building.y, 1)) {
              col.pendingWallTarget = { x: ant.building.x, y: ant.building.y, kind: 1 };
            }
            col.activeWallBuilder = null;
          }
          // O(1) swap-remove (reverse loop guarantees lastIdx was already visited)
          const lastIdx = ants.length - 1;
          if (ai !== lastIdx) ants[ai] = ants[lastIdx];
          ants.pop();
          if (col._cntRoleLen !== undefined && col._cntRoleTick === hashTick) {
            col._cntRoleLen--;
            if (ant.role === 'soldier') col._cntSoldiers--;
            else if (ant.role === 'healer') col._cntHealers--;
            else if (ant.role === 'archer') col._cntArchers--;
          }
          col.combatDeaths = (col.combatDeaths || 0) + 1;
          if (riOnKill) {
            for (let cj = 0; cj < nCol; cj++) {
              if (cj === ci) continue;
              const dc = S.colonies[cj];
              if (!dc || !dc._tech || !dc._tech.turrets || dc._tech.turrets.length === 0) continue;
              if (S.areColoniesAllied && S.areColoniesAllied(col, dc)) continue;
              const tss = dc._tech.turrets;
              for (let ti = 0; ti < tss.length; ti++) {
                const tdx = tss[ti].x - ant.x, tdy = tss[ti].y - ant.y;
                if (tdx * tdx + tdy * tdy <= tkR2) {
                  dc._defTurretKills = (dc._defTurretKills || 0) + 1;
                  break;
                }
              }
            }
          }
          {
            let pcx = (ant.x * invPackCell) | 0; if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
            let pcy = (ant.y * invPackCell) | 0; if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
            const px0 = pcx > killPackRad ? pcx - killPackRad : 0;
            const px1 = pcx + killPackRad < pwM1 ? pcx + killPackRad : pwM1;
            const py0 = pcy > killPackRad ? pcy - killPackRad : 0;
            const py1 = pcy + killPackRad < phM1 ? pcy + killPackRad : phM1;
            if (helpDepAmt > 0) _killNotifiedCols.clear();
            let bestKiller = null, bestKillerD2 = killerMaxD2;
            for (let py = py0; py <= py1; py++) {
              const pRow = py * pw;
              for (let px = px0; px <= px1; px++) {
                const c = pRow + px;
                if ((warCellSoldierMask[c] & killEnemyMask) === 0) continue;
                for (let r = warCellRunStart[c], rEnd = warCellRunEnd[c]; r < rEnd; r++) {
                  const kc = warRunCol[r];
                  if (kc === ci) continue;
                  for (let k = warRunStart[r], kEnd = warRunEnd[r]; k < kEnd; k++) {
                    if (warPackRole[k] !== 1) continue;
                    const kdx = warPackX[k] - ant.x, kdy = warPackY[k] - ant.y;
                    const kd2 = kdx * kdx + kdy * kdy;
                    if (kd2 < bestKillerD2) {
                      const kwi = warPackWi[k];
                      if (warAlive[kwi]) {
                        const ka = S.warAntRef[kwi];
                        if (ka && !ka._dead) { bestKillerD2 = kd2; bestKiller = ka; }
                      }
                    }
                    if (helpDepAmt > 0 && kd2 <= kr2) {
                      if (!_killNotifiedCols.has(kc)) {
                        _killNotifiedCols.add(kc);
                        S.depositHelpPulse(S.colonies[kc], ant.x, ant.y, helpDepAmt);
                      }
                    }
                  }
                }
              }
            }
            if (bestKiller) bestKiller.kills = (bestKiller.kills || 0) + 1;
          }
          for (let f = 0; f < nF; f++) {
            const fd = foods[f];
            const fdx = ant.x - fd.x, fdy = ant.y - fd.y;
            if (fdx * fdx + fdy * fdy <= foodContendR2) {
              fd.totalDeaths = (fd.totalDeaths || 0) + 1;
              if (nowSimT - (fd._lastClashRecord || -999) >= 0.5) {
                fd._lastClashRecord = nowSimT;
                if (!fd.clashTimes) fd.clashTimes = [];
                fd.clashTimes.push(nowSimT);
                if (fd.clashTimes.length >= skirmishMinClashes) {
                  fd.skirmishUntil = Math.max(fd.skirmishUntil || 0, nowSimT + skirmishExp);
                  fd.skirmishActive = true;
                }
              }
              fd.contestedUntil = Math.max(fd.contestedUntil || 0, nowSimT + backoffDur);
              if (!fd.backoffUntil) fd.backoffUntil = {};
              fd.backoffUntil[col.id] = nowSimT + backoffDur;
              fd.contestedDeaths = (fd.contestedDeaths || 0) + 1;
              if (!fd.contestedDeathsByCol) fd.contestedDeathsByCol = {};
              fd.contestedDeathsByCol[col.id] = (fd.contestedDeathsByCol[col.id] || 0) + 1;
              addColonyAggression(col, aggrKill);
              if (fd.contestedBy && fd.contestedBy.length >= 2) {
                addColonyAggression(col, aggrCont);
              }
              break;
            }
          }
        }
      }
    }

    // 5. Check enemy structures inside each colony's own defend zone (bbox early-reject)
    if (bk) {
      for (let ci = 0; ci < nCol; ci++) {
        const col = S.colonies[ci];
        const hx = col.home.x, hy = col.home.y;
        const defR = col._defendR;
        const defR2 = col._defendR2;
        for (let cj = 0; cj < nCol; cj++) {
          if (cj === ci) continue;
          const ec = S.colonies[cj];
          if (ec.blockCells.size === 0) continue;
          if (hx + defR < ec._structMinX || hx - defR > ec._structMaxX + 1 ||
              hy + defR < ec._structMinY || hy - defR > ec._structMaxY + 1) continue;
          for (const idx of ec.blockCells) {
            const sx = (idx % cols) + 0.5;
            const sy = ((idx / cols) | 0) + 0.5;
            const dx = sx - hx, dy = sy - hy;
            if (dx * dx + dy * dy <= defR2) {
              triggerAggro(col, ec);
              if (!col._defendEnemyStructs) col._defendEnemyStructs = [];
              col._defendEnemyStructs.push({ x: sx, y: sy, isGate: bk[idx] === 2 });
              col.lastThreatAngle = Math.atan2(dy, dx);
              // Phase 1: enemy structures inside our defend zone = border contact.
              threatBinUpdate(col, sx, sy);
            }
          }
        }
      }
    }
    S._perf.warClusterMs += performance.now() - _tWc0;
    return structDmgMap;
  }
  S.stepWarClusterAndCombat = stepWarClusterAndCombat;

  function stepWarSingleColonyRegen(dt, maxAntHp, hpRegen) {
    const gain = hpRegen * dt;
    const nestRegenRate = Math.max(0, S.CFG.sim.nestHpRegen !== undefined ? S.CFG.sim.nestHpRegen : 1.5);
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const col = S.colonies[ci];
      col._nestThreatened = false;
      if (col.nestHp > 0 && col.nestHp < col.maxNestHp && col.foodBank > 0 && nestRegenRate > 0) {
        col.nestHp = Math.min(col.maxNestHp, col.nestHp + nestRegenRate * dt);
      }
      const ants = col.ants;
      for (let ai = 0; ai < ants.length; ai++) {
        const ant = ants[ai];
        const antCap = ant._maxHp || maxAntHp; // cost-scaled per-ant HP ceiling
        if (gain > 0 && ant.hp < antCap) ant.hp = Math.min(antCap, ant.hp + gain);
        if (ant.alarmCooldown > 0) ant.alarmCooldown = Math.max(0, ant.alarmCooldown - dt);
        ant.combatTarget = null;
        ant.chaseOrigin = null;
        ant.chaseTime = 0;
        ant.leashRetreatTimer = 0;
        ant.steeringToEnemy = false;
      }
    }
    S._lastPoolCombatStats.groups = 0;
    S._lastPoolCombatStats.contactPairs = 0;
    S._lastPoolCombatStats.damagedGroups = 0;
  }
  S.stepWarSingleColonyRegen = stepWarSingleColonyRegen;

  function stepWarTargeting(dt, cols, rows, warOn, engR, chaseTimeout, targetCooldown, maxAntHp, structDmgMap, idleParity) {
    if (idleParity === undefined) idleParity = -1;
    const _tWt0 = performance.now();
    const nCol = S.colonies.length;
    if (warOn && nCol >= 2) {
      const bkHub = S.world.blockKind;
      for (let ci = 0; ci < nCol; ci++) {
        const c = S.colonies[ci];
        const sz = c.blockCells ? c.blockCells.size : 0;
        if (c._hubPtsVer === S._blockGridVer && c._hubPtsCount === sz && c._hubPtsCols === cols) continue;
        let pts = null;
        if (bkHub && sz > 0) {
          for (const idx of c.blockCells) {
            if (bkHub[idx] === 3) {
              if (!pts) pts = [];
              pts.push({ x: (idx % cols) + 0.5, y: ((idx / cols) | 0) + 0.5 });
            }
          }
        }
        c._hubPts = pts;
        c._hubPtsCount = sz;
        c._hubPtsCols = cols;
        c._hubPtsVer = S._blockGridVer;
      }
    }
    const chaseLeashR = Math.max(4.0, S.CFG.sim.chaseLeashRadius ?? 18.0);
    const chaseLeashR2 = chaseLeashR * chaseLeashR;
    const enemySafeR = Math.max(0, S.CFG.sim.enemyHomeSafeRadius ?? 12.0);
    const enemySafeR2 = enemySafeR * enemySafeR;
    const maxGuardChaseR = Math.max(4.0, (S.CFG.sim.guardNodeRadius ?? 4.5) * 2.0);
    const maxGuardChaseR2 = maxGuardChaseR * maxGuardChaseR;
    const selfDefR2 = (engR * 1.5) * (engR * 1.5);
    const adjSiegeRange = Math.max(24, (S.CFG.sim.wallRingRadius || 11) * 2 + 6);
    const adjSiegeRange2 = adjSiegeRange * adjSiegeRange;
    const aggrDecay = Math.max(0, S.CFG.sim.aggressionDecay ?? 0.005);
    const starveOn = !!(warOn && S.CFG.sim.starveInvasionEnabled && nCol >= 2);
    const starveThresh = getStarveBankThreshold();
    const raidAggrMin = S.clampNum(S.CFG.sim.raidAggrMin ?? 0.85, 0.05, 1.0);
    const raidAggrBonus = Math.max(0, S.CFG.sim.raidAggrBonus ?? 80);
    const pAggroR = Math.max(1.5, S.CFG.sim.personalAggroRadius ?? 5.0);
    const pAggroR2 = pAggroR * pAggroR;
    const pStructLeashR = pAggroR * 2.0;
    const pStructLeashR2 = pStructLeashR * pStructLeashR;
    const pKeepR2 = (pAggroR * 1.8) * (pAggroR * 1.8);
    const helpCallR = Math.max(2.0, S.CFG.sim.helpCallRadius ?? 12.0);
    const helpFollowDur = Math.max(1.0, S.CFG.sim.helpFollowTime ?? 8.0);
    const canScanWarHash = !!(warOn && nCol >= 2 && S.warPackW > 0 && S.warPackH > 0 && S.warGridW > 0 && S.warGridH > 0);
    const pSearchCells = Math.max(1, Math.ceil(pStructLeashR / WAR_CELL));
    const invWarCell = 1 / WAR_CELL;
    const gw = S.warGridW, gh = S.warGridH, gwM1 = gw - 1, ghM1 = gh - 1;
    const nodeEngR = Math.max(pAggroR, 8.0);
    const nodeEngR2 = nodeEngR * nodeEngR;
    const wiCount = S.warCount || 0;
    const obsThresh = S.CFG.sim.obstacleThreshold;
    const bakedSmoke = typeof S.ensureBakedSmoke === 'function' ? S.ensureBakedSmoke() : null;
    const warInSmoke = S.warInSmoke;
    if (S._warSmokeVer !== S._blockGridVer) {
      warInSmoke.fill(-1, 0, wiCount);
      S._warSmokeVer = S._blockGridVer;
    }
    // Flatten all active colony safe-zone centers (homes + hubs) once per tick for O(1) lazy bitmask lookup
    let safePtCount = 0;
    const useSafeBitmask = (enemySafeR2 > 0 && nCol <= 31 && wiCount > 0);
    if (useSafeBitmask) {
      for (let ci = 0; ci < nCol; ci++) {
        const ec = S.colonies[ci];
        if (ec.ants.length === 0) continue;
        const hubs = ec._hubPts;
        const need = safePtCount + 1 + (hubs ? hubs.length : 0);
        if (need > _safePtX.length) {
          const ns = Math.max(need, _safePtX.length * 2);
          const nx = new Float32Array(ns); nx.set(_safePtX); _safePtX = nx;
          const ny = new Float32Array(ns); ny.set(_safePtY); _safePtY = ny;
          const nc = new Int16Array(ns); nc.set(_safePtCol); _safePtCol = nc;
        }
        _safePtX[safePtCount] = ec.home.x;
        _safePtY[safePtCount] = ec.home.y;
        _safePtCol[safePtCount] = ci;
        safePtCount++;
        if (hubs) {
          for (let hi = 0; hi < hubs.length; hi++) {
            _safePtX[safePtCount] = hubs[hi].x;
            _safePtY[safePtCount] = hubs[hi].y;
            _safePtCol[safePtCount] = ci;
            safePtCount++;
          }
        }
      }
      _warSafeMask.fill(-1, 0, wiCount);
    }
    function isWarAntInEnemySafe(col, ci, j, ex, ey) {
      if (enemySafeR2 <= 0) return false;
      if (!useSafeBitmask || j < 0 || j >= wiCount) {
        return isPointInEnemySafeZone(col, ex, ey, enemySafeR2);
      }
      let m = _warSafeMask[j];
      if (m === -1) {
        m = 0;
        for (let si = 0; si < safePtCount; si++) {
          const sdx = ex - _safePtX[si], sdy = ey - _safePtY[si];
          if (sdx * sdx + sdy * sdy <= enemySafeR2) {
            m |= (1 << _safePtCol[si]);
          }
        }
        _warSafeMask[j] = m;
      }
      return (m & ~(1 << ci)) !== 0;
    }

    for (let ci = 0; ci < nCol; ci++) {
      const col = S.colonies[ci];
      col._aggroEnemies = null;
      col._adjacentSiegeTarget = null;
      if (warOn && nCol >= 2) {
        let bestAdj = null, bestAdjD2 = Infinity;
        for (let cj = 0; cj < nCol; cj++) {
          if (cj === ci) continue;
          const ec = S.colonies[cj];
          if (S.areColoniesAllied(col, ec)) continue;
          if (getAggroRemaining(col, ec) > 0) {
            if (!col._aggroEnemies) col._aggroEnemies = [];
            col._aggroEnemies.push(ec);
            const adx = ec.home.x - col.home.x, ady = ec.home.y - col.home.y;
            const ad2 = adx * adx + ady * ady;
            if (ad2 <= adjSiegeRange2 && ad2 < bestAdjD2) {
              bestAdjD2 = ad2;
              bestAdj = ec;
            }
          }
        }
        col._adjacentSiegeTarget = bestAdj;
      }
      const ants = col.ants;
      const nA = ants.length;

      // proj_mortar (Acid Mortar): while a raid is active, the colony with the
      // tech forward-deploys up to maxMortarsPerColony field mortars near the
      // objective. Cadenced per raid (raidMortarInterval), not per frame.
      if (col.raidState && typeof S.deployMortar === 'function'
          && typeof S.isTechUnlocked === 'function' && S.isTechUnlocked(col, 'proj_mortar')) {
        const ri = riCfg() || {};
        const interval = ri.raidMortarInterval !== undefined ? ri.raidMortarInterval : 5.0;
        col._raidMortarT = (col._raidMortarT || 0) - dt;
        if (col._raidMortarT <= 0) {
          col._raidMortarT = interval;
          const oi = col.raidState.objectiveX, oj = col.raidState.objectiveY;
          if (oi !== null && oi !== undefined && oj !== null && oj !== undefined) {
            // Spread deployment: deterministic jitter per colony so multiple raiders
            // don't stack mortars on the exact same cell.
            const jit = (col.index * 2.3) % 1;
            S.deployMortar(col,
              oi + (jit - 0.5) * 4.0,
              oj + ((col.index * 1.7) % 1 - 0.5) * 4.0);
          }
        }
      } else {
        col._raidMortarT = 0;
      }

      col.simTime = (col.simTime || 0) + dt;
      col.popSampleTimer = (col.popSampleTimer || 0) + dt;
      if (!col.popHistory) col.popHistory = [];
      if (col.popHistory.length === 0 || col.popSampleTimer >= 5.0) {
        col.popSampleTimer = 0;
        col.popHistory.push({ t: col.simTime, n: nA });
        while (col.popHistory.length > 14 && (col.simTime - col.popHistory[0].t) > 65.0) {
          col.popHistory.shift();
        }
        // FEATURE 4c: population record — only announce when beating the WORLD record
        if (nA > (col._popRecord || 0)) {
          col._popRecord = nA;
          // Check world record
          if (!S.world._worldPopRecord) S.world._worldPopRecord = 0;
          if (nA > S.world._worldPopRecord && nA >= 25) {
            S.world._worldPopRecord = nA;
            // Throttle: one world-record event per 60 sim-s
            if (S.worldSimTime - (S.world._lastWorldPopEvent || -999) >= 60.0) {
              S.world._lastWorldPopEvent = S.worldSimTime;
              S.pushLiveEvent(col.name + ' set a new world population record (' + nA + ')', S.colColorOf(col), 'pop');
            }
          }
        }
      }
      if (col.raidCooldown > 0) col.raidCooldown = Math.max(0, col.raidCooldown - dt);
      col.raidGraceRemaining = 0;
      if ((col.aggression || 0) > 0 && aggrDecay > 0) {
        col.aggression = Math.max(0, col.aggression - aggrDecay * dt);
      }

      const curAggr = S.clampNum(col.aggression || 0, 0, 1);
      const readiness = getRaidReadiness(col);
      col._raidReadiness = readiness;
      col._raidTargetCol = null;
      if (!starveOn) {
        if (col.raidState) endColonyRaid(col, false);
      } else if (col.raidState) {
        col.raidState.remaining -= dt;
        col.raidState.elapsed += dt;
        raidMobilizeMaintenance(col); // spec §6: track mobilizedHp for the defense pulse
        const tCol = S.findLivingColonyById(col.raidState.targetId);
        const starveSatisfied = (col.raidState.reason !== 'aggression' && col.foodBank >= starveThresh);
        if (!tCol || col.raidState.remaining <= 0 || starveSatisfied) {
          endColonyRaid(col, true);
        } else if (col._nestThreatened) {
          // Local defense recall only: raiders near home peel off to defend, while distant raiders continue their raid without telepathic snap-back.
          col._raidTargetCol = tCol;
          const raidRecallR = (col._defendR || 10) + 14.0;
          const raidRecallR2 = raidRecallR * raidRecallR;
          for (let ai = 0; ai < nA; ai++) {
            const a = ants[ai];
            if (!a.raiding) continue;
            const rdx = a.x - col.home.x, rdy = a.y - col.home.y;
            if (rdx * rdx + rdy * rdy <= raidRecallR2) a.raiding = false;
          }
        } else {
          col._raidTargetCol = tCol;
          const raiderRetreatHp = maxAntHp * S.clampNum(0.35 * (col.tactics ? col.tactics.biases.riskToleranceMult : 1.0), 0.10, 0.50);
          const raidMobR = (col._defendR || 10) + 14.0;
          const raidMobR2 = raidMobR * raidMobR;
          for (let ai = 0; ai < nA; ai++) {
            const a = ants[ai];
            if (a.role === 'soldier' && !a.building) {
              if (a.hp < raiderRetreatHp && !a.carrying) {
                a.raiding = false;
                if ((a.leashRetreatTimer || 0) <= 0) a.leashRetreatTimer = 3.0;
              } else if (!a.raiding && (a.leashRetreatTimer || 0) <= 0) {
                const rdx = a.x - col.home.x, rdy = a.y - col.home.y;
                if (rdx * rdx + rdy * rdy <= raidMobR2) a.raiding = true;
              }
            } else {
              a.raiding = false;
            }
            // Phase 2.3: per-ant LOCAL mid-raid re-evaluation (cadenced, O(1)).
            // Each raider decides alone from local attrition/loot/path state.
            if (a.raiding) raidAntReevaluate(col, a, dt);
          }
        }
      } else if (!col._nestThreatened && col.raidCooldown <= 0) {
        const popDeclining = isColonyPopDeclining30s(col);
        if (col.foodBank < starveThresh && popDeclining) {
          col.starveTimer = (col.starveTimer || 0) + dt;
        } else {
          col.starveTimer = Math.max(0, (col.starveTimer || 0) - dt * 2.0);
        }
        const starveTrigger = (col.foodBank < starveThresh && popDeclining && col.starveTimer >= 15.0) && readiness.hasStarveArmy;
        // aggression lever: high raidAggrMult lowers the raid trigger threshold
        const raidAggrEff = raidAggrMin / S.clampNum((col.tactics && S.CFG.sim.tacticsEnabled) ? col.tactics.biases.raidAggrMult : 1.0, 0.6, 1.5);
        const aggrCond = (curAggr >= raidAggrEff) || (curAggr > 0 && popDeclining && col.foodBank < starveThresh + curAggr * raidAggrBonus);
        const aggrTrigger = aggrCond && readiness.hasBankSurplus && readiness.hasArmyReady;
        if (starveTrigger || aggrTrigger) {
          const tCol = pickRaidTarget(col);
          if (tCol) {
            const reason = starveTrigger ? 'starve' : 'aggression';
            const bestRaidFarm = pickBestEnemyFarmForRaid(tCol, col.home.x, col.home.y);
            const raidTargetType = bestRaidFarm ? (bestRaidFarm.isBlack ? 'black_farm' : 'farm') : 'nest';
            // Stage-2 (spec §6): pick an objective INSIDE the victim (farm/lab/core)
            // and record the defender's combat strength at raid start for the
            // mobilized-HP-scaled survived_raid pulse.
            const obj = riEnabled() ? pickRaidObjective(col, tCol) : null;
            const defStrAtStart = riEnabled() ? colonyCombatStrength(tCol) : 0;
            col.raidState = {
              targetId: tCol.id,
              targetFarmId: bestRaidFarm ? bestRaidFarm.id : null,
              targetType: raidTargetType,
              objectiveType: obj ? obj.objectiveType : null,
              objectiveX: obj ? obj.objectiveX : null,
              objectiveY: obj ? obj.objectiveY : null,
              objectiveConfidence: obj ? obj.confidence : null,
              mobilizedHp: 0,
              defenderStrengthAtStart: defStrAtStart,
              remaining: Math.max(5, S.CFG.sim.raidDuration || 45),
              elapsed: 0,
              stolenTotal: 0,
              deliveredTotal: 0,
              trips: 0,
              startedAt: S.worldSimTime,
              reason,
              bankAtTrigger: +col.foodBank.toFixed(2),
              requiredBankAtTrigger: readiness.requiredBank,
              soldiersAtTrigger: readiness.soldiers,
              maxSoldiersAtTrigger: readiness.maxSoldiers,
              requiredSoldiersAtTrigger: starveTrigger ? readiness.requiredStarveSoldiers : readiness.requiredSoldiers,
              aggressionAtTrigger: +curAggr.toFixed(4)
            };
            col.lastRaidTrigger = {
              time: +S.worldSimTime.toFixed(2),
              reason,
              targetId: tCol.id,
              targetFarmId: bestRaidFarm ? bestRaidFarm.id : null,
              targetType: raidTargetType,
              foodBank: +col.foodBank.toFixed(2),
              requiredBank: readiness.requiredBank,
              soldiers: readiness.soldiers,
              maxSoldiers: readiness.maxSoldiers,
              requiredSoldiers: starveTrigger ? readiness.requiredStarveSoldiers : readiness.requiredSoldiers,
              aggression: +curAggr.toFixed(4)
            };
            col.raidCount = (col.raidCount || 0) + 1;
            col._raidTargetCol = tCol;
            // FEATURE 4c: announce only the START of a raid, one per raider+target pair.
            // Re-announcing the same ongoing raid (or a new raid on the same target) is noise.
            if (!col._raidAnnounced) col._raidAnnounced = new Map();
            if (!col._raidAnnounced.has(tCol.id)) {
              col._raidAnnounced.set(tCol.id, true);
              S.pushLiveEvent(col.name + ' began raiding ' + tCol.name, S.colColorOf(col), 'raid');
            }
            const raidMobR = (col._defendR || 10) + 14.0;
            const raidMobR2 = raidMobR * raidMobR;
            for (let ai = 0; ai < nA; ai++) {
              const a = ants[ai];
              if (a.role === 'soldier' && !a.building) {
                const rdx = a.x - col.home.x, rdy = a.y - col.home.y;
                if (rdx * rdx + rdy * rdy <= raidMobR2) {
                  a.raiding = true;
                  a.combatTarget = null;
                  a.chaseOrigin = null;
                  a.chaseTime = 0;
                  a.leashRetreatTimer = 0;
                }
              } else {
                a.raiding = false;
              }
            }
          }
        }
      }

      if (col._helpBeacons && col._helpBeacons.length > 0) {
        const cutoff = S.worldSimTime - helpFollowDur;
        for (let bi = col._helpBeacons.length - 1; bi >= 0; bi--) {
          if (col._helpBeacons[bi].time < cutoff) col._helpBeacons.splice(bi, 1);
        }
      }
      const helpBeacons = (col._helpBeacons && col._helpBeacons.length > 0) ? col._helpBeacons : null;
      // Precompute beacon enemy-safe-zone flag once per colony tick (instead of per soldier x per beacon!)
      if (helpBeacons) {
        for (let bi = 0; bi < helpBeacons.length; bi++) {
          const b = helpBeacons[bi];
          b._inEnemySafe = (!col._nestThreatened && isPointInEnemySafeZone(col, b.x, b.y, enemySafeR2));
        }
      }

      if (!warOn || nCol < 2) {
        for (let ai = 0; ai < nA; ai++) {
          const ant = ants[ai];
          ant.combatTarget = null;
          ant.chaseOrigin = null;
          ant.chaseTime = 0;
          ant.leashRetreatTimer = 0;
          ant.steeringToEnemy = false;
          ant.helpTarget = null;
          ant.helpTimer = 0;
        }
      } else {
        const alliedMask = ci < 31 ? S.warAlliedMask[ci] : 0;
        const enemyMask = ci < 31 ? ~((1 << ci) | alliedMask) : -1;
        if (wiCount > 0) _wtCache.fill(0, 0, wiCount);
        const nowSimT = S.worldSimTime;
        const pAggroStructR = pAggroR * 1.4;
        const iterList = (col._soldiers && col._roleListsTick === S._warHashTick) ? col._soldiers : ants;
        const nIter = iterList.length;
        for (let ai = 0; ai < nIter; ai++) {
          const ant = iterList[ai];
          if (ant._dead) continue;
          ant.steeringToEnemy = false;
          if (ant.leashRetreatTimer > 0) {
            const nl = ant.leashRetreatTimer - dt;
            ant.leashRetreatTimer = nl > 0 ? nl : 0;
          }
          if (ant.role !== 'soldier' || ant.building || ant.carrying || ant.raiding) {
            if (ant.combatTarget !== null) {
              ant.combatTarget = null;
              ant.chaseOrigin = null;
              ant.chaseTime = 0;
              ant.helpTarget = null;
              ant.helpTimer = 0;
            }
            continue;
          }
          const isHoldingGuard = !!(ant.guardRole && ant.guardState === 'guard' && ant.guardNode && ant.guardNode.amount > 0);
          const antCd = ant.targetCooldowns;
          let tgt = ant.combatTarget;
          if (tgt) {
            const tdx = tgt.x - ant.x, tdy = tgt.y - ant.y;
            const td2 = tdx * tdx + tdy * tdy;
            const tWi = tgt._wi;
            let defendExempt;
            if (tWi >= 0 && tWi < wiCount && S.warAntRef[tWi] === tgt) {
              const cf = _wtCache[tWi];
              if ((cf & 1) !== 0) {
                defendExempt = (cf & 2) !== 0;
              } else {
                defendExempt = isDefendZoneException(col, tgt);
                _wtCache[tWi] = cf | (defendExempt ? 3 : 1);
              }
            } else {
              defendExempt = isDefendZoneException(col, tgt);
            }
            let leashBroken = false;
            let leashReason = null;
            if (!defendExempt && !tgt._dead && tgt.hp > 0) {
              if (isHoldingGuard) {
                const gtx = tgt.x - ant.guardNode.x, gty = tgt.y - ant.guardNode.y;
                const gax = ant.x - ant.guardNode.x, gay = ant.y - ant.guardNode.y;
                if (gtx * gtx + gty * gty > maxGuardChaseR2 || gax * gax + gay * gay > maxGuardChaseR2) {
                  leashBroken = true;
                  leashReason = 'guard_radius';
                }
              } else {
                if (!ant.chaseOrigin) ant.chaseOrigin = { x: ant.x, y: ant.y };
                const odx = tgt.x - ant.chaseOrigin.x, ody = tgt.y - ant.chaseOrigin.y;
                const adx = ant.x - ant.chaseOrigin.x, ady = ant.y - ant.chaseOrigin.y;
                if (odx * odx + ody * ody > chaseLeashR2 || adx * adx + ady * ady > chaseLeashR2) {
                  leashBroken = true;
                  leashReason = 'chase_leash';
                } else if (isWarAntInEnemySafe(col, ci, (tWi >= 0 && tWi < wiCount && S.warAntRef[tWi] === tgt) ? tWi : -1, tgt.x, tgt.y)) {
                  leashBroken = true;
                  leashReason = 'enemy_home_safe';
                }
              }
            }
            if (leashBroken) {
              col.leashDisengages = (col.leashDisengages || 0) + 1;
              col.lastLeashDisengage = {
                time: +nowSimT.toFixed(2),
                antId: ant.id,
                reason: leashReason,
                distFromOrigin: ant.chaseOrigin ? +Math.sqrt((tgt.x - ant.chaseOrigin.x) ** 2 + (tgt.y - ant.chaseOrigin.y) ** 2).toFixed(2) : 0,
                distToTarget: +Math.sqrt(td2).toFixed(2)
              };
              addTargetCooldown(ant, tgt.id, nowSimT + targetCooldown);
              ant.combatTarget = null;
              ant.chaseOrigin = null;
              ant.chaseTime = 0;
              ant.helpTarget = null;
              ant.helpTimer = 0;
              ant.leashRetreatTimer = 3.0;
              tgt = null;
            } else {
              let inLeash = defendExempt || (td2 <= pKeepR2);
              if (!inLeash && td2 <= pStructLeashR2 && S.hasOwnStructureWithin(col, tgt.x, tgt.y, pAggroStructR)) {
                inLeash = true;
              }
              if (!inLeash && isHoldingGuard) {
                const gdx = tgt.x - ant.guardNode.x, gdy = tgt.y - ant.guardNode.y;
                if (gdx * gdx + gdy * gdy <= maxGuardChaseR2) inLeash = true;
              }
              if (!inLeash && col._contestedNodes) {
                for (let cni = 0; cni < col._contestedNodes.length; cni++) {
                  const cfd = col._contestedNodes[cni].fd;
                  const cdx = tgt.x - cfd.x, cdy = tgt.y - cfd.y;
                  if (cdx * cdx + cdy * cdy <= 196.0) { inLeash = true; break; }
                }
              }
              if (tgt._dead || tgt.hp <= 0 || !inLeash || (antCd !== null && isTargetOnCooldown(ant, tgt.id, nowSimT))) {
                ant.combatTarget = null;
                ant.chaseOrigin = null;
                ant.chaseTime = 0;
                tgt = null;
              } else if (td2 <= 1.0) {
                ant.chaseTime = 0;
              } else {
                ant.chaseTime += dt;
                if (ant.chaseTime >= chaseTimeout) {
                  addTargetCooldown(ant, tgt.id, nowSimT + targetCooldown);
                  ant.combatTarget = null;
                  ant.chaseOrigin = null;
                  ant.chaseTime = 0;
                  tgt = null;
                }
              }
            }
          }
          if (!tgt && canScanWarHash && (idleParity < 0 || (ant.id & 1) === idleParity)) {
            const ax = ant.x, ay = ant.y;
            let scx = (ax * invWarCell) | 0;
            if (scx < 0) scx = 0; else if (scx > gwM1) scx = gwM1;
            let scy = (ay * invWarCell) | 0;
            if (scy < 0) scy = 0; else if (scy > ghM1) scy = ghM1;
            if (ci >= 31 || pSearchCells > S.warRangeRad || (S.warBucketRangeMask[scy * gw + scx] & enemyMask) !== 0) {
              // O(1) EDT check upfront: when soldier is NOT near own structure, max search radius is pAggroR (5) instead of pStructLeashR (10) -> 4x smaller area!
              const antNearOwnStruct = S.hasOwnStructureWithin(col, ax, ay, pAggroR) ? 1 : 0;
              const maxR = antNearOwnStruct ? pStructLeashR : pAggroR;
              let bestT = null, bestTCol = null, bestD2 = (antNearOwnStruct ? pStructLeashR2 : pAggroR2) + 1e-6;
              const retreating = ant.leashRetreatTimer > 0;
              const smokeSearch = !!col._smokeSearchActive;
              const curAntCd = ant.targetCooldowns;
              const pw = S.warPackW, ph = S.warPackH, pwM1 = pw - 1, phM1 = ph - 1;
              const invPackCell = 1 / WAR_PACK_CELL;
              const warCellMask = S.warCellMask;
              const warCellRunStart = S.warCellRunStart, warCellRunEnd = S.warCellRunEnd;
              const warRunCol = S.warRunCol, warRunStart = S.warRunStart, warRunEnd = S.warRunEnd;
              const warPackX = S.warPackX, warPackY = S.warPackY, warPackWi = S.warPackWi;
              const warAlive = S.warAlive;
              let pcx = (ax * invPackCell) | 0;
              if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
              let pcy = (ay * invPackCell) | 0;
              if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
              const packRad = Math.max(1, Math.ceil(maxR * invPackCell));
              // Expanding Chebyshev rings (ring = 0, 1, ..., packRad): shrinks bestD2 immediately on nearby enemies!
              for (let ring = 0; ring <= packRad; ring++) {
                if (ring >= 2) {
                  const minRingD = (ring - 1) * WAR_PACK_CELL;
                  if (minRingD * minRingD >= bestD2) break;
                }
                const ry0 = pcy - ring, ry1 = pcy + ring;
                const rx0 = pcx - ring, rx1 = pcx + ring;
                const cy0 = ry0 > 0 ? ry0 : 0, cy1 = ry1 < phM1 ? ry1 : phM1;
                const cx0 = rx0 > 0 ? rx0 : 0, cx1 = rx1 < pwM1 ? rx1 : pwM1;
                for (let py = cy0; py <= cy1; py++) {
                  const pMinY = py * WAR_PACK_CELL, pMaxY = pMinY + WAR_PACK_CELL;
                  const bdy = ay < pMinY ? (pMinY - ay) : (ay > pMaxY ? (ay - pMaxY) : 0);
                  const bdy2 = bdy * bdy;
                  if (bdy2 >= bestD2) continue;
                  const pRow = py * pw;
                  const isEdgeRow = (py === ry0 || py === ry1);
                  const stepX = (ring > 0 && !isEdgeRow) ? (rx1 - rx0) : 1;
                  const startX = isEdgeRow ? cx0 : (rx0 >= 0 ? rx0 : rx1);
                  for (let px = startX; px <= cx1; px += stepX) {
                    if (px < 0) continue;
                    const c = pRow + px;
                    if ((warCellMask[c] & enemyMask) === 0) continue;
                    const pMinX = px * WAR_PACK_CELL, pMaxX = pMinX + WAR_PACK_CELL;
                    const bdx = ax < pMinX ? (pMinX - ax) : (ax > pMaxX ? (ax - pMaxX) : 0);
                    if (bdx * bdx + bdy2 >= bestD2) continue;
                    for (let r = warCellRunStart[c], rEnd = warCellRunEnd[c]; r < rEnd; r++) {
                      const eci = warRunCol[r];
                      if (eci === ci) continue;
                      if (eci < 31 ? (((alliedMask >>> eci) & 1) !== 0) : S.areColoniesAllied(col, S.colonies[eci])) continue;
                      for (let k = warRunStart[r], kEnd = warRunEnd[r]; k < kEnd; k++) {
                        const ex = warPackX[k], ey = warPackY[k];
                        const dx = ex - ax, dy = ey - ay;
                        const d2 = dx * dx + dy * dy;
                        if (d2 >= bestD2) continue;
                        const j = warPackWi[k];
                        if (warAlive[j] === 0) continue;
                        if (d2 > pAggroR2) {
                          let eNearS;
                          const cfS = _wtCache[j];
                          if ((cfS & 4) !== 0) {
                            eNearS = (cfS & 8) !== 0;
                          } else {
                            eNearS = S.hasOwnStructureWithin(col, ex, ey, pAggroR);
                            _wtCache[j] = cfS | (eNearS ? 12 : 4);
                          }
                          if (!eNearS) continue;
                        }
                        if (!smokeSearch) {
                          let inSm = warInSmoke[j];
                          if (inSm === -1) {
                            const sxi = ex | 0, syi = ey | 0;
                            const sv = (bakedSmoke && sxi >= 0 && syi >= 0 && sxi < cols && syi < rows)
                              ? bakedSmoke[syi * cols + sxi]
                              : S.smokeAt(ex, ey);
                            inSm = sv > obsThresh ? 1 : 0;
                            warInSmoke[j] = inSm;
                          }
                          if (inSm === 1) continue;
                        }
                        if (curAntCd !== null && isTargetOnCooldown(ant, S.warId[j], nowSimT)) continue;
                        let eDefend;
                        const cfD = _wtCache[j];
                        if ((cfD & 1) !== 0) {
                          eDefend = (cfD & 2) !== 0;
                        } else {
                          eDefend = isDefendZoneExceptionXY(col, ex, ey);
                          _wtCache[j] = cfD | (eDefend ? 3 : 1);
                        }
                        if (retreating && !eDefend && d2 > selfDefR2) continue;
                        if (!eDefend && !isHoldingGuard && isWarAntInEnemySafe(col, ci, j, ex, ey)) continue;
                        const e = S.warAntRef[j];
                        if (e._dead || e.hp <= 0) { warAlive[j] = 0; continue; }
                        bestD2 = d2; bestT = e; bestTCol = S.colonies[eci];
                      }
                    }
                  }
                }
              }
              if (bestT && bestTCol) {
                triggerAggro(col, bestTCol);
                if (!col._aggroEnemies) col._aggroEnemies = [bestTCol];
                ant.combatTarget = bestT;
                if (ant.chaseOrigin) { ant.chaseOrigin.x = ax; ant.chaseOrigin.y = ay; }
                else ant.chaseOrigin = { x: ax, y: ay };
                ant.chaseTime = 0;
                ant.leashRetreatTimer = 0;
                ant.helpTarget = null;
                ant.helpTimer = 0;
                tgt = bestT;
              }
            }
          }
          // Local nest-priority & local farm-defense target acquisition (respects no-telepathy)
          if (!tgt && ant.leashRetreatTimer <= 0) {
            const nestDefR = (col._defendR || 10) + 12.0;
            const dHome2 = (ant.x - col.home.x) ** 2 + (ant.y - col.home.y) ** 2;
            const nearNestForPriority = col._nestThreatened && (dHome2 <= nestDefR * nestDefR);
            if (nearNestForPriority && col._intruders && col._intruders.length > 0) {
              // Nest threat wins over farm threats for nearby soldiers
              let bestN = null, bestND2 = Infinity;
              for (let ii = 0; ii < col._intruders.length; ii++) {
                const e = col._intruders[ii];
                if (e._dead || e.hp <= 0) continue;
                const ehx = e.x - col.home.x, ehy = e.y - col.home.y;
                if (ehx * ehx + ehy * ehy > (col._defendR + 6.0) ** 2) continue;
                const d2 = (e.x - ant.x) ** 2 + (e.y - ant.y) ** 2;
                if (d2 < bestND2) { bestND2 = d2; bestN = e; }
              }
              if (bestN) {
                ant.combatTarget = bestN;
                ant.chaseOrigin = { x: ant.x, y: ant.y };
                ant.chaseTime = 0;
                ant.leashRetreatTimer = 0;
                ant.helpTarget = null;
                ant.helpTimer = 0;
                tgt = bestN;
              }
            } else if (col._threatenedFarms && col._threatenedFarms.length > 0) {
              // LOCAL farm-defense aggro: only soldiers within farmGuardAggroRange of a threatened owned farm respond
              const fAggroR = Math.max(8.0, S.CFG.sim.farmGuardAggroRange ?? 22.0);
              const fAggroR2 = fAggroR * fAggroR;
              let bestT = null, bestScore = -Infinity;
              for (let fi = 0; fi < col._threatenedFarms.length; fi++) {
                const fm = col._threatenedFarms[fi];
                if (!fm._threatEnemies || fm._threatEnemies.length === 0) continue;
                const fdx = fm.x - ant.x, fdy = fm.y - ant.y;
                const fd2 = fdx * fdx + fdy * fdy;
                if (fd2 > fAggroR2) continue;
                const prio = fm.isBlack ? 2.2 : 1.0;
                for (let k = 0; k < fm._threatEnemies.length; k++) {
                  const e = fm._threatEnemies[k];
                  if (e._dead || e.hp <= 0) continue;
                  if (isTargetOnCooldown(ant, e.id, S.worldSimTime)) continue;
                  const ed2 = (e.x - ant.x) ** 2 + (e.y - ant.y) ** 2;
                  const sc = prio / (Math.sqrt(ed2) + 2.0);
                  if (sc > bestScore) { bestScore = sc; bestT = e; }
                }
              }
              if (bestT) {
                ant.combatTarget = bestT;
                ant.chaseOrigin = { x: ant.x, y: ant.y };
                ant.chaseTime = 0;
                ant.leashRetreatTimer = 0;
                ant.helpTarget = null;
                ant.helpTimer = 0;
                tgt = bestT;
              }
            }
          }
          if (!tgt && ant.leashRetreatTimer <= 0 && col._contestedNodes && col._contestedNodes.length > 0) {
            let bestT = null, bestD2 = nodeEngR2 + 1e-6;
            const curAntCd = ant.targetCooldowns;
            for (let cni = 0; cni < col._contestedNodes.length; cni++) {
              const cn = col._contestedNodes[cni];
              const ndx = cn.fd.x - ant.x, ndy = cn.fd.y - ant.y;
              if (ndx * ndx + ndy * ndy > nodeEngR2) continue;
              const cnEn = cn.enemies;
              for (let k = 0; k < cnEn.length; k++) {
                const e = cnEn[k];
                if (e._dead || e.hp <= 0) continue;
                const dx = e.x - ant.x, dy = e.y - ant.y;
                const d2 = dx * dx + dy * dy;
                if (d2 > nodeEngR2 || d2 >= bestD2) continue;
                if (curAntCd !== null && isTargetOnCooldown(ant, e.id, nowSimT)) continue;
                const eWi = e._wi;
                const validWi = (eWi >= 0 && eWi < wiCount && S.warAntRef[eWi] === e);
                let eDefend;
                if (validWi) {
                  const cfD = _wtCache[eWi];
                  if ((cfD & 1) !== 0) {
                    eDefend = (cfD & 2) !== 0;
                  } else {
                    eDefend = isDefendZoneException(col, e);
                    _wtCache[eWi] = cfD | (eDefend ? 3 : 1);
                  }
                } else {
                  eDefend = isDefendZoneException(col, e);
                }
                if (!eDefend && !isHoldingGuard && isWarAntInEnemySafe(col, ci, validWi ? eWi : -1, e.x, e.y)) continue;
                bestD2 = d2; bestT = e;
              }
            }
            if (bestT) {
              ant.combatTarget = bestT;
              ant.chaseOrigin = { x: ant.x, y: ant.y };
              ant.chaseTime = 0;
              ant.leashRetreatTimer = 0;
              ant.helpTarget = null;
              ant.helpTimer = 0;
              tgt = bestT;
            }
          }
          if (!tgt) {
            if (ant.helpTimer > 0) {
              const nh = ant.helpTimer - dt;
              ant.helpTimer = nh > 0 ? nh : 0;
              if (ant.helpTimer <= 0) ant.helpTarget = null;
            }
            if (helpBeacons && ant.leashRetreatTimer <= 0) {
              let bestB = null, bestBD2 = Infinity;
              for (let bi = 0; bi < helpBeacons.length; bi++) {
                const b = helpBeacons[bi];
                if (b._inEnemySafe) continue;
                const bR = b.radius > 0 ? b.radius : helpCallR;
                const bR2 = bR * bR;
                const hdx = b.x - ant.x, hdy = b.y - ant.y;
                const hd2 = hdx * hdx + hdy * hdy;
                if (hd2 <= bR2 && hd2 > 2.25 && hd2 < bestBD2) {
                  bestBD2 = hd2;
                  bestB = b;
                }
              }
              if (bestB) {
                if (!ant.helpTarget) {
                  ant.helpTarget = { x: bestB.x, y: bestB.y };
                  ant.helpTimer = helpFollowDur;
                } else {
                  const cdx = ant.helpTarget.x - ant.x, cdy = ant.helpTarget.y - ant.y;
                  const curD2 = cdx * cdx + cdy * cdy;
                  if (bestBD2 < curD2 * 0.85 || (S.worldSimTime - bestB.time) < 0.5) {
                    ant.helpTarget.x = bestB.x;
                    ant.helpTarget.y = bestB.y;
                    ant.helpTimer = helpFollowDur;
                  }
                }
              }
            }
          }
        }
      }
    }

    if (warOn && nCol === 1 && S.world.neutralCells && S.world.neutralCells.size > 0) {
      const bg = S.world.blockGrid;
      const bk = S.world.blockKind;
      const structR = Math.max(0.5, S.CFG.sim.structureAttackRadius);
      const structR2 = structR * structR;
      const structDmg = Math.max(0, S.CFG.sim.structureDamagePerSec) * dt;
      if (bg && bk && structDmg > 0) {
        const col = S.colonies[0];
        const ants = col.ants;
        for (let ai = 0; ai < ants.length; ai++) {
          const ant = ants[ai];
          if (ant.role !== 'soldier' || ant._dead) continue;
          const gx = ant.x | 0, gy = ant.y | 0;
          let bestIdx = -1, bestD2 = Infinity;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = gy + dy;
            if (ny < 0 || ny >= rows) continue;
            const rowOff = ny * cols;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = gx + dx;
              if (nx < 0 || nx >= cols) continue;
              const idx = rowOff + nx;
              if (bg[idx] !== 0 || (bk[idx] !== 1 && bk[idx] !== 2)) continue;
              const ddx = (nx + 0.5) - ant.x, ddy = (ny + 0.5) - ant.y;
              const d2 = ddx * ddx + ddy * ddy;
              if (d2 <= structR2 && d2 < bestD2) { bestD2 = d2; bestIdx = idx; }
            }
          }
          if (bestIdx !== -1) {
            if (!structDmgMap) structDmgMap = new Map();
            const prevD = structDmgMap.get(bestIdx) || 0;
            structDmgMap.set(bestIdx, Math.min(structDmg * 5, prevD + structDmg));
            ant.damageDealt = (ant.damageDealt || 0) + structDmg;
          }
        }
      }
    }
    // RAID-INTEL coarse cadence (spec §5): threat-bin decay + peacetime baffle
    // mazes. O(colonies) per frame; baffle placement is interval-gated inside.
    for (let ci = 0; ci < S.colonies.length; ci++) {
      threatBinsDecay(S.colonies[ci], dt);
    }
    stepBaffleMazes(dt);
    S._perf.warTargetMs += performance.now() - _tWt0;
    return structDmgMap;
  }
  S.stepWarTargeting = stepWarTargeting;
})();
