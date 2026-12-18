/* ==========================================================================
   MawaeNet Sim — units.js
   Units workstream: caste quotas, ant creation, warrior spacing, archers/projectiles, all caste steering & stepColonyAnts.
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;
  if (!S || !S.glOk) return;
  let nextAntId = 1;
  function refreshRoleCounts(col) {
    const ants = col.ants;
    let ns = 0, nh = 0, na = 0;
    for (let i = 0; i < ants.length; i++) {
      const r = ants[i].role;
      if (r === 'soldier') ns++;
      else if (r === 'healer') nh++;
      else if (r === 'archer') na++;
    }
    col._cntSoldiers = ns;
    col._cntHealers = nh;
    col._cntArchers = na;
    col._cntRoleLen = ants.length;
    col._cntRoleTick = S._warHashTick;
  }
  function noteRoleCountDelta(col, role, delta) {
    if (col._cntRoleTick !== S._warHashTick || col._cntRoleLen === undefined) return;
    col._cntRoleLen += delta;
    if (role === 'soldier') col._cntSoldiers += delta;
    else if (role === 'healer') col._cntHealers += delta;
    else if (role === 'archer') col._cntArchers += delta;
  }
  S.noteRoleCountDelta = noteRoleCountDelta;
  function countSoldiers(col) {
    if (col._cntRoleTick !== S._warHashTick || col._cntRoleLen !== col.ants.length || col._cntSoldiers === undefined) {
      refreshRoleCounts(col);
    }
    return col._cntSoldiers;
  }
  S.countSoldiers = countSoldiers;
  function countHealers(col) {
    if (col._cntRoleTick !== S._warHashTick || col._cntRoleLen !== col.ants.length || col._cntHealers === undefined) {
      refreshRoleCounts(col);
    }
    return col._cntHealers;
  }
  S.countHealers = countHealers;
  function countArchers(col) {
    if (col._cntRoleTick !== S._warHashTick || col._cntRoleLen !== col.ants.length || col._cntArchers === undefined) {
      refreshRoleCounts(col);
    }
    return col._cntArchers;
  }
  S.countArchers = countArchers;
  function getWarriorShare(col) {
    const base = S.clampNum(S.CFG.sim.warriorShare, 0, 1);
    if (col && S.CFG.sim.tacticsEnabled && col.tactics) {
      // SMOKE slice 2: Smoke Genes spawn bias (smoke_genes) — colonies with
      // a genetic smoke preference (b.smokeAffinity, derived from the frozen
      // riskTolerance+aggression levers) spawn more smoke-tolerant warriors.
      let mult = col.tactics.biases.warriorShareMult;
      if (typeof S.isTechUnlocked === 'function' && S.isTechUnlocked(col, 'smoke_genes')) {
        const aff = col.tactics.biases.smokeAffinity || 0;
        mult *= 1 + (S.CFG.sim.smokeGeneAffinitySpawnBonus || 0.35) * aff;
      }
      return S.clampNum(base * mult, 0, 0.75);
    }
    return base;
  }
  function getHealerShare(col) {
    const wShare = getWarriorShare(col);
    return S.clampNum(S.CFG.sim.healerShare ?? 0.10, 0, Math.max(0, 1 - wShare));
  }
  S.getHealerShare = getHealerShare;
  function getArcherShare(col) {
    const wShare = getWarriorShare(col);
    const hShare = getHealerShare(col);
    const base = S.CFG.sim.archerShare ?? 0.08;
    const mult = (col && S.CFG.sim.tacticsEnabled && col.tactics) ? col.tactics.biases.archerShareMult : 1.0;
    return S.clampNum(base * mult, 0, Math.max(0, 1 - wShare - hShare));
  }
  S.getArcherShare = getArcherShare;
  function getArcherFoodCost() {
    const c = S.CFG.sim.archerFoodCost;
    return Math.max(S.CFG.sim.foodPerAnt, (c !== undefined && c > 0) ? c : (S.CFG.sim.foodPerAnt * 2));
  }
  S.getArcherFoodCost = getArcherFoodCost;

  // ==========================================================================
  // WORKSTREAM C — tech-gated units (spec docs/tech-tree-spec.md §8)
  // Roles are a string enum; the 4-bit roleId is the stable numeric identity
  // (0..15) used by the shader packing contract. Flag bits (>=512) are additive
  // on top of the legacy low-bit layout (carryBlack*256 + isArcher*64 +
  // isRaider*32 + isGuard*16 + isSoldier*8 + isHealer*4 + carry*2 + dmgFrac*0.99)
  // so old visuals never break the bitmask math. All behavior is gated on
  // S.isTechUnlocked (core tech engine, Workstream A) and stays inert until it lands.
  // ==========================================================================
  const UNIT_ROLE_IDS = {
    worker: 0, soldier: 1, healer: 2, archer: 3,
    scout: 10, leader: 11, shieldguard: 12, broodmother: 13, hatchery: 14, saboteur: 15
  };
  const UNIT_ID_ROLES = ['worker', 'soldier', 'healer', 'archer', null, null, null, null, null, null, 'scout', 'leader', 'shieldguard', 'broodmother', 'hatchery', 'saboteur'];
  // aAnt.w flag bits for the new roles. Legacy layout tops out at 256
  // (carryBlackSeed), so tech flags start at 512 to stay collision-free.
  // Each new role carries its own flag AND the shared UF_IS_TECH marker.
  const UF_SCOUT = 512, UF_LEADER = 1024, UF_GUARD = 2048, UF_BROOD = 4096, UF_HATCHERY = 8192, UF_SABOTEUR = 16384;
  const UF_IS_TECH = 32768;
  // SMOKE slice 2: smoke-blight visual flag. Set while the ant is taking smoke
  // damage (recent _smokeBlightT); decoded in ANT_VS/ANT_FS for the pulsing tint.
  const UF_SMOKE_BLIGHT = 65536;

  function unitCfg() {
    const c = S.CFG.sim.units || {};
    return c;
  }

  function isTechUnitRole(role) {
    return role === 'scout' || role === 'leader' || role === 'shieldguard' ||
           role === 'broodmother' || role === 'hatchery' || role === 'saboteur';
  }

  // --- Cost-proportional durability (expensive units recoup their food investment) ---
  // HP and lifespan scale with each role's food cost relative to a worker
  // (foodPerAnt), each clamped by a tunable ceiling (CFG.sim.unitHpCostMultMax /
  // unitLifeCostMultMax). Cheap roles (cost <= foodPerAnt) get 1 = unchanged.
  // Only HP/lifespan scale; no damage/speed changes.
  function roleFoodCost(role) {
    const uc = unitCfg();
    const base = Math.max(1, S.CFG.sim.foodPerAnt || 10);
    if (role === 'scout') return Math.max(1, uc.scoutFoodCost || base);
    if (role === 'leader') return Math.max(1, uc.leaderFoodCost || base * 3.2);
    if (role === 'shieldguard') return Math.max(1, uc.guardFoodCost || base * 2.2);
    if (role === 'broodmother') return Math.max(1, uc.broodmotherFoodCost || base * 4.5);
    if (role === 'saboteur') return Math.max(1, uc.saboteurFoodCost || base * 2.4);
    if (role === 'archer') return getArcherFoodCost();
    return base; // worker/soldier/healer & anything unknown = worker cost
  }
  S.roleFoodCost = roleFoodCost;
  function costMult(role, max) {
    return S.clampNum(roleFoodCost(role) / Math.max(1, S.CFG.sim.foodPerAnt || 10), 1, max);
  }
  function roleHpMult(role) {
    const uc = unitCfg();
    const cm = costMult(role, S.CFG.sim.unitHpCostMultMax ?? 3.0);
    // Shieldguard keeps its dedicated tank multiplier, applied as the STRONGER of
    // cost-scaling vs guardHpMult (never multiplied together — no double-apply).
    if (role === 'shieldguard') return Math.max(cm, uc.guardHpMult || 1.45);
    return cm;
  }
  function roleLifeMult(role) {
    return costMult(role, S.CFG.sim.unitLifeCostMultMax ?? 2.5);
  }
  S.roleHpMult = roleHpMult;
  S.roleLifeMult = roleLifeMult;
  // Refresh a live ant's cost-proportional durability after an in-place role
  // change (enforceRoleQuota promotions/demotions). Only the worker→archer
  // promotion changes cost (it deducts extra food); other legacy promotions are
  // all worker-cost (mult 1). HP is topped up to the new role's max (never
  // reduced); lifeMult is re-stamped.
  function refreshRoleDurability(ant) {
    const role = ant.role;
    const hpMult = roleHpMult(role);
    const newMax = Math.max(1, S.CFG.sim.antMaxHp) * hpMult;
    if (ant.hp < newMax) ant.hp = newMax;
    ant._maxHp = newMax;
    ant.lifeMult = roleLifeMult(role);
  }
  S.refreshRoleDurability = refreshRoleDurability;

  // Permissive backstop caps: the REAL limiter on tech-unit counts is each
  // role's food cost (spawnTechUnit deducts it) plus the strategy-weighted
  // pick in pickSpawnRole. Shares stay high so food economy, not the cap,
  // decides how many tech units a colony fields.
  function unitCap(col, role) {
    const uc = unitCfg();
    const n = col.ants.length;
    switch (role) {
      case 'scout': return Math.max(1, Math.floor(n * (uc.scoutShare || 0.25)));
      case 'leader': return Math.max(1, Math.floor(n * (uc.leaderShare || 0.25)));
      case 'shieldguard': return Math.max(1, Math.floor(n * (uc.guardShare || 0.25)));
      case 'broodmother': return Math.min(uc.broodmotherMax || 3, Math.max(1, Math.floor(n * (uc.broodmotherShare || 0.15))));
      case 'saboteur': return Math.max(1, Math.floor(n * (uc.saboteurShare || 0.25)));
      default: return 0;
    }
  }

  function countTechUnits(col, role) {
    let n = 0;
    const ants = col.ants;
    for (let i = 0; i < ants.length; i++) if (ants[i].role === role) n++;
    return n;
  }

  // Pack aAnt.w for ANY role (legacy + new). render.js should call this so new
  // roles get their flag bits; falls back to the legacy layout if absent.
  function packAntW(a, dmgFrac) {
    let w = 0;
    if (a.carrySeed === 'black') w += 256.0;
    else if (a.carrySeed === 'normal') w += 128.0;
    const role = a.role;
    if (role === 'scout') w += UF_IS_TECH + UF_SCOUT;
    else if (role === 'leader') w += UF_IS_TECH + UF_LEADER;
    else if (role === 'shieldguard') w += UF_IS_TECH + UF_GUARD;
    else if (role === 'broodmother') w += UF_IS_TECH + UF_BROOD;
    else if (role === 'hatchery') w += UF_IS_TECH + UF_HATCHERY;
    else if (role === 'saboteur') w += UF_IS_TECH + UF_SABOTEUR + 8.0; // saboteur also counts as soldier in war hash
    else {
      if (role === 'archer') w += 64.0;
      const isSoldier = role === 'soldier';
      const isRaider = isSoldier && !!a.raiding && !a.building && !a.carrying;
      const isGuard = isSoldier && !isRaider && !!a.guardRole && !a.building && !a.carrying;
      const isHealer = role === 'healer';
      if (isRaider) w += 32.0;
      if (isGuard) w += 16.0;
      if (isSoldier) w += 8.0;
      if (isHealer) w += 4.0;
    }
    if (a.carrying) w += 2.0;
    // SMOKE slice 2: smoke-blight pulse flag — ants recently damaged by enemy
    // smoke get a visible tint (decoded in ANT_VS/ANT_FS as a pulsing gray ring).
    const blT = a._smokeBlightT;
    if (blT !== undefined && (S.worldSimTime - blT) < (S.CFG.sim.smokeBlightPulseHold || 0.9)) {
      w += UF_SMOKE_BLIGHT;
    }
    w += dmgFrac * 0.99;
    return w;
  }
  S.packAntW = packAntW;

  function spawnTechUnit(col, role, x, y, turnBias) {
    // Per-colony soft cap (DESIGN-RULES friendly: local check only, no colony-wide
    // broadcast). At the cap, refuse the spawn — caller (pickSpawnRole → makeAnt)
    // treats null as "no spawn".
    if (col.ants.length >= (S.CFG.sim.maxAntsPerColony || 1500)) return null;
    const uc = unitCfg();
    let cost = 0;
    if (role === 'scout') cost = uc.scoutFoodCost || 8;
    else if (role === 'leader') cost = uc.leaderFoodCost || 44;
    else if (role === 'shieldguard') cost = uc.guardFoodCost || 26;
    else if (role === 'broodmother') cost = uc.broodmotherFoodCost || 60;
    else if (role === 'saboteur') cost = uc.saboteurFoodCost || 30;
    cost = Math.max(1, cost);
    if (col.foodBank < cost) return null;
    col.foodBank -= cost;
    col.spawned++;
    const initHp = Math.max(1, S.CFG.sim.antMaxHp) * roleHpMult(role);
    const ant = makeAnt(col, x, y, turnBias || ((col.spawned & 1) ? 1 : -1), initHp, role);
    ant.unitTimer = 0;
    ant.eggTimer = 0;
    ant.rooted = false;
    col.ants.push(ant);
    S.noteColonyBirth(col);
    return ant;
  }

  // Debug/verification hook: force-spawn a tech unit bypassing the tech gate.
  window.smokeTechUnit = (colIdx, role, x, y) => {
    const col = S.colonies[colIdx];
    if (!col || !isTechUnitRole(role)) return null;
    return spawnTechUnit(col, role, x, y);
  };

  // ==========================================================================
  // Tech-unit behavior. Coarse-cadence per-unit state (unitTimer/eggTimer),
  // O(1) steering reads, no per-ant learning. All gated on unitCfg().enabled;
  // legacy roles never enter this code.
  // ==========================================================================
  function stepTechUnit(col, ant, subDt, ctx) {
    // ctx: { A, cols, rows, ownerVal, hx, hy, warOn, raidTargetCol, aggroEnemies }
    if (ant.role === 'scout') return steerScoutAnt(col, ant, subDt, ctx);
    if (ant.role === 'leader') return steerLeaderAnt(col, ant, subDt, ctx);
    if (ant.role === 'shieldguard') return steerShieldguardAnt(col, ant, subDt, ctx);
    if (ant.role === 'broodmother') return steerBroodmotherAnt(col, ant, subDt, ctx);
    if (ant.role === 'saboteur') return steerSaboteurAnt(col, ant, subDt, ctx);
    return -1;
  }

  // ==========================================================================
  // Role-appropriate stand-off sensing (movement fixes, DESIGN-RULES Rule 2
  // compliant: purely local war-hash reads — an ant senses what is near it,
  // no colony-wide broadcast).
  // ==========================================================================
  // War-hash scan for the nearest enemy ant within radius r (O(1) range-mask
  // bucket skip; same pattern as the healer flee scan / archer kite scan).
  // Returns { x, y, d2 } or null. Any enemy ant counts (not just soldiers):
  // melee damage is pooled per contact group, so ANY enemy in contact range
  // means the group is under attack — the right danger signal for support
  // roles deciding whether to hold distance.
  function nearestEnemyAnt(col, ant, r) {
    if (!S.warPackW || !S.warPackH || S.colonies.length < 2) return null;
    const r2 = r * r;
    const gw = S.warGridW, gh = S.warGridH;
    const gwM1 = gw - 1, ghM1 = gh - 1;
    const myColIdx = col.index;
    const colBit = myColIdx < 31 ? (1 << myColIdx) : 0;
    const alliedMask = myColIdx < 31 ? S.warAlliedMask[myColIdx] : 0;
    const enemyMask = myColIdx < 31 ? ~(colBit | alliedMask) : -1;
    const sc = Math.max(1, Math.ceil(r / S.WAR_CELL));
    if (myColIdx < 31 && sc <= S.warRangeRad && gw > 0 && gh > 0) {
      let cx = (ant.x / S.WAR_CELL) | 0;
      if (cx < 0) cx = 0; else if (cx > gwM1) cx = gwM1;
      let cy = (ant.y / S.WAR_CELL) | 0;
      if (cy < 0) cy = 0; else if (cy > ghM1) cy = ghM1;
      if ((S.warBucketRangeMask[cy * gw + cx] & enemyMask) === 0) return null;
    }
    const pw = S.warPackW, ph = S.warPackH, pwM1 = pw - 1, phM1 = ph - 1;
    const invP = 1 / S.WAR_PACK_CELL;
    const pr = Math.max(1, Math.ceil(r * invP));
    let pcx = (ant.x * invP) | 0; if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
    let pcy = (ant.y * invP) | 0; if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
    const px0 = pcx > pr ? pcx - pr : 0, px1 = pcx + pr < pwM1 ? pcx + pr : pwM1;
    const py0 = pcy > pr ? pcy - pr : 0, py1 = pcy + pr < phM1 ? pcy + pr : phM1;
    const warCellMask = S.warCellMask, warCellRunStart = S.warCellRunStart, warCellRunEnd = S.warCellRunEnd;
    const warRunCol = S.warRunCol, warRunStart = S.warRunStart, warRunEnd = S.warRunEnd;
    const warPackX = S.warPackX, warPackY = S.warPackY;
    let bestX = 0, bestY = 0, bestD2 = r2, found = false;
    for (let py = py0; py <= py1; py++) {
      const pRow = py * pw;
      for (let px = px0; px <= px1; px++) {
        const c = pRow + px;
        if ((warCellMask[c] & enemyMask) === 0) continue;
        for (let ri = warCellRunStart[c], rEnd = warCellRunEnd[c]; ri < rEnd; ri++) {
          const eci = warRunCol[ri];
          if (eci === myColIdx) continue;
          if (eci < 31 ? (((alliedMask >>> eci) & 1) !== 0) : S.areColoniesAllied(col, S.colonies[eci])) continue;
          for (let k = warRunStart[ri], kEnd = warRunEnd[ri]; k < kEnd; k++) {
            const dx = warPackX[k] - ant.x, dy = warPackY[k] - ant.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) { bestD2 = d2; bestX = warPackX[k]; bestY = warPackY[k]; found = true; }
          }
        }
      }
    }
    return found ? { x: bestX, y: bestY, d2: bestD2 } : null;
  }
  // Nearest live ally (any role) within radius r. Uses 2x2 packed CSR when available.
  function nearestAllyWithin(col, ant, r) {
    const r2 = r * r;
    if (S.warPackW > 0 && S.warPackH > 0 && S.warCount > 0) {
      const pw = S.warPackW, ph = S.warPackH, pwM1 = pw - 1, phM1 = ph - 1;
      const invP = 1 / S.WAR_PACK_CELL;
      const pr = Math.max(1, Math.ceil(r * invP));
      const myColIdx = col.index;
      const colBit = myColIdx < 31 ? (1 << myColIdx) : -1;
      let pcx = (ant.x * invP) | 0; if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
      let pcy = (ant.y * invP) | 0; if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
      const px0 = pcx > pr ? pcx - pr : 0, px1 = pcx + pr < pwM1 ? pcx + pr : pwM1;
      const py0 = pcy > pr ? pcy - pr : 0, py1 = pcy + pr < phM1 ? pcy + pr : phM1;
      const warCellMask = S.warCellMask, warCellRunStart = S.warCellRunStart, warCellRunEnd = S.warCellRunEnd;
      const warRunCol = S.warRunCol, warRunStart = S.warRunStart, warRunEnd = S.warRunEnd;
      const warPackX = S.warPackX, warPackY = S.warPackY, warPackWi = S.warPackWi, warAlive = S.warAlive;
      let best = null, bestD2 = r2;
      for (let py = py0; py <= py1; py++) {
        const pRow = py * pw;
        for (let px = px0; px <= px1; px++) {
          const c = pRow + px;
          if ((warCellMask[c] & colBit) === 0) continue;
          for (let ri = warCellRunStart[c], rEnd = warCellRunEnd[c]; ri < rEnd; ri++) {
            if (warRunCol[ri] !== myColIdx) continue;
            for (let k = warRunStart[ri], kEnd = warRunEnd[ri]; k < kEnd; k++) {
              const wIdx = warPackWi[k];
              if (!warAlive[wIdx]) continue;
              const a = S.warAntRef[wIdx];
              if (a === ant || a._dead || a.hp <= 0) continue;
              const dx = warPackX[k] - ant.x, dy = warPackY[k] - ant.y;
              const d2 = dx * dx + dy * dy;
              if (d2 < bestD2) { bestD2 = d2; best = a; }
            }
            break;
          }
        }
      }
      return best;
    }
    const ants = col.ants;
    let best = null, bestD2 = r2;
    for (let i = 0; i < ants.length; i++) {
      const a = ants[i];
      if (a === ant || a._dead || a.hp <= 0) continue;
      const dx = a.x - ant.x, dy = a.y - ant.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) { bestD2 = d2; best = a; }
    }
    return best;
  }

  // --- Scout: fast, long-vision, non-combat recon; reveals enemy Lab/Turret intel ---
  function steerScoutAnt(col, ant, subDt, ctx) {
    const uc = unitCfg();
    // Role-appropriate movement: scouts are fast recon, not fighters. When an
    // enemy closes within the avoid radius the scout breaks contact at full
    // speed instead of drifting through the fight (prolonged engagement is
    // fatal for a non-combatant). Local war-hash sense only — Rule 2.
    const avoidR = Math.max(2.0, uc.scoutAvoidRadius || 7.0);
    const threat = ctx.warOn ? nearestEnemyAnt(col, ant, avoidR) : null;
    if (threat) {
      const fx = ant.x - threat.x, fy = ant.y - threat.y;
      const fd = Math.hypot(fx, fy) || 0.01;
      const ta = Math.atan2(fy, fx); // directly away from the threat
      ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(8.0 * subDt, 0, 0.95)
             + (Math.random() - 0.5) * 0.3;
      // Coarse intel update still runs while evading (recon value preserved).
      ant.unitTimer = (ant.unitTimer || 0) + subDt;
      if (ant.unitTimer >= (uc.scoutIntelInterval || 2.0)) {
        ant.unitTimer = 0;
        updateColonyIntel(col, ant, ctx);
      }
      return uc.scoutSpeedMult || 1.6; // flee at full recon speed
    }
    // Long-vision wander: bias heading toward the most distant enemy colony home
    // (non-combat, so no fight code runs — pure recon drift).
    let bestTx = ctx.hx, bestTy = ctx.hy, bestD2 = -1;
    if (ctx.warOn && ctx.aggroEnemies && ctx.aggroEnemies.length > 0) {
      for (const ec of ctx.aggroEnemies) {
        const dx = ec.home.x - ant.x, dy = ec.home.y - ant.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > bestD2) { bestD2 = d2; bestTx = ec.home.x; bestTy = ec.home.y; }
      }
    }
    if (bestD2 >= 0) {
      const ta = Math.atan2(bestTy - ant.y, bestTx - ant.x);
      ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(2.2 * subDt, 0, 1);
    }
    // Coarse intel update (scoutSenseMult widens the sense; radius from config).
    ant.unitTimer = (ant.unitTimer || 0) + subDt;
    if (ant.unitTimer >= (uc.scoutIntelInterval || 2.0)) {
      ant.unitTimer = 0;
      updateColonyIntel(col, ant, ctx);
    }
    return uc.scoutSpeedMult || 1.6; // fast moveScale (base speed * mult)
  }

  // --- Leader: costly aura unit that draws enemy aggro ---
  function steerLeaderAnt(col, ant, subDt, ctx) {
    // Role-appropriate movement: a leader is an aura buffer — its value is the
    // +move/+dmg bubble it projects onto nearby allies (aura radius ~10.5), so
    // it must STAY where its allies are, not charge the front. It still draws
    // enemy aggro locally (applyLeaderAura triggers aggro within aggro radius),
    // which is the trade-off: stand behind the line, accept being targeted.
    const uc = unitCfg();
    const auraR = uc.leaderAuraRadius || 9.0;
    const standOffR = Math.max(auraR, uc.leaderAvoidRadius || 9.0);
    // 1. Back away from any enemy inside the stand-off radius (local sense).
    const threat = ctx.warOn ? nearestEnemyAnt(col, ant, standOffR) : null;
    if (threat) {
      const fx = ant.x - threat.x, fy = ant.y - threat.y;
      const fd = Math.hypot(fx, fy) || 0.01;
      const ta = Math.atan2(fy, fx);
      ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(5.0 * subDt, 0, 0.9);
      return 0.85; // careful retreat, keep aura coverage
    }
    // 2. Otherwise hold near the friendly mass: anchor to the nearest ally
    //    (soldier-first bias so the aura covers the fighting line) or home.
    //    Anchor drift is gentle — no front-line charging.
    let ax = ctx.hx, ay = ctx.hy;
    const anchorR = Math.max(auraR * 2.0, 18.0);
    const ally = nearestAllyWithin(col, ant, anchorR);
    if (ally) { ax = ally.x; ay = ally.y; }
    const adx = ax - ant.x, ady = ay - ant.y;
    const ad2 = adx * adx + ady * ady;
    const holdR2 = Math.max(2.0, auraR * 0.5) ** 2; // stand roughly aura-radius/2 from the anchor
    if (ad2 > holdR2) {
      const ta = Math.atan2(ady, adx);
      ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(2.5 * subDt, 0, 1);
      return 1.0;
    }
    // Already at the anchor: slow loiter so the aura stays stacked on allies.
    return 0.3;
  }

  // --- Shieldguard: bodyguard that intercepts hits aimed at Leader/Broodmother VIPs ---
  function steerShieldguardAnt(col, ant, subDt, ctx) {
    const uc = unitCfg();
    const vip = findVipToProtect(col, ant);
    if (vip) {
      ant.guardTargetAnt = vip;
      const dx = vip.x - ant.x, dy = vip.y - ant.y;
      const d2 = dx * dx + dy * dy;
      const protectR2 = (uc.guardProtectRadius || 10) * (uc.guardProtectRadius || 10);
      const wantR2 = 2.56; // stand ~1.6 cells away from the VIP
      if (d2 > protectR2) {
        // VIP too far: sprint to it
        const ta = Math.atan2(dy, dx);
        ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(6.0 * subDt, 0, 1);
        return 1.35;
      }
      // Role-appropriate positioning: a bodyguard shields — it must stand
      // BETWEEN its VIP and the nearest threat, not on the far side while the
      // enemy reaches the VIP. Threat direction is read locally (Rule 2).
      const threatR = Math.max(8.0, uc.guardThreatRadius || 10.0);
      const threat = ctx.warOn ? nearestEnemyAnt(col, ant, threatR) : null;
      if (threat && ctx.warOn) {
        // Desired spot: on the VIP→threat line, ~1.6 cells from the VIP, on
        // the threat side. If the guard is already roughly there, hold.
        const tvx = threat.x - vip.x, tvy = threat.y - vip.y;
        const tvd = Math.hypot(tvx, tvy) || 0.01;
        const shieldX = vip.x + (tvx / tvd) * 1.6;
        const shieldY = vip.y + (tvy / tvd) * 1.6;
        const sdx = shieldX - ant.x, sdy = shieldY - ant.y;
        const sd2 = sdx * sdx + sdy * sdy;
        if (sd2 > 1.0) {
          const ta = Math.atan2(sdy, sdx);
          ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(10.0 * subDt, 0, 0.95);
          return sd2 > 9.0 ? 1.25 : 0.9; // sprint to the shield position
        }
        // In position: face the threat (brute the intercept visually).
        const ta = Math.atan2(tvy, tvx);
        ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(6.0 * subDt, 0, 0.9);
        return 0.4;
      }
      if (d2 > wantR2) {
        const ta = Math.atan2(dy, dx);
        ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(8.0 * subDt, 0, 1);
      }
      return 0.8;
    }
    ant.guardTargetAnt = null;
    return 1.0; // no VIP in range: patrol near home
  }

  // --- Broodmother: mobile supplementary egg layer near the front line ---
  function steerBroodmotherAnt(col, ant, subDt, ctx) {
    const uc = unitCfg();
    // Field Hatchery reinforcement: during a raid, root in if a hatchery is near.
    // eggTimer gates the hatchery search (coarse cadence); once rooted, the mobile
    // egg timer is bypassed and the rooted timer below drives reinforcement rate.
    if (ctx.warOn && ctx.raidTargetCol) {
      ant.unitTimer = (ant.unitTimer || 0) + subDt;
      if (!ant.rooted && ant.unitTimer >= 0.8) {
        ant.unitTimer = 0;
        const hatch = findNearestHatchery(col, ant);
        if (hatch) {
          const hdx = hatch.x - ant.x, hdy = hatch.y - ant.y;
          if (hdx * hdx + hdy * hdy <= 9) {
            ant.rooted = true;
            ant.eggTimer = uc.hatcheryRootTime || 3.0;
          }
        }
      }
      if (ant.rooted) {
        ant.a += (Math.random() - 0.5) * 0.4;
        ant.eggTimer = (ant.eggTimer || 0) + subDt;
        if (ant.eggTimer >= (uc.hatcheryEggInterval || 2.5)) {
          ant.eggTimer = 0;
          if (layBroodEgg(col, ant, ctx, true)) return 0; // rooted: stay put
        }
        return 0; // rooted: stay put
      }
    }
    // Role-appropriate movement (reported bug fix): broodmothers are MOBILE
    // SPAWNERS, not frontline fighters. They bum-rushed enemy nests and died
    // instantly. New behavior (archer keep-distance pattern as the base):
    //   - enemy within stand-off radius  → back away and keep distance
    //   - no enemy near                  → drift toward the fight front to
    //     keep spawning where it matters, lay eggs on the normal cadence.
    // All sensing is local (war hash / aggro list) — Rule 2 compliant.
    const standOffR = Math.max(4.0, uc.broodmotherStandOffRange || 10.0);
    const threat = ctx.warOn ? nearestEnemyAnt(col, ant, standOffR) : null;
    if (threat) {
      // Stand off: retreat directly away from the nearest enemy (archer kite).
      const fx = ant.x - threat.x, fy = ant.y - threat.y;
      const fd = Math.hypot(fx, fy) || 0.01;
      const ta = Math.atan2(fy, fx);
      ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(7.0 * subDt, 0, 0.95)
             + (Math.random() - 0.5) * 0.25;
      // Still lay eggs while evading if the timer is up — it's a spawner, not
      // a runner; eggs cost food, so this keeps throughput without charging.
      ant.eggTimer = (ant.eggTimer || 0) + subDt;
      if (ant.eggTimer >= (uc.broodmotherEggInterval || 6.0) && !ant.rooted) {
        ant.eggTimer = 0;
        if (layBroodEgg(col, ant, ctx, false)) return 0.3; // slow while laying
      }
      return 1.0; // full speed retreat
    }
    // No enemy near: advance toward the front (nearest aggro enemy home) so
    // spawned units land near the action, then lay eggs.
    if (ctx.warOn && ctx.aggroEnemies && ctx.aggroEnemies.length > 0) {
      let best = null, bestD2 = Infinity;
      for (const ec of ctx.aggroEnemies) {
        const dx = ec.home.x - ant.x, dy = ec.home.y - ant.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) { bestD2 = d2; best = ec; }
      }
      if (best) {
        const ta = Math.atan2(best.home.y - ant.y, best.home.x - ant.x);
        ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(2.5 * subDt, 0, 1);
      }
    }
    // Food → egg conversion (supplementary: never touches the main pipeline).
    ant.eggTimer = (ant.eggTimer || 0) + subDt;
    const eggInterval = uc.broodmotherEggInterval || 6.0;
    const eggCost = uc.broodmotherEggFoodCost || 22;
    if (ant.eggTimer >= eggInterval && !ant.rooted) {
      ant.eggTimer = 0;
      if (layBroodEgg(col, ant, ctx, false)) return 0.25; // slight pause while laying
    }
    return 1.0;
  }

  // --- Saboteur: structure-saboteur siege unit; ignores enemy ants ---
  function steerSaboteurAnt(col, ant, subDt, ctx) {
    const uc = unitCfg();
    // Role-appropriate movement: a saboteur is a siege specialist with no
    // combat capability — it must NOT get dragged into open-field fights with
    // soldiers. It holds at a safe distance from any nearby enemy and only
    // closes on its structure when the coast is clear (local sense, Rule 2).
    const avoidR = Math.max(3.0, uc.saboteurAvoidRadius || 7.0);
    const threat = ctx.warOn ? nearestEnemyAnt(col, ant, avoidR) : null;
    if (threat) {
      // Back away from the threat; do not chew while enemies are adjacent.
      const fx = ant.x - threat.x, fy = ant.y - threat.y;
      const fd = Math.hypot(fx, fy) || 0.01;
      const ta = Math.atan2(fy, fx);
      ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(6.0 * subDt, 0, 0.9);
      return 0.9; // careful withdraw, resume siege when clear
    }
    // Retarget structure on a coarse cadence.
    ant.unitTimer = (ant.unitTimer || 0) + subDt;
    if (ant.unitTimer >= 1.2 || ant.sabTargetIdx < 0) {
      ant.unitTimer = 0;
      ant.sabTargetIdx = findSaboteurTarget(col, ant, ctx);
    }
    const tIdx = ant.sabTargetIdx;
    if (tIdx < 0) return 1.0;
    const tx = (tIdx % ctx.cols) + 0.5, ty = ((tIdx / ctx.cols) | 0) + 0.5;
    const dx = tx - ant.x, dy = ty - ant.y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= 4.0) {
      // Attack: 4x structure damage on contact (coarse, per-substep tick).
      applySaboteurDamage(col, ant, tIdx, subDt, ctx);
      const ta = Math.atan2(dy, dx);
      ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(10 * subDt, 0, 1);
      return 0.15;
    }
    const ta = Math.atan2(dy, dx);
    ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(4.5 * subDt, 0, 1);
    return 1.0;
  }

  // --- Broodmother egg helpers (supplementary spawn; does NOT replace food→ant pipeline) ---
  function layBroodEgg(col, ant, ctx, isRooted) {
    const uc = unitCfg();
    const eggCost = isRooted ? (uc.broodmotherEggFoodCost || 22) : (uc.broodmotherEggFoodCost || 22);
    if (col.foodBank < eggCost) return false;
    // Front-line constraint for mobile broodmothers (supplementary spawn).
    if (!isRooted) {
      const frontR = uc.broodmotherFrontLineR || 30.0;
      const hdx = ant.x - ctx.hx, hdy = ant.y - ctx.hy;
      if (hdx * hdx + hdy * hdy > frontR * frontR) return false;
    }
    if (col.ants.length >= (S.CFG.sim.maxAntsPerColony || 1500)) return false;
    col.foodBank -= eggCost;
    col.spawned++;
    const role = isRooted ? 'soldier' : 'worker';
    const egg = makeAnt(col, ant.x + (Math.random() - 0.5), ant.y + (Math.random() - 0.5),
      (col.spawned & 1) ? 1 : -1, undefined, role);
    if (isRooted) {
      // Reinforcement: spawned at the hatchery, joins the raid.
      egg.raiding = true;
      if (ctx.raidTargetCol) egg.target = null;
    }
    col.ants.push(egg);
    S.noteColonyBirth(col);
    return true;
  }

  // Find the nearest Field Hatchery. Field Hatchery (brood_nursery) is a Workstream B
  // structure: block kind 12 (K_HATCHERY in structures.js), registered in ts.hatcheries.
  const HATCHERY_KIND = 12;
  function findNearestHatchery(col, ant) {
    if (!S.world.blockGrid || !S.world.blockKind || !col.blockCells) return null;
    let best = null, bestD2 = Infinity;
    const cols = S.world.cols;
    if (!cols) return null;
    for (const idx of col.blockCells) {
      const k = S.world.blockKind[idx];
      if (k !== HATCHERY_KIND) continue;
      const hx = (idx % cols) + 0.5, hy = ((idx / cols) | 0) + 0.5;
      const dx = hx - ant.x, dy = hy - ant.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) { bestD2 = d2; best = { x: hx, y: hy }; }
    }
    return best;
  }

  // --- VIP (Leader/Broodmother) finder for shieldguards ---
  function findVipToProtect(col, ant) {
    let vip = null, bestD2 = Infinity;
    const ants = col.ants;
    for (let i = 0; i < ants.length; i++) {
      const a = ants[i];
      if (a === ant || a._dead || a.hp <= 0) continue;
      if (a.role !== 'leader' && a.role !== 'broodmother') continue;
      const dx = a.x - ant.x, dy = a.y - ant.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) { bestD2 = d2; vip = a; }
    }
    return vip;
  }

  // --- Saboteur target finder: nearest enemy structure (wall/gate/hub), ignoring ants ---
  function findSaboteurTarget(col, ant, ctx) {
    if (!S.world.blockGrid || !S.world.blockKind) return -1;
    const senseR = unitCfg().saboteurSenseR || 14.0;
    const senseR2 = senseR * senseR;
    let bestIdx = -1, bestD2 = Infinity;
    // Iterate own-colony-adjacent enemy cells via blockCells of all colonies is too
    // broad; instead scan enemy colonies' blockCells for wall/gate/hub cells.
    const nCol = S.colonies.length;
    for (let ci = 0; ci < nCol; ci++) {
      const ec = S.colonies[ci];
      if (ci === col.index) continue;
      if (ec && S.areColoniesAllied && S.areColoniesAllied(col, ec)) continue;
      if (!ec.blockCells) continue;
      for (const idx of ec.blockCells) {
        const k = S.world.blockKind[idx];
        if (k !== 1 && k !== 2 && k !== 3) continue; // wall/gate/hub
        const tx = (idx % ctx.cols) + 0.5, ty = ((idx / ctx.cols) | 0) + 0.5;
        const dx = tx - ant.x, dy = ty - ant.y;
        const d2 = dx * dx + dy * dy;
        if (d2 <= senseR2 && d2 < bestD2) { bestD2 = d2; bestIdx = idx; }
      }
    }
    return bestIdx;
  }

  // --- Saboteur damage: 4x structure damage, contact-based, coarse tick ---
  // Uses the same structDmgMap pipeline the archer/soldier siege code uses
  // (stepBlockDamageAndDecay applies it), so cache bookkeeping stays consistent.
  function applySaboteurDamage(col, ant, idx, subDt, ctx) {
    if (!S.world.blockGrid || !S.world.blockKind) return;
    const k = S.world.blockKind[idx];
    if (k !== 1 && k !== 2 && k !== 3) return;
    const baseDps = Math.max(0, S.CFG.sim.structureDamagePerSec || 4.0);
    const dmg = baseDps * (unitCfg().saboteurStructDmgMult || 4.0) * subDt;
    const curHp = S.world.blockHp[idx] || 0;
    if (curHp <= 0) return;
    if (!S._sabStructDmgMap) S._sabStructDmgMap = new Map();
    const m = S._sabStructDmgMap;
    m.set(idx, (m.get(idx) || 0) + dmg);
    if (ant && !ant._dead) ant.damageDealt = (ant.damageDealt || 0) + dmg;
    if (ctx && ctx.raidTargetCol) {
      const tc = ctx.raidTargetCol;
      tc.damageTaken = (tc.damageTaken || 0) + dmg;
    }
  }

  // --- Scout intel: update col._enemyIntel with revealed enemy structures ---
  // Lab (myco_lab) and Turret (fort_turret) are Workstream B structures; we scan enemy
  // colonies' blockCells for reserved kinds 4 (lab) and 5 (turret) — if Workstream B
  // uses different kinds, update LAB_KIND/TURRET_KIND. Until then lists stay empty (inert).
  const LAB_KIND = 4, TURRET_KIND = 5;
  function updateColonyIntel(col, ant, ctx) {
    if (!col._enemyIntel) col._enemyIntel = { labs: [], turrets: [], updated: 0 };
    const intel = col._enemyIntel;
    const radius = unitCfg().scoutIntelRadius || 40.0;
    const radius2 = radius * radius;
    intel.labs.length = 0; intel.turrets.length = 0;
    if (!S.world.blockGrid || !S.world.blockKind) return;
    const cols = ctx.cols;
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const ec = S.colonies[ci];
      if (ci === col.index || !ec.blockCells) continue;
      for (const idx of ec.blockCells) {
        const k = S.world.blockKind[idx];
        if (k !== LAB_KIND && k !== TURRET_KIND) continue;
        const tx = (idx % cols) + 0.5, ty = ((idx / cols) | 0) + 0.5;
        const dx = tx - ant.x, dy = ty - ant.y;
        if (dx * dx + dy * dy > radius2) continue;
        if (k === LAB_KIND) intel.labs.push({ x: tx, y: ty });
        else intel.turrets.push({ x: tx, y: ty });
      }
    }
    intel.updated = (S.worldSimTime || 0);
  }

  // --- Leader aura: apply +move/+dmg to nearby allies; draw enemy aggro ---
  // Coarse pass run from stepTechUnits (once per colony). Single-pass design:
  // when a colony has zero leaders the aura pass exits after one cheap role
  // scan (buff reset deferred to the _auraActive dirty flag), and with leaders
  // one scan collects them and a second applies the buff, preserving the exact
  // "every live ant in range of ANY leader gets dmgMult" semantics. The
  // enemy-aggro trigger runs inside the leader loop so each leader draws aggro
  // against enemies within aggro radius (the old code referenced a leader out
  // of its loop scope — a latent ReferenceError).
  function applyLeaderAura(col) {
    const uc = unitCfg();
    const auraR = uc.leaderAuraRadius || 9.0;
    const auraR2 = auraR * auraR;
    const dmgMult = uc.leaderAuraDmgMult || 1.25;
    const aggroR = uc.leaderAggroRadius || 16.0;
    const aggroR2 = aggroR * aggroR;
    const ants = col.ants;
    const n = ants.length;
    // Collect live leaders first. When there are none, exit without scanning —
    // unless a previous frame left aura buffs on ants (leader died since), in
    // which case reset them lazily via the _auraActive flag.
    const leaderList = [];
    for (let i = 0; i < n; i++) {
      const a = ants[i];
      if (a.role === 'leader' && !a._dead) leaderList.push(a);
    }
    if (leaderList.length === 0) {
      if (col._auraActive) {
        for (let i = 0; i < n; i++) ants[i].auraBuff = 0;
        col._auraActive = false;
      }
      return;
    }
    // Reset aura buffs once, then apply from every live leader.
    for (let i = 0; i < n; i++) ants[i].auraBuff = 0;
    col._auraActive = true;
    for (let li = 0; li < leaderList.length; li++) {
      const L = leaderList[li];
      for (let i = 0; i < n; i++) {
        const a = ants[i];
        if (a._dead) continue;
        const dx = a.x - L.x, dy = a.y - L.y;
        if (dx * dx + dy * dy <= auraR2) {
          a.auraBuff = dmgMult;
        }
      }
      // Draw enemy aggro: trigger aggro against enemies near this leader.
      if (col._aggroEnemies && col._aggroEnemies.length > 0) {
        for (const ec of col._aggroEnemies) {
          const dx = ec.home.x - L.x, dy = ec.home.y - L.y;
          if (dx * dx + dy * dy <= aggroR2) S.triggerAggro(ec, col);
        }
      }
    }
  }

  // --- Shieldguard interception: absorb incoming hits/turret shots aimed at VIPs. ---
  // The actual damage absorption is done in stepArchersAndProjectiles (intercept
  // projectiles targeted at a VIP) and in the melee damage pool (redirect to nearest
  // guard). This coarse pass just refreshes guardTargetAnt for nearby VIPs.
  function stepShieldguardInterception(col) {
    const uc = unitCfg();
    const protectR = uc.guardProtectRadius || 10.0;
    const protectR2 = protectR * protectR;
    const ants = col.ants;
    const n = ants.length;
    // VIP gate: one cheap scan; skip the O(VIPs × guards) pass entirely when the
    // colony has no live VIP or no shieldguard (the common case — guards are rare).
    let hasVip = false, hasGuard = false;
    for (let i = 0; i < n; i++) {
      const a = ants[i];
      if (a._dead || a.hp <= 0) continue;
      if (a.role === 'leader' || a.role === 'broodmother') hasVip = true;
      else if (a.role === 'shieldguard') hasGuard = true;
    }
    if (!hasVip || !hasGuard) return;
    for (let i = 0; i < n; i++) {
      const a = ants[i];
      if (a._dead || a.hp <= 0) continue;
      if (a.role !== 'leader' && a.role !== 'broodmother') continue;
      for (let j = 0; j < n; j++) {
        const g = ants[j];
        if (g._dead || g.role !== 'shieldguard') continue;
        const dx = g.x - a.x, dy = g.y - a.y;
        if (dx * dx + dy * dy <= protectR2) g.guardTargetAnt = a;
      }
    }
  }

  // --- Per-colony tech-unit pre-step: aura, interception, intel ---
  function stepTechUnits(col) {
    if (!unitCfg().enabled) return;
    if (col._roleListsTick === S._warHashTick && col._cntTechUnits === 0 && !col._auraActive) return;
    applyLeaderAura(col);
    stepShieldguardInterception(col);
  }
  S.stepTechUnits = stepTechUnits;

  // Expose a single entry point for render.js to pack aAnt.w for ANY role.
  S.packAntW = packAntW;

  // ---- Strategy-driven tech-unit spawn selection --------------------------
  // Genome levers (col.genome, see genome.js LEVER_KEYS):
  //   0 aggression, 1 defenseInvestment, 2 unitMix, 3 trailTrust, 4 forageRange,
  //   5 expansionDrive, 6 bossResponse, 7 repairUrgency, 8 riskTolerance.
  // Role scores are col-local only (genome + unit counts + foodBank) — no
  // cross-colony state, per DESIGN-RULES Rule 2. Mirrors the genome.js
  // techBranchAffinity pattern: small pure lever->score mappings.
  const TECH_ROLE_SCORE = {
    // Scout: trail-trusting scouts, NOT boosted by defense investment.
    scout: (g) => 0.25 + 0.55 * g[3] + 0.15 * (1 - g[1]),
    // Saboteur: aggression + boss response + smoke-bolder colonies (high riskTolerance = bold).
    saboteur: (g) => 0.25 + 0.60 * g[0] + 0.30 * g[6] + 0.25 * g[8],
    // Leader: defensive posture, moderate expansion drive.
    leader: (g) => 0.25 + 0.50 * g[1] + 0.20 * g[5],
    // Shieldguard: defense investment + repair urgency (bodyguard for the nest).
    shieldguard: (g) => 0.25 + 0.55 * g[1] + 0.30 * g[7],
    // Broodmother: expansion drive + forage range (mobile spawn engine).
    broodmother: (g) => 0.25 + 0.55 * g[5] + 0.30 * g[4]
  };
  // Tech spawn eligibility: unlocked + under permissive cap + affordable with a
  // light reserve floor (roleCost + one worker's food) so tech spending can't
  // drain the colony into starvation.
  const TECH_ROLE_NODE = {
    scout: 'brood_scout', saboteur: 'proj_saboteur', leader: 'brood_leader',
    shieldguard: 'brood_bodyguard', broodmother: 'brood_broodmother'
  };
  const TECH_ROLE_COST_KEY = {
    scout: 'scoutFoodCost', saboteur: 'saboteurFoodCost', leader: 'leaderFoodCost',
    shieldguard: 'guardFoodCost', broodmother: 'broodmotherFoodCost'
  };
  function techRoleCost(role) {
    return unitCfg()[TECH_ROLE_COST_KEY[role]] || 0;
  }
  function techRoleEligible(col, role) {
    if (typeof S.isTechUnlocked !== 'function') return false;
    const node = TECH_ROLE_NODE[role];
    if (!node || !S.isTechUnlocked(col, node)) return false;
    if (countTechUnits(col, role) >= unitCap(col, role)) return false;
    const floor = Math.max(1, S.CFG.sim.foodPerAnt || 10);
    return col.foodBank >= techRoleCost(role) + floor;
  }
  // Score every eligible tech role from the colony genome (neutral 0.5 levers
  // when genome absent), then weighted-random pick. If nothing is eligible or
  // affordable, fall through to the EXACT legacy share-based castes.
  function pickTechSpawnRole(col) {
    const g = (col && col.genome) ? col.genome : null;
    const neutral = g ? null : new Float32Array(S.K_LEVERS || 9).fill(0.5);
    const gv = g || neutral;
    let total = 0;
    const scores = [];
    const roles = [];
    for (const role in TECH_ROLE_SCORE) {
      if (!techRoleEligible(col, role)) continue;
      const s = Math.max(0.01, TECH_ROLE_SCORE[role](gv));
      roles.push(role); scores.push(s); total += s;
    }
    if (!roles.length) return null;
    let r = Math.random() * total;
    for (let i = 0; i < roles.length; i++) {
      r -= scores[i];
      if (r <= 0) return roles[i];
    }
    return roles[roles.length - 1];
  }
  S.pickTechSpawnRole = pickTechSpawnRole;

  function pickSpawnRole(col, allowArcher = true) {
    const share = getWarriorShare(col);
    const hShare = getHealerShare(col);
    const aShare = getArcherShare(col);
    const nextN = col.ants.length + 1;
    // Tech-gated units take priority over legacy castes when unlocked (inert
    // until core lands). Selection is strategy-weighted among eligible roles
    // (genome-driven scores); food cost + reserve floor is the real limiter.
    if (unitCfg().enabled) {
      const techRole = pickTechSpawnRole(col);
      if (techRole) return techRole;
    }
    const maxH = Math.floor(nextN * hShare);
    if (countHealers(col) < maxH) return 'healer';
    if (allowArcher && aShare > 0) {
      const maxA = Math.floor(nextN * aShare);
      if (countArchers(col) < maxA) return 'archer';
    }
    const maxS = Math.floor(nextN * share);
    return countSoldiers(col) < maxS ? 'soldier' : 'worker';
  }
  S.pickSpawnRole = pickSpawnRole;
  function makeAnt(col, x, y, turnBias, initHp, forceRole = null) {
    // Resolve the role first so cost-proportional durability (HP + lifespan) is
    // applied uniformly across ALL spawn paths (tech units, archers, promotions,
    // eggs, initial colony spawn) — callers may pass pre-scaled initHp (e.g.
    // spawnTechUnit) which is used as-is; otherwise scale the base antMaxHp by
    // the role's cost-derived HP multiplier. lifeMult is always stamped here so
    // aging and the UI read one consistent per-ant value.
    const role = forceRole || pickSpawnRole(col);
    const hpMult = roleHpMult(role);
    const lifeMult = roleLifeMult(role);
    const baseHp = initHp !== undefined ? initHp : Math.max(1, S.CFG.sim.antMaxHp) * hpMult;
    return {
      // Hot cache-line 1-2 fields (in-object V8 storage, zero PropertyArray indirection)
      id: nextAntId++,
      role,
      _dead: false,
      x,
      y,
      a: Math.random() * Math.PI * 2,
      hp: baseHp,
      _maxHp: baseHp,
      age: 0,
      lifeMult,
      lifeJitter: Math.random() * 2 - 1,
      carrying: false,
      building: null,
      combatTarget: null,
      helpTarget: null,
      helpTimer: 0,
      leashRetreatTimer: 0,
      raiding: false,
      guardRole: false,
      _wi: -1,
      _sepX: 0,
      _sepY: 0,
      _alarmReadyAt: 0,
      _nearFood0: -1,
      _nearFood1: -1,
      _hasNearFarm: false,
      _hasNearSeed: false,
      _nearFoodVer: -1,
      _sawFood: false,
      tunnelCell: null,
      _trapSlowUntil: 0,
      // Warm/cold fields
      turnBias,
      target: null,
      carrySeed: null,
      carryAmount: 0,
      raidStolenFrom: null,
      buildTimer: 0,
      plantingFarm: null,
      tendingFarm: null,
      tendTimer: 0,
      guardFarm: null,
      chaseOrigin: null,
      chaseTime: 0,
      targetCooldowns: null,
      steeringToEnemy: false,
      alarmCooldown: 0,
      guardState: 'none',
      guardNode: null,
      guardTimer: 0,
      healBeam: null,
      healerFleeing: false,
      convertTargetIdx: -1,
      convertTimer: 0,
      archerCooldown: 0,
      archerTarget: null,
      archerKiting: false,
      archerShotsFired: 0,
      damageDealt: 0,
      damageTaken: 0,
      kills: 0,
      foodDelivered: 0,
      auraBuff: 0,
      unitTimer: 0,
      eggTimer: 0,
      rooted: false,
      sabTargetIdx: -1,
      guardTargetAnt: null,
      _bossMarkT: 0,
      tunnelTime: 0,
      _noKiteEnemyChunk: false,
      _noFleeEnemyChunk: false,
      _wallHugDir: 0,
      _wallHugTime: 0,
      _chewExposeT: -999,
      _hitSolidTick: -1,
      _trapSlowMult: 1,
      _breachCd: 0,
      _raidAbort: false,
      _raidReevalT: 0,
      _raidReevals: 0,
      _raidUnderFire: false,
      _smokeBlightT: -999,
      _volatileCd: 0,
      _wallHugT: 0,
      raidObjectiveX: 0,
      raidObjectiveY: 0
    };
  }
  S.makeAnt = makeAnt;
  function enforceRoleQuota(col) {
    const share = getWarriorShare(col);
    const hShare = getHealerShare(col);
    const aShare = getArcherShare(col);
    const ants = col.ants;
    const nAnts = ants.length;
    const maxS = Math.floor(nAnts * share);
    const maxH = Math.floor(nAnts * hShare);
    const maxA = Math.floor(nAnts * aShare);
    const guardMult = (S.CFG.sim.tacticsEnabled && col.tactics) ? col.tactics.biases.guardSquadMult : 1.0;
    const targetGuardMax = Math.max(0, Math.round((S.CFG.sim.guardSquadSize ?? 8) * guardMult));
    if (col._rqLastN === nAnts && col._rqMaxS === maxS && col._rqMaxH === maxH &&
        col._rqMaxA === maxA && col._rqGuardMax === targetGuardMax && col._rqValid) {
      return;
    }
    let sCount = 0;
    let hCount = 0;
    let aCount = 0;
    let gCount = 0;
    for (let i = 0; i < nAnts; i++) {
      const a = ants[i];
      const role = a.role;
      if (role === 'soldier') {
        sCount++;
        if (sCount > maxS) {
          a.role = 'worker';
          a.combatTarget = null;
          a.chaseOrigin = null;
          a.chaseTime = 0;
          a.leashRetreatTimer = 0;
          a.steeringToEnemy = false;
          a.raiding = false;
          a.guardRole = false;
          a.guardState = 'none';
          a.guardNode = null;
          a.guardTimer = 0;
          sCount--;
        } else if (a.guardRole) {
          gCount++;
        }
      } else if (role === 'archer') {
        aCount++;
        if (a.raiding) a.raiding = false;
        if (a.guardRole) {
          a.guardRole = false;
          a.guardState = 'none';
          a.guardNode = null;
          a.guardTimer = 0;
        }
        if (aCount > maxA) {
          a.role = 'worker';
          a.archerTarget = null;
          a.archerKiting = false;
          a.combatTarget = null;
          a.chaseOrigin = null;
          a.chaseTime = 0;
          a.leashRetreatTimer = 0;
          aCount--;
        }
      } else if (role === 'healer') {
        hCount++;
        if (a.raiding) a.raiding = false;
        if (a.guardRole) {
          a.guardRole = false;
          a.guardState = 'none';
          a.guardNode = null;
          a.guardTimer = 0;
        }
        a.combatTarget = null;
        if (hCount > maxH) {
          a.role = 'worker';
          a.healBeam = null;
          a.healerFleeing = false;
          hCount--;
        }
      } else if (isTechUnitRole(role)) {
        // Tech-gated units are NOT subject to legacy caste quotas.
        if (a.raiding) a.raiding = false;
        if (a.guardRole) {
          a.guardRole = false;
          a.guardState = 'none';
          a.guardNode = null;
          a.guardTimer = 0;
        }
        if (role === 'shieldguard') a.combatTarget = null;
      } else {
        if (a.raiding) a.raiding = false;
        if (a.guardRole) {
          a.guardRole = false;
          a.guardState = 'none';
          a.guardNode = null;
          a.guardTimer = 0;
        }
      }
    }
    // Promote idle non-carrying, non-building workers to healers when below healerShare cap
    if (hCount < maxH) {
      for (let i = 0; i < nAnts && hCount < maxH; i++) {
        const a = ants[i];
        if (a.role === 'worker' && !a.carrying && !a.building && !a.raiding && a.raidStolenFrom == null) {
          a.role = 'healer';
          a.target = null;
          a.combatTarget = null;
          hCount++;
        }
      }
    }
    // Promote idle non-carrying, non-building workers to archers when below archerShare cap and colony can afford extra cost
    if (aCount < maxA) {
      const extraCost = Math.max(0, getArcherFoodCost() - S.CFG.sim.foodPerAnt);
      for (let i = 0; i < nAnts && aCount < maxA; i++) {
        if (extraCost > 0 && col.foodBank < extraCost + S.getStarveBankThreshold()) break;
        const a = ants[i];
        if (a.role === 'worker' && !a.carrying && !a.building && !a.raiding && a.raidStolenFrom == null) {
          if (extraCost > 0) col.foodBank -= extraCost;
          a.role = 'archer';
          refreshRoleDurability(a); // archer costs 2x worker food → scale HP/lifespan up
          a.target = null;
          a.combatTarget = null;
          a.archerCooldown = 0;
          a.archerTarget = null;
          a.archerKiting = false;
          aCount++;
        }
      }
    }
    // Promote idle non-carrying, non-building workers (never healers) to soldiers under active aggro / raid when below cap
    if (sCount < maxS && S.hasActiveAggro(col)) {
      for (let i = 0; i < nAnts && sCount < maxS; i++) {
        const a = ants[i];
        if (a.role === 'worker' && !a.carrying && !a.building && !a.raiding && a.raidStolenFrom == null) {
          a.role = 'soldier';
          a.target = null;
          sCount++;
        }
      }
    }
    // Maintain trail-guard warrior squad (drawn from existing soldier quota; never exceeds warriorShare)
    const targetGuards = targetGuardMax < sCount ? targetGuardMax : sCount;
    if (gCount > targetGuards) {
      let kept = 0;
      for (let i = 0; i < nAnts; i++) {
        const a = ants[i];
        if (a.role === 'soldier' && a.guardRole) {
          if (kept >= targetGuards) {
            a.guardRole = false;
            a.guardState = 'none';
            a.guardNode = null;
            a.guardTimer = 0;
          } else {
            kept++;
          }
        }
      }
    } else if (gCount < targetGuards) {
      for (let i = 0; i < nAnts && gCount < targetGuards; i++) {
        const a = ants[i];
        if (a.role === 'soldier' && !a.guardRole && !a.building && !a.carrying && !a.raiding) {
          a.guardRole = true;
          a.guardState = 'patrol';
          a.guardNode = null;
          a.guardTimer = 0;
          gCount++;
        }
      }
    }
    col._rqLastN = nAnts;
    col._rqMaxS = maxS;
    col._rqMaxH = maxH;
    col._rqMaxA = maxA;
    col._rqGuardMax = targetGuardMax;
    col._rqValid = true;
  }
  S.enforceRoleQuota = enforceRoleQuota;

  // Reusable per-colony soldier spatial hash buffers for O(soldiers) spacing separation (symmetric upper-triangle)
  let _sepHead = null, _sepNext = null, _sepX = null, _sepY = null, _sepOutX = null, _sepOutY = null, _sepRef = null;
  let _sepUsedCells = null;
  let _sepGridW = 0, _sepGridH = 0, _sepCap = 0;
  const _SEP_LUT_N = 256;
  const _SEP_F_LUT = new Float32Array(_SEP_LUT_N + 1);
  let _sepLutSpacing = -1;
  // 256-entry LUT for (1 - sqrt(u)) for u = d2/R2 in [0, 1] — eliminates Math.sqrt in 3-antenna sensing loops
  const _OMS_LUT_N = 256;
  const _ONE_MINUS_SQRT_LUT = new Float32Array(_OMS_LUT_N + 1);
  for (let i = 0; i <= _OMS_LUT_N; i++) _ONE_MINUS_SQRT_LUT[i] = 1 - Math.sqrt(i / _OMS_LUT_N);
  function computeWarriorSpacing(col, cols, rows) {
    const spacing = Math.max(0.5, S.CFG.sim.warriorSpacing ?? 2.5);
    const spacing2 = spacing * spacing;
    const invSpacing = 1 / spacing;
    const invSpacing2Scale = _SEP_LUT_N / spacing2;
    if (_sepLutSpacing !== spacing) {
      _sepLutSpacing = spacing;
      _SEP_F_LUT[0] = 1 / Math.sqrt(spacing2 * (0.5 / _SEP_LUT_N)) - invSpacing;
      for (let i = 1; i <= _SEP_LUT_N; i++) {
        const d2v = (i / _SEP_LUT_N) * spacing2;
        const fv = 1 / Math.sqrt(d2v) - invSpacing;
        _SEP_F_LUT[i] = fv > 0 ? fv : 0;
      }
    }
    const sepLut = _SEP_F_LUT;
    const cellSz = Math.max(2, Math.ceil(spacing));
    const invCellSz = 1 / cellSz;
    const gw = Math.max(1, Math.ceil(cols / cellSz));
    const gh = Math.max(1, Math.ceil(rows / cellSz));
    const ants = (col._soldiers && col._roleListsTick === S._warHashTick) ? col._soldiers : col.ants;
    const isSolList = (ants === col._soldiers);
    const nAnts = ants.length;
    if (nAnts === 0) return;
    if (!_sepHead || _sepGridW !== gw || _sepGridH !== gh) {
      _sepGridW = gw; _sepGridH = gh;
      _sepHead = new Int32Array(gw * gh);
      _sepHead.fill(-1);
      _sepUsedCells = new Int32Array(gw * gh);
    }
    if (nAnts > _sepCap) {
      _sepCap = Math.max(256, nAnts * 2);
      _sepNext = new Int32Array(_sepCap);
      _sepX = new Float32Array(_sepCap);
      _sepY = new Float32Array(_sepCap);
      _sepOutX = new Float32Array(_sepCap);
      _sepOutY = new Float32Array(_sepCap);
      _sepRef = new Array(_sepCap);
    }
    const sepHead = _sepHead, sepNext = _sepNext, sepX = _sepX, sepY = _sepY;
    const sepOutX = _sepOutX, sepOutY = _sepOutY, sepRef = _sepRef, sepUsed = _sepUsedCells;
    const gwM1 = gw - 1, ghM1 = gh - 1;
    let si = 0, nUsed = 0;
    for (let i = 0; i < nAnts; i++) {
      const a = ants[i];
      if (!isSolList && a.role !== 'soldier') continue;
      a._sepX = 0;
      a._sepY = 0;
      if (a._dead || a.building || a.carrying || a.raiding) continue;
      const ax = a.x, ay = a.y;
      sepX[si] = ax;
      sepY[si] = ay;
      sepOutX[si] = 0;
      sepOutY[si] = 0;
      sepRef[si] = a;
      let bx = (ax * invCellSz) | 0;
      if (bx < 0) bx = 0; else if (bx > gwM1) bx = gwM1;
      let by = (ay * invCellSz) | 0;
      if (by < 0) by = 0; else if (by > ghM1) by = ghM1;
      const bIdx = by * gw + bx;
      const prevH = sepHead[bIdx];
      if (prevH === -1) sepUsed[nUsed++] = bIdx;
      sepNext[si] = prevH;
      sepHead[bIdx] = si;
      si++;
    }
    if (si < 2) {
      for (let u = 0; u < nUsed; u++) sepHead[sepUsed[u]] = -1;
      return;
    }
    // Forward-neighbor occupied-cell sweep: each cell processes intra-cell pairs + 4 forward neighbors (right, down-left, down, down-right)
    for (let u = 0; u < nUsed; u++) {
      const bIdx = sepUsed[u];
      const cy = (bIdx / gw) | 0;
      const cx = bIdx - cy * gw;
      const headC = sepHead[bIdx];
      // 1. Intra-cell pairs
      for (let i = headC; i !== -1; i = sepNext[i]) {
        const ax = sepX[i], ay = sepY[i];
        let sx = 0, sy = 0;
        for (let j = sepNext[i]; j !== -1; j = sepNext[j]) {
          const dx = ax - sepX[j], dy = ay - sepY[j];
          const d2 = dx * dx + dy * dy;
          if (d2 < spacing2) {
            if (d2 > 1e-6) {
              const f = sepLut[(d2 * invSpacing2Scale) | 0];
              const fx = dx * f, fy = dy * f;
              sx += fx; sy += fy;
              sepOutX[j] -= fx;
              sepOutY[j] -= fy;
            } else {
              const angI = (sepRef[i].id * 2.39996) * _LUT_SCALE;
              sx += _COS_LUT[angI & _LUT_MASK];
              sy += _SIN_LUT[angI & _LUT_MASK];
              const angJ = (sepRef[j].id * 2.39996) * _LUT_SCALE;
              sepOutX[j] += _COS_LUT[angJ & _LUT_MASK];
              sepOutY[j] += _SIN_LUT[angJ & _LUT_MASK];
            }
          }
        }
        sepOutX[i] += sx;
        sepOutY[i] += sy;
      }
      // 2. Forward neighbors (dx=+1,dy=0), (dx=-1..+1,dy=+1)
      let nb0 = (cx < gwM1) ? sepHead[bIdx + 1] : -1;
      let nb1 = -1, nb2 = -1, nb3 = -1;
      if (cy < ghM1) {
        const nextRow = bIdx + gw;
        if (cx > 0) nb1 = sepHead[nextRow - 1];
        nb2 = sepHead[nextRow];
        if (cx < gwM1) nb3 = sepHead[nextRow + 1];
      }
      if (nb0 !== -1 || nb1 !== -1 || nb2 !== -1 || nb3 !== -1) {
        for (let ni = 0; ni < 4; ni++) {
          const headN = ni === 0 ? nb0 : (ni === 1 ? nb1 : (ni === 2 ? nb2 : nb3));
          if (headN === -1) continue;
          for (let i = headC; i !== -1; i = sepNext[i]) {
            const ax = sepX[i], ay = sepY[i];
            let sx = 0, sy = 0;
            for (let j = headN; j !== -1; j = sepNext[j]) {
              const dx = ax - sepX[j], dy = ay - sepY[j];
              const d2 = dx * dx + dy * dy;
              if (d2 < spacing2) {
                if (d2 > 1e-6) {
                  const f = sepLut[(d2 * invSpacing2Scale) | 0];
                  const fx = dx * f, fy = dy * f;
                  sx += fx; sy += fy;
                  sepOutX[j] -= fx;
                  sepOutY[j] -= fy;
                } else {
                  const angI = (sepRef[i].id * 2.39996) * _LUT_SCALE;
                  sx += _COS_LUT[angI & _LUT_MASK];
                  sy += _SIN_LUT[angI & _LUT_MASK];
                  const angJ = (sepRef[j].id * 2.39996) * _LUT_SCALE;
                  sepOutX[j] += _COS_LUT[angJ & _LUT_MASK];
                  sepOutY[j] += _SIN_LUT[angJ & _LUT_MASK];
                }
              }
            }
            sepOutX[i] += sx;
            sepOutY[i] += sy;
          }
        }
      }
    }
    for (let u = 0; u < nUsed; u++) sepHead[sepUsed[u]] = -1;
    for (let i = 0; i < si; i++) {
      const a = sepRef[i];
      a._sepX = sepOutX[i];
      a._sepY = sepOutY[i];
    }
  }
  S.computeWarriorSpacing = computeWarriorSpacing;

  // Reusable scratch buffers & constants for decomposed TurboFan-compilable simulation passes
  const COS_065 = Math.cos(0.65);
  const SIN_065 = Math.sin(0.65);
  const COS_11 = Math.cos(1.1);
  const SIN_11 = Math.sin(1.1);
  const _PI = Math.PI;
  const _TWO_PI = Math.PI * 2;
  const _INV_TWO_PI = 1 / _TWO_PI;
  const _COS_LUT = S.COS_LUT;
  const _SIN_LUT = S.SIN_LUT;
  const _LUT_MASK = S.LUT_MASK;
  const _LUT_SCALE = S.LUT_SCALE;
  function _wrap(d) {
    if (d <= _PI && d >= -_PI) return d;
    return d - Math.round(d * _INV_TWO_PI) * _TWO_PI;
  }
  function _clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function _atan2(y, x) {
    const ax = x < 0 ? -x : x;
    const ay = y < 0 ? -y : y;
    const mx = ax > ay ? ax : ay;
    if (mx === 0) return 0;
    const mn = ax < ay ? ax : ay;
    const a = mn / mx;
    const s = a * a;
    let r = ((-0.0464964749 * s + 0.15931422) * s - 0.327622764) * s * a + a;
    if (ay > ax) r = 1.5707963267948966 - r;
    if (x < 0) r = 3.141592653589793 - r;
    return y < 0 ? -r : r;
  }
  let _foodAvoidMask = new Uint8Array(64);
  let _fdX = new Float32Array(64);
  let _fdY = new Float32Array(64);
  let _fdFoodVer = 0;
  // Hoisted stepColonyAnts colony/substep invariants (eliminates 16-37 argument stack spills per ant substep!)
  let _scBakedSmoke = null, _scBlockKind = null, _scBlockGrid = null;
  let _scSmokeCoarse = null, _scSmokeCoarseW = 0;
  let _scFAvoidArr = null, _scFAvoidVal = null, _scFAvoidOwn = null, _scFAvoidStamp = 0;
  let _pickupCoarse = null, _pickupCoarseW = 0, _pickupCoarseH = 0;
  let _scHasGates = false, _scCols = 0, _scRows = 0, _scColsM1 = 0, _scRowsM1 = 0, _scOwnerVal = 0;
  function _fastSmokeAt(x, y) {
    let xi = x | 0;
    if (xi < 0) xi = 0; else if (xi > _scColsM1) xi = _scColsM1;
    let yi = y | 0;
    if (yi < 0) yi = 0; else if (yi > _scRowsM1) yi = _scRowsM1;
    const idx = yi * _scCols + xi;
    if (_scHasGates && _scBlockKind[idx] === 2) {
      const bo = _scBlockGrid[idx];
      if (bo !== 0) {
        if (_scOwnerVal > 0 && bo !== _scOwnerVal) return 2.0;
      } else if (_scOwnerVal > 0) {
        return _scBakedSmoke[idx] + 10.0;
      }
    }
    return _scBakedSmoke[idx];
  }
  // Hoisted per-colony steering invariants for steerForagerAnt / steerWarFighterAnt / steerInSmokeAnt / steerArcherAnt
  let _scCol = null, _scSub = 0, _scSubSteps = 1, _scSubDt = 0.05, _scSqrtSubDt = 0.2236;
  let _scA = null, _scHx = 0, _scHy = 0, _scMaxX = 0, _scMaxY = 0;
  let _scThresh = 0.5, _scObsDist = 6, _scObsStrength = 1, _scRingR = 11, _scEngR = 1.5, _scStepLen = 1;
  let _scSepW = 2.6, _scPStructEngR2 = 56, _scMaxSubMove = 0, _scMyColIdx = 0;
  let _scFoodSenseR = 20, _scFoodSenseR2 = 400, _scInvFoodSenseR = 0.05;
  let _scFoodPreR2 = 600, _scFoodPreBufR2 = 900, _scHomeSenseR2 = 500, _scInvHomeSenseR = 0.04;
  let _scAlarmRepelW = 0.48, _scAlarmCells = null;
  let _scTrailAvoidThresh = 0.5, _scTrailAvoidW = 1.5, _scUseTrailAvoid = false, _scInvTrailAvoidScale = 0.0625;
  let _scAvoidR2 = 72, _scHasAnyAvoidFood = false, _scNFoods = 0;
  let _scPherCur = null, _scPherExitCur = null, _scPherAlarmCur = null;
  let _scColGates = null, _scColHubs = null, _scFoods = null;
  let _scCosSA = 0.8, _scSinSA = 0.58, _scOwnBit = 1, _scForeignMask = -2;
  let _scTrailTrustMult = 1.0, _scColSmokeSee = false, _scSmokeGeneAff = 0;
  let _scSeedSenseR2 = 900, _scInvSeedSenseR = 0.03, _scSeedPreBufR2 = 1200;
  let _scLocalRallyR2 = 484;
  const _woundedAllies = [];
  let _waX = new Float32Array(256);
  let _waY = new Float32Array(256);
  const _breachedStructs = [];
  const _routineStructs = [];
  const _structEntryPool = [];
  let _structEntryPoolUsed = 0;
  function allocStructEntry(idx, x, y, maxHp) {
    let e = _structEntryPool[_structEntryPoolUsed];
    if (!e) {
      e = { idx, x, y, maxHp };
      _structEntryPool.push(e);
    } else {
      e.idx = idx; e.x = x; e.y = y; e.maxHp = maxHp;
    }
    _structEntryPoolUsed++;
    return e;
  }

  // Healer AI helper (returns -1 if not handled; else moveScale >= 0)
  function steerHealerAnt(
    col, ant, sub, subSteps, subDt, sqrtSubDt, A, hx, hy, cols,
    warOn, myColIdx, healerEnemyMask, healerFleeCells, healerFleeR, healerFleeR2,
    antMaxHpNow, healR, healR2, healSeekR2, antHealRate, nestHealRate, structHealRate,
    healFoodPerHp, healReserve, woundedAllies, breachedStructs, routineStructs, maxSubMove
  ) {
    ant.healBeam = null;
    ant.healerFleeing = false;
    let moveScale = 1.0;
    let handled = false;

    // 1. Check nearby enemy ants (2x2 packed CSR grid + substep triangle-inequality skip)
    let nearEnX = 0, nearEnY = 0, nearEnD2 = healerFleeR2;
    if (warOn && S.colonies.length > 1 && S.warPackW > 0 && (sub === 0 || !ant._noFleeEnemyChunk)) {
      const invWarCell = 1 / S.WAR_CELL;
      const gw = S.warGridW, gh = S.warGridH, gwM1 = gw - 1, ghM1 = gh - 1;
      const ax = ant.x, ay = ant.y;
      let hcx = (ax * invWarCell) | 0;
      if (hcx < 0) hcx = 0; else if (hcx > gwM1) hcx = gwM1;
      let hcy = (ay * invWarCell) | 0;
      if (hcy < 0) hcy = 0; else if (hcy > ghM1) hcy = ghM1;
      const checkR = healerFleeR;
      const checkR2 = healerFleeR2;
      const checkCells4 = Math.max(1, Math.ceil(checkR * invWarCell));
      const mayHaveEnemy = (myColIdx >= 31 || checkCells4 > S.warRangeRad || (S.warBucketRangeMask[hcy * gw + hcx] & healerEnemyMask) !== 0);
      let anyInBuf = false;
      if (mayHaveEnemy) {
        const pw = S.warPackW, ph = S.warPackH, pwM1 = pw - 1, phM1 = ph - 1;
        const pCell = S.WAR_PACK_CELL, invPCell = 1 / pCell;
        const warCellMask = S.warCellMask;
        const warCellRunStart = S.warCellRunStart, warCellRunEnd = S.warCellRunEnd;
        const warRunCol = S.warRunCol, warRunStart = S.warRunStart, warRunEnd = S.warRunEnd;
        const warPackX = S.warPackX, warPackY = S.warPackY;
        let pcx = (ax * invPCell) | 0;
        if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
        let pcy = (ay * invPCell) | 0;
        if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
        const pRad = Math.max(1, Math.ceil(checkR * invPCell));
        const bx0 = pcx > pRad ? pcx - pRad : 0;
        const bx1 = pcx + pRad < pwM1 ? pcx + pRad : pwM1;
        const by0 = pcy > pRad ? pcy - pRad : 0;
        const by1 = pcy + pRad < phM1 ? pcy + pRad : phM1;
        for (let by = by0; by <= by1; by++) {
          const pMinY = by * pCell, pMaxY = pMinY + pCell;
          const bdy = ay < pMinY ? (pMinY - ay) : (ay > pMaxY ? (ay - pMaxY) : 0);
          const bdy2 = bdy * bdy;
          const limY2 = anyInBuf ? nearEnD2 : checkR2;
          if (bdy2 >= limY2) continue;
          const ro = by * pw;
          for (let bx = bx0; bx <= bx1; bx++) {
            const c = ro + bx;
            if (myColIdx < 31 && (warCellMask[c] & healerEnemyMask) === 0) continue;
            const pMinX = bx * pCell, pMaxX = pMinX + pCell;
            const bdx = ax < pMinX ? (pMinX - ax) : (ax > pMaxX ? (ax - pMaxX) : 0);
            const lim2 = anyInBuf ? nearEnD2 : checkR2;
            if (bdx * bdx + bdy2 >= lim2) continue;
            for (let r = warCellRunStart[c], rEnd = warCellRunEnd[c]; r < rEnd; r++) {
              if (warRunCol[r] === myColIdx) continue;
              for (let k = warRunStart[r], kEnd = warRunEnd[r]; k < kEnd; k++) {
                const ex = warPackX[k], ey = warPackY[k];
                const edx = ex - ax, edy = ey - ay;
                const ed2 = edx * edx + edy * edy;
                if (ed2 < checkR2) {
                  anyInBuf = true;
                  if (ed2 < nearEnD2) { nearEnD2 = ed2; nearEnX = ex; nearEnY = ey; }
                }
              }
            }
          }
        }
      }
      if (sub === 0) ant._noFleeEnemyChunk = !anyInBuf;
    }
    if (nearEnD2 < healerFleeR2) {
      ant.healerFleeing = true;
      const fleeA = _atan2(ant.y - nearEnY, ant.x - nearEnX);
      ant.a += _wrap(fleeA - ant.a) * _clamp(11.0 * subDt, 0, 0.96)
             + (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * 0.8;
      handled = true;
    } else if (!ant.carrying && col.foodBank > healReserve) {
      const availFood = col.foodBank - healReserve;
      const maxAffordableHp = healFoodPerHp > 0 ? (availFood / healFoodPerHp) : Infinity;
      let htx = 0, hty = 0, hasHealGoal = false;

      // Priority 1: Wounded allied ants (packed Float32 coords + swap-prune healed/dead entries in O(1))
      let bestAlly = null, bestAllyD2 = healSeekR2;
      const hax = ant.x, hay = ant.y;
      for (let wi2 = woundedAllies.length - 1; wi2 >= 0; wi2--) {
        const adx = _waX[wi2] - hax, ady = _waY[wi2] - hay;
        const ad2 = adx * adx + ady * ady;
        if (ad2 >= bestAllyD2) continue;
        const wa = woundedAllies[wi2];
        const waCap = (wa._maxHp || antMaxHpNow) - 0.05;
        if (wa._dead || wa.hp <= 0 || wa.hp >= waCap) {
          const last = woundedAllies.length - 1;
          woundedAllies[wi2] = woundedAllies[last];
          _waX[wi2] = _waX[last];
          _waY[wi2] = _waY[last];
          woundedAllies.pop();
          continue;
        }
        if (wa === ant) continue;
        // Re-check exact live position in case ally moved in an earlier substep
        const ldx = wa.x - hax, ldy = wa.y - hay;
        const ld2 = ldx * ldx + ldy * ldy;
        _waX[wi2] = wa.x; _waY[wi2] = wa.y;
        if (ld2 < bestAllyD2) { bestAllyD2 = ld2; bestAlly = wa; }
      }
      if (bestAlly) {
        htx = bestAlly.x; hty = bestAlly.y; hasHealGoal = true;
        if (bestAllyD2 <= healR2 && maxAffordableHp > 0) {
          const allyCap = bestAlly._maxHp || antMaxHpNow;
          const dh = Math.min(antHealRate * subDt, allyCap - bestAlly.hp, maxAffordableHp);
          if (dh > 0) {
            bestAlly.hp = Math.min(allyCap, bestAlly.hp + dh);
            const cost = dh * healFoodPerHp;
            col.foodBank = Math.max(0, col.foodBank - cost);
            col.healsAntHp = (col.healsAntHp || 0) + dh;
            col.healFoodSpent = (col.healFoodSpent || 0) + cost;
            ant.healBeam = { x: bestAlly.x, y: bestAlly.y, kind: 'ant' };
            moveScale = 0.25;
          }
        }
      }

      // Priority 2: Colony nest if < 50% HP
      if (!hasHealGoal && col.nestHp > 0 && col.nestHp < col.maxNestHp * 0.5) {
        const ndx = hx - ant.x, ndy = hy - ant.y;
        const nd2 = ndx * ndx + ndy * ndy;
        htx = hx; hty = hy; hasHealGoal = true;
        const nestHealR = healR + 2.5;
        if (nd2 <= nestHealR * nestHealR && maxAffordableHp > 0) {
          const dh = Math.min(nestHealRate * subDt, col.maxNestHp - col.nestHp, maxAffordableHp);
          if (dh > 0) {
            col.nestHp = Math.min(col.maxNestHp, col.nestHp + dh);
            const cost = dh * healFoodPerHp;
            col.foodBank = Math.max(0, col.foodBank - cost);
            col.healsNestHp = (col.healsNestHp || 0) + dh;
            col.healFoodSpent = (col.healFoodSpent || 0) + cost;
            ant.healBeam = { x: hx, y: hy, kind: 'nest' };
            moveScale = 0.2;
          }
        }
      }

      // Priority 3/4: Breached or routine damaged structures
      if (!hasHealGoal && (breachedStructs.length > 0 || routineStructs.length > 0)) {
        const list = breachedStructs.length > 0 ? breachedStructs : routineStructs;
        let bestS = null, bestSD2 = healSeekR2;
        for (let si2 = 0; si2 < list.length; si2++) {
          const st = list[si2];
          const curHp = S.world.blockHp[st.idx];
          if (curHp <= 0 || curHp >= st.maxHp - 0.1) continue;
          const sdx = st.x - ant.x, sdy = st.y - ant.y;
          const sd2 = sdx * sdx + sdy * sdy;
          if (sd2 < bestSD2) { bestSD2 = sd2; bestS = st; }
        }
        if (bestS) {
          htx = bestS.x; hty = bestS.y; hasHealGoal = true;
          const structHealR = healR + 1.0;
          if (bestSD2 <= structHealR * structHealR && maxAffordableHp > 0) {
            const curHp = S.world.blockHp[bestS.idx];
            const dh = Math.min(structHealRate * subDt, bestS.maxHp - curHp, maxAffordableHp);
            if (dh > 0) {
              S.world.blockHp[bestS.idx] = Math.min(bestS.maxHp, curHp + dh);
              col.health = (col.health || 0) + dh;
              const cost = dh * healFoodPerHp;
              col.foodBank = Math.max(0, col.foodBank - cost);
              col.healsStructHp = (col.healsStructHp || 0) + dh;
              col.healFoodSpent = (col.healFoodSpent || 0) + cost;
              ant.healBeam = { x: bestS.x, y: bestS.y, kind: 'struct' };
              moveScale = 0.2;
            }
          }
        }
      }

      // Priority 4b: Routine nest repair (>= 50% but < 100%)
      if (!hasHealGoal && col.nestHp > 0 && col.nestHp < col.maxNestHp - 0.05) {
        const ndx = hx - ant.x, ndy = hy - ant.y;
        const nd2 = ndx * ndx + ndy * ndy;
        if (nd2 <= healSeekR2) {
          htx = hx; hty = hy; hasHealGoal = true;
          const nestHealR = healR + 2.5;
          if (nd2 <= nestHealR * nestHealR && maxAffordableHp > 0) {
            const dh = Math.min(nestHealRate * subDt, col.maxNestHp - col.nestHp, maxAffordableHp);
            if (dh > 0) {
              col.nestHp = Math.min(col.maxNestHp, col.nestHp + dh);
              const cost = dh * healFoodPerHp;
              col.foodBank = Math.max(0, col.foodBank - cost);
              col.healsNestHp = (col.healsNestHp || 0) + dh;
              col.healFoodSpent = (col.healFoodSpent || 0) + cost;
              ant.healBeam = { x: hx, y: hy, kind: 'nest' };
              moveScale = 0.2;
            }
          }
        }
      }

      // Priority 5: Convert nearby neutral/abandoned walls & gates
      let convertingNeutral = false;
      if (!hasHealGoal && S.world.neutralCells && S.world.neutralCells.size > 0) {
        const convCost = Math.max(0, S.CFG.sim.convertFoodCost ?? 15);
        if (col.foodBank >= convCost + healReserve) {
          const convR2 = 2.6 * 2.6;
          let bestNIdx = -1, bestND2 = healSeekR2;
          if (ant.convertTargetIdx >= 0 && S.world.neutralCells.has(ant.convertTargetIdx)) {
            const tIdx = ant.convertTargetIdx;
            const tk2 = S.world.blockKind[tIdx];
            if (S.world.blockGrid[tIdx] === 0 && (tk2 === 1 || tk2 === 2)) {
              const tdx = ((tIdx % cols) + 0.5) - ant.x;
              const tdy = (((tIdx / cols) | 0) + 0.5) - ant.y;
              const td2 = tdx * tdx + tdy * tdy;
              if (td2 <= convR2) { bestNIdx = tIdx; bestND2 = td2; }
            }
          }
          if (bestNIdx === -1) {
            for (const nIdx of S.world.neutralCells) {
              if (S.world.blockGrid[nIdx] !== 0) continue;
              const nk2 = S.world.blockKind[nIdx];
              if (nk2 !== 1 && nk2 !== 2) continue;
              const nx = (nIdx % cols) + 0.5;
              const ny = ((nIdx / cols) | 0) + 0.5;
              const ndx = nx - ant.x, ndy = ny - ant.y;
              const nd2 = ndx * ndx + ndy * ndy;
              if (nd2 < bestND2) { bestND2 = nd2; bestNIdx = nIdx; }
            }
          }
          if (bestNIdx !== -1) {
            const nxCell = bestNIdx % cols;
            const nyCell = (bestNIdx / cols) | 0;
            htx = nxCell + 0.5;
            hty = nyCell + 0.5;
            hasHealGoal = true;
            if (bestND2 <= convR2) {
              convertingNeutral = true;
              if (ant.convertTargetIdx !== bestNIdx) {
                ant.convertTargetIdx = bestNIdx;
                ant.convertTimer = 0;
              }
              ant.convertTimer += subDt;
              ant.healBeam = { x: htx, y: hty, kind: 'convert' };
              moveScale = 0.0;
              const reqTime = Math.max(0.1, S.CFG.sim.convertTime ?? 4.0);
              if (ant.convertTimer >= reqTime) {
                S.convertNeutralWall(col, nxCell, nyCell, { ant });
                ant.convertTargetIdx = -1;
                ant.convertTimer = 0;
              }
            }
          }
        }
      }
      if (!convertingNeutral && ant.convertTargetIdx !== -1) {
        ant.convertTargetIdx = -1;
        ant.convertTimer = 0;
      }

      if (hasHealGoal) {
        const ha2 = _atan2(hty - ant.y, htx - ant.x);
        ant.a += _wrap(ha2 - ant.a) * _clamp(9.0 * subDt, 0, 0.94)
               + (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * 0.9;
        handled = true;
      }
    } else if (ant.convertTargetIdx !== -1) {
      ant.convertTargetIdx = -1;
      ant.convertTimer = 0;
    }
    if (sub === subSteps - 1 && ant.healBeam) {
      col._healBeams.push({ x0: ant.x, y0: ant.y, x1: ant.healBeam.x, y1: ant.healBeam.y, kind: ant.healBeam.kind });
    }
    return handled ? moveScale : -1;
  }

  function steerRaiderAnt(ant, subDt, sqrtSubDt, A, hx, hy, ownerVal, ringR, raidTargetCol, raidTargetGates, colGates, foods) {
    const thx = raidTargetCol.home.x, thy = raidTargetCol.home.y;
    let rtx = thx, rty = thy;
    let targetingFarm = false;
    // fort_decoy (Decoy Beacon): a local lure pull — a raider within the victim's
    // decoyLureRadius of an enemy decoy beacon steers toward it. Per-ant local
    // steering (Rule 2 compliant: no colony-wide broadcast); the decoy's pheromone
    // deposit is untouched. Guarded: inert until raid-intel's decoy scanner exists.
    if (typeof S.raidDecoyLure === 'function') {
      const lure = S.raidDecoyLure(ant, raidTargetCol);
      if (lure) { rtx = lure.x; rty = lure.y; }
    }
    // Stage-2 raid objective (spec §6, lead merge): when the raid recorded a
    // specific objective inside the victim, steer to it instead of re-targeting
    // farms. Guarded: inert until raid-intel's objective system exists.
    if (typeof S.raidObjectiveSteer === 'function' && S.raidObjectiveSteer(ant, raidTargetCol)) {
      rtx = ant.raidObjectiveX;
      rty = ant.raidObjectiveY;
      targetingFarm = true; // inside-the-ring semantics: don't chase gates for it
    } else {
    // Prioritize enemy farms (black farms highest, then normal farms) as raid targets
    const bestFarm = S.pickBestEnemyFarmForRaid(raidTargetCol, ant.x, ant.y);
    if (bestFarm) {
      rtx = bestFarm.x;
      rty = bestFarm.y;
      targetingFarm = true;
    } else if (raidTargetCol.foodBank < 1 && foods.length > 0) {
      const nearFoodR2 = (ringR + 8) * (ringR + 8);
      let bestF = null, bestFD2 = Infinity;
      for (let f = 0; f < foods.length; f++) {
        const fd = foods[f];
        if (fd.amount <= 0) continue;
        const fdx = fd.x - thx, fdy = fd.y - thy;
        if (fdx * fdx + fdy * fdy > nearFoodR2) continue;
        const adx = fd.x - ant.x, ady = fd.y - ant.y;
        const ad2 = adx * adx + ady * ady;
        if (ad2 < bestFD2) { bestFD2 = ad2; bestF = fd; }
      }
      if (bestF) { rtx = bestF.x; rty = bestF.y; }
    }
    const targetInsideRing = !targetingFarm || (((rtx - thx) ** 2 + (rty - thy) ** 2) < (ringR - 0.5) ** 2);
    if (raidTargetGates && targetInsideRing) {
      const dxT = ant.x - thx, dyT = ant.y - thy;
      const td2 = dxT * dxT + dyT * dyT;
      if (td2 > (ringR - 0.5) * (ringR - 0.5)) {
        const invTd = 1 / Math.sqrt(td2);
        const ux = dxT * invTd, uy = dyT * invTd;
        const targetWalled =
          S.isSolidForAnt(thx + ux * (ringR - 0.6), thy + uy * (ringR - 0.6), ownerVal) ||
          S.isSolidForAnt(thx + ux * ringR, thy + uy * ringR, ownerVal) ||
          S.isSolidForAnt(thx + ux * (ringR + 0.6), thy + uy * (ringR + 0.6), ownerVal);
        if (targetWalled) {
          let nearG = raidTargetGates[0], nearD2 = Infinity;
          for (let gi = 0; gi < raidTargetGates.length; gi++) {
            const g = raidTargetGates[gi];
            const dx = g.x - ant.x, dy = g.y - ant.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < nearD2) { nearD2 = d2; nearG = g; }
          }
          rtx = nearG.x;
          rty = nearG.y;
        }
      }
    }
    if (colGates) {
      const dxH = ant.x - hx, dyH = ant.y - hy;
      const hd2 = dxH * dxH + dyH * dyH;
      if (hd2 < (ringR - 0.6) * (ringR - 0.6)) {
        const tdx = rtx - hx, tdy = rty - hy;
        const td = Math.sqrt(tdx * tdx + tdy * tdy) || 1;
        if (td > ringR - 0.5) {
          const ux = tdx / td, uy = tdy / td;
          if (S.isSolidForAnt(hx + ux * ringR, hy + uy * ringR, ownerVal)) {
            let nearG = colGates[0], nearGD2 = Infinity;
            for (let gi = 0; gi < colGates.length; gi++) {
              const g = colGates[gi];
              const dx = g.x - rtx, dy = g.y - rty;
              const d2 = dx * dx + dy * dy;
              if (d2 < nearGD2) { nearGD2 = d2; nearG = g; }
            }
            const gdAnt2 = (nearG.x - ant.x) * (nearG.x - ant.x) + (nearG.y - ant.y) * (nearG.y - ant.y);
            if (gdAnt2 <= 0.64) {
              rtx = nearG.exitX;
              rty = nearG.exitY;
            } else {
              rtx = nearG.x;
              rty = nearG.y;
            }
          }
        }
      }
    }
    }
    const ra = Math.atan2(rty - ant.y, rtx - ant.x);
    ant.a += S.wrapAngle(ra - ant.a) * S.clampNum(9.0 * subDt, 0, 0.92)
           + (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * 0.9;
  }

  function steerTrailGuardAnt(
    col, ant, subDt, sqrtSubDt, A, hx, hy, cols, rows, maxX, maxY, ownerVal,
    thresh, engR, stepLen, sepW, ringR, foodSenseR2, invFoodSenseR, pherCur, colGates, foods
  ) {
    const guardNodeR = Math.max(2.0, S.CFG.sim.guardNodeRadius ?? 4.5);
    const guardNodeR2 = guardNodeR * guardNodeR;
    const guardReeval = Math.max(2.0, S.CFG.sim.guardReevalInterval ?? 20.0);
    const guardMaxDist = Math.max(15.0, S.CFG.sim.guardMaxPathDist ?? 65.0);
    let gtx = hx, gty = hy;
    let guardCloseTurn = false;
    let moveScale = 1.0;
    const tgt = ant.combatTarget;
    if (tgt && !tgt._dead && tgt.hp > 0) {
      gtx = tgt.x;
      gty = tgt.y;
      ant.steeringToEnemy = true;
      const td = Math.sqrt((gtx - ant.x) * (gtx - ant.x) + (gty - ant.y) * (gty - ant.y));
      if (td < 4.0) guardCloseTurn = true;
      if (td <= engR * 1.35) {
        moveScale = td <= 0.65 ? 0.15 : S.clampNum((td - 0.45) / (stepLen || 1), 0.2, 0.75);
      }
    } else if (col._nestThreatened && ((ant.x - hx) ** 2 + (ant.y - hy) ** 2) <= ((col._defendR || 10) + 12.0) ** 2) {
      // Nest defense takes priority over farm/trail patrol when nest is threatened
      gtx = hx; gty = hy;
    } else if (ant.leashRetreatTimer > 0) {
      if (ant.guardFarm && S.world.farms.indexOf(ant.guardFarm) !== -1 && ant.guardFarm.hp > 0) {
        gtx = ant.guardFarm.x; gty = ant.guardFarm.y;
      } else if (ant.guardState === 'guard' && ant.guardNode && ant.guardNode.amount > 0) {
        gtx = ant.guardNode.x; gty = ant.guardNode.y;
      } else {
        gtx = hx; gty = hy;
      }
    } else {
      // Farm guard priority: guards prefer patrolling near owned farms (black farms weighted highest)
      if (ant.guardFarm && (S.world.farms.indexOf(ant.guardFarm) === -1 || ant.guardFarm.hp <= 0 || ant.guardFarm.ownerColId !== col.id)) {
        ant.guardFarm = null;
      }
      const ownFarmsG = col._ownedFarms || S.world.farms;
      if (!ant.guardFarm && ownFarmsG.length > 0 && (ant.guardState !== 'guard' || !ant.guardNode)) {
        let bestFm = null, bestFmSc = -Infinity;
        for (let fi = 0; fi < ownFarmsG.length; fi++) {
          const fm = ownFarmsG[fi];
          if (fm.ownerColId !== col.id || fm.hp <= 0) continue;
          // Deterministic per-ant spread across owned farms, weighting black farms 2.5x higher
          const hash = ((ant.id * 2654435761 + fm.id * 40503) >>> 0) / 4294967296;
          const sc = (fm.isBlack ? 2.5 : 1.0) + hash * 0.85;
          if (sc > bestFmSc) { bestFmSc = sc; bestFm = fm; }
        }
        if (bestFm) {
          ant.guardFarm = bestFm;
          ant.guardNode = null;
          ant.guardState = 'guard';
          ant.guardTimer = 0;
        }
      }
      if (ant.guardFarm) {
        const gf = ant.guardFarm;
        const orbitAng = ((ant.id * 2.39996) % (Math.PI * 2)) + S.worldSimTime * 0.25;
        gtx = S.clampNum(gf.x + Math.cos(orbitAng) * 3.0, 2, maxX - 1);
        gty = S.clampNum(gf.y + Math.sin(orbitAng) * 3.0, 2, maxY - 1);
        const gd2 = (gtx - ant.x) * (gtx - ant.x) + (gty - ant.y) * (gty - ant.y);
        if (gd2 < 4.0) moveScale = 0.35;
      } else {
      ant.guardTimer = (ant.guardTimer || 0) + subDt;
      if (ant.guardState === 'guard') {
        const gn = ant.guardNode;
        const nodeAlive = !!(gn && gn.amount > 0 && foods.indexOf(gn) !== -1);
        if (!nodeAlive) {
          ant.guardNode = null;
          ant.guardState = 'retreat';
          ant.guardTimer = 0;
        } else if (ant.guardTimer >= guardReeval) {
          ant.guardTimer = 0;
          const pHere = Math.max(
            S.pherAt(pherCur, cols, rows, gn.x, gn.y),
            S.pherAt(pherCur, cols, rows, gn.x + 2, gn.y),
            S.pherAt(pherCur, cols, rows, gn.x - 2, gn.y),
            S.pherAt(pherCur, cols, rows, gn.x, gn.y + 2),
            S.pherAt(pherCur, cols, rows, gn.x, gn.y - 2)
          );
          if (pHere < 0.5 && (!gn.contestedBy || gn.contestedBy.length < 2)) {
            ant.guardNode = null;
            ant.guardState = 'retreat';
          }
        }
      }
      if (ant.guardState === 'guard' && ant.guardNode) {
        const gn = ant.guardNode;
        const orbitAng = ((ant.id * 2.39996) % (Math.PI * 2)) + S.worldSimTime * 0.25;
        gtx = S.clampNum(gn.x + Math.cos(orbitAng) * 2.6, 2, maxX - 1);
        gty = S.clampNum(gn.y + Math.sin(orbitAng) * 2.6, 2, maxY - 1);
        const gd2 = (gtx - ant.x) * (gtx - ant.x) + (gty - ant.y) * (gty - ant.y);
        if (gd2 < 4.0) moveScale = 0.35;
      } else if (ant.guardState === 'retreat') {
        gtx = hx; gty = hy;
        const dHome2 = (ant.x - hx) * (ant.x - hx) + (ant.y - hy) * (ant.y - hy);
        if (dHome2 <= 64.0) {
          ant.guardState = 'patrol';
          ant.guardTimer = 0;
        }
      } else {
        let arrivedNode = null;
        for (let f = 0; f < foods.length; f++) {
          const fd = foods[f];
          if (fd.amount <= 0) continue;
          const fdx = fd.x - ant.x, fdy = fd.y - ant.y;
          if (fdx * fdx + fdy * fdy <= guardNodeR2) {
            arrivedNode = fd;
            break;
          }
        }
        if (arrivedNode) {
          ant.guardState = 'guard';
          ant.guardNode = arrivedNode;
          ant.guardTimer = 0;
          gtx = arrivedNode.x; gty = arrivedNode.y;
          moveScale = 0.4;
        } else if (!col._hasReturnTrail) {
          const holdAng = ((ant.id * 2.39996) % (Math.PI * 2)) + S.worldSimTime * 0.15;
          gtx = S.clampNum(hx + Math.cos(holdAng) * 5.5, 2, maxX - 1);
          gty = S.clampNum(hy + Math.sin(holdAng) * 5.5, 2, maxY - 1);
          const hd2 = (gtx - ant.x) * (gtx - ant.x) + (gty - ant.y) * (gty - ant.y);
          if (hd2 < 6.25) moveScale = 0.35;
        } else {
          const dxH = ant.x - hx, dyH = ant.y - hy;
          const distH = Math.sqrt(dxH * dxH + dyH * dyH);
          if (distH > guardMaxDist) {
            ant.guardState = 'retreat';
            gtx = hx; gty = hy;
          } else if (distH < 4.5) {
            let bestAng = ant.a, bestSc = -Infinity;
            for (let k = 0; k < 12; k++) {
              const ang = k * (Math.PI / 6);
              const ca = Math.cos(ang), sa = Math.sin(ang);
              const p1 = S.pherAt(pherCur, cols, rows, hx + ca * 6.0, hy + sa * 6.0);
              const p2 = S.pherAt(pherCur, cols, rows, hx + ca * 10.5, hy + sa * 10.5);
              const sm = S.smokeAt(hx + ca * 6.0, hy + sa * 6.0, ownerVal);
              const sc = p1 + p2 * 1.4 - (sm > thresh ? (sm - thresh) * 30.0 : 0);
              if (sc > bestSc) { bestSc = sc; bestAng = ang; }
            }
            gtx = ant.x + Math.cos(bestAng) * 8.0;
            gty = ant.y + Math.sin(bestAng) * 8.0;
          } else {
            const outAng = Math.atan2(dyH, dxH);
            let bestAng = outAng, bestSc = -Infinity;
            for (let k = -2; k <= 2; k++) {
              const ang = outAng + k * 0.45;
              const ca = Math.cos(ang), sa = Math.sin(ang);
              const sx1 = ant.x + ca * 4.5, sy1 = ant.y + sa * 4.5;
              const sx2 = ant.x + ca * 8.5, sy2 = ant.y + sa * 8.5;
              const p1 = S.pherAt(pherCur, cols, rows, sx1, sy1);
              const p2 = S.pherAt(pherCur, cols, rows, sx2, sy2);
              const outwardFactor = 0.45 + 0.55 * Math.max(0, Math.cos(k * 0.45));
              let sc = (p1 + p2 * 1.25) * outwardFactor;
              const sm = S.smokeAt(sx1, sy1, ownerVal);
              if (sm > thresh) sc -= (sm - thresh) * 40.0;
              for (let f = 0; f < foods.length; f++) {
                const fd = foods[f];
                if (fd.amount <= 0) continue;
                const fdx = fd.x - sx1, fdy = fd.y - sy1;
                const fd2 = fdx * fdx + fdy * fdy;
                if (fd2 < foodSenseR2) {
                  sc += (1 - Math.sqrt(fd2) * invFoodSenseR) * 28.0;
                }
              }
              if (sc > bestSc) { bestSc = sc; bestAng = ang; }
            }
            gtx = ant.x + Math.cos(bestAng) * 8.0;
            gty = ant.y + Math.sin(bestAng) * 8.0;
          }
        }
      }
      }
    }
    if (colGates) {
      const dxH = ant.x - hx, dyH = ant.y - hy;
      const hd2 = dxH * dxH + dyH * dyH;
      if (hd2 < (ringR - 0.6) * (ringR - 0.6)) {
        const tdx = gtx - hx, tdy = gty - hy;
        const td = Math.sqrt(tdx * tdx + tdy * tdy) || 1;
        if (td > ringR - 0.5) {
          const ux = tdx / td, uy = tdy / td;
          if (S.isSolidForAnt(hx + ux * ringR, hy + uy * ringR, ownerVal)) {
            let nearG = colGates[0], nearGD2 = Infinity;
            for (let gi = 0; gi < colGates.length; gi++) {
              const g = colGates[gi];
              const dx = g.x - gtx, dy = g.y - gty;
              const d2 = dx * dx + dy * dy;
              if (d2 < nearGD2) { nearGD2 = d2; nearG = g; }
            }
            const gdAnt2 = (nearG.x - ant.x) * (nearG.x - ant.x) + (nearG.y - ant.y) * (nearG.y - ant.y);
            if (gdAnt2 <= 0.64) {
              gtx = nearG.exitX;
              gty = nearG.exitY;
            } else {
              gtx = nearG.x; gty = nearG.y;
            }
            moveScale = 1.0;
          }
        }
      }
    }
    if (!guardCloseTurn && (ant._sepX !== 0 || ant._sepY !== 0)) {
      gtx += ant._sepX * sepW * 1.4;
      gty += ant._sepY * sepW * 1.4;
    }
    const ga = Math.atan2(gty - ant.y, gtx - ant.x);
    const gGain = guardCloseTurn ? S.clampNum(16.0 * subDt, 0, 0.98) : S.clampNum(8.0 * subDt, 0, 0.90);
    ant.a += S.wrapAngle(ga - ant.a) * gGain
           + (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * (guardCloseTurn ? 0.45 : 1.0);
    return moveScale;
  }

  function steerWarFighterAnt(ant) {
    const col = _scCol, subDt = _scSubDt, sqrtSubDt = _scSqrtSubDt, A = _scA;
    const hx = _scHx, hy = _scHy, ownerVal = _scOwnerVal, maxX = _scMaxX, maxY = _scMaxY;
    const engR = _scEngR, stepLen = _scStepLen, sepW = _scSepW, ringR = _scRingR;
    const pStructEngR2 = _scPStructEngR2, colGates = _scColGates;
    const ax = ant.x, ay = ant.y;
    let wtx = hx, wty = hy;
    let closeTurn = false;
    let applySep = true;
    let moveScale = 1.0;
    const tgt = ant.combatTarget;
    let localBoss = false, btx = 0, bty = 0, bd2 = Infinity, bStopR = 3.6;
    if (!tgt && col._bossAttack && S.bossState.boss && S.bossState.boss.hp > 0) {
      btx = S.bossState.boss.x; bty = S.bossState.boss.y;
      bd2 = (btx - ax) * (btx - ax) + (bty - ay) * (bty - ay);
      if (bd2 <= 1296.0) localBoss = true;
      const minis = S.bossState.minis;
      for (let mi = 0; mi < minis.length; mi++) {
        const mb = minis[mi];
        if (mb.hp <= 0) continue;
        const md2 = (mb.x - ax) * (mb.x - ax) + (mb.y - ay) * (mb.y - ay);
        if (md2 < bd2 && md2 < 324.0) { bd2 = md2; btx = mb.x; bty = mb.y; bStopR = 1.8; localBoss = true; }
      }
    }
    const adjTgt = col._adjacentSiegeTarget;
    const localSiege = !!(adjTgt && !col._nestThreatened && (
      ((ax - hx) * (ax - hx) + (ay - hy) * (ay - hy) <= _scLocalRallyR2) ||
      ((ax - adjTgt.home.x) * (ax - adjTgt.home.x) + (ay - adjTgt.home.y) * (ay - adjTgt.home.y) <= 784.0)
    ));
    if (tgt && !tgt._dead && tgt.hp > 0) {
      wtx = tgt.x;
      wty = tgt.y;
      ant.steeringToEnemy = true;
      const dxT = wtx - ax, dyT = wty - ay;
      const td2 = dxT * dxT + dyT * dyT;
      if (td2 < 16.0) closeTurn = true;
      const stopR = engR * 1.35;
      if (td2 <= stopR * stopR) {
        applySep = false;
        if (td2 <= 0.4225) {
          moveScale = 0.15;
        } else {
          const td = Math.sqrt(td2);
          moveScale = _clamp((td - 0.45) / (stepLen || 1), 0.2, 0.75);
        }
      }
    } else if (localBoss) {
      wtx = btx; wty = bty;
      ant.steeringToEnemy = true;
      if (bd2 < 36.0) closeTurn = true;
      if (bd2 <= bStopR * bStopR) {
        applySep = false;
        moveScale = 0.22;
      }
    } else if (ant.leashRetreatTimer > 0) {
      wtx = hx;
      wty = hy;
      if ((ax - hx) * (ax - hx) + (ay - hy) * (ay - hy) <= 36.0) ant.leashRetreatTimer = 0;
    } else if (ant.helpTarget && ant.helpTimer > 0) {
      wtx = ant.helpTarget.x;
      wty = ant.helpTarget.y;
      ant.steeringToEnemy = true;
      const dxH2 = wtx - ax, dyH2 = wty - ay;
      const td2 = dxH2 * dxH2 + dyH2 * dyH2;
      if (td2 < 16.0) closeTurn = true;
      if (td2 <= 2.25) {
        moveScale = 0.35;
        if (ant.helpTimer > 0.5) ant.helpTimer = 0.5;
      }
    } else if (col._defendEnemyStructs && col._defendEnemyStructs.length > 0) {
      const structs = col._defendEnemyStructs;
      let bestS = null, bestD2 = Infinity, bestIsGate = false;
      for (let si = 0; si < structs.length; si++) {
        const s = structs[si];
        const dx = s.x - ax, dy = s.y - ay;
        const d2 = dx * dx + dy * dy;
        if (d2 > pStructEngR2) continue;
        if (!bestS || (s.isGate && !bestIsGate) || (s.isGate === bestIsGate && d2 < bestD2)) {
          bestS = s; bestD2 = d2; bestIsGate = s.isGate;
        }
      }
      if (bestS) { wtx = bestS.x; wty = bestS.y; }
      else {
        const spread = (((ant.id * 0.6180339887) % 1) - 0.5) * 6.283185;
        const guardR = col._hasRing ? (ringR + 1.0) : Math.min(8.5, Math.max(4, S.CFG.sim.defendRadius - 2));
        const ti = (spread * _LUT_SCALE) & _LUT_MASK;
        wtx = _clamp(hx + _COS_LUT[ti] * guardR, 2, maxX - 1);
        wty = _clamp(hy + _SIN_LUT[ti] * guardR, 2, maxY - 1);
        if ((wtx - ax) * (wtx - ax) + (wty - ay) * (wty - ay) < 4.84) moveScale = 0.32;
      }
    } else if (localSiege) {
      wtx = adjTgt.home.x;
      wty = adjTgt.home.y;
      ant.steeringToEnemy = true;
      const td2 = (wtx - ax) * (wtx - ax) + (wty - ay) * (wty - ay);
      if (td2 < 16.0) closeTurn = true;
      if (td2 <= 1.44) { applySep = false; moveScale = 0.25; }
    } else {
      const spread = (((ant.id * 0.6180339887) % 1) - 0.5) * 6.283185;
      const guardAng = (col.lastThreatAngle || 0) + spread;
      const guardR = col._hasRing ? (ringR + 1.0) : Math.min(8.5, Math.max(4, S.CFG.sim.defendRadius - 2));
      const ti = (guardAng * _LUT_SCALE) & _LUT_MASK;
      wtx = _clamp(hx + _COS_LUT[ti] * guardR, 2, maxX - 1);
      wty = _clamp(hy + _SIN_LUT[ti] * guardR, 2, maxY - 1);
      if ((wtx - ax) * (wtx - ax) + (wty - ay) * (wty - ay) < 4.84) moveScale = 0.32;
    }
    if (applySep && (ant._sepX !== 0 || ant._sepY !== 0)) {
      const sepScale = closeTurn ? sepW * 0.5 : sepW * 1.6;
      wtx = _clamp(wtx + ant._sepX * sepScale, 2, maxX - 1);
      wty = _clamp(wty + ant._sepY * sepScale, 2, maxY - 1);
      if (moveScale < 0.55) moveScale = 0.65;
    }
    if (colGates) {
      const dxH = ax - hx, dyH = ay - hy;
      const hd2 = dxH * dxH + dyH * dyH;
      const rIn2 = (ringR - 0.6) * (ringR - 0.6);
      const rOut2 = (ringR - 0.5) * (ringR - 0.5);
      if (hd2 < rIn2) {
        const tdx = wtx - hx, tdy = wty - hy;
        const td = Math.sqrt(tdx * tdx + tdy * tdy) || 1;
        if (td > ringR - 0.5) {
          const ux = tdx / td, uy = tdy / td;
          if (S.isSolidForAnt(hx + ux * ringR, hy + uy * ringR, ownerVal)) {
            let nearG = colGates[0], nearGD2 = Infinity;
            for (let gi = 0; gi < colGates.length; gi++) {
              const g = colGates[gi];
              const dx = g.x - wtx, dy = g.y - wty;
              const d2 = dx * dx + dy * dy;
              if (d2 < nearGD2) { nearGD2 = d2; nearG = g; }
            }
            const gdAnt2 = (nearG.x - ax) * (nearG.x - ax) + (nearG.y - ay) * (nearG.y - ay);
            if (gdAnt2 <= 0.64) {
              wtx = nearG.exitX; wty = nearG.exitY;
            } else {
              wtx = nearG.x; wty = nearG.y;
            }
            moveScale = 1.0;
          }
        }
      } else if (hd2 > rOut2) {
        const tdx = wtx - hx, tdy = wty - hy;
        const td2 = tdx * tdx + tdy * tdy;
        if (td2 < rOut2) {
          const hd = Math.sqrt(hd2) || 1;
          const ux = dxH / hd, uy = dyH / hd;
          const radialWalled =
            S.isSolidForAnt(hx + ux * (ringR - 0.6), hy + uy * (ringR - 0.6), ownerVal) ||
            S.isSolidForAnt(hx + ux * ringR, hy + uy * ringR, ownerVal) ||
            S.isSolidForAnt(hx + ux * (ringR + 0.6), hy + uy * (ringR + 0.6), ownerVal);
          if (radialWalled) {
            let nearG = colGates[0], nearGD2 = Infinity;
            for (let gi = 0; gi < colGates.length; gi++) {
              const g = colGates[gi];
              const dx = g.x - ax, dy = g.y - ay;
              const d2 = dx * dx + dy * dy;
              if (d2 < nearGD2) { nearGD2 = d2; nearG = g; }
            }
            const antAng = Math.atan2(dyH, dxH);
            const angDiff = _wrap(nearG.ang - antAng);
            if (nearGD2 <= 0.64) {
              wtx = nearG.enterX; wty = nearG.enterY; closeTurn = true;
            } else if (Math.abs(angDiff) <= 0.38) {
              wtx = nearG.x; wty = nearG.y; closeTurn = true;
            } else {
              const stepAng = antAng + (angDiff >= 0 ? 1 : -1) * Math.min(Math.abs(angDiff), 0.45);
              const orbitR = ringR + 2.2;
              const ti = (stepAng * _LUT_SCALE) & _LUT_MASK;
              wtx = hx + _COS_LUT[ti] * orbitR;
              wty = hy + _SIN_LUT[ti] * orbitR;
            }
            moveScale = 1.0;
          }
        }
      }
    }
    const wa = _atan2(wty - ay, wtx - ax);
    const turnGain = closeTurn ? _clamp(16.0 * subDt, 0, 0.98) : _clamp(8.5 * subDt, 0, 0.92);
    ant.a += _wrap(wa - ant.a) * turnGain
           + (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * (closeTurn ? 0.5 : 1.2);
    return moveScale;
  }

  function stepArchersAndProjectiles(dt, cols, rows, warOn, structDmgMap) {
    const aRange = Math.max(3.0, S.CFG.sim.archerRange ?? 10.0);
    const aRange2 = aRange * aRange;
    const aDmg = Math.max(1.0, S.CFG.sim.archerDamage ?? 12.0);
    const aCd = Math.max(0.25, S.CFG.sim.archerCooldown ?? 1.5);
    const aStructMult = Math.max(1.0, S.CFG.sim.archerStructMult ?? 3.0);
    const aProjSpeed = Math.max(4.0, S.CFG.sim.archerProjSpeed ?? 22.0);
    const aSplashR = Math.max(0.5, S.CFG.sim.archerSplashRadius ?? 1.4);
    const aSplashR2 = aSplashR * aSplashR;
    const canScanWar = !!(warOn && S.colonies.length >= 2 && S.warPackW > 0 && S.warGridW > 0 && S.warGridH > 0);
    const invWarCell = 1 / S.WAR_CELL;
    const gw = S.warGridW, gh = S.warGridH, gwM1 = gw - 1, ghM1 = gh - 1;
    const searchCells = Math.max(1, Math.ceil(aRange / S.WAR_CELL));
    const pw = S.warPackW, ph = S.warPackH, pwM1 = pw - 1, phM1 = ph - 1;
    const pCell = S.WAR_PACK_CELL || 2, invPCell = 1 / pCell;
    const packRad = Math.max(1, Math.ceil(aRange * invPCell));
    const warCellMask = S.warCellMask;
    const warCellRunStart = S.warCellRunStart, warCellRunEnd = S.warCellRunEnd;
    const warRunCol = S.warRunCol, warRunStart = S.warRunStart, warRunEnd = S.warRunEnd;
    const warPackX = S.warPackX, warPackY = S.warPackY, warPackWi = S.warPackWi;
    const warAlive = S.warAlive;
    const warInSmoke = S.warInSmoke;
    const obsThresh = S.CFG.sim.obstacleThreshold;
    const bakedSmokeArch = typeof S.ensureBakedSmoke === 'function' ? S.ensureBakedSmoke() : null;
    if (canScanWar && S._warSmokeVer !== S._blockGridVer) {
      warInSmoke.fill(-1, 0, S.warCount || 0);
      S._warSmokeVer = S._blockGridVer;
    }
    const bk = S.world.blockKind;
    const bg = S.world.blockGrid;
    const nCol = S.colonies.length;
    const boss = S.bossState.boss;
    const minis = S.bossState.minis;

    // 1. Archer firing logic (uses compact col._archers role list)
    for (let ci = 0; ci < nCol; ci++) {
      const col = S.colonies[ci];
      const archList = (col._archers && col._roleListsTick === S._warHashTick) ? col._archers : col.ants;
      const nA = archList.length;
      if (nA === 0) continue;
      const ownerVal = ci + 1;
      const colBit = ci < 31 ? (1 << ci) : 0;
      const alliedMask = (ci < 31 && S.warAlliedMask) ? S.warAlliedMask[ci] : 0;
      const enemyMask = ci < 31 ? ~(colBit | alliedMask) : -1;
      const attackingBoss = !!col._bossAttack;
      const smokeSearch = !!col._smokeSearchActive;

      for (let ai = 0; ai < nA; ai++) {
        const ant = archList[ai];
        if (ant.role !== 'archer' || ant._dead || ant.building || ant.carrying) continue;
        if (ant.archerCooldown > 0) ant.archerCooldown = Math.max(0, ant.archerCooldown - dt);

        // Fast reuse when on cooldown and current ant target is still alive & in range
        if (ant.archerCooldown > 0 && ant.archerTarget && ant.archerTarget.type === 'ant') {
          const prevRef = ant.archerTarget.ref;
          if (prevRef && !prevRef._dead && prevRef.hp > 0) {
            const pdx = prevRef.x - ant.x, pdy = prevRef.y - ant.y;
            if (pdx * pdx + pdy * pdy <= aRange2) {
              ant.archerTarget.x = prevRef.x;
              ant.archerTarget.y = prevRef.y;
              continue;
            }
          }
        }

        let tgtType = null;
        let tgtRef = null;
        let tgtIdx = -1;
        let tgtCol = null;
        let tx = 0, ty = 0;
        let bestD2 = aRange2 + 1;

        // Priority A: boss / mini-boss if colony committed to boss fight
        if (attackingBoss && boss && boss.hp > 0) {
          const dx = boss.x - ant.x, dy = boss.y - ant.y;
          const d2 = dx * dx + dy * dy;
          if (d2 <= (aRange + 3.0) * (aRange + 3.0)) {
            tgtType = 'boss'; tgtRef = boss; tx = boss.x; ty = boss.y; bestD2 = d2;
          }
          for (let mi = 0; mi < minis.length; mi++) {
            const mb = minis[mi];
            if (mb.hp <= 0) continue;
            const mdx = mb.x - ant.x, mdy = mb.y - ant.y;
            const md2 = mdx * mdx + mdy * mdy;
            if (md2 <= aRange2 && md2 < bestD2) {
              tgtType = 'miniboss'; tgtRef = mb; tx = mb.x; ty = mb.y; bestD2 = md2;
            }
          }
        }

        // Priority B: enemy ant within archerRange (packed 2x2 CSR + expanding Chebyshev rings + flat warHp/warAlive cache)
        if (!tgtType && canScanWar) {
          const ax = ant.x, ay = ant.y;
          let cx = (ax * invWarCell) | 0;
          if (cx < 0) cx = 0; else if (cx > gwM1) cx = gwM1;
          let cy = (ay * invWarCell) | 0;
          if (cy < 0) cy = 0; else if (cy > ghM1) cy = ghM1;
          if (ci >= 31 || searchCells > S.warRangeRad || (S.warBucketRangeMask[cy * gw + cx] & enemyMask) !== 0) {
            let pcx = (ax * invPCell) | 0;
            if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
            let pcy = (ay * invPCell) | 0;
            if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
            const warHpArch = S.warHp;
            let bestWi = -1, bestEci = -1, bestEx = 0, bestEy = 0;
            for (let ring = 0; ring <= packRad; ring++) {
              if (ring >= 2) {
                const minRingD = (ring - 1) * pCell;
                if (minRingD * minRingD >= bestD2) break;
              }
              const ry0 = pcy - ring, ry1 = pcy + ring;
              const rx0 = pcx - ring, rx1 = pcx + ring;
              const cy0 = ry0 > 0 ? ry0 : 0, cy1 = ry1 < phM1 ? ry1 : phM1;
              const cx0 = rx0 > 0 ? rx0 : 0, cx1 = rx1 < pwM1 ? rx1 : pwM1;
              for (let py = cy0; py <= cy1; py++) {
                const pMinY = py * pCell, pMaxY = pMinY + pCell;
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
                  const pMinX = px * pCell, pMaxX = pMinX + pCell;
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
                      if (d2 > aRange2 || d2 >= bestD2) continue;
                      const j = warPackWi[k];
                      if (warAlive[j] === 0 || (warHpArch && warHpArch[j] <= 0)) continue;
                      if (!smokeSearch) {
                        let inSm = warInSmoke[j];
                        if (inSm === -1) {
                          const sxi = ex | 0, syi = ey | 0;
                          const sv = (bakedSmokeArch && sxi >= 0 && syi >= 0 && sxi < cols && syi < rows)
                            ? bakedSmokeArch[syi * cols + sxi]
                            : S.smokeAt(ex, ey);
                          inSm = sv > obsThresh ? 1 : 0;
                          warInSmoke[j] = inSm;
                        }
                        if (inSm === 1) continue;
                      }
                      bestD2 = d2;
                      bestWi = j;
                      bestEci = eci;
                      bestEx = ex;
                      bestEy = ey;
                    }
                  }
                }
              }
            }
            if (bestWi !== -1) {
              const eAnt = S.warAntRef[bestWi];
              if (eAnt && !eAnt._dead && eAnt.hp > 0) {
                tgtType = 'ant';
                tgtRef = eAnt;
                tgtCol = S.colonies[bestEci];
                tx = bestEx;
                ty = bestEy;
              } else {
                warAlive[bestWi] = 0;
              }
            }
          }
        }

        // Priority C: enemy structure (wall/gate/hub/tendril) or enemy nest within archerRange
        if (!tgtType && warOn && nCol >= 2 && bg) {
          // O(colonies) enemy structure bbox pre-check avoids 441-cell blockGrid scan when far from enemy bases
          let anyEnemyStructInRange = false;
          let esx0 = cols, esx1 = -1, esy0 = rows, esy1 = -1;
          for (let cj = 0; cj < nCol; cj++) {
            if (cj === ci) continue;
            const ecol = S.colonies[cj];
            if (!ecol || ecol.blockCells.size === 0 || S.areColoniesAllied(col, ecol)) continue;
            if (ant.x + aRange >= ecol._structMinX && ant.x - aRange <= ecol._structMaxX + 1 &&
                ant.y + aRange >= ecol._structMinY && ant.y - aRange <= ecol._structMaxY + 1) {
              anyEnemyStructInRange = true;
              if (ecol._structMinX < esx0) esx0 = ecol._structMinX;
              if (ecol._structMaxX > esx1) esx1 = ecol._structMaxX;
              if (ecol._structMinY < esy0) esy0 = ecol._structMinY;
              if (ecol._structMaxY > esy1) esy1 = ecol._structMaxY;
            }
          }
          if (anyEnemyStructInRange) {
            const rScan = Math.ceil(aRange);
            const gx0 = Math.max(0, esx0, Math.floor(ant.x) - rScan);
            const gx1 = Math.min(cols - 1, esx1, Math.floor(ant.x) + rScan);
            const gy0 = Math.max(0, esy0, Math.floor(ant.y) - rScan);
            const gy1 = Math.min(rows - 1, esy1, Math.floor(ant.y) + rScan);
            // Stride 1 for compact range (~10 cells)
            let bestStructScore = Infinity;
            for (let gy = gy0; gy <= gy1; gy++) {
              const rowOff = gy * cols;
              for (let gx = gx0; gx <= gx1; gx++) {
                const idx = rowOff + gx;
                const own = bg[idx];
                if (own === 0 || own === ownerVal) continue;
                const ecol = S.colonies[own - 1];
                if (!ecol || S.areColoniesAllied(col, ecol)) continue;
                const sx = gx + 0.5, sy = gy + 0.5;
                const dx = sx - ant.x, dy = sy - ant.y;
                const d2 = dx * dx + dy * dy;
                if (d2 > aRange2) continue;
                // Prioritize walls & gates (siege specialty) slightly over tendrils
                const k = bk ? bk[idx] : 0;
                const prio = (k === 1 || k === 2) ? 0.75 : 1.0;
                const sc = d2 * prio;
                if (sc < bestStructScore) {
                  bestStructScore = sc;
                  tgtType = 'struct';
                  tgtIdx = idx;
                  tgtCol = ecol;
                  tx = sx;
                  ty = sy;
                  bestD2 = d2;
                }
              }
            }
          }
          if (!tgtType) {
            for (let cj = 0; cj < nCol; cj++) {
              if (cj === ci) continue;
              const ecol = S.colonies[cj];
              if (!ecol || S.areColoniesAllied(col, ecol)) continue;
              const dx = ecol.home.x - ant.x, dy = ecol.home.y - ant.y;
              const d2 = dx * dx + dy * dy;
              if (d2 <= aRange2 && d2 < bestD2) {
                bestD2 = d2;
                tgtType = 'nest';
                tgtCol = ecol;
                tx = ecol.home.x;
                ty = ecol.home.y;
              }
            }
          }
        }

        if (tgtType) {
          const tColId = tgtCol ? tgtCol.id : null;
          if (ant.archerTarget) {
            ant.archerTarget.type = tgtType;
            ant.archerTarget.x = tx;
            ant.archerTarget.y = ty;
            ant.archerTarget.ref = tgtRef;
            ant.archerTarget.colId = tColId;
          } else {
            ant.archerTarget = { type: tgtType, x: tx, y: ty, ref: tgtRef, colId: tColId };
          }
          if (ant.archerCooldown <= 0) {
            const dx = tx - ant.x, dy = ty - ant.y;
            const dist = Math.hypot(dx, dy) || 0.001;
            const travelTime = Math.max(0.06, dist / aProjSpeed);
            S.acidProjectiles.push({
              x: ant.x,
              y: ant.y,
              vx: (dx / dist) * aProjSpeed,
              vy: (dy / dist) * aProjSpeed,
              tx,
              ty,
              colId: col.id,
              colIdx: ci,
              shooter: ant,
              targetType: tgtType,
              targetRef: tgtRef,
              targetIdx: tgtIdx,
              targetColId: tgtCol ? tgtCol.id : null,
              age: 0,
              maxAge: travelTime
            });
            ant.archerCooldown = aCd;
            ant.archerShotsFired = (ant.archerShotsFired || 0) + 1;
            ant.a = Math.atan2(dy, dx);
            S._archerStats.fired++;
          }
        } else {
          ant.archerTarget = null;
        }
      }
    }

    // 2. Step flying acid projectiles (sim-time!)
    for (let pi = S.acidProjectiles.length - 1; pi >= 0; pi--) {
      const p = S.acidProjectiles[pi];
      p.age += dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.age >= p.maxAge) {
        const ix = S.clampNum(p.tx, 0.5, cols - 0.5);
        const iy = S.clampNum(p.ty, 0.5, rows - 0.5);
        const attackerCol = S.findLivingColonyById(p.colId);
        const shooter = p.shooter;
        let hitSomething = false;

        if (p.targetType === 'boss' && S.bossState.boss && S.bossState.boss.hp > 0) {
          S.applyBossDamage(S.bossState.boss, aDmg, attackerCol, shooter);
          S._archerStats.hits++;
          S._archerStats.bossHits++;
          hitSomething = true;
        } else if (p.targetType === 'miniboss' && p.targetRef && p.targetRef.hp > 0) {
          S.applyMiniBossDamage(p.targetRef, aDmg, attackerCol, shooter);
          S._archerStats.hits++;
          S._archerStats.bossHits++;
          hitSomething = true;
        } else if (p.targetType === 'struct') {
          const idx = p.targetIdx;
          if (idx >= 0 && S.world.blockGrid && S.world.blockGrid[idx] > 0) {
            const own = S.world.blockGrid[idx];
            const defCol = S.colonies[own - 1];
            if (defCol && (!attackerCol || (defCol.id !== attackerCol.id && !S.areColoniesAllied(defCol, attackerCol)))) {
              const sDmg = aDmg * aStructMult;
              if (!structDmgMap) structDmgMap = new Map();
              structDmgMap.set(idx, (structDmgMap.get(idx) || 0) + sDmg);
              if (shooter && !shooter._dead) shooter.damageDealt = (shooter.damageDealt || 0) + sDmg;
              if (attackerCol) attackerCol.damageDealt = (attackerCol.damageDealt || 0) + sDmg;
              defCol.damageTaken = (defCol.damageTaken || 0) + sDmg;
              S._archerStats.hits++;
              S._archerStats.structHits++;
              S._archerStats.structDamageTotal += sDmg;
              S.triggerImpactAggro(defCol, attackerCol, ix, iy);
              hitSomething = true;
            }
          }
        } else if (p.targetType === 'nest') {
          const defCol = S.findLivingColonyById(p.targetColId);
          if (defCol && (!attackerCol || !S.areColoniesAllied(defCol, attackerCol))) {
            const nDmg = aDmg * 1.5;
            defCol.nestHp = Math.max(0, (defCol.nestHp || 0) - nDmg);
            if (shooter && !shooter._dead) shooter.damageDealt = (shooter.damageDealt || 0) + nDmg;
            if (attackerCol) attackerCol.damageDealt = (attackerCol.damageDealt || 0) + nDmg;
            defCol.damageTaken = (defCol.damageTaken || 0) + nDmg;
            S._archerStats.hits++;
            S._archerStats.structHits++;
            S._archerStats.structDamageTotal += nDmg;
            S.triggerImpactAggro(defCol, attackerCol, ix, iy);
            hitSomething = true;
          }
        } else if (p.targetType === 'ant') {
          const defCol = S.findLivingColonyById(p.targetColId);
          if (defCol && (!attackerCol || !S.areColoniesAllied(defCol, attackerCol))) {
            let hitAnt = (p.targetRef && !p.targetRef._dead && p.targetRef.hp > 0 &&
              ((p.targetRef.x - ix) * (p.targetRef.x - ix) + (p.targetRef.y - iy) * (p.targetRef.y - iy) <= (aSplashR + 1.5) * (aSplashR + 1.5)))
              ? p.targetRef : null;
            if (!hitAnt) {
              let bestD2 = aSplashR2;
              if (S.warPackW > 0 && S.warPackH > 0 && S.warCount > 0) {
                const pw = S.warPackW, ph = S.warPackH, pwM1 = pw - 1, phM1 = ph - 1;
                const invP = 1 / S.WAR_PACK_CELL;
                const pr = Math.max(1, Math.ceil(aSplashR * invP));
                const dci = defCol.index;
                const dBit = dci < 31 ? (1 << dci) : -1;
                let pcx = (ix * invP) | 0; if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
                let pcy = (iy * invP) | 0; if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
                const px0 = pcx > pr ? pcx - pr : 0, px1 = pcx + pr < pwM1 ? pcx + pr : pwM1;
                const py0 = pcy > pr ? pcy - pr : 0, py1 = pcy + pr < phM1 ? pcy + pr : phM1;
                const wCM = S.warCellMask, wRS = S.warCellRunStart, wRE = S.warCellRunEnd;
                const wRC = S.warRunCol, wS = S.warRunStart, wE = S.warRunEnd;
                const wPX = S.warPackX, wPY = S.warPackY, wPWi = S.warPackWi, wAl = S.warAlive;
                for (let py = py0; py <= py1; py++) {
                  const pRow = py * pw;
                  for (let px = px0; px <= px1; px++) {
                    const c = pRow + px;
                    if ((wCM[c] & dBit) === 0) continue;
                    for (let r = wRS[c], rEnd = wRE[c]; r < rEnd; r++) {
                      if (wRC[r] !== dci) continue;
                      for (let k = wS[r], kEnd = wE[r]; k < kEnd; k++) {
                        const wIdx = wPWi[k];
                        if (!wAl[wIdx]) continue;
                        const dx = wPX[k] - ix, dy = wPY[k] - iy;
                        const d2 = dx * dx + dy * dy;
                        if (d2 <= bestD2) {
                          const a = S.warAntRef[wIdx];
                          if (a && !a._dead && a.hp > 0) { bestD2 = d2; hitAnt = a; }
                        }
                      }
                      break;
                    }
                  }
                }
              } else {
                for (let j = 0; j < defCol.ants.length; j++) {
                  const a = defCol.ants[j];
                  if (a._dead || a.hp <= 0) continue;
                  const d2 = (a.x - ix) * (a.x - ix) + (a.y - iy) * (a.y - iy);
                  if (d2 <= bestD2) { bestD2 = d2; hitAnt = a; }
                }
              }
            }
            if (hitAnt) {
              hitAnt.hp -= aDmg;
              if (hitAnt._wi >= 0 && hitAnt._wi < (S.warCount || 0) && S.warHp) S.warHp[hitAnt._wi] = hitAnt.hp;
              hitAnt.damageTaken = (hitAnt.damageTaken || 0) + aDmg;
              if (shooter && !shooter._dead) shooter.damageDealt = (shooter.damageDealt || 0) + aDmg;
              if (attackerCol) attackerCol.damageDealt = (attackerCol.damageDealt || 0) + aDmg;
              defCol.damageTaken = (defCol.damageTaken || 0) + aDmg;
              if (hitAnt.hp <= 0) {
                hitAnt.hp = 0;
                hitAnt._dead = true;
                if (hitAnt._wi >= 0 && hitAnt._wi < (S.warCount || 0) && S.warAlive) S.warAlive[hitAnt._wi] = 0;
                defCol.combatDeaths = (defCol.combatDeaths || 0) + 1;
                if (shooter && !shooter._dead) shooter.kills = (shooter.kills || 0) + 1;
              }
              S._archerStats.hits++;
              S._archerStats.antHits++;
              hitSomething = true;
            }
            // Always trigger impact aggro on defender colony at impact location
            S.triggerImpactAggro(defCol, attackerCol, ix, iy);
          }
        }

        S.acidSplats.push({ x: ix, y: iy, age: 0, maxAge: hitSomething ? 0.35 : 0.22 });
        if (S.acidSplats.length > 48) S.acidSplats.shift();
        const lastP = S.acidProjectiles.length - 1;
        if (pi !== lastP) S.acidProjectiles[pi] = S.acidProjectiles[lastP];
        S.acidProjectiles.pop();
      }
    }

    // 3. Step impact splats (sim-time!)
    for (let si = S.acidSplats.length - 1; si >= 0; si--) {
      S.acidSplats[si].age += dt;
      if (S.acidSplats[si].age >= S.acidSplats[si].maxAge) {
        const lastS = S.acidSplats.length - 1;
        if (si !== lastS) S.acidSplats[si] = S.acidSplats[lastS];
        S.acidSplats.pop();
      }
    }

    // 4. Merge saboteur structure damage (Workstream C) into the shared map so
    //    stepBlockDamageAndDecay applies it with full cache bookkeeping.
    if (S._sabStructDmgMap && S._sabStructDmgMap.size > 0) {
      if (!structDmgMap) structDmgMap = new Map();
      for (const [idx, dmg] of S._sabStructDmgMap) {
        structDmgMap.set(idx, (structDmgMap.get(idx) || 0) + dmg);
      }
      S._sabStructDmgMap.clear();
    }

    return structDmgMap;
  }
  S.stepArchersAndProjectiles = stepArchersAndProjectiles;

  function steerArcherAnt(ant) {
    const col = _scCol, sub = _scSub, subSteps = _scSubSteps, subDt = _scSubDt, sqrtSubDt = _scSqrtSubDt;
    const A = _scA, hx = _scHx, hy = _scHy, maxX = _scMaxX, maxY = _scMaxY;
    const ringR = _scRingR, myColIdx = _scMyColIdx, maxSubMove = _scMaxSubMove;
    const kiteR = Math.max(1.5, S.CFG.sim.archerKiteDist ?? 4.0);
    const kiteR2 = kiteR * kiteR;
    const aRange = Math.max(kiteR + 2.0, S.CFG.sim.archerRange ?? 10.0);
    const optMin = kiteR + 1.5;
    const optMax = aRange * 0.88;
    const ax = ant.x, ay = ant.y;
    let moveScale = 1.0;
    let closeTurn = false;
    ant.archerKiting = false;

    // 1. Check nearest threat within kite distance (enemy ants + boss/mini-boss)
    let nearThreatX = 0, nearThreatY = 0, nearThreatD2 = kiteR2;
    let hasCloseThreat = false;
    if (S.bossState.boss && S.bossState.boss.hp > 0) {
      const b = S.bossState.boss;
      const dx = b.x - ax, dy = b.y - ay;
      const d2 = dx * dx + dy * dy;
      const bossKite2 = (kiteR + 3.0) * (kiteR + 3.0);
      if (d2 < bossKite2) {
        hasCloseThreat = true;
        nearThreatD2 = d2;
        nearThreatX = b.x;
        nearThreatY = b.y;
      }
    }
    const minis = S.bossState.minis;
    for (let mi = 0; mi < minis.length; mi++) {
      const mb = minis[mi];
      if (mb.hp <= 0) continue;
      const dx = mb.x - ax, dy = mb.y - ay;
      const d2 = dx * dx + dy * dy;
      if (d2 < nearThreatD2) {
        hasCloseThreat = true;
        nearThreatD2 = d2;
        nearThreatX = mb.x;
        nearThreatY = mb.y;
      }
    }
    if (S.warPackW > 0 && S.warGridW > 0 && S.warGridH > 0 && S.colonies.length >= 2 && (sub === 0 || !ant._noKiteEnemyChunk)) {
      const invWarCell = 1 / S.WAR_CELL;
      const gw = S.warGridW, gh = S.warGridH, gwM1 = gw - 1, ghM1 = gh - 1;
      let cx = (ax * invWarCell) | 0;
      if (cx < 0) cx = 0; else if (cx > gwM1) cx = gwM1;
      let cy = (ay * invWarCell) | 0;
      if (cy < 0) cy = 0; else if (cy > ghM1) cy = ghM1;
      const checkR = kiteR;
      const checkR2 = kiteR2;
      const sc4 = Math.max(1, Math.ceil(checkR * invWarCell));
      const colBit = myColIdx < 31 ? (1 << myColIdx) : 0;
      const alliedMask = (myColIdx < 31 && S.warAlliedMask) ? S.warAlliedMask[myColIdx] : 0;
      const enemyMask = myColIdx < 31 ? ~(colBit | alliedMask) : -1;
      const coarseMask = (sc4 === 1 && S.warBucketNbMask) ? S.warBucketNbMask[cy * gw + cx] : S.warBucketRangeMask[cy * gw + cx];
      const mayHaveEnemy = (myColIdx >= 31 || sc4 > S.warRangeRad || (coarseMask & enemyMask) !== 0);
      let anyInBuf = false;
      if (mayHaveEnemy) {
        const pw = S.warPackW, ph = S.warPackH, pwM1 = pw - 1, phM1 = ph - 1;
        const pCell = S.WAR_PACK_CELL || 2, invPCell = 1 / pCell;
        const warCellMask = S.warCellMask;
        const warCellRunStart = S.warCellRunStart, warCellRunEnd = S.warCellRunEnd;
        const warRunCol = S.warRunCol, warRunStart = S.warRunStart, warRunEnd = S.warRunEnd;
        const warPackX = S.warPackX, warPackY = S.warPackY, warPackWi = S.warPackWi;
        const warAlive = S.warAlive;
        let pcx = (ax * invPCell) | 0;
        if (pcx < 0) pcx = 0; else if (pcx > pwM1) pcx = pwM1;
        let pcy = (ay * invPCell) | 0;
        if (pcy < 0) pcy = 0; else if (pcy > phM1) pcy = phM1;
        const pRad = Math.max(1, Math.ceil(checkR * invPCell));
        const x0 = pcx > pRad ? pcx - pRad : 0;
        const x1 = pcx + pRad < pwM1 ? pcx + pRad : pwM1;
        const y0 = pcy > pRad ? pcy - pRad : 0;
        const y1 = pcy + pRad < phM1 ? pcy + pRad : phM1;
        for (let by = y0; by <= y1; by++) {
          const pMinY = by * pCell, pMaxY = pMinY + pCell;
          const bdy = ay < pMinY ? (pMinY - ay) : (ay > pMaxY ? (ay - pMaxY) : 0);
          const bdy2 = bdy * bdy;
          const limY2 = anyInBuf ? nearThreatD2 : checkR2;
          if (bdy2 >= limY2) continue;
          const rowOff = by * pw;
          for (let bx = x0; bx <= x1; bx++) {
            const c = rowOff + bx;
            if ((warCellMask[c] & enemyMask) === 0) continue;
            const pMinX = bx * pCell, pMaxX = pMinX + pCell;
            const bdx = ax < pMinX ? (pMinX - ax) : (ax > pMaxX ? (ax - pMaxX) : 0);
            const lim2 = anyInBuf ? nearThreatD2 : checkR2;
            if (bdx * bdx + bdy2 >= lim2) continue;
            for (let r = warCellRunStart[c], rEnd = warCellRunEnd[c]; r < rEnd; r++) {
              const eci = warRunCol[r];
              if (eci === myColIdx) continue;
              if (eci < 31 ? (((alliedMask >>> eci) & 1) !== 0) : S.areColoniesAllied(col, S.colonies[eci])) continue;
              for (let k = warRunStart[r], kEnd = warRunEnd[r]; k < kEnd; k++) {
                const ex = warPackX[k], ey = warPackY[k];
                const dx = ex - ax, dy = ey - ay;
                const d2 = dx * dx + dy * dy;
                if (d2 >= (anyInBuf ? nearThreatD2 : checkR2)) continue;
                const j = warPackWi[k];
                if (warAlive[j] === 0) continue;
                anyInBuf = true;
                if (d2 < nearThreatD2) {
                  hasCloseThreat = true;
                  nearThreatD2 = d2;
                  nearThreatX = ex;
                  nearThreatY = ey;
                }
              }
            }
          }
        }
      }
      if (sub === 0) ant._noKiteEnemyChunk = !anyInBuf;
    }

    let wtx = hx, wty = hy;
    if (hasCloseThreat) {
      ant.archerKiting = true;
      const fx = ax - nearThreatX, fy = ay - nearThreatY;
      const fd = Math.sqrt(fx * fx + fy * fy) || 0.01;
      const invFd6 = 6.0 / fd;
      wtx = _clamp(ax + fx * invFd6, 2, maxX - 1);
      wty = _clamp(ay + fy * invFd6, 2, maxY - 1);
      closeTurn = true;
      moveScale = 1.0;
    } else if (ant.archerTarget) {
      const tx = ant.archerTarget.x, ty = ant.archerTarget.y;
      const dx = tx - ax, dy = ty - ay;
      const d2 = dx * dx + dy * dy;
      if (d2 > optMax * optMax) {
        wtx = tx; wty = ty;
        moveScale = 0.85;
      } else if (d2 < optMin * optMin) {
        const dist = Math.sqrt(d2) || 0.01;
        const inv4 = 4.0 / dist;
        wtx = _clamp(ax - dx * inv4, 2, maxX - 1);
        wty = _clamp(ay - dy * inv4, 2, maxY - 1);
        moveScale = 0.65;
      } else {
        const wa = _atan2(dy, dx);
        ant.a += _wrap(wa - ant.a) * _clamp(12.0 * subDt, 0, 0.95);
        return 0.12;
      }
    } else if (col._bossAttack && S.bossState.boss && S.bossState.boss.hp > 0 &&
               ((S.bossState.boss.x - ax) * (S.bossState.boss.x - ax) + (S.bossState.boss.y - ay) * (S.bossState.boss.y - ay) <= 1296.0)) {
      wtx = S.bossState.boss.x;
      wty = S.bossState.boss.y;
      if ((wtx - ax) * (wtx - ax) + (wty - ay) * (wty - ay) <= optMax * optMax) moveScale = 0.25;
    } else if (ant.helpTarget && ant.helpTimer > 0) {
      wtx = ant.helpTarget.x;
      wty = ant.helpTarget.y;
      if ((wtx - ax) * (wtx - ax) + (wty - ay) * (wty - ay) <= optMax * optMax) moveScale = 0.3;
    } else if (col._adjacentSiegeTarget && !col._nestThreatened &&
               (((ax - hx) * (ax - hx) + (ay - hy) * (ay - hy) <= _scLocalRallyR2) ||
                ((ax - col._adjacentSiegeTarget.home.x) * (ax - col._adjacentSiegeTarget.home.x) + (ay - col._adjacentSiegeTarget.home.y) * (ay - col._adjacentSiegeTarget.home.y) <= 784.0))) {
      wtx = col._adjacentSiegeTarget.home.x;
      wty = col._adjacentSiegeTarget.home.y;
      if ((wtx - ax) * (wtx - ax) + (wty - ay) * (wty - ay) <= optMax * optMax) moveScale = 0.25;
    } else {
      const spread = (((ant.id * 0.6180339887) % 1) - 0.5) * 6.283185;
      const guardR = col._hasRing ? (ringR + 0.5) : Math.min(7.5, Math.max(3.5, S.CFG.sim.defendRadius - 3));
      const ti = (spread * _LUT_SCALE) & _LUT_MASK;
      wtx = _clamp(hx + _COS_LUT[ti] * guardR, 2, maxX - 1);
      wty = _clamp(hy + _SIN_LUT[ti] * guardR, 2, maxY - 1);
      if ((wtx - ax) * (wtx - ax) + (wty - ay) * (wty - ay) < 4.0) moveScale = 0.28;
    }

    const wa = _atan2(wty - ay, wtx - ax);
    const turnGain = closeTurn ? _clamp(16.0 * subDt, 0, 0.98) : _clamp(9.0 * subDt, 0, 0.92);
    ant.a += _wrap(wa - ant.a) * turnGain + (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * 0.6;
    return moveScale;
  }

  function steerForagerAnt(ant) {
    const col = _scCol, sub = _scSub, subDt = _scSubDt, sqrtSubDt = _scSqrtSubDt, A = _scA;
    const hx = _scHx, hy = _scHy, cols = _scCols, rows = _scRows, ownerVal = _scOwnerVal;
    const thresh = _scThresh, obsDist = _scObsDist, obsStrength = _scObsStrength, ringR = _scRingR;
    const foodSenseR2 = _scFoodSenseR2, invFoodSenseR = _scInvFoodSenseR;
    const foodPreR2 = _scFoodPreR2, homeSenseR2 = _scHomeSenseR2, invHomeSenseR = _scInvHomeSenseR;
    const alarmRepelW = _scAlarmRepelW, alarmCells = _scAlarmCells;
    const trailAvoidThresh = _scTrailAvoidThresh, trailAvoidW = _scTrailAvoidW;
    const useTrailAvoid = _scUseTrailAvoid, invTrailAvoidScale = _scInvTrailAvoidScale;
    const sepW = _scSepW, avoidR2 = _scAvoidR2, hasAnyAvoidFood = _scHasAnyAvoidFood, nFoods = _scNFoods;
    const pherCur = _scPherCur, pherExitCur = _scPherExitCur, pherAlarmCur = _scPherAlarmCur;
    const colGates = _scColGates, colHubs = _scColHubs, foods = _scFoods;
    const cosSA = _scCosSA, sinSA = _scSinSA, ownBit = _scOwnBit, foreignMask = _scForeignMask;
    const colSmokeSee = _scColSmokeSee;
    const ax = ant.x, ay = ant.y;
    const carrying = ant.carrying;
    const isWorker = (ant.role !== 'soldier');
    const smokeCoarse = _scSmokeCoarse;
    const scW = _scSmokeCoarseW;
    const fAvoidSt = _scFAvoidArr, fAvoidVal = _scFAvoidVal, fAvoidOwn = _scFAvoidOwn;
    const fAvoidCur = _scFAvoidStamp, fAvoidOk = (useTrailAvoid && !carrying && fAvoidSt !== null);
    // 1. Antenna sensing (own return/exit + alarm avoidance + foreign-trail avoidance + food / hub)
    let bestSide = 0;
    const xi0 = ax | 0, yi0 = ay | 0;
    let bestVal = 0;
    const inBounds0 = (xi0 >= 0 && yi0 >= 0 && xi0 < cols && yi0 < rows);
    const gi0 = inBounds0 ? (yi0 * cols + xi0) : -1;
    if (inBounds0) {
      bestVal = pherCur[gi0] * 0.25;
      if (!carrying && pherExitCur) bestVal += pherExitCur[gi0] * 0.06;
      if (isWorker && col.alarmActive && pherAlarmCur) bestVal -= pherAlarmCur[gi0] * alarmRepelW * 0.5;
    }
    let foreignHere = 0, ownHereNorm = 0;
    if (useTrailAvoid && !carrying) {
      if (fAvoidOk && gi0 >= 0 && fAvoidSt[gi0] === fAvoidCur) {
        foreignHere = fAvoidVal[gi0];
        ownHereNorm = fAvoidOwn[gi0];
      } else {
        foreignHere = S.sampleForeignForAvoid(col, cols, rows, ax, ay, invTrailAvoidScale, ownBit, foreignMask);
        ownHereNorm = S._crossOwn;
      }
    }
    const checkAntennaSmoke = !colSmokeSee && (
      !smokeCoarse || !inBounds0 || A.senseDist > 4.0 ||
      (smokeCoarse[(yi0 >> 2) * scW + (xi0 >> 2)] & 2) !== 0
    );
    const foreignDomHere = (foreignHere > trailAvoidThresh && foreignHere > ownHereNorm * 1.1);
    if (foreignDomHere) {
      const ex = foreignHere - trailAvoidThresh;
      bestVal -= (ex < 2.0 ? ex : 2.0) * trailAvoidW * 6.0;
    }
    let haveFoodSense = false;
    let nearFood0 = -1, nearFood1 = -1;
    const curFoodsLen = nFoods < foods.length ? nFoods : foods.length;
    const ownFarms = col._ownedFarms || S.world.farms;
    let hasNearFarm = false;
    let hasNearSeed = false;
    if (!carrying) {
      // Exact substep triangle-inequality cache: on sub===0 scan with padded radius (foodPreR + maxSubMove);
      // if nothing is inside the padded radius, sub=1..subSteps-1 skip all food/farm/seed scans in O(1)!
      if (sub === 0 || ant._nearFoodVer !== _fdFoodVer) {
        const bufR2 = _scSubSteps > 1 ? _scFoodPreBufR2 : foodPreR2;
        if (curFoodsLen > 0) {
          for (let f = 0; f < curFoodsLen; f++) {
            if (isWorker && hasAnyAvoidFood && _foodAvoidMask[f]) continue;
            const fdx = _fdX[f] - ax, fdy = _fdY[f] - ay;
            if (fdx * fdx + fdy * fdy < bufR2) {
              if (nearFood0 === -1) nearFood0 = f;
              else { nearFood1 = f; break; }
            }
          }
        }
        if (ownFarms.length > 0) {
          for (let fi = 0; fi < ownFarms.length; fi++) {
            const fm = ownFarms[fi];
            if (fm.ownerColId !== col.id || fm.pool < 1.0) continue;
            const fdx = fm.x - ax, fdy = fm.y - ay;
            if (fdx * fdx + fdy * fdy < bufR2) { hasNearFarm = true; break; }
          }
        }
        const seedsArr = S.world.seeds;
        if (seedsArr.length > 0) {
          const sBufR2 = _scSeedPreBufR2;
          for (let si = 0; si < seedsArr.length; si++) {
            const sd = seedsArr[si];
            const sdx = sd.x - ax, sdy = sd.y - ay;
            if (sdx * sdx + sdy * sdy < sBufR2) { hasNearSeed = true; break; }
          }
        }
        ant._nearFood0 = nearFood0;
        ant._nearFood1 = nearFood1;
        ant._hasNearFarm = hasNearFarm;
        ant._hasNearSeed = hasNearSeed;
        ant._nearFoodVer = _fdFoodVer;
      } else {
        nearFood0 = ant._nearFood0;
        nearFood1 = ant._nearFood1;
        hasNearFarm = ant._hasNearFarm;
        hasNearSeed = ant._hasNearSeed;
        if (nearFood0 >= curFoodsLen) nearFood0 = -1;
        if (nearFood1 >= curFoodsLen) nearFood1 = -1;
      }
    }
    const carryHub = carrying ? (colHubs.length === 1 ? colHubs[0] : S.pickNearestHub(colHubs, ax, ay)) : null;
    const senseDist = A.senseDist;
    const senseAngle = A.senseAngle;
    const ti0 = (ant.a * _LUT_SCALE) & _LUT_MASK;
    const ca0 = _COS_LUT[ti0], sa0 = _SIN_LUT[ti0];

    let fnLeft = 0, fnCenter = 0, fnRight = 0, ownCenterNorm = 0;
    for (let s = -1; s <= 1; s++) {
      let dcx, dsy;
      if (s === 0) {
        dcx = ca0; dsy = sa0;
      } else if (s === -1) {
        dcx = ca0 * cosSA + sa0 * sinSA;
        dsy = sa0 * cosSA - ca0 * sinSA;
      } else {
        dcx = ca0 * cosSA - sa0 * sinSA;
        dsy = sa0 * cosSA + ca0 * sinSA;
      }
      const sx = ax + dcx * senseDist;
      const sy = ay + dsy * senseDist;
      let val = 0;
      const sxi = sx | 0, syi = sy | 0;
      const sIn = (sxi >= 0 && syi >= 0 && sxi < cols && syi < rows);
      const sgi = sIn ? (syi * cols + sxi) : -1;
      if (sIn) {
        val = pherCur[sgi];
        if (!carrying && pherExitCur) val += pherExitCur[sgi] * 0.22;
        if (isWorker && col.alarmActive && pherAlarmCur) {
          const al = pherAlarmCur[sgi];
          if (al > 4.0) val -= al * alarmRepelW;
        }
      }
      if (useTrailAvoid && !carrying) {
        let fn, ownNormS;
        if (fAvoidOk && sgi >= 0 && fAvoidSt[sgi] === fAvoidCur) {
          fn = fAvoidVal[sgi];
          ownNormS = fAvoidOwn[sgi];
        } else {
          fn = S.sampleForeignForAvoid(col, cols, rows, sx, sy, invTrailAvoidScale, ownBit, foreignMask);
          ownNormS = S._crossOwn;
        }
        if (s === -1) fnLeft = fn;
        else if (s === 0) { fnCenter = fn; ownCenterNorm = ownNormS; }
        else fnRight = fn;
        if (fn > trailAvoidThresh && fn > ownNormS * 1.1) {
          const ex = fn - trailAvoidThresh;
          val -= (ex < 2.0 ? ex : 2.0) * trailAvoidW * 10.0;
        }
      }

      if (checkAntennaSmoke) {
        const sm = _fastSmokeAt(sx, sy);
        if (sm > thresh) val -= (sm - thresh) * 45.0;
      }

      if (!carrying) {
        if (nearFood0 !== -1) {
          const invFR2S = _OMS_LUT_N / foodSenseR2;
          const dx0 = _fdX[nearFood0] - sx, dy0 = _fdY[nearFood0] - sy;
          const d20 = dx0 * dx0 + dy0 * dy0;
          if (d20 < foodSenseR2) {
            val += _ONE_MINUS_SQRT_LUT[(d20 * invFR2S) | 0] * 18;
            haveFoodSense = true;
          }
          if (nearFood1 !== -1) {
            const dx1 = _fdX[nearFood1] - sx, dy1 = _fdY[nearFood1] - sy;
            const d21 = dx1 * dx1 + dy1 * dy1;
            if (d21 < foodSenseR2) {
              val += _ONE_MINUS_SQRT_LUT[(d21 * invFR2S) | 0] * 18;
              haveFoodSense = true;
            }
          }
        }
        if (hasNearFarm) {
          const invFR2S = _OMS_LUT_N / foodSenseR2;
          for (let fi = 0; fi < ownFarms.length; fi++) {
            const fm = ownFarms[fi];
            if (fm.ownerColId !== col.id || fm.pool < 1.0) continue;
            const fdx = fm.x - sx, fdy = fm.y - sy;
            const fd2 = fdx * fdx + fdy * fdy;
            if (fd2 < foodSenseR2) {
              val += _ONE_MINUS_SQRT_LUT[(fd2 * invFR2S) | 0] * (fm.isBlack ? 26 : 19);
              haveFoodSense = true;
            }
          }
        }
        if (hasNearSeed) {
          const seedsArr = S.world.seeds;
          const invSR2S = _OMS_LUT_N / _scSeedSenseR2;
          for (let si = 0; si < seedsArr.length; si++) {
            const sd = seedsArr[si];
            const sdx = sd.x - sx, sdy = sd.y - sy;
            const sd2 = sdx * sdx + sdy * sdy;
            if (sd2 < _scSeedSenseR2) {
              val += _ONE_MINUS_SQRT_LUT[(sd2 * invSR2S) | 0] * (sd.isBlack ? 38 : 24);
              haveFoodSense = true;
            }
          }
        }
      } else {
        const dx = carryHub.x - sx, dy = carryHub.y - sy;
        const d2 = dx * dx + dy * dy;
        if (d2 < homeSenseR2) {
          val += _ONE_MINUS_SQRT_LUT[(d2 * (_OMS_LUT_N / homeSenseR2)) | 0] * 22;
        }
      }
      if (val > bestVal) { bestVal = val; bestSide = s * senseAngle; }
    }

    ant.a += bestSide * _clamp(A.pherGlide * _scTrailTrustMult * subDt * 2.2, 0, 1.35)
           + (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * 3.2;

    if (useTrailAvoid && !carrying && !haveFoodSense) {
      const fnDomCenter = (fnCenter > trailAvoidThresh && fnCenter > ownCenterNorm * 1.1);
      if (fnDomCenter || foreignDomHere) {
        const rawEx = (fnCenter > foreignHere ? fnCenter : foreignHere) - trailAvoidThresh;
        const excess = rawEx < 1.8 ? rawEx : 1.8;
        if (foreignDomHere || (fnLeft > trailAvoidThresh && fnRight > trailAvoidThresh)) {
          const homeAng = _atan2(hy - ay, hx - ax);
          ant.a += _wrap(homeAng - ant.a) * _clamp(excess * trailAvoidW * 5.0 * subDt, 0, 0.82);
        } else {
          const steerDir = (fnLeft + 0.05 < fnRight) ? -1 : ((fnRight + 0.05 < fnLeft) ? 1 : (ant.turnBias >= 0 ? 1 : -1));
          ant.a += steerDir * _clamp(excess * trailAvoidW * 4.5 * subDt, 0, 0.85);
        }
        if (ant.target && (fnDomCenter || foreignDomHere)) {
          const tdx = ant.target.x - ax, tdy = ant.target.y - ay;
          const tiT = (ant.a * _LUT_SCALE) & _LUT_MASK;
          if (tdx * _COS_LUT[tiT] + tdy * _SIN_LUT[tiT] > 0 && (tdx * tdx + tdy * tdy) > foodSenseR2) {
            ant.target = null;
          }
        }
      }
    }

    if (!isWorker && (ant._sepX !== 0 || ant._sepY !== 0)) {
      const sepAng = _atan2(ant._sepY, ant._sepX);
      const sepMagRaw = Math.sqrt(ant._sepX * ant._sepX + ant._sepY * ant._sepY);
      const sepMag = sepMagRaw < 1.0 ? sepMagRaw : 1.0;
      ant.a += _wrap(sepAng - ant.a) * _clamp(sepW * 4.5 * sepMag * subDt, 0, 0.96);
    }

    if (isWorker && !carrying && hasAnyAvoidFood) {
      if (ant.target && S.shouldWorkerAvoidNode(ant.target, col)) {
        ant.target = null;
      }
      for (let f = 0; f < curFoodsLen; f++) {
        if (!_foodAvoidMask[f]) continue;
        const fdx = ax - _fdX[f], fdy = ay - _fdY[f];
        if (fdx * fdx + fdy * fdy < avoidR2) {
          const awayA = _atan2(fdy, fdx);
          ant.a += _wrap(awayA - ant.a) * _clamp(7.5 * subDt, 0, 0.92);
          break;
        }
      }
    }
    if (isWorker && alarmCells && alarmCells.length > 0 &&
        ax >= col._alPeakMinX && ax <= col._alPeakMaxX && ay >= col._alPeakMinY && ay <= col._alPeakMaxY) {
      let nearAl = null, nearAlD2 = 16.0;
      for (let ai2 = 0; ai2 < alarmCells.length; ai2++) {
        const ac = alarmCells[ai2];
        const dx = ax - ac.x, dy = ay - ac.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < nearAlD2) { nearAlD2 = d2; nearAl = ac; }
      }
      if (nearAl) {
        const awayA = _atan2(ay - nearAl.y, ax - nearAl.x);
        ant.a += _wrap(awayA - ant.a) * _clamp(5.5 * subDt, 0, 0.85);
      }
    }

    // Homing or remembered-food pull
    if (carrying) {
      let tx = carryHub.x, ty = carryHub.y;
      let threadingGate = false;
      let orbitingGate = false;
      const hubInsideRing = carryHub.isHome || ((carryHub.x - hx) * (carryHub.x - hx) + (carryHub.y - hy) * (carryHub.y - hy) < (ringR - 0.5) * (ringR - 0.5));
      if (colGates && hubInsideRing) {
        const dxH = ax - hx, dyH = ay - hy;
        const hd2 = dxH * dxH + dyH * dyH;
        if (hd2 > (ringR - 0.5) * (ringR - 0.5)) {
          const invHd = 1 / Math.sqrt(hd2);
          const ux = dxH * invHd, uy = dyH * invHd;
          const radialWalled =
            S.isSolidForAnt(hx + ux * (ringR - 0.6), hy + uy * (ringR - 0.6), ownerVal) ||
            S.isSolidForAnt(hx + ux * ringR, hy + uy * ringR, ownerVal) ||
            S.isSolidForAnt(hx + ux * (ringR + 0.6), hy + uy * (ringR + 0.6), ownerVal);
          if (radialWalled) {
            let nearG = colGates[0], nearD2 = Infinity;
            let clearG = null, clearD2 = Infinity;
            for (let gi = 0; gi < colGates.length; gi++) {
              const g = colGates[gi];
              const dx = g.x - ax, dy = g.y - ay;
              const d2 = dx * dx + dy * dy;
              if (d2 < nearD2) { nearD2 = d2; nearG = g; }
              if (g.clear && d2 < clearD2) { clearD2 = d2; clearG = g; }
            }
            if (clearG) { nearG = clearG; nearD2 = clearD2; }
            const antAng = Math.atan2(dyH, dxH);
            const angDiff = _wrap(nearG.ang - antAng);
            if (nearD2 <= 0.64) {
              tx = hx; ty = hy; threadingGate = true;
            } else if (Math.abs(angDiff) <= 0.34) {
              tx = nearG.x; ty = nearG.y; threadingGate = nearD2 < 30.25;
            } else {
              const stepAng = antAng + (angDiff >= 0 ? 1 : -1) * Math.min(Math.abs(angDiff), 0.42);
              const orbitR = ringR + 2.2;
              const tiO = (stepAng * _LUT_SCALE) & _LUT_MASK;
              tx = hx + _COS_LUT[tiO] * orbitR;
              ty = hy + _SIN_LUT[tiO] * orbitR;
              orbitingGate = true;
            }
          }
        }
      }
      const ha = _atan2(ty - ay, tx - ax);
      const pullGain = threadingGate
        ? _clamp(14.0 * subDt, 0, 0.95)
        : (orbitingGate ? _clamp(10.0 * subDt, 0, 0.88) : _clamp(A.homePull * subDt * 3.2, 0, 1));
      ant.a += _wrap(ha - ant.a) * pullGain;
    } else if (!haveFoodSense && ant.target) {
      if (ant.target.amount <= 0 || foods.indexOf(ant.target) === -1) {
        ant.target = null;
      } else {
        let tx = ant.target.x, ty = ant.target.y;
        let threadingGate = false;
        let orbitingGate = false;
        if (colGates) {
          const dxH = ax - hx, dyH = ay - hy;
          const hd2 = dxH * dxH + dyH * dyH;
          if (hd2 < (ringR - 0.6) * (ringR - 0.6)) {
            const fdx = tx - hx, fdy = ty - hy;
            const fd = Math.sqrt(fdx * fdx + fdy * fdy) || 1;
            const fx = fdx / fd, fy = fdy / fd;
            const radialWalled =
              S.isSolidForAnt(hx + fx * (ringR - 0.6), hy + fy * (ringR - 0.6), ownerVal) ||
              S.isSolidForAnt(hx + fx * ringR, hy + fy * ringR, ownerVal) ||
              S.isSolidForAnt(hx + fx * (ringR + 0.6), hy + fy * (ringR + 0.6), ownerVal);
            if (radialWalled) {
              let nearG = colGates[0], nearD2 = Infinity;
              let clearG = null, clearD2 = Infinity;
              for (let gi = 0; gi < colGates.length; gi++) {
                const g = colGates[gi];
                const dx = g.x - tx, dy = g.y - ty;
                const d2 = dx * dx + dy * dy;
                if (d2 < nearD2) { nearD2 = d2; nearG = g; }
                if (g.clear && d2 < clearD2) { clearD2 = d2; clearG = g; }
              }
              if (clearG) nearG = clearG;
              const gdAnt2 = (nearG.x - ax) * (nearG.x - ax) + (nearG.y - ay) * (nearG.y - ay);
              const antAng = Math.atan2(dyH, dxH);
              const angDiff = _wrap(nearG.ang - antAng);
              if (gdAnt2 <= 0.64) {
                tx = nearG.exitX; ty = nearG.exitY; threadingGate = true;
              } else if (Math.abs(angDiff) <= 0.36 || hd2 < (ringR - 3.5) * (ringR - 3.5)) {
                tx = nearG.x; ty = nearG.y; threadingGate = gdAnt2 < 25.0;
              } else {
                const stepAng = antAng + (angDiff >= 0 ? 1 : -1) * Math.min(Math.abs(angDiff), 0.45);
                const orbitR = Math.max(3, ringR - 2.2);
                const tiO = (stepAng * _LUT_SCALE) & _LUT_MASK;
                tx = hx + _COS_LUT[tiO] * orbitR;
                ty = hy + _SIN_LUT[tiO] * orbitR;
                orbitingGate = true;
              }
            }
          }
        }
        const ta = _atan2(ty - ay, tx - ax);
        const pullGain = threadingGate
          ? _clamp(14.0 * subDt, 0, 0.95)
          : (orbitingGate ? _clamp(9.0 * subDt, 0, 0.85) : _clamp(A.foodPull * subDt * 2.6, 0, 1));
        ant.a += _wrap(ta - ant.a) * pullGain;
      }
    } else if (!carrying && colGates) {
      const dxH = ax - hx, dyH = ay - hy;
      const hd2 = dxH * dxH + dyH * dyH;
      if (hd2 < (ringR - 0.6) * (ringR - 0.6) && hd2 > 16.0) {
        const tiG = (ant.a * _LUT_SCALE) & _LUT_MASK;
        const ca = _COS_LUT[tiG], sa = _SIN_LUT[tiG];
        const radialWalled =
          S.isSolidForAnt(hx + ca * (ringR - 0.6), hy + sa * (ringR - 0.6), ownerVal) ||
          S.isSolidForAnt(hx + ca * ringR, hy + sa * ringR, ownerVal) ||
          S.isSolidForAnt(hx + ca * (ringR + 0.6), hy + sa * (ringR + 0.6), ownerVal);
        if (radialWalled) {
          let nearG = colGates[0], nearD2 = Infinity;
          let clearG = null, clearD2 = Infinity;
          for (let gi = 0; gi < colGates.length; gi++) {
            const g = colGates[gi];
            const dx = g.x - ax, dy = g.y - ay;
            const d2 = dx * dx + dy * dy;
            if (d2 < nearD2) { nearD2 = d2; nearG = g; }
            if (g.clear && d2 < clearD2) { clearD2 = d2; clearG = g; }
          }
          if (clearG) { nearG = clearG; nearD2 = clearD2; }
          const gx = nearD2 <= 0.64 ? nearG.exitX : nearG.x;
          const gy = nearD2 <= 0.64 ? nearG.exitY : nearG.y;
          const ga = Math.atan2(gy - ay, gx - ax);
          const gain = nearD2 < 25.0 ? _clamp(12.0 * subDt, 0, 0.92) : _clamp(4.5 * subDt, 0, 0.65);
          ant.a += _wrap(ga - ant.a) * gain;
        }
      }
    }

    // 2. Smoke/wall obstacle avoidance (3 lookahead probes using O(1) baked smoke + LUT trig)
    let skipLookahead = false;
    if (colGates && ax >= col._gateMinX && ax <= col._gateMaxX && ay >= col._gateMinY && ay <= col._gateMaxY) {
      for (let gi = 0; gi < colGates.length; gi++) {
        const g = colGates[gi];
        const gdx = g.x - ax, gdy = g.y - ay;
        const gd2 = gdx * gdx + gdy * gdy;
        if (gd2 < 25.0) {
          if (gd2 < 6.25 || Math.abs(_wrap(Math.atan2(gdy, gdx) - ant.a)) < 1.35) {
            skipLookahead = true;
            break;
          }
        }
      }
    }
    if (!skipLookahead) {
      const tiL = (ant.a * _LUT_SCALE) & _LUT_MASK;
      const caL = _COS_LUT[tiL], saL = _SIN_LUT[tiL];
      const dC = _fastSmokeAt(ax + caL * obsDist, ay + saL * obsDist);
      const dL = _fastSmokeAt(ax + (caL * COS_065 + saL * SIN_065) * obsDist, ay + (saL * COS_065 - caL * SIN_065) * obsDist);
      const dR = _fastSmokeAt(ax + (caL * COS_065 - saL * SIN_065) * obsDist, ay + (saL * COS_065 + caL * SIN_065) * obsDist);
      const carrierNearHome = carrying && ((ax - hx) * (ax - hx) + (ay - hy) * (ay - hy) < (ringR + 2.5) * (ringR + 2.5));

      if (colGates && dC > 5.0) {
        let nearG = null, nearD2 = Infinity;
        let clearG = null, clearD2 = Infinity;
        for (let gi = 0; gi < colGates.length; gi++) {
          const g = colGates[gi];
          const gdx = g.x - ax, gdy = g.y - ay;
          const d2 = gdx * gdx + gdy * gdy;
          if (d2 < nearD2) { nearD2 = d2; nearG = g; }
          if (g.clear && d2 < clearD2) { clearD2 = d2; clearG = g; }
        }
        if (clearG) { nearG = clearG; nearD2 = clearD2; }
        if (nearG && nearD2 > 0.64) {
          let gx = nearG.x, gy = nearG.y;
          if (nearD2 > 16.0) {
            const dxH = ax - hx, dyH = ay - hy;
            const antAng = Math.atan2(dyH, dxH);
            const angDiff = _wrap(nearG.ang - antAng);
            const stepAng = antAng + (angDiff >= 0 ? 1 : -1) * Math.min(Math.abs(angDiff), 0.45);
            const orbitR = (dxH * dxH + dyH * dyH >= ringR * ringR) ? (ringR + 2.2) : Math.max(3, ringR - 2.2);
            const tiO = (stepAng * _LUT_SCALE) & _LUT_MASK;
            gx = hx + _COS_LUT[tiO] * orbitR;
            gy = hy + _SIN_LUT[tiO] * orbitR;
          }
          const ga = Math.atan2(gy - ay, gx - ax);
          ant.a += _wrap(ga - ant.a) * _clamp(7.5 * subDt, 0, 0.88);
        }
      } else if (!carrierNearHome || dC > 5.0 || dL > 5.0 || dR > 5.0) {
        const exC = dC > thresh ? dC - thresh : 0;
        const exL = dL > thresh ? dL - thresh : 0;
        const exR = dR > thresh ? dR - thresh : 0;
        if (exC > 0 || exL > 0 || exR > 0) {
          const diffLR = dL - dR;
          const turnDir = Math.abs(diffLR) > 0.015 ? (diffLR > 0 ? 1 : -1) : ant.turnBias;
          let excess = exC * 1.4;
          if (exL > excess) excess = exL;
          if (exR > excess) excess = exR;
          if (excess > 3.0) excess = 3.0;
          const obsTurn = _clamp(excess * obsStrength * subDt * 2.2, 0, 1.5);
          if (_scSmokeGeneAff > 0 && Math.abs(diffLR) > 0.015) {
            ant.a -= turnDir * obsTurn * _scSmokeGeneAff;
          } else {
            ant.a += turnDir * obsTurn;
          }
        }
      }
    }
    ant._sawFood = !carrying && haveFoodSense;
    return (carrying || nearFood0 !== -1) ? 1 : 0;
  }

  function steerInSmokeAnt(ant, dHere) {
    const subDt = _scSubDt, sqrtSubDt = _scSqrtSubDt, A = _scA;
    const hx = _scHx, hy = _scHy, ownerVal = _scOwnerVal, obsDist = _scObsDist;
    const obsStrength = _scObsStrength, ringR = _scRingR, colGates = _scColGates, colHubs = _scColHubs;
    const ax = ant.x, ay = ant.y;
    ant.a += (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * 1.1;
    const nearHubSmoke = ant.carrying ? (colHubs.length === 1 ? colHubs[0] : S.pickNearestHub(colHubs, ax, ay)) : null;
    const thSx = nearHubSmoke ? nearHubSmoke.x : hx;
    const thSy = nearHubSmoke ? nearHubSmoke.y : hy;
    const dxH = ax - hx, dyH = ay - hy;
    const hd2 = dxH * dxH + dyH * dyH;
    const hubD2Smoke = (ax - thSx) * (ax - thSx) + (ay - thSy) * (ay - thSy);
    const hubInsideRingSmoke = !nearHubSmoke || nearHubSmoke.isHome || ((thSx - hx) * (thSx - hx) + (thSy - hy) * (thSy - hy) < (ringR - 0.5) * (ringR - 0.5));
    const nearRingLim2 = (ringR + 4.5) * (ringR + 4.5);
    if (ant.carrying && (hubD2Smoke < nearRingLim2 || hd2 < nearRingLim2)) {
      let tx = thSx, ty = thSy;
      let gain = _clamp(A.homePull * subDt * 4.5, 0, 0.85);
      if (colGates && hubInsideRingSmoke && hd2 > (ringR - 0.5) * (ringR - 0.5)) {
        const invHd = 1 / Math.sqrt(hd2);
        const ux = dxH * invHd, uy = dyH * invHd;
        const radialWalled =
          S.isSolidForAnt(hx + ux * (ringR - 0.6), hy + uy * (ringR - 0.6), ownerVal) ||
          S.isSolidForAnt(hx + ux * ringR, hy + uy * ringR, ownerVal) ||
          S.isSolidForAnt(hx + ux * (ringR + 0.6), hy + uy * (ringR + 0.6), ownerVal);
        if (radialWalled) {
          let nearG = colGates[0], nearD2 = Infinity;
          for (let gi = 0; gi < colGates.length; gi++) {
            const g = colGates[gi];
            const d2 = (g.x - ax) * (g.x - ax) + (g.y - ay) * (g.y - ay);
            if (d2 < nearD2) { nearD2 = d2; nearG = g; }
          }
          const antAng = Math.atan2(dyH, dxH);
          const angDiff = _wrap(nearG.ang - antAng);
          if (nearD2 <= 0.64) {
            tx = hx; ty = hy; gain = _clamp(12.0 * subDt, 0, 0.92);
          } else if (Math.abs(angDiff) <= 0.36) {
            tx = nearG.x; ty = nearG.y; gain = _clamp(12.0 * subDt, 0, 0.92);
          } else {
            const stepAng = antAng + (angDiff >= 0 ? 1 : -1) * Math.min(Math.abs(angDiff), 0.45);
            const tiO = (stepAng * _LUT_SCALE) & _LUT_MASK;
            tx = hx + _COS_LUT[tiO] * (ringR + 2.2);
            ty = hy + _SIN_LUT[tiO] * (ringR + 2.2);
            gain = _clamp(9.0 * subDt, 0, 0.85);
          }
        }
      }
      const ha = Math.atan2(ty - ay, tx - ax);
      ant.a += _wrap(ha - ant.a) * gain;
    } else {
      const tiS = (ant.a * _LUT_SCALE) & _LUT_MASK;
      const caS = _COS_LUT[tiS], saS = _SIN_LUT[tiS];
      const dC = _fastSmokeAt(ax + caS * obsDist, ay + saS * obsDist);
      const dL = _fastSmokeAt(ax + (caS * COS_065 + saS * SIN_065) * obsDist, ay + (saS * COS_065 - caS * SIN_065) * obsDist);
      const dR = _fastSmokeAt(ax + (caS * COS_065 - saS * SIN_065) * obsDist, ay + (saS * COS_065 + caS * SIN_065) * obsDist);
      if (dC > 5.0 || dL > 5.0 || dR > 5.0) {
        const diffLR = dL - dR;
        const turnDir = Math.abs(diffLR) > 0.015 ? (diffLR > 0 ? 1 : -1) : ant.turnBias;
        ant.a += turnDir * obsStrength * subDt * 3.0;
      } else if (dC > dHere + 0.08) {
        const diffLR = dL - dR;
        const turnDir = Math.abs(diffLR) > 0.015 ? (diffLR > 0 ? 1 : -1) : ant.turnBias;
        ant.a += turnDir * Math.min(0.6, dC - dHere) * obsStrength * subDt * 0.45;
      }
      const gx = _fastSmokeAt(ax + 1.5, ay) - _fastSmokeAt(ax - 1.5, ay);
      const gy = _fastSmokeAt(ax, ay + 1.5) - _fastSmokeAt(ax, ay - 1.5);
      if (gx * gx + gy * gy > 1e-6) {
        const escapeAngle = Math.atan2(-gy, -gx);
        const escGain = ant.carrying ? _clamp(1.1 * subDt, 0, 0.35) : _clamp(0.32 * subDt, 0, 0.12);
        ant.a += _wrap(escapeAngle - ant.a) * escGain;
      }
      if (ant.carrying) {
        const homeAng = Math.atan2(thSy - ay, thSx - ax);
        ant.a += _wrap(homeAng - ant.a) * _clamp(A.homePull * 1.6 * subDt, 0, 0.45);
      }
    }
  }

  function cleanupDeadAnt(col, antsArr, ant, ai, requeueWall) {
    ant._dead = true;
    if (ant._wi >= 0 && ant._wi < (S.warCount || 0) && S.warAlive) S.warAlive[ant._wi] = 0;
    ant.combatTarget = null;
    S.dropAntSeedIfAny(ant);
    if (ant.plantingFarm) {
      if (ant.plantingFarm.isBlack) col.blackSeeds = (col.blackSeeds || 0) + 1;
      else col.seeds = (col.seeds || 0) + 1;
      if (col.activeFarmBuilder === ant) col.activeFarmBuilder = null;
      ant.plantingFarm = null;
    }
    if (ant.tendingFarm) {
      if (ant.tendingFarm._tendingAnt === ant) ant.tendingFarm._tendingAnt = null;
      ant.tendingFarm = null;
    }
    if (col.activeBuilder === ant) col.activeBuilder = null;
    if (col.activeWallBuilder === ant) {
      if (requeueWall && ant.building && S.canPlaceBlock(col, ant.building.x, ant.building.y, 1)) {
        col.pendingWallTarget = { x: ant.building.x, y: ant.building.y, kind: 1 };
      }
      col.activeWallBuilder = null;
    }
    const lastIdx = antsArr.length - 1;
    if (ai !== lastIdx) antsArr[ai] = antsArr[lastIdx];
    antsArr.pop();
    noteRoleCountDelta(col, ant.role, -1);
  }

  function ejectAntFromSolid(ant, ownerVal, maxX, maxY) {
    for (let rad = 1; rad <= 14; rad++) {
      for (let k = 0; k < 8; k++) {
        const ang = k * (_PI * 0.25);
        const tiE = (ang * _LUT_SCALE) & _LUT_MASK;
        const tx = _clamp(ant.x + _COS_LUT[tiE] * rad, 1, maxX);
        const ty = _clamp(ant.y + _SIN_LUT[tiE] * rad, 1, maxY);
        if (!S.isSolidForAnt(tx, ty, ownerVal)) {
          ant.x = tx; ant.y = ty; ant.a = ang;
          return;
        }
      }
    }
  }

  function checkLocalBossSense(col, ant, bossSenseR2, bossMiniSenseR2, nowSimT) {
    let sensed = false;
    const b = S.bossState.boss;
    const bdx = b.x - ant.x, bdy = b.y - ant.y;
    if (bdx * bdx + bdy * bdy <= bossSenseR2) {
      sensed = true;
    } else if (S.bossState.minis.length > 0) {
      const minis = S.bossState.minis;
      for (let mi = 0; mi < minis.length; mi++) {
        const mb = minis[mi];
        if (mb.hp <= 0) continue;
        const mdx = mb.x - ant.x, mdy = mb.y - ant.y;
        if (mdx * mdx + mdy * mdy <= bossMiniSenseR2) { sensed = true; break; }
      }
    }
    if (sensed && col._bossHunterTech) {
      if (!ant._bossMarkT || nowSimT - ant._bossMarkT > 4.0) {
        ant._bossMarkT = nowSimT;
        if (typeof S.depositHelpPulse === 'function') S.depositHelpPulse(col, ant.x, ant.y, 120, 8.0);
      }
    }
    return sensed;
  }

  function stepColonyAnts(col, dt, cols, rows, thresh, obsDist, obsStrength, warOn, engR) {
    const _tAnt0 = performance.now();
    const A = col.spec;
    // SMOKE slice 1: Smoke-Trail Adaptation (smoke_trails) — per-colony bias
    // that lets ants navigate through smoke more easily. Implemented as a
    // tech-unlock flag (K_LEVERS is frozen at 9): raises the obstacle
    // threshold and lowers the repulsion strength used by the smoke steering
    // below. No genome lever involved.
    const smokeNavTech = !!(S.isTechUnlocked && S.isTechUnlocked(col, 'smoke_trails'));
    const smokeSeeTech = !!(S.isTechUnlocked && S.isTechUnlocked(col, 'smoke_sight'));
    // NICHE: Pheromone Trails (myco_pherotrails) — foragers that sense food mark
    // the route with food-trail pheromone (route-marking behaviour at the deposit
    // site below). Capability, not a stat buff (Rule 1); local sensing only (Rule 2).
    col._pheroTrailTech = !!(typeof S.isTechUnlocked === 'function' && S.isTechUnlocked(col, 'myco_pherotrails'));
    // NICHE: Boss Hunter (proj_bosshunter) — soldiers that find a boss/mini-boss
    // leave a help-pheromone beacon marking it, so nearby allies converge on the
    // fight via local pheromones only (Rule 2). Throttled per-ant below.
    col._bossHunterTech = !!(typeof S.isTechUnlocked === 'function' && S.isTechUnlocked(col, 'proj_bosshunter'));
    col._smokeSeeActive = smokeSeeTech; // read by steerForagerAnt (Smoke-Sight)
    if (smokeNavTech) {
      thresh = thresh * (S.CFG.sim.smokeNavThresholdMult || 1.5);
      obsStrength = obsStrength * (S.CFG.sim.smokeNavStrengthMult || 0.55);
    }
    // SMOKE slice 2: Smoke Genes movement preference (smoke_genes) — the
    // colony's genetic smoke affinity (b.smokeAffinity from the frozen levers)
    // further relaxes the nav threshold and weakens repulsion, so smoke-preferring
    // colonies move/fight INSIDE smoke instead of around it.
    let smokeGeneActive = false;
    if (typeof S.isTechUnlocked === 'function' && S.isTechUnlocked(col, 'smoke_genes')
        && col.tactics && col.tactics.biases) {
      const aff = col.tactics.biases.smokeAffinity || 0;
      if (aff > 0) {
        smokeGeneActive = true;
        col._smokeGeneActive = true;
        thresh *= 1 + (S.CFG.sim.smokeGeneNavMult || 0.75) * aff;
        obsStrength *= 1 - 0.6 * aff;
      } else {
        col._smokeGeneActive = false;
      }
    } else {
      col._smokeGeneActive = false;
    }
    col._smokeSearchActive = !!(typeof S.isTechUnlocked === 'function' && S.isTechUnlocked(col, 'smoke_search'));
    const foods = S.world.foods;
    const pherCur = col.pher;
    const pherExitCur = col.pherExit;
    const pherAlarmCur = col.pherAlarm;
    const subSteps = Math.max(1, Math.min(8, Math.ceil(dt / 0.05)));
    const subDt = dt / subSteps;
    const sqrtSubDt = Math.sqrt(subDt);
    const stepLen = A.speed * subDt;
    const maxX = cols - 2;
    const maxY = rows - 2;
    const hx = col.home.x, hy = col.home.y;
    const forageMult = (col.tactics && S.CFG.sim.tacticsEnabled) ? col.tactics.biases.forageRangeMult : 1.0;
    const foodSenseR = A.senseDist * 3.2 * forageMult;
    const foodSenseR2 = foodSenseR * foodSenseR;
    const invFoodSenseR = 1 / foodSenseR;
    const homeSenseR = A.senseDist * 3.5;
    const homeSenseR2 = homeSenseR * homeSenseR;
    const invHomeSenseR = 1 / homeSenseR;
    const lifeMean = S.CFG.sim.antLifeMean;
    const lifeMeanSpread = lifeMean * S.CFG.sim.antLifeSpread;
    const depositAmt = A.deposit * subDt;
    const exitDepositAmt = (S.CFG.sim.exitDeposit ?? A.scoutDeposit ?? 22) * subDt;
    const alarmRepelW = S.CFG.sim.alarmRepelWeight ?? 0.48;
    const alarmCells = col._alarmCells;
    const ownerVal = col.index + 1;
    const nFoods = foods.length;
    const foodPreR = foodSenseR + A.senseDist;
    const foodPreR2 = foodPreR * foodPreR;
    const allowPickupSkip = (foodPreR > 3.5 + stepLen);
    if (nFoods > _foodAvoidMask.length) _foodAvoidMask = new Uint8Array(nFoods * 2);
    if (nFoods > _fdX.length) {
      const nc = Math.max(64, nFoods * 2);
      _fdX = new Float32Array(nc);
      _fdY = new Float32Array(nc);
    }
    if (nFoods > S._foodInUserWall.length) S._foodInUserWall = new Uint8Array(nFoods * 2);
    let hasAnyAvoidFood = false;
    const precheckWallFood = S.hasWalls && S.antWallCount > 0;
    for (let f = 0; f < nFoods; f++) {
      const fd = foods[f];
      _fdX[f] = fd.x;
      _fdY[f] = fd.y;
      const av = S.shouldWorkerAvoidNode(fd, col) ? 1 : 0;
      _foodAvoidMask[f] = av;
      if (av) hasAnyAvoidFood = true;
      if (precheckWallFood) S._foodInUserWall[f] = S.wallAtSim(fd.x, fd.y) ? 1 : 0;
    }
    _fdFoodVer++;
    S._foodInUserWallLen = precheckWallFood ? nFoods : 0;
    const trailAvoidThresh = S.clampNum(S.CFG.sim.trailAvoidThreshold ?? 0.5, 0.05, 2.0);
    const trailAvoidW = Math.max(0, S.CFG.sim.trailAvoidWeight ?? 1.5);
    const useTrailAvoid = (trailAvoidW > 0 && S.colonies.length > 1);
    const invTrailAvoidScale = 1 / Math.max(1.0, S.CFG.sim.trailAvoidNormScale ?? 16.0);
    const sepW = S.CFG.sim.warriorSpacingWeight ?? 2.6;
    const ringR = Math.max(4, S.CFG.sim.wallRingRadius);
    const avoidR2 = Math.pow(Math.max(4.0, S.CFG.sim.foodContentionRadius ?? 6.5) + 2.0, 2);
    const targetRingR2 = (ringR + 6) * (ringR + 6);
    const pStructEngR2 = Math.pow(Math.max(1.5, S.CFG.sim.personalAggroRadius ?? 5.0) * 1.5, 2);
    const myColIdx = col.index;
    const ownBit = myColIdx < 31 ? (1 << myColIdx) : -1;
    const foreignMask = myColIdx < 31 ? ~ownBit : -1;
    const healerEnemyMask = foreignMask;
    const healerFleeR = Math.max(1.5, S.CFG.sim.healerFleeRadius ?? 6.0);
    const healerFleeR2 = healerFleeR * healerFleeR;
    const healerFleeCells = Math.max(1, Math.ceil(healerFleeR / S.WAR_CELL));
    const cosSA = Math.cos(A.senseAngle);
    const sinSA = Math.sin(A.senseAngle);

    let antsDeclining = false;
    if (col.popHistory && col.popHistory.length >= 2) {
      const oldest = col.popHistory[0];
      if (col.simTime - oldest.t >= 25.0 && col.ants.length < oldest.n - 5) {
        antsDeclining = true;
      }
    }

    const antMaxHpNow = Math.max(1, S.CFG.sim.antMaxHp || 30);
    const healR = Math.max(1.0, S.CFG.sim.healRadius ?? 4.0);
    const healR2 = healR * healR;
    const healSeekR = Math.max(healR, S.CFG.sim.healerSeekRadius ?? 24.0);
    const healSeekR2 = healSeekR * healSeekR;
    const antHealRate = Math.max(0, S.CFG.sim.antHealPerSec ?? 8.0);
    const nestHealRate = Math.max(0, S.CFG.sim.nestHealPerSec ?? 4.0);
    const structHealRate = Math.max(0, S.CFG.sim.structHealPerSec ?? 6.0);
    const healFoodPerHp = Math.max(0, S.CFG.sim.healFoodCostPerHp ?? 0.08);
    const healReserve = Math.max(0, S.CFG.sim.healFoodReserve ?? 1.0);
    _woundedAllies.length = 0;
    const antsArr = col.ants;
    const hasHealers = countHealers(col) > 0;
    let waCount = 0;
    if (hasHealers) {
      if (col._roleListsTick === S._warHashTick && S.warHp && S.warMaxHp && S.warAlive && col._wiEnd > col._wiStart) {
        // Zero-pointer-chase sequential Float32Array scan: skips 95% full-HP ants without touching JS ant objects!
        const wHp = S.warHp, wMax = S.warMaxHp, wAl = S.warAlive, wX = S.warX, wY = S.warY, wRef = S.warAntRef;
        for (let wIdx = col._wiStart, wEnd = col._wiEnd; wIdx < wEnd; wIdx++) {
          if (wAl[wIdx] === 0) continue;
          const hp = wHp[wIdx];
          if (hp > 0 && hp < wMax[wIdx] - 0.05) {
            const a = wRef[wIdx];
            if (!a._dead && a.hp > 0 && a.hp < (a._maxHp || antMaxHpNow) - 0.05) {
              if (waCount >= _waX.length) {
                const nCap = _waX.length * 2;
                const nxA = new Float32Array(nCap); nxA.set(_waX); _waX = nxA;
                const nyA = new Float32Array(nCap); nyA.set(_waY); _waY = nyA;
              }
              _waX[waCount] = wX[wIdx];
              _waY[waCount] = wY[wIdx];
              _woundedAllies.push(a);
              waCount++;
            }
          }
        }
      } else {
        for (let i = 0; i < antsArr.length; i++) {
          const a = antsArr[i];
          if (!a._dead && a.hp > 0 && a.hp < (a._maxHp || antMaxHpNow) - 0.05) {
            if (waCount >= _waX.length) {
              const nCap = _waX.length * 2;
              const nxA = new Float32Array(nCap); nxA.set(_waX); _waX = nxA;
              const nyA = new Float32Array(nCap); nyA.set(_waY); _waY = nyA;
            }
            _waX[waCount] = a.x;
            _waY[waCount] = a.y;
            _woundedAllies.push(a);
            waCount++;
          }
        }
      }
    }
    _breachedStructs.length = 0;
    _routineStructs.length = 0;
    _structEntryPoolUsed = 0;
    if (hasHealers && S.world.blockHp && S.world.blockKind && col.blockCells.size > 0) {
      const bkH = S.world.blockKind;
      const bhH = S.world.blockHp;
      const bsH = S.world.blockSmokeTime;
      const maxWallHp = Math.max(1, S.CFG.sim.blockHp || 40);
      const maxGateHp = Math.max(1, S.CFG.sim.gateHp || 90);
      const maxHubHp = Math.max(1, S.CFG.sim.hubHp || 80);
      for (const idx of col.blockCells) {
        const k = bkH[idx];
        const maxHpK = (k === 3) ? maxHubHp : (k === 2 ? maxGateHp : maxWallHp);
        const curHp = bhH[idx];
        if (curHp > 0 && curHp < maxHpK - 0.1) {
          const sx = (idx % cols) + 0.5;
          const sy = ((idx / cols) | 0) + 0.5;
          const underThreat = (curHp < maxHpK * 0.6) || (bsH && bsH[idx] > 0.5) || !!(col.alarmActive && pherAlarmCur && S.pherAt(pherAlarmCur, cols, rows, sx, sy) > 2.0);
          const entry = allocStructEntry(idx, sx, sy, maxHpK);
          if (underThreat) _breachedStructs.push(entry);
          else _routineStructs.push(entry);
        }
      }
    }
    if (!col._healBeams) col._healBeams = [];
    else col._healBeams.length = 0;

    const raidTargetCol = col._raidTargetCol || null;
    let raidTargetGates = null;
    if (raidTargetCol && S.antGateCount > 0 && S.world.blockKind) {
      if (raidTargetCol._navVer === S._blockGridVer && raidTargetCol._navCols === cols && raidTargetCol._navAntGateCount === S.antGateCount) {
        raidTargetGates = raidTargetCol._liveGatePts || null;
      } else {
        const bk = S.world.blockKind;
        for (const idx of raidTargetCol.blockCells) {
          if (bk[idx] === 2) {
            if (!raidTargetGates) raidTargetGates = [];
            raidTargetGates.push({ x: (idx % cols) + 0.5, y: ((idx / cols) | 0) + 0.5 });
          }
        }
      }
    }
    S.refreshColonyNavCaches(col, cols, rows, ownerVal, thresh, false);
    let colStructDirty = false;
    const wallCostNow = S.structureCost(1);
    const gateCostNow = S.structureCost(2);
    const aggroEnemies = col._aggroEnemies;
    const localRallyR = (col._defendR || 10) + 12.0;
    const localRallyR2 = localRallyR * localRallyR;
    const bossSenseR2 = 36.0 * 36.0;
    const bossMiniSenseR2 = 18.0 * 18.0;

    const retBox = col._retBox || (col._retBox = new Int32Array([cols, -1, rows, -1]));
    const exBox = col._exBox || (col._exBox = new Int32Array([cols, -1, rows, -1]));
    let retX0 = retBox[0], retX1 = retBox[1], retY0 = retBox[2], retY1 = retBox[3];
    let exX0 = exBox[0], exX1 = exBox[1], exY0 = exBox[2], exY1 = exBox[3];

    // Per-colony tech-unit pre-step (aura, shieldguard interception, scout intel).
    if (S.CFG.sim.units && S.CFG.sim.units.enabled) S.stepTechUnits(col);

    // Lazy tech-unit context: one allocation per colony per frame, only when a
    // tech unit is actually stepped. Fields are loop-invariant and stepTechUnit
    // never mutates ctx (read-only steering reads), so sharing is safe.
    const unitsEnabled = !!(S.CFG.sim.units && S.CFG.sim.units.enabled);
    let techCtx = null;

    const steerDt = dt;
    const sqrtSteerDt = Math.sqrt(dt);
    const maxSubMove = stepLen * Math.max(0, subSteps - 1) * ((S.CFG.sim.units && S.CFG.sim.units.leaderAuraSpeedMult) ? Math.max(1.25, S.CFG.sim.units.leaderAuraSpeedMult) : 1.25) + 0.25;
    // Populate hoisted colony/chunk invariants for 1-arg steer*Ant calls & O(1) _fastSmokeAt
    _scCol = col;
    _scSub = 0;
    _scSubSteps = 1;
    _scSubDt = steerDt;
    _scSqrtSubDt = sqrtSteerDt;
    _scA = A;
    _scHx = hx; _scHy = hy;
    _scCols = cols; _scRows = rows; _scColsM1 = cols - 1; _scRowsM1 = rows - 1;
    _scMaxX = maxX; _scMaxY = maxY;
    _scOwnerVal = ownerVal;
    _scThresh = thresh;
    _scObsDist = obsDist;
    _scObsStrength = obsStrength;
    _scRingR = ringR;
    _scEngR = engR;
    _scStepLen = stepLen;
    _scSepW = sepW;
    _scPStructEngR2 = pStructEngR2;
    _scMaxSubMove = maxSubMove;
    _scMyColIdx = myColIdx;
    _scFoodSenseR = foodSenseR;
    _scFoodSenseR2 = foodSenseR2;
    _scInvFoodSenseR = invFoodSenseR;
    _scFoodPreR2 = foodPreR2;
    const foodPreBufR = foodPreR + maxSubMove;
    _scFoodPreBufR2 = foodPreBufR * foodPreBufR;
    _scHomeSenseR2 = homeSenseR2;
    _scInvHomeSenseR = invHomeSenseR;
    _scAlarmRepelW = alarmRepelW;
    _scAlarmCells = alarmCells;
    _scTrailAvoidThresh = trailAvoidThresh;
    _scTrailAvoidW = trailAvoidW;
    _scUseTrailAvoid = useTrailAvoid;
    _scInvTrailAvoidScale = invTrailAvoidScale;
    _scAvoidR2 = avoidR2;
    _scHasAnyAvoidFood = hasAnyAvoidFood;
    _scNFoods = nFoods;
    _scPherCur = pherCur;
    _scPherExitCur = pherExitCur;
    _scPherAlarmCur = pherAlarmCur;
    _scFoods = foods;
    _scCosSA = cosSA;
    _scSinSA = sinSA;
    _scOwnBit = ownBit;
    _scForeignMask = foreignMask;
    _scTrailTrustMult = (col.tactics && S.CFG.sim.tacticsEnabled) ? col.tactics.biases.trailTrustMult : 1.0;
    _scColSmokeSee = smokeSeeTech;
    _scSmokeGeneAff = (smokeGeneActive && col.tactics) ? (col.tactics.biases.smokeAffinity || 0) : 0;
    _scSeedSenseR2 = foodSenseR2 * 2.25;
    _scInvSeedSenseR = invFoodSenseR / 1.5;
    const seedPreBufR = foodSenseR * 1.5 + A.senseDist + maxSubMove;
    _scSeedPreBufR2 = seedPreBufR * seedPreBufR;
    _scLocalRallyR2 = localRallyR2;
    _scBakedSmoke = S.ensureBakedSmoke();
    _scBlockKind = S.world.blockKind;
    _scBlockGrid = S.world.blockGrid;
    _scHasGates = S.antGateCount > 0;
    const nowSimT = S.worldSimTime;
    const hasTrapFn = (typeof S.trapSlowMult === 'function');
    const canTunnelCol = (typeof S.isTechUnlocked !== 'function' || S.isTechUnlocked(col, 'proj_sappers'));
    const hasBoss = !!(col._bossAttack && S.bossState.boss && S.bossState.boss.hp > 0);
    const hasUnitsAura = !!(S.CFG.sim.units);
    const auraSpdMult = hasUnitsAura ? (S.CFG.sim.units.leaderAuraSpeedMult || 1.18) : 1.0;

    // Single-pass chunk-steered + multi-substep swept movement:
    // All sensory inputs (smoke, pher diffusion, pherMap, warPack, combatTarget, spacing) update once/chunk,
    // so steering runs once/chunk per ant while movement/collision/pickup/deposit sweep at exact subDt resolution.
    if (useTrailAvoid) {
      S.resetForeignAvoidCache(col, cols, rows);
      const fas = S._fAvoidState;
      _scFAvoidArr = fas ? fas.arr : null;
      _scFAvoidVal = fas ? fas.val : null;
      _scFAvoidOwn = fas ? fas.own : null;
      _scFAvoidStamp = fas ? fas.stamp : 0;
    } else {
      _scFAvoidArr = null;
    }
    if (col.buildCooldown > 0) {
      const nb = col.buildCooldown - dt;
      col.buildCooldown = nb > 0 ? nb : 0;
    }
    if (col.wallBuildCooldown > 0) {
      const nw = col.wallBuildCooldown - dt;
      col.wallBuildCooldown = nw > 0 ? nw : 0;
    }
    let anySolid = S.hasWalls || S.antWallCount > 0 || S.antGateCount > 0;
    if (S._solidCoarseDirty) S.ensureSolidCoarse();
    let solidCoarse = (anySolid && S._solidCoarse && !S._solidCoarseDirty) ? S._solidCoarse : null;
    let solidCoarseW = S._solidCoarseW;
    let colHubs = col._navHubs;
    let colGates = col._navGates;
    _scColHubs = colHubs;
    _scColGates = colGates;
    let singleHub = colHubs.length === 1 ? colHubs[0] : null;
    let hasLiveGate = col._hasLiveGate;
    let ringOwnCount = col._ringOwnCount;
    let urgentGateNeeded = (!hasLiveGate && ringOwnCount >= 12 && antsArr.length >= 10);
    const popMargin = Math.min(20, Math.ceil(antsArr.length * 0.05));
    const wallMinBank = S.CFG.sim.foodPerAnt + wallCostNow + popMargin;
    const pauseWalls = col.foodBank < wallMinBank;
    let gateReserveAmt = urgentGateNeeded ? gateCostNow : 0;
    const ownFarmsCol = col._ownedFarms || S.world.farms;
    const hasOwnFarmsCol = ownFarmsCol.length > 0;
    const hasSeedsNow = S.world.seeds.length > 0;
    const inv14 = 1 / 14.0;
    const smokeCoarse = (S._smokeCoarse && S._smokeCoarseThresh === thresh) ? S._smokeCoarse : null;
    const smokeCoarseW = S._smokeCoarseW || 0;
    _scSmokeCoarse = smokeCoarse;
    _scSmokeCoarseW = smokeCoarseW;
    // Build 4x4 coarse pickup-proximity grid (foods + own farms + seeds) in ~0.001ms so soldiers/archers/healers clear of pickups hit the ultra-fast open-space loop!
    const pcW = (cols + 3) >> 2, pcH = (rows + 3) >> 2;
    if (!_pickupCoarse || _pickupCoarse.length !== pcW * pcH) {
      _pickupCoarse = new Uint8Array(pcW * pcH);
      _pickupCoarseW = pcW; _pickupCoarseH = pcH;
    } else {
      _pickupCoarse.fill(0);
    }
    const pickupCoarse = _pickupCoarse;
    const pcWM1 = pcW - 1, pcHM1 = pcH - 1;
    const pickupPad = Math.ceil(stepLen + 3.0);
    for (let f = 0; f < foods.length; f++) {
      const fd = foods[f];
      if (fd.amount <= 0) continue;
      let x0 = ((fd.x - pickupPad) | 0) >> 2; if (x0 < 0) x0 = 0;
      let x1 = ((fd.x + pickupPad) | 0) >> 2; if (x1 > pcWM1) x1 = pcWM1;
      let y0 = ((fd.y - pickupPad) | 0) >> 2; if (y0 < 0) y0 = 0;
      let y1 = ((fd.y + pickupPad) | 0) >> 2; if (y1 > pcHM1) y1 = pcHM1;
      for (let cy = y0; cy <= y1; cy++) {
        const ro = cy * pcW;
        for (let cx = x0; cx <= x1; cx++) pickupCoarse[ro + cx] = 1;
      }
    }
    if (hasOwnFarmsCol) {
      for (let fi = 0; fi < ownFarmsCol.length; fi++) {
        const fm = ownFarmsCol[fi];
        if (fm.ownerColId !== col.id || fm.pool < 1.0) continue;
        let x0 = ((fm.x - pickupPad) | 0) >> 2; if (x0 < 0) x0 = 0;
        let x1 = ((fm.x + pickupPad) | 0) >> 2; if (x1 > pcWM1) x1 = pcWM1;
        let y0 = ((fm.y - pickupPad) | 0) >> 2; if (y0 < 0) y0 = 0;
        let y1 = ((fm.y + pickupPad) | 0) >> 2; if (y1 > pcHM1) y1 = pcHM1;
        for (let cy = y0; cy <= y1; cy++) {
          const ro = cy * pcW;
          for (let cx = x0; cx <= x1; cx++) pickupCoarse[ro + cx] = 1;
        }
      }
    }
    if (hasSeedsNow) {
      const seedsA = S.world.seeds;
      for (let si = 0; si < seedsA.length; si++) {
        const sd = seedsA[si];
        let x0 = ((sd.x - pickupPad) | 0) >> 2; if (x0 < 0) x0 = 0;
        let x1 = ((sd.x + pickupPad) | 0) >> 2; if (x1 > pcWM1) x1 = pcWM1;
        let y0 = ((sd.y - pickupPad) | 0) >> 2; if (y0 < 0) y0 = 0;
        let y1 = ((sd.y + pickupPad) | 0) >> 2; if (y1 > pcHM1) y1 = pcHM1;
        for (let cy = y0; cy <= y1; cy++) {
          const ro = cy * pcW;
          for (let cx = x0; cx <= x1; cx++) pickupCoarse[ro + cx] = 1;
        }
      }
    }

    for (let ai = 0; ai < antsArr.length; ) {
      const ant = antsArr[ai];
      if (ant._dead || ant.hp <= 0) {
        cleanupDeadAnt(col, antsArr, ant, ai, false);
        continue;
      }
      ant.age += dt;
      const lifeMult = ant.lifeMult || 1;
      const maxAgeRaw = lifeMean * lifeMult + ant.lifeJitter * lifeMeanSpread;
      const maxAge = maxAgeRaw > 0.5 ? maxAgeRaw : 0.5;
      if (ant.age >= maxAge) {
        cleanupDeadAnt(col, antsArr, ant, ai, true);
        continue;
      }
      let wasEjected = false;
      let nearSolidCell = anySolid;
      if (anySolid && solidCoarse !== null) {
        const ax0 = ant.x, ay0 = ant.y;
        if (ax0 >= 0 && ay0 >= 0 && ax0 < cols && ay0 < rows) {
          nearSolidCell = solidCoarse[(((ay0 | 0) >> 2) * solidCoarseW) + ((ax0 | 0) >> 2)] !== 0;
        }
      }
      if (nearSolidCell && S.isSolidForAnt(ant.x, ant.y, ownerVal)) {
        wasEjected = true;
        ejectAntFromSolid(ant, ownerVal, maxX, maxY);
      }

      const role = ant.role;
      const isHealer = (role === 'healer');
      const isArcher = (role === 'archer');
      const isSoldier = (role === 'soldier');
      const isRaider = !!(warOn && raidTargetCol && ant.raiding && isSoldier && !ant.building && !ant.carrying);
      const localBossSense = (hasBoss && isSoldier && !ant.building && !ant.carrying)
        ? checkLocalBossSense(col, ant, bossSenseR2, bossMiniSenseR2, nowSimT)
        : false;
      const nearOwnNest = ((ant.x - hx) * (ant.x - hx) + (ant.y - hy) * (ant.y - hy)) <= localRallyR2;
      const isTrailGuard = !!(ant.guardRole && isSoldier && !ant.building && !ant.carrying && !isRaider && !localBossSense && !(ant.helpTarget && ant.helpTimer > 0));
      const hasPersonalEngagement = !!(ant.combatTarget || (ant.helpTarget && ant.helpTimer > 0) || (ant.leashRetreatTimer > 0) || localBossSense);
      const isWarFighter = !!(warOn && !isRaider && !isTrailGuard && (hasPersonalEngagement || (aggroEnemies && nearOwnNest)) && isSoldier && !ant.building && !ant.carrying);
      let moveScale = 1.0;
      let nearFoodFound = 1;
      let isForagerCruising = false;

      let healerHandled = false;
      if (isHealer) {
        const hScale = steerHealerAnt(
          col, ant, 0, 1, steerDt, sqrtSteerDt, A, hx, hy, cols,
          warOn, myColIdx, healerEnemyMask, healerFleeCells, healerFleeR, healerFleeR2,
          antMaxHpNow, healR, healR2, healSeekR2, antHealRate, nestHealRate, structHealRate,
          healFoodPerHp, healReserve, _woundedAllies, _breachedStructs, _routineStructs, 0
        );
        if (hScale >= 0) {
          healerHandled = true;
          moveScale = hScale;
        }
      }

      let techHandled = false;
      if (!healerHandled && unitsEnabled && isTechUnitRole(role)) {
        if (techCtx === null) {
          techCtx = { A, cols, rows, ownerVal, hx, hy, warOn, raidTargetCol, aggroEnemies };
        }
        const techScale = stepTechUnit(col, ant, steerDt, techCtx);
        if (techScale >= 0) {
          techHandled = true;
          moveScale = techScale;
        }
      }

      if (healerHandled || techHandled) {
        // Steering already set by healer/tech AI above
      } else if (isArcher && !ant.building && !ant.carrying) {
        moveScale = steerArcherAnt(ant);
      } else if (ant.plantingFarm) {
        const pf = ant.plantingFarm;
        const pdx = pf.x - ant.x, pdy = pf.y - ant.y;
        const pa = _atan2(pdy, pdx);
        ant.a += _wrap(pa - ant.a) * _clamp(8.0 * steerDt, 0, 1)
               + (Math.random() - 0.5) * A.turnNoise * sqrtSteerDt * 0.8;
        if (pdx * pdx + pdy * pdy < 2.56) {
          moveScale = 0.15;
        }
      } else if (ant.tendingFarm) {
        const tf = ant.tendingFarm;
        if (S.world.farms.indexOf(tf) === -1 || tf.hp <= 0) {
          ant.tendingFarm = null;
          ant.tendTimer = 0;
        } else {
          const tdx = tf.x - ant.x, tdy = tf.y - ant.y;
          const ta = _atan2(tdy, tdx);
          ant.a += _wrap(ta - ant.a) * _clamp(8.0 * steerDt, 0, 1)
                 + (Math.random() - 0.5) * A.turnNoise * sqrtSteerDt * 0.8;
          const tendR = Math.max(1.5, S.CFG.sim.farmTendRadius || 3.0);
          if (tdx * tdx + tdy * tdy <= tendR * tendR) {
            moveScale = 0.2;
          }
        }
      } else if (ant.building) {
        const bdx0 = ant.building.x + 0.5 - ant.x;
        const bdy0 = ant.building.y + 0.5 - ant.y;
        const ba = _atan2(bdy0, bdx0);
        ant.a += _wrap(ba - ant.a) * _clamp(7.5 * steerDt, 0, 1)
               + (Math.random() - 0.5) * A.turnNoise * sqrtSteerDt * 1.1;
        if (ant.building.demolish && (bdx0 * bdx0 + bdy0 * bdy0 < 3.24)) {
          moveScale = 0.15;
        }
      } else if (isRaider) {
        steerRaiderAnt(ant, steerDt, sqrtSteerDt, A, hx, hy, ownerVal, ringR, raidTargetCol, raidTargetGates, colGates, foods);
      } else if (isTrailGuard) {
        moveScale = steerTrailGuardAnt(
          col, ant, steerDt, sqrtSteerDt, A, hx, hy, cols, rows, maxX, maxY, ownerVal,
          thresh, engR, stepLen, sepW, ringR, foodSenseR2, invFoodSenseR, pherCur, colGates, foods
        );
      } else if (isWarFighter) {
        moveScale = steerWarFighterAnt(ant);
      } else {
        const dHere = _fastSmokeAt(ant.x, ant.y);
        if (dHere <= thresh) {
          ant._sawFood = false;
          nearFoodFound = steerForagerAnt(ant);
          isForagerCruising = true;
        } else {
          steerInSmokeAnt(ant, dHere);
        }
      }

      // 2b. Tunneling (checked once per chunk; chew time accumulates full dt)
      if (S.antWallCount > 0 && canTunnelCol && role !== 'soldier' && !ant.carrying && !ant.building && !ant.tunnelCell) {
        const tun = S.findTunnelTarget(col, ant);
        if (tun) {
          ant.tunnelCell = tun;
          ant.tunnelTime = 0;
        }
      }
      let tunneling = false;
      if (ant.tunnelCell) {
        const tun = ant.tunnelCell;
        const tIdx = tun.idx;
        if (!S.world.blockGrid || S.world.blockKind[tIdx] !== 1 || S.world.blockGrid[tIdx] === 0 ||
            (S.hasWalls && S.wallAtSim(tun.x + 0.5, tun.y + 0.5))) {
          ant.tunnelCell = null;
          ant.tunnelTime = 0;
        } else {
          tunneling = true;
          moveScale = 0.08;
          const tcx = tun.x + 0.5 - ant.x, tcy = tun.y + 0.5 - ant.y;
          const tAng = _atan2(tcy, tcx);
          ant.a += _wrap(tAng - ant.a) * _clamp(10.0 * steerDt, 0, 0.9);
          ant.tunnelTime = (ant.tunnelTime || 0) + dt;
          const chewPerCell = Math.max(0.05, S.CFG.sim.tunnelPerCellTime || 0.8);
          if (ant.tunnelTime >= chewPerCell) {
            ant.tunnelTime -= chewPerCell;
            const curHp = S.world.blockHp[tIdx] || 0;
            const dmg = Math.max(0.5, S.CFG.sim.tunnelDamagePerCell || 10.0);
            const newHp = curHp - dmg;
            if (newHp <= 0) {
              S.destroyTunneledWallCell(col, tun.x, tun.y, tIdx);
              ant.tunnelCell = null;
              colStructDirty = true;
            } else {
              S.world.blockHp[tIdx] = newHp;
              col.health = Math.max(0, col.health - dmg);
              S.recomputeColonyHealth(col);
            }
          }
        }
      }

      // 3-5. Swept multi-substep movement + collision + pickup/delivery + continuous pheromone deposit
      const auraMoveMult = ant.auraBuff > 0 ? auraSpdMult : 1.0;
      const trapMult = (hasTrapFn && ant._trapSlowUntil > nowSimT) ? S.trapSlowMult(col, ant) : 1;
      const effStep = stepLen * moveScale * auraMoveMult * trapMult;
      let aNow = ant.a;
      if (aNow > _PI) aNow -= _TWO_PI;
      else if (aNow < -_PI) aNow += _TWO_PI;
      ant.a = aNow;
      let tiM = (aNow * _LUT_SCALE) & _LUT_MASK;
      let moveCa = _COS_LUT[tiM];
      let moveSa = _SIN_LUT[tiM];
      const hasSepPush = (isSoldier && !isRaider && !ant.building && !ant.combatTarget && (ant._sepX !== 0 || ant._sepY !== 0));
      let sepPushX = 0, sepPushY = 0;
      if (hasSepPush) {
        const smag = Math.sqrt(ant._sepX * ant._sepX + ant._sepY * ant._sepY);
        const pushRaw = smag * 0.55;
        const pushLim = effStep * 0.45;
        const push = pushRaw < pushLim ? pushRaw : pushLim;
        sepPushX = (ant._sepX / smag) * push;
        sepPushY = (ant._sepY / smag) * push;
      }
      const isSpecialTask = !!(ant.plantingFarm || ant.tendingFarm || ant.building);
      const meleeTgt = (isWarFighter && ant.combatTarget && !ant.combatTarget._dead) ? ant.combatTarget : null;
      const engR2Lim = (engR * 1.1) * (engR * 1.1);
      // Precompute carrying pheromone boost factor once per chunk (avoids 5x Math.sqrt/chunk)
      const nhBase = singleHub || S.pickNearestHub(colHubs, ant.x, ant.y);
      let carryDepVal = depositAmt;
      if (ant.carrying && depositAmt > 1e-6) {
        const dHub0 = Math.sqrt((ant.x - nhBase.x) * (ant.x - nhBase.x) + (ant.y - nhBase.y) * (ant.y - nhBase.y));
        let frac0 = 1.0 - dHub0 * inv14;
        if (frac0 < 0) frac0 = 0; else if (frac0 > 1) frac0 = 1;
        carryDepVal = depositAmt * (1.0 + 0.55 * frac0);
      }
      let ax = ant.x, ay = ant.y;
      let startSub = 0;
      // Open-space swept movement fast path (covers ~85-90% of all ants: workers, carrying ants, soldiers in/out of melee, archers, healers)
      if (!isSpecialTask && !tunneling && !hasSepPush && !isRaider &&
          ax >= 1 && ax <= maxX && ay >= 1 && ay <= maxY) {
        const stepX = moveCa * effStep;
        const stepY = moveSa * effStep;
        const endX = ax + stepX * subSteps;
        const endY = ay + stepY * subSteps;
        if (endX >= 1 && endX <= maxX && endY >= 1 && endY <= maxY) {
          let pathClear = !anySolid;
          if (!pathClear && solidCoarse !== null && effStep <= 1.9) {
            const xMin = ax < endX ? ax : endX, xMax = ax > endX ? ax : endX;
            const yMin = ay < endY ? ay : endY, yMax = ay > endY ? ay : endY;
            const cx0 = (xMin | 0) >> 2, cx1 = (xMax | 0) >> 2;
            const cy0 = (yMin | 0) >> 2, cy1 = (yMax | 0) >> 2;
            pathClear = true;
            for (let cy = cy0; cy <= cy1 && pathClear; cy++) {
              const ro = cy * solidCoarseW;
              for (let cx = cx0; cx <= cx1; cx++) {
                if (solidCoarse[ro + cx] !== 0) { pathClear = false; break; }
              }
            }
          }
          if (pathClear) {
            if (ant.carrying) {
              if (meleeTgt === null && singleHub !== null) {
                const maxChunkDist = effStep * subSteps + 2.61;
                const dhx = singleHub.x - ax, dhy = singleHub.y - ay;
                if (dhx * dhx + dhy * dhy > maxChunkDist * maxChunkDist) {
                  if (depositAmt > 1e-6) {
                    const x0i = (ax + stepX) | 0, y0i = (ay + stepY) | 0;
                    for (let sub = 0; sub < subSteps; sub++) {
                      ax += stepX; ay += stepY;
                      const gi = (ay | 0) * cols + (ax | 0);
                      const nv = pherCur[gi] + carryDepVal;
                      pherCur[gi] = nv < 255 ? nv : 255;
                    }
                    const x1i = ax | 0, y1i = ay | 0;
                    const loX = x0i < x1i ? x0i : x1i, hiX = x0i > x1i ? x0i : x1i;
                    const loY = y0i < y1i ? y0i : y1i, hiY = y0i > y1i ? y0i : y1i;
                    if (loX < retX0) retX0 = loX;
                    if (hiX > retX1) retX1 = hiX;
                    if (loY < retY0) retY0 = loY;
                    if (hiY > retY1) retY1 = hiY;
                  } else {
                    ax = endX; ay = endY;
                  }
                  startSub = subSteps;
                }
              }
            } else if (isForagerCruising) {
              if (meleeTgt === null && nearFoodFound === 0 && !wasEjected && allowPickupSkip && !ant._hasNearFarm && !ant._hasNearSeed) {
                const nhX = nhBase.x, nhY = nhBase.y;
                const doExit = !!(pherExitCur && exitDepositAmt > 1e-6);
                const exitOut = exitDepositAmt * 1.25;
                const exitIn = exitDepositAmt * 0.75;
                const x0i = (ax + stepX) | 0, y0i = (ay + stepY) | 0;
                let smokePathClear = false;
                if (smokeCoarse !== null) {
                  const sxMin = ax < endX ? ax : endX, sxMax = ax > endX ? ax : endX;
                  const syMin = ay < endY ? ay : endY, syMax = ay > endY ? ay : endY;
                  const scx0 = (sxMin | 0) >> 2, scx1 = (sxMax | 0) >> 2;
                  const scy0 = (syMin | 0) >> 2, scy1 = (syMax | 0) >> 2;
                  smokePathClear = true;
                  for (let cy = scy0; cy <= scy1 && smokePathClear; cy++) {
                    const ro = cy * smokeCoarseW;
                    for (let cx = scx0; cx <= scx1; cx++) {
                      if ((smokeCoarse[ro + cx] & 1) !== 0) { smokePathClear = false; break; }
                    }
                  }
                }
                let sub = 0;
                if (smokePathClear) {
                  if (doExit) {
                    if (subSteps >= 4) {
                      // 2-point midpoint+endpoint exit deposit preserves exact total pheromone mass with 0 inner-loop overhead
                      const halfAmt = subSteps * 0.5;
                      const mx = (ax + endX) * 0.5, my = (ay + endY) * 0.5;
                      const mgi = (my | 0) * cols + (mx | 0);
                      const mnv = pherExitCur[mgi] + (((mx - nhX) * moveCa + (my - nhY) * moveSa) >= 0 ? exitOut : exitIn) * halfAmt;
                      pherExitCur[mgi] = mnv < 255 ? mnv : 255;
                      const egi = (endY | 0) * cols + (endX | 0);
                      const env = pherExitCur[egi] + (((endX - nhX) * moveCa + (endY - nhY) * moveSa) >= 0 ? exitOut : exitIn) * halfAmt;
                      pherExitCur[egi] = env < 255 ? env : 255;
                      ax = endX; ay = endY; sub = subSteps;
                    } else {
                      for (; sub < subSteps; sub++) {
                        ax += stepX; ay += stepY;
                        const gi = (ay | 0) * cols + (ax | 0);
                        const nv = pherExitCur[gi] + (((ax - nhX) * moveCa + (ay - nhY) * moveSa) >= 0 ? exitOut : exitIn);
                        pherExitCur[gi] = nv < 255 ? nv : 255;
                      }
                    }
                  } else {
                    ax = endX; ay = endY; sub = subSteps;
                  }
                } else {
                  for (; sub < subSteps; sub++) {
                    const nx = ax + stepX, ny = ay + stepY;
                    if (sub + 1 < subSteps && _fastSmokeAt(nx, ny) > thresh) break;
                    ax = nx; ay = ny;
                    if (doExit) {
                      const gi = (ay | 0) * cols + (ax | 0);
                      const nv = pherExitCur[gi] + (((ax - nhX) * moveCa + (ay - nhY) * moveSa) >= 0 ? exitOut : exitIn);
                      pherExitCur[gi] = nv < 255 ? nv : 255;
                    }
                  }
                }
                if (sub > 0) {
                  if (doExit) {
                    const x1i = ax | 0, y1i = ay | 0;
                    const loX = x0i < x1i ? x0i : x1i, hiX = x0i > x1i ? x0i : x1i;
                    const loY = y0i < y1i ? y0i : y1i, hiY = y0i > y1i ? y0i : y1i;
                    if (loX < exX0) exX0 = loX;
                    if (hiX > exX1) exX1 = hiX;
                    if (loY < exY0) exY0 = loY;
                    if (hiY > exY1) exY1 = hiY;
                  }
                  if (col._pheroTrailTech && pherCur && depositAmt > 1e-6 && ant._sawFood) {
                    const fgi = y0i * cols + x0i;
                    const nv = pherCur[fgi] + depositAmt * 0.5 * subSteps;
                    pherCur[fgi] = nv < 255 ? nv : 255;
                    if (x0i < retX0) retX0 = x0i;
                    if (x0i > retX1) retX1 = x0i;
                    if (y0i < retY0) retY0 = y0i;
                    if (y0i > retY1) retY1 = y0i;
                  }
                }
                startSub = sub;
              }
            } else if (pickupCoarse[((ay | 0) >> 2) * pcW + ((ax | 0) >> 2)] === 0) {
              // Fast path for soldiers (including active melee!), archers, healers clear of all foods/farms/seeds
              const nhX = nhBase.x, nhY = nhBase.y;
              const doExit = !!(pherExitCur && exitDepositAmt > 1e-6);
              const exitOut = exitDepositAmt * 1.25;
              const exitIn = exitDepositAmt * 0.75;
              const mTgt = meleeTgt;
              const mtx = mTgt !== null ? mTgt.x : 0, mty = mTgt !== null ? mTgt.y : 0;
              const slowStepX = stepX * 0.25, slowStepY = stepY * 0.25;
              let firstXi = -1, firstYi = -1;
              if (mTgt === null && subSteps >= 4) {
                if (doExit) {
                  const halfAmt = subSteps * 0.5;
                  const mx = (ax + endX) * 0.5, my = (ay + endY) * 0.5;
                  firstXi = mx | 0; firstYi = my | 0;
                  const mgi = firstYi * cols + firstXi;
                  const mnv = pherExitCur[mgi] + (((mx - nhX) * moveCa + (my - nhY) * moveSa) >= 0 ? exitOut : exitIn) * halfAmt;
                  pherExitCur[mgi] = mnv < 255 ? mnv : 255;
                  const egi = (endY | 0) * cols + (endX | 0);
                  const env = pherExitCur[egi] + (((endX - nhX) * moveCa + (endY - nhY) * moveSa) >= 0 ? exitOut : exitIn) * halfAmt;
                  pherExitCur[egi] = env < 255 ? env : 255;
                }
                ax = endX; ay = endY;
              } else {
                for (let sub = 0; sub < subSteps; sub++) {
                  if (mTgt !== null) {
                    const mdx = mtx - ax, mdy = mty - ay;
                    if (mdx * mdx + mdy * mdy <= engR2Lim) { ax += slowStepX; ay += slowStepY; }
                    else { ax += stepX; ay += stepY; }
                  } else {
                    ax += stepX; ay += stepY;
                  }
                  if (doExit) {
                    const xi = ax | 0, yi = ay | 0;
                    if (sub === 0) { firstXi = xi; firstYi = yi; }
                    const gi = yi * cols + xi;
                    const nv = pherExitCur[gi] + (((ax - nhX) * moveCa + (ay - nhY) * moveSa) >= 0 ? exitOut : exitIn);
                    pherExitCur[gi] = nv < 255 ? nv : 255;
                  }
                }
              }
              if (doExit && firstXi !== -1) {
                const x1i = ax | 0, y1i = ay | 0;
                const loX = firstXi < x1i ? firstXi : x1i, hiX = firstXi > x1i ? firstXi : x1i;
                const loY = firstYi < y1i ? firstYi : y1i, hiY = firstYi > y1i ? firstYi : y1i;
                if (loX < exX0) exX0 = loX;
                if (hiX > exX1) exX1 = hiX;
                if (loY < exY0) exY0 = loY;
                if (hiY > exY1) exY1 = hiY;
              }
              startSub = subSteps;
            }
          }
        }
      }

      for (let sub = startSub; sub < subSteps; sub++) {
        let curStep = effStep;
        if (meleeTgt !== null) {
          const mdx = meleeTgt.x - ax, mdy = meleeTgt.y - ay;
          if (mdx * mdx + mdy * mdy <= engR2Lim) curStep = effStep * 0.25;
        }
        const nx = ax + moveCa * curStep;
        const ny = ay + moveSa * curStep;
        let angleChanged = false;
        let subNearSolid = anySolid;
        if (anySolid && solidCoarse !== null) {
          if (ax >= 0 && ay >= 0 && ax < cols && ay < rows) {
            subNearSolid = solidCoarse[(((ay | 0) >> 2) * solidCoarseW) + ((ax | 0) >> 2)] !== 0;
          }
        }
        if (anySolid && !tunneling && (subNearSolid || curStep > 1.9) && S.segmentHitsSolidForAnt(ax, ay, nx, ny, ownerVal)) {
          if ((isWarFighter || isRaider) && S.segmentHitsEnemySolid(ax, ay, nx, ny, ownerVal)) {
            let hugged = false;
            if (isRaider && typeof S.raidWallHugSlide === 'function') {
              ant.x = ax; ant.y = ay;
              const slide = S.raidWallHugSlide(ant, ownerVal, subDt);
              if (slide && !S.segmentHitsSolidForAnt(ax, ay, slide.x, slide.y, ownerVal)) {
                ant.a = _atan2(slide.y - ay, slide.x - ax);
                ax = slide.x;
                ay = slide.y;
                hugged = true;
                angleChanged = true;
              }
            }
            if (!hugged) {
              const hx1 = ax + moveCa * (curStep * 0.5);
              const hy1 = ay + moveSa * (curStep * 0.5);
              if (!S.segmentHitsSolidForAnt(ax, ay, hx1, hy1, ownerVal)) {
                ax = hx1; ay = hy1;
              } else {
                const hx2 = ax + moveCa * (curStep * 0.25);
                const hy2 = ay + moveSa * (curStep * 0.25);
                if (!S.segmentHitsSolidForAnt(ax, ay, hx2, hy2, ownerVal)) {
                  ax = hx2; ay = hy2;
                }
              }
              ant.a += (Math.random() - 0.5) * 0.35;
              angleChanged = true;
            }
          } else {
            const lx = ax + (moveCa * COS_11 + moveSa * SIN_11) * curStep;
            const ly = ay + (moveSa * COS_11 - moveCa * SIN_11) * curStep;
            if (!S.segmentHitsSolidForAnt(ax, ay, lx, ly, ownerVal)) {
              ant.a -= 1.1;
              ax = lx; ay = ly;
            } else {
              const rx = ax + (moveCa * COS_11 - moveSa * SIN_11) * curStep;
              const ry = ay + (moveSa * COS_11 + moveCa * SIN_11) * curStep;
              if (!S.segmentHitsSolidForAnt(ax, ay, rx, ry, ownerVal)) {
                ant.a += 1.1;
                ax = rx; ay = ry;
              } else {
                ant.a += _PI + (Math.random() - 0.5) * 0.6;
              }
            }
            angleChanged = true;
          }
        } else {
          ax = nx;
          ay = ny;
          if (isForagerCruising && sub + 1 < subSteps) {
            const dStep = _fastSmokeAt(nx, ny);
            if (dStep > thresh) {
              ant.x = ax; ant.y = ay;
              _scSubDt = subDt;
              _scSqrtSubDt = sqrtSubDt;
              steerInSmokeAnt(ant, dStep);
              _scSubDt = steerDt;
              _scSqrtSubDt = sqrtSteerDt;
              angleChanged = true;
            }
          }
        }
        if (hasSepPush) {
          const px = ax + sepPushX;
          const py = ay + sepPushY;
          if (!subNearSolid || !S.isSolidForAnt(px, py, ownerVal)) {
            ax = px;
            ay = py;
          }
        }
        if (ax < 1 || ax > maxX) {
          ant.a = _PI - ant.a;
          ax = ax < 1 ? 1 : maxX;
          angleChanged = true;
        }
        if (ay < 1 || ay > maxY) {
          ant.a = -ant.a;
          ay = ay < 1 ? 1 : maxY;
          angleChanged = true;
        }

        // 4. Special tasks / pickup / delivery
        if (isSpecialTask) {
          ant.x = ax; ant.y = ay;
          if (ant.plantingFarm) {
            const pf = ant.plantingFarm;
            const pdx = pf.x - ax, pdy = pf.y - ay;
            if (pdx * pdx + pdy * pdy <= 3.24) {
              pf.timer += subDt;
              if (pf.timer >= (S.CFG.sim.farmPlantTime || 2.5)) {
                S.plantFarm(col, pf.x, pf.y, pf.isBlack);
                ant.plantingFarm = null;
                if (col.activeFarmBuilder === ant) col.activeFarmBuilder = null;
              }
            }
          } else if (ant.tendingFarm) {
            const tf = ant.tendingFarm;
            if (S.world.farms.indexOf(tf) === -1 || tf.hp <= 0) {
              ant.tendingFarm = null;
              ant.tendTimer = 0;
            } else {
              const tendR = Math.max(1.5, S.CFG.sim.farmTendRadius || 3.0);
              const tdx = tf.x - ax, tdy = tf.y - ay;
              if (tdx * tdx + tdy * tdy <= tendR * tendR) {
                ant.tendTimer = (ant.tendTimer || 0) + subDt;
                if (ant.tendTimer >= (S.CFG.sim.farmTendDuration || 2.0)) {
                  tf.untendedTime = 0;
                  tf.productivity = 1.0;
                  tf.tendCount = (tf.tendCount || 0) + 1;
                  tf.lastTendedAt = nowSimT;
                  S._farmMetrics.totalTends++;
                  if (tf.hp < tf.maxHp) {
                    const patch = Math.min(tf.maxHp - tf.hp, Math.max(1, S.CFG.sim.farmRepairPerTend || 15.0));
                    tf.hp += patch;
                    tf.repairedTotal = (tf.repairedTotal || 0) + patch;
                    S._farmMetrics.totalRepairs++;
                  }
                  if (tf._tendingAnt === ant) tf._tendingAnt = null;
                  ant.tendingFarm = null;
                  ant.tendTimer = 0;
                  if (tf.pool >= 1.0 && !ant.carrying) {
                    tf.pool -= 1.0;
                    tf.harvestedTotal = (tf.harvestedTotal || 0) + 1.0;
                    ant.carrying = true;
                    ant.carryAmount = tf.foodValue || 1.0;
                    ant.a += _PI;
                    angleChanged = true;
                  }
                }
              }
            }
          } else if (ant.building) {
            if (S.handleAntBuilding(col, ant, subDt, cols, ownerVal)) colStructDirty = true;
          }
        } else if (!ant.carrying) {
          let stoleFood = false;
          if (hasSeedsNow && S.world.seeds.length > 0 && !isHealer && !isRaider && (!isForagerCruising || ant._hasNearSeed)) {
            for (let si = 0; si < S.world.seeds.length; si++) {
              const sd = S.world.seeds[si];
              if (!sd.isBlack && isSoldier) continue;
              const sdx = sd.x - ax, sdy = sd.y - ay;
              if (sdx * sdx + sdy * sdy <= 6.76) {
                ant.carrying = true;
                ant.carrySeed = sd.isBlack ? 'black' : 'normal';
                ant.carryAmount = 0;
                ant.target = null;
                ant.a += _PI;
                angleChanged = true;
                S.world.seeds.splice(si, 1);
                if (sd.isBlack && col.raidState && raidTargetCol) {
                  S.noteRaidSteal(col, raidTargetCol, 'seed');
                }
                stoleFood = true;
                break;
              }
            }
          }
          if (!stoleFood && isRaider && raidTargetCol) {
            const enemyFarms = raidTargetCol._ownedFarms || S.world.farms;
            if (enemyFarms.length > 0) {
              for (let fi = 0; fi < enemyFarms.length; fi++) {
                const fm = enemyFarms[fi];
                if (fm.ownerColId !== raidTargetCol.id || fm.pool < 1.0) continue;
                const fdx = fm.x - ax, fdy = fm.y - ay;
                if (fdx * fdx + fdy * fdy <= 7.84) {
                  const vaultFrac = S.CFG.sim.structs && S.CFG.sim.structs.vaultTheftFrac;
                  const stealMax = Math.max(1, Math.round((S.CFG.sim.raidCarry || 5) * (raidTargetCol.tech && raidTargetCol.tech.unlocked.has('myco_vault') && vaultFrac ? vaultFrac / 0.30 : 1)));
                  const stolenUnits = Math.min(stealMax, Math.floor(fm.pool));
                  if (stolenUnits > 0) {
                    fm.pool = Math.max(0, fm.pool - stolenUnits);
                    const stolenVal = stolenUnits * (fm.foodValue || 1.0);
                    fm.stolenTotal = (fm.stolenTotal || 0) + stolenUnits;
                    ant.carrying = true;
                    ant.carryAmount = stolenVal;
                    ant.raidStolenFrom = raidTargetCol.id;
                    ant.target = null;
                    ant.a += _PI;
                    angleChanged = true;
                    if (col.raidState) col.raidState.stolenTotal += stolenVal;
                    col.raidFoodStolen = (col.raidFoodStolen || 0) + stolenVal;
                    S.triggerAggro(raidTargetCol, col);
                    S.noteRaidSteal(col, raidTargetCol, 'food');
                    stoleFood = true;
                    break;
                  }
                }
              }
            }
            if (!stoleFood && raidTargetCol.foodBank > 0) {
              const tdx = raidTargetCol.home.x - ax, tdy = raidTargetCol.home.y - ay;
              if (tdx * tdx + tdy * tdy <= 9.0 && !S.segmentHitsSolidForAnt(ax, ay, raidTargetCol.home.x, raidTargetCol.home.y, ownerVal)) {
                const vaultFrac = S.CFG.sim.structs && S.CFG.sim.structs.vaultTheftFrac;
                const stealMax = Math.max(1, Math.round((S.CFG.sim.raidCarry || 5) * (raidTargetCol.tech && raidTargetCol.tech.unlocked.has('myco_vault') && vaultFrac ? vaultFrac / 0.30 : 1)));
                const stolen = Math.min(stealMax, raidTargetCol.foodBank);
                if (stolen > 0) {
                  raidTargetCol.foodBank = Math.max(0, raidTargetCol.foodBank - stolen);
                  if (raidTargetCol.tech && raidTargetCol.tech.researchPts > 0
                      && typeof S.isTechUnlocked === 'function' && S.isTechUnlocked(col, 'proj_pillage')
                      && typeof S.stealResearchPoints === 'function') {
                    S.stealResearchPoints(raidTargetCol, Math.ceil(stolen * (S.CFG.sim.techStealFraction || 0.30)));
                    if (typeof S.applyBlueprintDiscount === 'function') S.applyBlueprintDiscount(raidTargetCol);
                  }
                  ant.carrying = true;
                  ant.carryAmount = stolen;
                  ant.raidStolenFrom = raidTargetCol.id;
                  ant.target = null;
                  ant.a += _PI;
                  angleChanged = true;
                  if (col.raidState) col.raidState.stolenTotal += stolen;
                  col.raidFoodStolen = (col.raidFoodStolen || 0) + stolen;
                  S.triggerAggro(raidTargetCol, col);
                  S.noteRaidSteal(col, raidTargetCol, 'food');
                  stoleFood = true;
                }
              }
            }
          }
          if (!stoleFood && !isSoldier && !isHealer && hasOwnFarmsCol && (!isForagerCruising || ant._hasNearFarm)) {
            for (let fi = 0; fi < ownFarmsCol.length; fi++) {
              const fm = ownFarmsCol[fi];
              if (fm.ownerColId !== col.id || fm.pool < 1.0) continue;
              const fdx = fm.x - ax, fdy = fm.y - ay;
              if (fdx * fdx + fdy * fdy < 5.76) {
                fm.pool -= 1.0;
                fm.harvestedTotal = (fm.harvestedTotal || 0) + 1.0;
                ant.carrying = true;
                ant.carryAmount = fm.foodValue || 1.0;
                ant.raidStolenFrom = null;
                ant.target = null;
                ant.a += _PI;
                angleChanged = true;
                stoleFood = true;
                break;
              }
            }
          }
          if (!stoleFood && !(ant.guardRole && isSoldier) && (nearFoodFound !== 0 || wasEjected || !allowPickupSkip)) {
            const workerBackoffCheck = !isSoldier;
            const useFastTwo = isForagerCruising && !wasEjected && allowPickupSkip && ant._nearFoodVer === _fdFoodVer;
            let fHit = -1;
            if (useFastTwo) {
              const f0 = ant._nearFood0;
              if (f0 >= 0 && f0 < foods.length) {
                const fd0 = foods[f0];
                if (fd0.amount > 0) {
                  const fdx = fd0.x - ax, fdy = fd0.y - ay;
                  if (fdx * fdx + fdy * fdy < 4.84) fHit = f0;
                }
              }
              if (fHit === -1) {
                const f1 = ant._nearFood1;
                if (f1 >= 0 && f1 < foods.length) {
                  const fd1 = foods[f1];
                  if (fd1.amount > 0) {
                    const fdx = fd1.x - ax, fdy = fd1.y - ay;
                    if (fdx * fdx + fdy * fdy < 4.84) fHit = f1;
                  }
                }
              }
            } else {
              for (let f = 0; f < foods.length; f++) {
                const fd = foods[f];
                if (fd.amount <= 0) continue;
                if (workerBackoffCheck && hasAnyAvoidFood && (f < nFoods ? _foodAvoidMask[f] : S.shouldWorkerAvoidNode(fd, col))) continue;
                const fdx = fd.x - ax, fdy = fd.y - ay;
                if (fdx * fdx + fdy * fdy < 4.84) { fHit = f; break; }
              }
            }
            if (fHit !== -1) {
              const fd = foods[fHit];
              let pickedSeed = false;
              if (!isSoldier && !isHealer && fd.spawnerId != null && S.countColonyFarmsAndPending(col) < (S.CFG.sim.maxFarmsPerColony || 5)) {
                const sp = S.findSpawnerById(fd.spawnerId);
                if (sp && sp.seedCooldown <= 0 && Math.random() < (S.CFG.sim.seedPickupChance ?? 0.012)) {
                  sp.seedCooldown = Math.max(1.0, S.CFG.sim.seedPickupCooldown ?? 18.0);
                  sp.totalSeedsYielded = (sp.totalSeedsYielded || 0) + 1;
                  S.recordFoodUser(fd, col);
                  ant.carrying = true;
                  ant.carrySeed = 'normal';
                  ant.carryAmount = 0;
                  ant.raidStolenFrom = null;
                  ant.target = null;
                  ant.a += _PI;
                  angleChanged = true;
                  pickedSeed = true;
                }
              }
              if (!pickedSeed) {
                let takeAmt = 1;
                let fromRaidNode = false;
                if (isRaider && raidTargetCol) {
                  const ntx = fd.x - raidTargetCol.home.x, nty = fd.y - raidTargetCol.home.y;
                  if (ntx * ntx + nty * nty <= targetRingR2) {
                    takeAmt = Math.min(Math.max(1, S.CFG.sim.raidCarry || 5), fd.amount);
                    fromRaidNode = true;
                  }
                }
                fd.amount -= takeAmt;
                S.recordFoodUser(fd, col);
                ant.carrying = true;
                ant.carryAmount = takeAmt;
                ant.raidStolenFrom = fromRaidNode ? raidTargetCol.id : null;
                ant.target = fd;
                ant.a += _PI;
                angleChanged = true;
                if (fromRaidNode) {
                  if (col.raidState) col.raidState.stolenTotal += takeAmt;
                  col.raidFoodStolen = (col.raidFoodStolen || 0) + takeAmt;
                }
                if (fd.amount <= 0) {
                  foods.splice(fHit, 1);
                  _fdFoodVer++;
                  if (fHit < nFoods) {
                    for (let k = fHit; k < foods.length && k < nFoods; k++) {
                      _fdX[k] = foods[k].x;
                      _fdY[k] = foods[k].y;
                      _foodAvoidMask[k] = S.shouldWorkerAvoidNode(foods[k], col) ? 1 : 0;
                      if (k < S._foodInUserWallLen) S._foodInUserWall[k] = S.wallAtSim(foods[k].x, foods[k].y) ? 1 : 0;
                    }
                    if (S._foodInUserWallLen > foods.length) S._foodInUserWallLen = foods.length;
                  }
                  if (fd.spawnerId == null) S.scheduleFoodRespawn();
                }
              }
            }
          }
        } else {
          const dropHub = singleHub || S.pickNearestHub(colHubs, ax, ay);
          const hdx = dropHub.x - ax, hdy = dropHub.y - ay;
          if (hdx * hdx + hdy * hdy < 6.76) {
            ant.x = ax; ant.y = ay;
            S.handleAntDeliveryAndBuild(
              col, ant, dropHub, hx, hy, cols, warOn, antsDeclining, urgentGateNeeded,
              hasLiveGate, ringOwnCount, wallMinBank, pauseWalls, gateReserveAmt, wallCostNow, gateCostNow, popMargin
            );
            angleChanged = true;
          }
        }

        if (angleChanged) {
          let aU = ant.a;
          if (aU > _PI) aU -= _TWO_PI;
          else if (aU < -_PI) aU += _TWO_PI;
          ant.a = aU;
          tiM = (aU * _LUT_SCALE) & _LUT_MASK;
          moveCa = _COS_LUT[tiM];
          moveSa = _SIN_LUT[tiM];
        }

        // 5. Deposit pheromone into this colony's own channel grids
        const xi = ax | 0, yi = ay | 0;
        if (xi >= 0 && yi >= 0 && xi < cols && yi < rows) {
          const gi = yi * cols + xi;
          if (ant.carrying) {
            if (depositAmt > 1e-6) {
              const nv = pherCur[gi] + carryDepVal;
              pherCur[gi] = nv < 255 ? nv : 255;
              if (xi < retX0) retX0 = xi;
              if (xi > retX1) retX1 = xi;
              if (yi < retY0) retY0 = yi;
              if (yi > retY1) retY1 = yi;
            }
          } else if (!ant.building && pherExitCur && exitDepositAmt > 1e-6) {
            const dxH = ax - nhBase.x, dyH = ay - nhBase.y;
            const headingOut = (dxH * moveCa + dyH * moveSa) >= 0;
            const nv = pherExitCur[gi] + exitDepositAmt * (headingOut ? 1.25 : 0.75);
            pherExitCur[gi] = nv < 255 ? nv : 255;
            if (xi < exX0) exX0 = xi;
            if (xi > exX1) exX1 = xi;
            if (yi < exY0) exY0 = yi;
            if (yi > exY1) exY1 = yi;
          }
          if (tunneling && pherCur && depositAmt > 1e-6 && !ant.carrying) {
            const nv = pherCur[gi] + depositAmt * 0.6;
            pherCur[gi] = nv < 255 ? nv : 255;
            if (xi < retX0) retX0 = xi;
            if (xi > retX1) retX1 = xi;
            if (yi < retY0) retY0 = yi;
            if (yi > retY1) retY1 = yi;
          }
          if (sub === 0 && col._pheroTrailTech && pherCur && depositAmt > 1e-6 && !ant.carrying && !ant.building && ant._sawFood) {
            const nv = pherCur[gi] + depositAmt * 0.5 * subSteps;
            pherCur[gi] = nv < 255 ? nv : 255;
            if (xi < retX0) retX0 = xi;
            if (xi > retX1) retX1 = xi;
            if (yi < retY0) retY0 = yi;
            if (yi > retY1) retY1 = yi;
          }
        }
      }
      ant.x = ax;
      ant.y = ay;
      ant._sawFood = false;

      if (colStructDirty) {
        S.refreshColonyNavCaches(col, cols, rows, ownerVal, thresh, true);
        S.ensureSolidCoarse();
        _scBakedSmoke = S.ensureBakedSmoke();
        _scHasGates = S.antGateCount > 0;
        anySolid = S.hasWalls || S.antWallCount > 0 || S.antGateCount > 0;
        solidCoarse = (anySolid && S._solidCoarse && !S._solidCoarseDirty) ? S._solidCoarse : null;
        solidCoarseW = S._solidCoarseW;
        colHubs = col._navHubs;
        colGates = col._navGates;
        _scColHubs = colHubs;
        _scColGates = colGates;
        singleHub = colHubs.length === 1 ? colHubs[0] : null;
        hasLiveGate = col._hasLiveGate;
        ringOwnCount = col._ringOwnCount;
        urgentGateNeeded = (!hasLiveGate && ringOwnCount >= 12 && antsArr.length >= 10);
        gateReserveAmt = urgentGateNeeded ? gateCostNow : 0;
        colStructDirty = false;
      }
      ai++;
    }

    S.dispatchIdleBuilders(
      col, cols, antsDeclining, urgentGateNeeded, hasLiveGate, ringOwnCount,
      wallMinBank, pauseWalls, gateReserveAmt, gateCostNow, popMargin
    );
    retBox[0] = retX0; retBox[1] = retX1; retBox[2] = retY0; retBox[3] = retY1;
    exBox[0] = exX0; exBox[1] = exX1; exBox[2] = exY0; exBox[3] = exY1;

    if (antsArr.length === 0 && col.foodBank >= S.CFG.sim.foodPerAnt && S.CFG.sim.maxAntsPerColony > 0) {
      col.foodBank -= S.CFG.sim.foodPerAnt;
      col.spawned++;
      antsArr.push(makeAnt(
        col,
        hx + (Math.random() - 0.5) * 3,
        hy + (Math.random() - 0.5) * 3,
        (col.spawned & 1) ? 1 : -1
      ));
      S.noteColonyBirth(col);
    }
    enforceRoleQuota(col);
    const _antDt = performance.now() - _tAnt0;
    S._perf.antMoveMs += _antDt;
    S._perf.antLoopMs += _antDt;
  }
  S.stepColonyAnts = stepColonyAnts;
})();
