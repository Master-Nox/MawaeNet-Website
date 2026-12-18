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
  function triggerImpactAggro(defenderCol, attackerCol, ix, iy) {
    if (!defenderCol) return;
    if (attackerCol && defenderCol.id !== attackerCol.id && !S.areColoniesAllied(defenderCol, attackerCol)) {
      triggerAggro(defenderCol, attackerCol);
    }
    const helpR = Math.max(4.0, S.CFG.sim.helpCallRadius ?? 12.0);
    const helpDur = Math.max(2.0, S.CFG.sim.helpFollowTime ?? 8.0);
    S.depositAlarmPulse(defenderCol, ix, iy, S.CFG.sim.alarmDeposit || 180);
    S.depositHelpPulse(defenderCol, ix, iy, S.CFG.sim.helpDeposit || 200, helpR);
    // Directly alert nearby defending soldiers (and archers) so they immediately converge on the impact site
    const alertR = helpR * 1.65;
    const alertR2 = alertR * alertR;
    const ants = defenderCol.ants;
    for (let i = 0; i < ants.length; i++) {
      const a = ants[i];
      if ((a.role !== 'soldier' && a.role !== 'archer') || a._dead || a.building) continue;
      const dx = a.x - ix, dy = a.y - iy;
      if (dx * dx + dy * dy <= alertR2) {
        if (!a.combatTarget || a.combatTarget._dead || a.combatTarget.hp <= 0) {
          a.helpTarget = { x: ix, y: iy };
          a.helpTimer = Math.max(a.helpTimer || 0, helpDur);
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
  function isDefendZoneException(col, tgt) {
    if (!col || !tgt) return false;
    const dx = tgt.x - col.home.x, dy = tgt.y - col.home.y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= col._defendR2) return true;
    if (col._nestThreatened && d2 <= (col._defendR + 4.0) * (col._defendR + 4.0)) return true;
    const structCheckR = Math.max(2.5, (S.CFG.sim.structureAttackRadius || 1.2) + 1.5);
    if (S.hasOwnStructureWithin(col, tgt.x, tgt.y, structCheckR)) return true;
    // Also exempt enemies actively threatening an owned farm
    const ownFarms = col._ownedFarms || S.world.farms;
    if (ownFarms.length > 0) {
      const fgR = Math.max(3.0, S.CFG.sim.farmGuardRadius ?? 8.0);
      const fgR2 = fgR * fgR;
      for (let fi = 0; fi < ownFarms.length; fi++) {
        const fm = ownFarms[fi];
        if (fm.ownerColId !== col.id || fm.hp <= 0) continue;
        const fdx = tgt.x - fm.x, fdy = tgt.y - fm.y;
        if (fdx * fdx + fdy * fdy <= fgR2) return true;
      }
    }
    return false;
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
      for (const k in col) { if (k.indexOf('_raidAnnounced_') === 0) delete col[k]; }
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
  S.warHead = new Int32Array(0);
  S.warBucketColMask = new Int32Array(0);
  let warBucketNbMask = new Int32Array(0);
  S.warBucketRangeMask = new Int32Array(0);
  let warBucketRowTmp = new Int32Array(0);
  S.warRangeRad = 0;
  let warCap = 1024;
  S.warNext = new Int32Array(warCap);
  S.warX = new Float32Array(warCap);
  S.warY = new Float32Array(warCap);
  S.warCol = new Int16Array(warCap);
  let warRole = new Uint8Array(warCap);
  let warDmg = new Float32Array(warCap);
  let warMelee = new Uint8Array(warCap);
  S.warAntRef = new Array(warCap);
  let warParent = new Int32Array(warCap);
  let warRank = new Uint8Array(warCap);
  let warRootToGrp = new Int32Array(warCap);
  let warAntGrp = new Int32Array(warCap);
  let warSawEnemy = new Uint8Array(warCap);
  let warPairCap = 2048;
  let warPairA = new Int32Array(warPairCap);
  let warPairB = new Int32Array(warPairCap);
  // Reusable group combat typed arrays (eliminates 6-7 allocations per sim tick)
  let _grpCap = 1024;
  let _grpSoldiers = new Int32Array(_grpCap);
  let _grpCol = new Int32Array(_grpCap);
  let _grpOutContacts = new Int32Array(_grpCap);
  let _grpInDmg = new Float32Array(_grpCap);
  let _grpOutDmg = new Float32Array(_grpCap);
  let _grpEngaged = new Uint8Array(_grpCap);
  let _grpContactedBySoldiers = new Uint8Array(_grpCap);
  const _seenPairsSet = new Set();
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
      _grpEngaged = new Uint8Array(_grpCap);
      _grpContactedBySoldiers = new Uint8Array(_grpCap);
    }
    _grpSoldiers.fill(0, 0, n);
    _grpOutContacts.fill(0, 0, n);
    _grpInDmg.fill(0, 0, n);
    _grpEngaged.fill(0, 0, n);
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
      S.warHead = new Int32Array(gw * gh);
      S.warBucketColMask = new Int32Array(gw * gh);
      warBucketNbMask = new Int32Array(gw * gh);
      S.warBucketRangeMask = new Int32Array(gw * gh);
      warBucketRowTmp = new Int32Array(gw * gh);
    }
    if (neededAnts > warCap) {
      while (warCap < neededAnts) warCap *= 2;
      S.warNext = new Int32Array(warCap);
      S.warX = new Float32Array(warCap);
      S.warY = new Float32Array(warCap);
      S.warCol = new Int16Array(warCap);
      warRole = new Uint8Array(warCap);
      warDmg = new Float32Array(warCap);
      warMelee = new Uint8Array(warCap);
      S.warAntRef = new Array(warCap);
      warParent = new Int32Array(warCap);
      warRank = new Uint8Array(warCap);
      warRootToGrp = new Int32Array(warCap);
      warAntGrp = new Int32Array(warCap);
      warSawEnemy = new Uint8Array(warCap);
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
    S.warHead.fill(-1);
    S.warBucketColMask.fill(0);

    let wi = 0;
    const gw = S.warGridW, gh = S.warGridH;
    const gwM1 = gw - 1, ghM1 = gh - 1;
    const invWarCell = 1 / WAR_CELL;
    for (let ci = 0; ci < nCol; ci++) {
      const colBit = ci < 31 ? (1 << ci) : (1 << 31);
      const ants = S.colonies[ci].ants;
      const nA = ants.length;
      for (let ai = 0; ai < nA; ai++) {
        const a = ants[ai];
        const ax = a.x, ay = a.y;
        S.warX[wi] = ax;
        S.warY[wi] = ay;
        S.warCol[wi] = ci;
        warRole[wi] = (a.role === 'soldier') ? 1 : 0;
        warDmg[wi] = 0;
        warMelee[wi] = 0;
        S.warAntRef[wi] = a;
        let bx = (ax * invWarCell) | 0;
        if (bx < 0) bx = 0; else if (bx > gwM1) bx = gwM1;
        let by = (ay * invWarCell) | 0;
        if (by < 0) by = 0; else if (by > ghM1) by = ghM1;
        const bIdx = by * gw + bx;
        S.warNext[wi] = S.warHead[bIdx];
        S.warHead[bIdx] = wi;
        S.warBucketColMask[bIdx] |= colBit;
        wi++;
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

    // 1. Defensive intrusion detection: enemy ants within defendOuterR of a colony's home
    //    OR within personalAggroRadius of ANY colony structure (tendril/hub/wall/gate) trigger aggro.
    const personalAggroR = Math.max(1.5, S.CFG.sim.personalAggroRadius ?? 5.0);
    if (_defHomeX.length < nCol) {
      const nSz = nCol * 2;
      _defHomeX = new Float32Array(nSz); _defHomeY = new Float32Array(nSz);
      _defR2Arr = new Float32Array(nSz); _defHasBlk = new Uint8Array(nSz);
      _defMinX = new Float32Array(nSz); _defMaxX = new Float32Array(nSz);
      _defMinY = new Float32Array(nSz); _defMaxY = new Float32Array(nSz);
    }
    for (let cj = 0; cj < nCol; cj++) {
      const dc = S.colonies[cj];
      _defHomeX[cj] = dc.home.x;
      _defHomeY[cj] = dc.home.y;
      _defR2Arr[cj] = dc._defendR2;
      const hb = dc.blockCells.size > 0 ? 1 : 0;
      _defHasBlk[cj] = hb;
      if (hb) {
        _defMinX[cj] = dc._structMinX - personalAggroR;
        _defMaxX[cj] = dc._structMaxX + 1 + personalAggroR;
        _defMinY[cj] = dc._structMinY - personalAggroR;
        _defMaxY[cj] = dc._structMaxY + 1 + personalAggroR;
      }
    }
    for (let i = 0; i < wi; i++) {
      const ax = S.warX[i], ay = S.warY[i], ci = S.warCol[i];
      for (let cj = 0; cj < nCol; cj++) {
        if (cj === ci) continue;
        const dx = ax - _defHomeX[cj], dy = ay - _defHomeY[cj];
        const nearHome = (dx * dx + dy * dy <= _defR2Arr[cj]);
        let nearStruct = false;
        if (!nearHome && _defHasBlk[cj] &&
            ax >= _defMinX[cj] && ax <= _defMaxX[cj] &&
            ay >= _defMinY[cj] && ay <= _defMaxY[cj]) {
          nearStruct = S.hasOwnStructureWithin(S.colonies[cj], ax, ay, personalAggroR);
        }
        if (nearHome || nearStruct) {
          const defCol = S.colonies[cj];
          triggerAggro(defCol, S.colonies[ci]);
          if (!defCol._intruders) defCol._intruders = [];
          defCol._intruders.push(S.warAntRef[i]);
          defCol.lastThreatAngle = Math.atan2(dy, dx);
          // RAID-INTEL: O(1) threat-bearing histogram update for baffle mazes (spec §5).
          threatBinUpdate(defCol, ax, ay);
        }
      }
    }

    // 1a. Owned-farm threat detection (LOCAL farm-defense aggro, no telepathy) & enemy farm chewing
    for (let ci = 0; ci < nCol; ci++) S.colonies[ci]._threatenedFarms = null;
    if (S.world.farms.length > 0) {
      const farmGuardR = Math.max(3.0, S.CFG.sim.farmGuardRadius ?? 8.0);
      const farmGuardR2 = farmGuardR * farmGuardR;
      const farmAggroRange = Math.max(farmGuardR, S.CFG.sim.farmGuardAggroRange ?? 22.0);
      const farmSearchCells = Math.max(1, Math.ceil(farmGuardR / WAR_CELL));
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
        let fcx = (fm.x * invWarCell) | 0;
        if (fcx < 0) fcx = 0; else if (fcx > gwM1) fcx = gwM1;
        let fcy = (fm.y * invWarCell) | 0;
        if (fcy < 0) fcy = 0; else if (fcy > ghM1) fcy = ghM1;
        const fx0 = fcx > farmSearchCells ? fcx - farmSearchCells : 0;
        const fx1 = fcx + farmSearchCells < gwM1 ? fcx + farmSearchCells : gwM1;
        const fy0 = fcy > farmSearchCells ? fcy - farmSearchCells : 0;
        const fy1 = fcy + farmSearchCells < ghM1 ? fcy + farmSearchCells : ghM1;
        let chewDmg = 0;
        for (let by = fy0; by <= fy1; by++) {
          const rOff = by * gw;
          for (let bx = fx0; bx <= fx1; bx++) {
            for (let j = S.warHead[rOff + bx]; j !== -1; j = S.warNext[j]) {
              const ec = S.colonies[S.warCol[j]];
              if (ec.id === fm.ownerColId) continue;
              if (ownerCol && S.areColoniesAllied(ownerCol, ec)) continue;
              const dx = S.warX[j] - fm.x, dy = S.warY[j] - fm.y;
              const d2 = dx * dx + dy * dy;
              if (d2 > farmGuardR2) continue;
              const eAnt = S.warAntRef[j];
              if (eAnt._dead || eAnt.hp <= 0) continue;
              fm._threatened = true;
              fm._lastThreatTime = S.worldSimTime;
              if (!fm._threatEnemies) fm._threatEnemies = [];
              fm._threatEnemies.push(eAnt);
              if (ownerCol) triggerAggro(ownerCol, ec);
              // Enemy soldiers/raiders within chew range damage the farm
              if (warRole[j] === 1 && d2 <= farmChewR2) {
                chewDmg += farmChewDps * dt;
                eAnt.damageDealt = (eAnt.damageDealt || 0) + farmChewDps * dt;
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
          // Emit LOCAL help pulse around threatened farm (strictly local radius, no telepathy)
          if ((S.worldSimTime - (fm._lastThreatBeacon || -999)) >= 1.0) {
            fm._lastThreatBeacon = S.worldSimTime;
            S.depositHelpPulse(ownerCol, fm.x, fm.y, fm.isBlack ? 220 : 160, farmAggroRange);
          }
        }
      }
    }

    // 1b. Food-node contention detection
    const foodWin = Math.max(1.0, S.CFG.sim.foodContentionWindow ?? 10.0);
    const foodCutoff = S.worldSimTime - foodWin;
    const foodContendR = Math.max(4.0, S.CFG.sim.foodContentionRadius ?? 6.5);
    const foodContendR2 = foodContendR * foodContendR;
    const nodeAggroR = Math.max(S.CFG.sim.defendRadius || 10.0, 12.0);
    const nodeAggroR2 = nodeAggroR * nodeAggroR;
    const nodeSearchCells = Math.max(1, Math.ceil(nodeAggroR / WAR_CELL));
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
      let fcx = (fd.x * invWarCell) | 0;
      if (fcx < 0) fcx = 0; else if (fcx > gwM1) fcx = gwM1;
      let fcy = (fd.y * invWarCell) | 0;
      if (fcy < 0) fcy = 0; else if (fcy > ghM1) fcy = ghM1;
      const fx0 = fcx > nodeSearchCells ? fcx - nodeSearchCells : 0;
      const fx1 = fcx + nodeSearchCells < gwM1 ? fcx + nodeSearchCells : gwM1;
      const fy0 = fcy > nodeSearchCells ? fcy - nodeSearchCells : 0;
      const fy1 = fcy + nodeSearchCells < ghM1 ? fcy + nodeSearchCells : ghM1;
      _foodNearAnts.length = 0;
      for (let by = fy0; by <= fy1; by++) {
        const rOff = by * gw;
        for (let bx = fx0; bx <= fx1; bx++) {
          for (let j = S.warHead[rOff + bx]; j !== -1; j = S.warNext[j]) {
            const dx = S.warX[j] - fd.x, dy = S.warY[j] - fd.y;
            const d2 = dx * dx + dy * dy;
            if (d2 <= nodeAggroR2) {
              _foodNearAnts.push(j);
              if (d2 <= foodContendR2 && warRole[j] === 1) {
                const cid = S.colonies[S.warCol[j]].id;
                sNear[cid] = (sNear[cid] || 0) + 1;
              }
            }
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
            // Phase 1: border-skirmish / food-contention contact populates the
            // defender threat bearings too, so quiet colonies (never full-raided)
            // still accumulate a hottest bearing for baffle placement.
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

    // 1c. Trail-guard enemy detection at guarded food nodes
    const guardEngR = 8.0;
    const guardEngR2 = guardEngR * guardEngR;
    const guardSearchCells = Math.max(1, Math.ceil(guardEngR / WAR_CELL));
    for (let ci = 0; ci < nCol; ci++) {
      const col = S.colonies[ci];
      const ants = col.ants;
      const nA = ants.length;
      for (let ai = 0; ai < nA; ai++) {
        const ant = ants[ai];
        if (!ant.guardRole || ant.role !== 'soldier' || ant.guardState !== 'guard' || !ant.guardNode || ant.guardNode.amount <= 0) continue;
        if (ant.combatTarget && !ant.combatTarget._dead && ant.combatTarget.hp > 0) continue;
        const nx = ant.guardNode.x, ny = ant.guardNode.y;
        let gcx = (nx * invWarCell) | 0;
        if (gcx < 0) gcx = 0; else if (gcx > gwM1) gcx = gwM1;
        let gcy = (ny * invWarCell) | 0;
        if (gcy < 0) gcy = 0; else if (gcy > ghM1) gcy = ghM1;
        const gx0 = gcx > guardSearchCells ? gcx - guardSearchCells : 0;
        const gx1 = gcx + guardSearchCells < gwM1 ? gcx + guardSearchCells : gwM1;
        const gy0 = gcy > guardSearchCells ? gcy - guardSearchCells : 0;
        const gy1 = gcy + guardSearchCells < ghM1 ? gcy + guardSearchCells : ghM1;
        const enemyMask = ci < 31 ? ~(1 << ci) : -1;
        let bestE = null, bestECol = null, bestED2 = Infinity;
        for (let by = gy0; by <= gy1; by++) {
          const rOff = by * gw;
          for (let bx = gx0; bx <= gx1; bx++) {
            if ((S.warBucketColMask[rOff + bx] & enemyMask) === 0) continue;
            for (let j = S.warHead[rOff + bx]; j !== -1; j = S.warNext[j]) {
              if (S.warCol[j] === ci) continue;
              if (S.areColoniesAllied(col, S.colonies[S.warCol[j]])) continue;
              const e = S.warAntRef[j];
              if (e._dead || e.hp <= 0 || isTargetOnCooldown(ant, e.id, S.worldSimTime)) continue;
              const dxN = S.warX[j] - nx, dyN = S.warY[j] - ny;
              if (dxN * dxN + dyN * dyN > guardEngR2) continue;
              const dxA = S.warX[j] - ant.x, dyA = S.warY[j] - ant.y;
              const d2 = dxA * dxA + dyA * dyA;
              if (d2 < bestED2) { bestED2 = d2; bestE = e; bestECol = S.colonies[S.warCol[j]]; }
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
  function stepSmokeBlight(dt) {
    const st = S.CFG.sim;
    const cad = Math.max(0.1, st.smokeBlightCadence || 0.5);
    S._smokeBlightT = (S._smokeBlightT || 0) + dt;
    if (S._smokeBlightT < cad) return;
    S._smokeBlightT = 0;
    const tickDt = cad;
    const dps = Math.max(0, st.smokeBlightDps || 0);
    if (dps <= 0) return;
    const thresh = st.obstacleThreshold;
    const densGain = Math.max(0, st.smokeBlightDensityGain !== undefined ? st.smokeBlightDensityGain : 2.2);
    const nCol = S.colonies.length;
    if (nCol < 2) return;
    for (let ci = 0; ci < nCol; ci++) {
      const col = S.colonies[ci];
      if (typeof S.isTechUnlocked !== 'function' || !S.isTechUnlocked(col, 'smoke_blight')) continue;
      for (let cj = 0; cj < nCol; cj++) {
        if (cj === ci) continue;
        const ecol = S.colonies[cj];
        if (S.areColoniesAllied(col, ecol)) continue;
        const eAnts = ecol.ants;
        for (let ai = 0; ai < eAnts.length; ai++) {
          const a = eAnts[ai];
          if (a._dead || a.hp <= 0) continue;
          const dens = S.smokeAt(a.x, a.y);
          if (dens <= thresh) continue;
          const scale = 1 + densGain * Math.min(2.0, dens - thresh);
          const dmg = dps * scale * tickDt;
          a.hp -= dmg;
          a.damageTaken = (a.damageTaken || 0) + dmg;
          a._smokeBlightT = S.worldSimTime || 0;
          if (a.hp <= 0) {
            a.hp = 0;
            a._dead = true;
            // Dead-ant cleanup (sweep) attributes the kill and increments
            // combatDeaths — do not double-count here.
          }
        }
      }
    }
  }
  S.stepSmokeBlight = stepSmokeBlight;

  function stepWarClusterAndCombat(dt, cols, rows, wi, maxAntHp, hpRegen, engR, engR2) {
    const _tWc0 = performance.now();
    const gw = S.warGridW, gh = S.warGridH;
    const gwM1 = gw - 1, ghM1 = gh - 1;
    const invWarCell = 1 / WAR_CELL;
    const nCol = S.colonies.length;
    const foods = S.world.foods;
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

    for (let i = 0; i < wi; i++) {
      warParent[i] = i;
      warRank[i] = 0;
      warSawEnemy[i] = 0;
      warRootToGrp[i] = -1;
      warMelee[i] = 0;
      const antI = S.warAntRef[i];
      if (antI.alarmCooldown > 0) antI.alarmCooldown = Math.max(0, antI.alarmCooldown - dt);
    }

    let pairCount = 0;
    for (let i = 0; i < wi; i++) {
      const ax = S.warX[i], ay = S.warY[i], ci = S.warCol[i], roleI = warRole[i];
      let cx = (ax * invWarCell) | 0;
      if (cx < 0) cx = 0; else if (cx > gwM1) cx = gwM1;
      let cy = (ay * invWarCell) | 0;
      if (cy < 0) cy = 0; else if (cy > ghM1) cy = ghM1;
      const colBit = ci < 31 ? (1 << ci) : 0;
      const enemyMask = ci < 31 ? ~colBit : -1;
      if (searchCells === 1 && ci < 31 && (warBucketNbMask[cy * gw + cx] & enemyMask) === 0) continue;
      const x0 = cx > searchCells ? cx - searchCells : 0;
      const x1 = cx + searchCells < gwM1 ? cx + searchCells : gwM1;
      const y0 = cy > searchCells ? cy - searchCells : 0;
      const y1 = cy + searchCells < ghM1 ? cy + searchCells : ghM1;
      for (let by = y0; by <= y1; by++) {
        const rowOff = by * gw;
        const bMinY = by * WAR_CELL, bMaxY = bMinY + WAR_CELL;
        const bdy = ay < bMinY ? (bMinY - ay) : (ay > bMaxY ? (ay - bMaxY) : 0);
        const bdy2 = bdy * bdy;
        if (bdy2 > alarmSenseR2) continue;
        for (let bx = x0; bx <= x1; bx++) {
          const bMask = S.warBucketColMask[rowOff + bx];
          if (bMask === 0) continue;
          const bMinX = bx * WAR_CELL, bMaxX = bMinX + WAR_CELL;
          const bdx = ax < bMinX ? (bMinX - ax) : (ax > bMaxX ? (ax - bMaxX) : 0);
          const bd2 = bdx * bdx + bdy2;
          const hasEnemyInBucket = (bMask & enemyMask) !== 0;
          if (!hasEnemyInBucket && bd2 > engR2) continue;
          if (hasEnemyInBucket && bd2 > alarmSenseR2) continue;
          for (let j = S.warHead[rowOff + bx]; j !== -1; j = S.warNext[j]) {
            if (j <= i) break; // warHead linked lists are strictly decreasing in insertion order
            const dx = S.warX[j] - ax, dy = S.warY[j] - ay;
            const d2 = dx * dx + dy * dy;
            if (S.warCol[j] === ci) {
              if (d2 <= engR2) ufUnion(i, j);
            } else if (d2 <= alarmSenseR2) {
              if (S.areColoniesAllied(S.colonies[ci], S.colonies[S.warCol[j]])) continue;
              if (warRole[j] === 1) warSawEnemy[i] = 1;
              if (roleI === 1) warSawEnemy[j] = 1;
              if (d2 <= engR2) {
                if (pairCount >= warPairCap) {
                  warPairCap *= 2;
                  const nA = new Int32Array(warPairCap);
                  const nB = new Int32Array(warPairCap);
                  nA.set(warPairA);
                  nB.set(warPairB);
                  warPairA = nA;
                  warPairB = nB;
                }
                warPairA[pairCount] = i;
                warPairB[pairCount] = j;
                pairCount++;
              }
            }
          }
        }
      }
    }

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

    ensureGrpBuffers(numGroups);
    const grpSoldiers = _grpSoldiers;
    const grpCol = _grpCol;
    const grpOutContacts = _grpOutContacts;
    const grpInDmg = _grpInDmg;
    const grpEngaged = _grpEngaged;
    const grpContactedBySoldiers = _grpContactedBySoldiers;

    for (let i = 0; i < wi; i++) {
      const g = warAntGrp[i];
      grpCol[g] = S.warCol[i];
      if (warRole[i] === 1) grpSoldiers[g]++;
    }

    let uniquePairCount = 0;
    if (pairCount > 0 && numGroups > 1) {
      _seenPairsSet.clear();
      _pairGsA.length = 0;
      _pairGsB.length = 0;
      const seenPairs = _seenPairsSet;
      const pairGsA = _pairGsA;
      const pairGsB = _pairGsB;
      for (let p = 0; p < pairCount; p++) {
        const idxA = warPairA[p], idxB = warPairB[p];
        if (warRole[idxB] === 1) warMelee[idxA] = 1;
        if (warRole[idxA] === 1) warMelee[idxB] = 1;
        let gA = warAntGrp[idxA];
        let gB = warAntGrp[idxB];
        if (gA === gB) continue;
        if (gA > gB) { const t = gA; gA = gB; gB = t; }
        const key = gA * numGroups + gB;
        if (!seenPairs.has(key)) {
          seenPairs.add(key);
          pairGsA.push(gA);
          pairGsB.push(gB);
          if (grpSoldiers[gA] > 0) {
            grpOutContacts[gA]++;
            grpEngaged[gA] = 1;
            grpContactedBySoldiers[gB] = 1;
          }
          if (grpSoldiers[gB] > 0) {
            grpOutContacts[gB]++;
            grpEngaged[gB] = 1;
            grpContactedBySoldiers[gA] = 1;
          }
        }
      }
      uniquePairCount = pairGsA.length;
      if (foods.length > 0 && pairCount > 0) {
        _countedFoodNodes.clear();
        for (let p = 0; p < pairCount; p++) {
          const idxA = warPairA[p];
          const ax = S.warX[idxA], ay = S.warY[idxA];
          for (let f = 0; f < foods.length; f++) {
            if (_countedFoodNodes.has(f)) continue;
            const fd = foods[f];
            const dx = ax - fd.x, dy = ay - fd.y;
            if (dx * dx + dy * dy <= foodContendR2) {
              fd.totalCombatEvents = (fd.totalCombatEvents || 0) + 1;
              if (S.worldSimTime - (fd._lastClashRecord || -999) >= 0.5) {
                fd._lastClashRecord = S.worldSimTime;
                if (!fd.clashTimes) fd.clashTimes = [];
                fd.clashTimes.push(S.worldSimTime);
                if (fd.clashTimes.length >= skirmishMinClashes) {
                  fd.skirmishUntil = Math.max(fd.skirmishUntil || 0, S.worldSimTime + skirmishExp);
                  fd.skirmishActive = true;
                }
                const cA = S.colonies[S.warCol[idxA]], cB = S.colonies[S.warCol[warPairB[p]]];
                if (cA && cB && cA.id !== cB.id) {
                  if (!fd.skirmishCols) fd.skirmishCols = [cA.id, cB.id];
                  else {
                    if (fd.skirmishCols.indexOf(cA.id) === -1) fd.skirmishCols.push(cA.id);
                    if (fd.skirmishCols.indexOf(cB.id) === -1) fd.skirmishCols.push(cB.id);
                  }
                }
              }
              _countedFoodNodes.add(f);
            }
          }
        }
      }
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
      for (let i = 0; i < wi; i++) {
        if (warRole[i] !== 1) continue;
        const g = warAntGrp[i];
        const outD = grpOutDmg[g];
        if (outD > 0 && grpSoldiers[g] > 0) {
          S.warAntRef[i].damageDealt = (S.warAntRef[i].damageDealt || 0) + outD / grpSoldiers[g];
        }
      }
    }

    for (let i = 0; i < wi; i++) {
      if (warSawEnemy[i] && alarmDepAmt > 0) {
        const antI = S.warAntRef[i];
        if (antI.alarmCooldown <= 0) {
          S.depositAlarmPulse(S.colonies[S.warCol[i]], S.warX[i], S.warY[i], alarmDepAmt);
          antI.alarmCooldown = alarmCd;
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
    for (let i = 0; i < wi; i++) {
      if (warRole[i] !== 1) continue;
      const ax = S.warX[i], ay = S.warY[i], ci = S.warCol[i];
      const col = S.colonies[ci];
      const ownerVal = col.index + 1;
      let hitSolidStruct = false;

      if (structDmg > 0 && bg && bk) {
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
          if (!structDmgMap) structDmgMap = new Map();
          const prevD = structDmgMap.get(bestIdx) || 0;
          structDmgMap.set(bestIdx, Math.min(structDmg * 5, prevD + structDmg));
          S.warAntRef[i].damageDealt = (S.warAntRef[i].damageDealt || 0) + structDmg;
          const k = bk[bestIdx];
          if (k === 1 || k === 2) hitSolidStruct = true;
          if (bestOwnerVal > 0) {
            const targetCol = S.colonies[bestOwnerVal - 1];
            if (targetCol) {
              triggerAggro(targetCol, col);
              targetCol.lastThreatAngle = Math.atan2(ay - targetCol.home.y, ax - targetCol.home.x);
              // Phase 1: enemy chewing our structures is a threat contact even
              // when it never escalates into a full raid.
              threatBinUpdate(targetCol, ax, ay);
              // Phase 2.1: wall-chewing raider is a slow stationary target —
              // emit a LOCAL help pulse so defenders converge on the chewer
              // (turret aggro on chewers). Throttled per-ant inside.
              raidChewerExposure(S.warAntRef[i], targetCol);
            }
          }
        }
      }

      let hitNest = false;
      for (let cj = 0; cj < nCol; cj++) {
        if (cj === ci) continue;
        const ec = S.colonies[cj];
        const sdx = ec.home.x - ax, sdy = ec.home.y - ay;
        const sd2 = sdx * sdx + sdy * sdy;
        if (sd2 <= nestSafeR2) {
          nestThreatened[cj] = 1;
          if (!hitSolidStruct && !hitNest && structDmg > 0 && sd2 <= nestR2) {
            if (!S.segmentHitsSolidForAnt(ax, ay, ec.home.x, ec.home.y, ownerVal)) {
              nestDmgByCol[cj] += structDmg;
              S.warAntRef[i].damageDealt = (S.warAntRef[i].damageDealt || 0) + structDmg;
              triggerAggro(ec, col);
              ec.lastThreatAngle = Math.atan2(ay - ec.home.y, ax - ec.home.x);
              threatBinUpdate(ec, ax, ay); // Phase 1: nest-side contact = threat bearing
              hitNest = true;
              // Phase 2.4: a raider siege-damaging the nest inside the nest radius
              // is "time under fire before reaching the nest" — record it as
              // defense-outcome signal for the defender genome.
              ec._defUnderFireDmg = (ec._defUnderFireDmg || 0) + structDmg;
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
      for (let di = 0; di < damagedGroupCount; di++) {
        const g = _damagedGrpList[di];
        _grpSortBuf.length = 0;
        for (let m = _grpMemHead[g]; m !== -1; m = _grpMemNext[m]) {
          _grpSortBuf.push(m);
        }
        const mLen = _grpSortBuf.length;
        if (mLen === 2) {
          const a = _grpSortBuf[0], b = _grpSortBuf[1];
          const aa = S.warAntRef[a], bb = S.warAntRef[b];
          if (aa.hp > bb.hp || (aa.hp === bb.hp && aa.id > bb.id)) {
            _grpSortBuf[0] = b; _grpSortBuf[1] = a;
          }
        } else if (mLen > 2) {
          _grpSortBuf.sort((a, b) => {
            const d = S.warAntRef[a].hp - S.warAntRef[b].hp;
            return d !== 0 ? d : (S.warAntRef[a].id - S.warAntRef[b].id);
          });
        }
        let rem = grpInDmg[g];
        for (let k = 0; k < mLen && rem > 1e-7; k++) {
          const idx = _grpSortBuf[k];
          const ant = S.warAntRef[idx];
          const take = ant.hp < rem ? ant.hp : rem;
          ant.hp -= take;
          ant.damageTaken = (ant.damageTaken || 0) + take;
          rem -= take;
          const victimCol = S.colonies[S.warCol[idx]];
          victimCol.damageTaken = (victimCol.damageTaken || 0) + take;
          // Phase 2.4: raider attrition inside the DEFENDER's home defense radius
          // is defense-outcome signal (time/damage under fire before reaching nest).
          if (take > 0 && riEnabled()) {
            const ri24b = riCfg();
            const ufR = ri24b && ri24b.defUnderFireR !== undefined ? ri24b.defUnderFireR : 16.0;
            const ufR2 = ufR * ufR;
            const vhx = victimCol.home.x - ant.x, vhy = victimCol.home.y - ant.y;
            if (vhx * vhx + vhy * vhy <= ufR2) {
              victimCol._defUnderFireDmg = (victimCol._defUnderFireDmg || 0) + take;
            }
          }
          if (ant.alarmCooldown <= 0 && alarmDepAmt > 0) {
            S.depositAlarmPulse(victimCol, S.warX[idx], S.warY[idx], alarmDepAmt);
            ant.alarmCooldown = alarmCd;
          }
          if (ant.role === 'soldier' && take > 0 && helpDepAmt > 0) {
            S.depositHelpPulse(victimCol, S.warX[idx], S.warY[idx], helpDepAmt);
          }
        }
      }
    }
    if (hpRegen > 0) {
      const regenGain = hpRegen * dt;
      for (let i = 0; i < wi; i++) {
        const g = warAntGrp[i];
        if (grpInDmg[g] <= 0 && grpContactedBySoldiers[g] === 0 && S.colonies[S.warCol[i]].foodBank > 0) {
          const ant = S.warAntRef[i];
          if (ant.hp < maxAntHp) {
            const nh = ant.hp + regenGain;
            ant.hp = nh < maxAntHp ? nh : maxAntHp;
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
    for (let ci = 0; ci < nCol; ci++) {
      const col = S.colonies[ci];
      const ants = col.ants;
      for (let ai = ants.length - 1; ai >= 0; ai--) {
        const ant = ants[ai];
        if (ant.hp <= 0) {
          ant._dead = true;
          ant.combatTarget = null;
          if (col.activeBuilder === ant) col.activeBuilder = null;
          if (col.activeWallBuilder === ant) {
            if (ant.building && S.canPlaceBlock(col, ant.building.x, ant.building.y, 1)) {
              col.pendingWallTarget = { x: ant.building.x, y: ant.building.y, kind: 1 };
            }
            col.activeWallBuilder = null;
          }
          ants.splice(ai, 1);
          col.combatDeaths = (col.combatDeaths || 0) + 1;
          // Phase 2.4: attribute kills near DEFENDER turrets to the defender as
          // turret-assist kills (defense-outcome fitness; no peacetime proxy).
          if (riEnabled()) {
            const ri24 = riCfg();
            const tkR = ri24 && ri24.defTurretKillR !== undefined ? ri24.defTurretKillR : 14.0;
            const tkR2 = tkR * tkR;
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
            let kcx = (ant.x * invWarCell) | 0;
            if (kcx < 0) kcx = 0; else if (kcx > gwM1) kcx = gwM1;
            let kcy = (ant.y * invWarCell) | 0;
            if (kcy < 0) kcy = 0; else if (kcy > ghM1) kcy = ghM1;
            const kx0 = kcx > 0 ? kcx - 1 : 0, kx1 = kcx < gwM1 ? kcx + 1 : gwM1;
            const ky0 = kcy > 0 ? kcy - 1 : 0, ky1 = kcy < ghM1 ? kcy + 1 : ghM1;
            if (helpDepAmt > 0) _killNotifiedCols.clear();
            let bestKiller = null, bestKillerD2 = killerMaxD2;
            for (let by = ky0; by <= ky1; by++) {
              const ro = by * gw;
              for (let bx = kx0; bx <= kx1; bx++) {
                for (let j = S.warHead[ro + bx]; j !== -1; j = S.warNext[j]) {
                  if (S.warCol[j] === ci || warRole[j] !== 1) continue;
                  const kdx = S.warX[j] - ant.x, kdy = S.warY[j] - ant.y;
                  const kd2 = kdx * kdx + kdy * kdy;
                  if (kd2 < bestKillerD2 && S.warAntRef[j] && !S.warAntRef[j]._dead) {
                    bestKillerD2 = kd2;
                    bestKiller = S.warAntRef[j];
                  }
                  if (helpDepAmt > 0 && kd2 <= kr2) {
                    const kc = S.warCol[j];
                    if (!_killNotifiedCols.has(kc)) {
                      _killNotifiedCols.add(kc);
                      S.depositHelpPulse(S.colonies[kc], ant.x, ant.y, helpDepAmt);
                    }
                  }
                }
              }
            }
            if (bestKiller) bestKiller.kills = (bestKiller.kills || 0) + 1;
          }
          for (let f = 0; f < foods.length; f++) {
            const fd = foods[f];
            const fdx = ant.x - fd.x, fdy = ant.y - fd.y;
            if (fdx * fdx + fdy * fdy <= foodContendR2) {
              fd.totalDeaths = (fd.totalDeaths || 0) + 1;
              if (S.worldSimTime - (fd._lastClashRecord || -999) >= 0.5) {
                fd._lastClashRecord = S.worldSimTime;
                if (!fd.clashTimes) fd.clashTimes = [];
                fd.clashTimes.push(S.worldSimTime);
                if (fd.clashTimes.length >= skirmishMinClashes) {
                  fd.skirmishUntil = Math.max(fd.skirmishUntil || 0, S.worldSimTime + skirmishExp);
                  fd.skirmishActive = true;
                }
              }
              fd.contestedUntil = Math.max(fd.contestedUntil || 0, S.worldSimTime + backoffDur);
              if (!fd.backoffUntil) fd.backoffUntil = {};
              fd.backoffUntil[col.id] = S.worldSimTime + backoffDur;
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

  function stepWarTargeting(dt, cols, rows, warOn, engR, chaseTimeout, targetCooldown, maxAntHp, structDmgMap) {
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
    const canScanWarHash = !!(warOn && nCol >= 2 && S.warHead && S.warGridW > 0 && S.warGridH > 0);
    const pSearchCells = Math.max(1, Math.ceil(pStructLeashR / WAR_CELL));
    const invWarCell = 1 / WAR_CELL;
    const gw = S.warGridW, gh = S.warGridH, gwM1 = gw - 1, ghM1 = gh - 1;
    const nodeEngR = Math.max(pAggroR, 8.0);
    const nodeEngR2 = nodeEngR * nodeEngR;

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
            deployMortar(col,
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
            const _raidKey = '_raidAnnounced_' + tCol.id;
            if (!col[_raidKey]) {
              col[_raidKey] = true;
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
        const enemyMask = ci < 31 ? ~(1 << ci) : -1;
        for (let ai = 0; ai < nA; ai++) {
          const ant = ants[ai];
          ant.steeringToEnemy = false;
          if (ant.leashRetreatTimer > 0) {
            const nl = ant.leashRetreatTimer - dt;
            ant.leashRetreatTimer = nl > 0 ? nl : 0;
          }
          if (ant.role !== 'soldier' || ant.building || ant.carrying || ant.raiding) {
            ant.combatTarget = null;
            ant.chaseOrigin = null;
            ant.chaseTime = 0;
            ant.helpTarget = null;
            ant.helpTimer = 0;
            continue;
          }
          const isHoldingGuard = !!(ant.guardRole && ant.guardState === 'guard' && ant.guardNode && ant.guardNode.amount > 0);
          let tgt = ant.combatTarget;
          if (tgt) {
            const tdx = tgt.x - ant.x, tdy = tgt.y - ant.y;
            const td2 = tdx * tdx + tdy * tdy;
            const defendExempt = isDefendZoneException(col, tgt);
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
                } else if (isPointInEnemySafeZone(col, tgt.x, tgt.y, enemySafeR2)) {
                  leashBroken = true;
                  leashReason = 'enemy_home_safe';
                }
              }
            }
            if (leashBroken) {
              col.leashDisengages = (col.leashDisengages || 0) + 1;
              col.lastLeashDisengage = {
                time: +S.worldSimTime.toFixed(2),
                antId: ant.id,
                reason: leashReason,
                distFromOrigin: ant.chaseOrigin ? +Math.sqrt((tgt.x - ant.chaseOrigin.x) ** 2 + (tgt.y - ant.chaseOrigin.y) ** 2).toFixed(2) : 0,
                distToTarget: +Math.sqrt(td2).toFixed(2)
              };
              addTargetCooldown(ant, tgt.id, S.worldSimTime + targetCooldown);
              ant.combatTarget = null;
              ant.chaseOrigin = null;
              ant.chaseTime = 0;
              ant.helpTarget = null;
              ant.helpTimer = 0;
              ant.leashRetreatTimer = 3.0;
              tgt = null;
            } else {
              let inLeash = defendExempt || (td2 <= pKeepR2);
              if (!inLeash && td2 <= pStructLeashR2 && S.hasOwnStructureWithin(col, tgt.x, tgt.y, pAggroR * 1.4)) {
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
              if (tgt._dead || tgt.hp <= 0 || !inLeash || isTargetOnCooldown(ant, tgt.id, S.worldSimTime)) {
                ant.combatTarget = null;
                ant.chaseOrigin = null;
                ant.chaseTime = 0;
                tgt = null;
              } else if (td2 <= 1.0) {
                ant.chaseTime = 0;
              } else {
                ant.chaseTime += dt;
                if (ant.chaseTime >= chaseTimeout) {
                  addTargetCooldown(ant, tgt.id, S.worldSimTime + targetCooldown);
                  ant.combatTarget = null;
                  ant.chaseOrigin = null;
                  ant.chaseTime = 0;
                  tgt = null;
                }
              }
            }
          }
          if (!tgt && canScanWarHash) {
            let scx = (ant.x * invWarCell) | 0;
            if (scx < 0) scx = 0; else if (scx > gwM1) scx = gwM1;
            let scy = (ant.y * invWarCell) | 0;
            if (scy < 0) scy = 0; else if (scy > ghM1) scy = ghM1;
            if (ci >= 31 || pSearchCells > S.warRangeRad || (S.warBucketRangeMask[scy * gw + scx] & enemyMask) !== 0) {
              const sx0 = scx > pSearchCells ? scx - pSearchCells : 0;
              const sx1 = scx + pSearchCells < gwM1 ? scx + pSearchCells : gwM1;
              const sy0 = scy > pSearchCells ? scy - pSearchCells : 0;
              const sy1 = scy + pSearchCells < ghM1 ? scy + pSearchCells : ghM1;
              let antNearOwnStruct = -1;
              let bestT = null, bestTCol = null, bestD2 = pStructLeashR2 + 1e-6;
              const retreating = ant.leashRetreatTimer > 0;
              // SMOKE slice 2: Smoke-Search (smoke_search) — soldiers of a
              // colony with this node ignore smoke occlusion when acquiring
              // targets: enemies inside dense smoke are detected as normal.
              const smokeSearch = !!col._smokeSearchActive;
              for (let by = sy0; by <= sy1; by++) {
                const rOff = by * gw;
                for (let bx = sx0; bx <= sx1; bx++) {
                  if ((S.warBucketColMask[rOff + bx] & enemyMask) === 0) continue;
                  for (let j = S.warHead[rOff + bx]; j !== -1; j = S.warNext[j]) {
                    if (S.warCol[j] === ci) continue;
                    if (S.areColoniesAllied(col, S.colonies[S.warCol[j]])) continue;
                    const dx = S.warX[j] - ant.x, dy = S.warY[j] - ant.y;
                    const d2 = dx * dx + dy * dy;
                    if (d2 >= bestD2) continue;
                    const e = S.warAntRef[j];
                    if (e._dead || e.hp <= 0) continue;
                    if (!smokeSearch && S.smokeAt(S.warX[j], S.warY[j]) > S.CFG.sim.obstacleThreshold) continue;
                    if (d2 > pAggroR2) {
                      if (antNearOwnStruct === -1) {
                        antNearOwnStruct = S.hasOwnStructureWithin(col, ant.x, ant.y, pAggroR) ? 1 : 0;
                      }
                      if (antNearOwnStruct === 0) continue;
                      if (!S.hasOwnStructureWithin(col, S.warX[j], S.warY[j], pAggroR)) continue;
                    }
                    if (isTargetOnCooldown(ant, e.id, S.worldSimTime)) continue;
                    const eDefend = isDefendZoneException(col, e);
                    if (retreating && !eDefend && d2 > selfDefR2) continue;
                    if (!eDefend && !isHoldingGuard && isPointInEnemySafeZone(col, S.warX[j], S.warY[j], enemySafeR2)) continue;
                    bestD2 = d2; bestT = e; bestTCol = S.colonies[S.warCol[j]];
                  }
                }
              }
              if (bestT && bestTCol) {
                triggerAggro(col, bestTCol);
                if (!col._aggroEnemies) col._aggroEnemies = [bestTCol];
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
            let bestT = null, bestD2 = Infinity;
            for (let cni = 0; cni < col._contestedNodes.length; cni++) {
              const cn = col._contestedNodes[cni];
              const ndx = cn.fd.x - ant.x, ndy = cn.fd.y - ant.y;
              if (ndx * ndx + ndy * ndy > nodeEngR2) continue;
              for (let k = 0; k < cn.enemies.length; k++) {
                const e = cn.enemies[k];
                if (e._dead || e.hp <= 0) continue;
                if (isTargetOnCooldown(ant, e.id, S.worldSimTime)) continue;
                if (!isDefendZoneException(col, e) && !isHoldingGuard && isPointInEnemySafeZone(col, e.x, e.y, enemySafeR2)) continue;
                const dx = e.x - ant.x, dy = e.y - ant.y;
                const d2 = dx * dx + dy * dy;
                if (d2 <= nodeEngR2 && d2 < bestD2) { bestD2 = d2; bestT = e; }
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
