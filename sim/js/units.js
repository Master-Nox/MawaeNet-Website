/* ==========================================================================
   MawaeNet Sim — units.js
   Units workstream: caste quotas, ant creation, warrior spacing, archers/projectiles, all caste steering & stepColonyAnts.
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;
  if (!S || !S.glOk) return;
  let nextAntId = 1;
  function countSoldiers(col) {
    let n = 0;
    const ants = col.ants;
    for (let i = 0; i < ants.length; i++) if (ants[i].role === 'soldier') n++;
    return n;
  }
  S.countSoldiers = countSoldiers;
  function countHealers(col) {
    let n = 0;
    const ants = col.ants;
    for (let i = 0; i < ants.length; i++) if (ants[i].role === 'healer') n++;
    return n;
  }
  S.countHealers = countHealers;
  function countArchers(col) {
    let n = 0;
    const ants = col.ants;
    for (let i = 0; i < ants.length; i++) if (ants[i].role === 'archer') n++;
    return n;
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
    if (!S.warHead || !S.warGridW || !S.warGridH || S.colonies.length < 2) return null;
    const r2 = r * r;
    const invWarCell = 1 / S.WAR_CELL;
    const gw = S.warGridW, gh = S.warGridH;
    const gwM1 = gw - 1, ghM1 = gh - 1;
    const myColIdx = col.index;
    let cx = (ant.x * invWarCell) | 0;
    if (cx < 0) cx = 0; else if (cx > gwM1) cx = gwM1;
    let cy = (ant.y * invWarCell) | 0;
    if (cy < 0) cy = 0; else if (cy > ghM1) cy = ghM1;
    const colBit = myColIdx < 31 ? (1 << myColIdx) : 0;
    const enemyMask = myColIdx < 31 ? ~colBit : -1;
    const sc = Math.max(1, Math.ceil(r / S.WAR_CELL));
    if (myColIdx < 31 && sc <= S.warRangeRad && (S.warBucketRangeMask[cy * gw + cx] & enemyMask) === 0) return null;
    const x0 = Math.max(0, cx - sc), x1 = Math.min(gw - 1, cx + sc);
    const y0 = Math.max(0, cy - sc), y1 = Math.min(gh - 1, cy + sc);
    let best = null, bestD2 = r2;
    for (let by = y0; by <= y1; by++) {
      const rowOff = by * gw;
      for (let bx = x0; bx <= x1; bx++) {
        if (myColIdx < 31 && (S.warBucketColMask[rowOff + bx] & enemyMask) === 0) continue;
        for (let j = S.warHead[rowOff + bx]; j !== -1; j = S.warNext[j]) {
          if (S.warCol[j] === myColIdx) continue;
          const ecol = S.colonies[S.warCol[j]];
          if (ecol && S.areColoniesAllied(col, ecol)) continue;
          const dx = S.warX[j] - ant.x, dy = S.warY[j] - ant.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2) { bestD2 = d2; best = { x: S.warX[j], y: S.warY[j], d2 }; }
        }
      }
    }
    return best;
  }
  // Nearest live ally (any role) within radius r. Used by leaders/guards to
  // anchor their position to the friendly mass.
  function nearestAllyWithin(col, ant, r) {
    const r2 = r * r;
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
      id: nextAntId++,
      role,
      x,
      y,
      a: Math.random() * Math.PI * 2,
      carrying: false,
      carrySeed: null,
      target: null,
      building: null,
      buildTimer: 0,
      plantingFarm: null,
      tendingFarm: null,
      tendTimer: 0,
      guardFarm: null,
      turnBias,
      age: 0,
      lifeJitter: Math.random() * 2 - 1,
      lifeMult,                  // cost-proportional lifespan multiplier (aging)
      hp: baseHp,
      _maxHp: baseHp,            // per-ant HP ceiling (cost-scaled); UI bars read this
      combatTarget: null,
      chaseOrigin: null,
      chaseTime: 0,
      leashRetreatTimer: 0,
      targetCooldowns: null,
      steeringToEnemy: false,
      raiding: false,
      carryAmount: 0,
      raidStolenFrom: null,
      alarmCooldown: 0,
      guardRole: false,
      guardState: 'none',
      guardNode: null,
      guardTimer: 0,
      helpTarget: null,
      helpTimer: 0,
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
      // --- WORKSTREAM C tech-unit state (inert for legacy roles) ---
      auraBuff: 0,           // >0 while inside a leader aura (move/attack bonus)
      unitTimer: 0,          // coarse per-unit behavior timer
      eggTimer: 0,           // broodmother/hatchery egg conversion timer
      rooted: false,         // hatchery: broodmother rooted in place
      sabTargetIdx: -1,      // saboteur: current enemy structure cell idx
      guardTargetAnt: null,  // shieldguard: VIP being protected
      _sepX: 0,
      _sepY: 0,
      _dead: false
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
  }
  S.enforceRoleQuota = enforceRoleQuota;

  // Reusable per-colony soldier spatial hash buffers for O(soldiers) spacing separation (symmetric upper-triangle)
  let _sepHead = null, _sepNext = null, _sepX = null, _sepY = null, _sepOutX = null, _sepOutY = null, _sepRef = null;
  let _sepGridW = 0, _sepGridH = 0, _sepCap = 0;
  function computeWarriorSpacing(col, cols, rows) {
    const spacing = Math.max(0.5, S.CFG.sim.warriorSpacing ?? 2.5);
    const spacing2 = spacing * spacing;
    const invSpacing = 1 / spacing;
    const cellSz = Math.max(2, Math.ceil(spacing));
    const invCellSz = 1 / cellSz;
    const gw = Math.max(1, Math.ceil(cols / cellSz));
    const gh = Math.max(1, Math.ceil(rows / cellSz));
    const ants = col.ants;
    let sc = 0;
    for (let i = 0; i < ants.length; i++) {
      const a = ants[i];
      a._sepX = 0;
      a._sepY = 0;
      if (a.role === 'soldier' && !a.building && !a.carrying && !a.raiding) sc++;
    }
    if (sc < 2) return;
    if (!_sepHead || _sepGridW !== gw || _sepGridH !== gh) {
      _sepGridW = gw; _sepGridH = gh;
      _sepHead = new Int32Array(gw * gh);
    }
    if (sc > _sepCap) {
      _sepCap = Math.max(256, sc * 2);
      _sepNext = new Int32Array(_sepCap);
      _sepX = new Float32Array(_sepCap);
      _sepY = new Float32Array(_sepCap);
      _sepOutX = new Float32Array(_sepCap);
      _sepOutY = new Float32Array(_sepCap);
      _sepRef = new Array(_sepCap);
    }
    _sepHead.fill(-1);
    _sepOutX.fill(0, 0, sc);
    _sepOutY.fill(0, 0, sc);
    let si = 0;
    for (let i = 0; i < ants.length; i++) {
      const a = ants[i];
      if (a.role !== 'soldier' || a.building || a.carrying || a.raiding) continue;
      _sepX[si] = a.x;
      _sepY[si] = a.y;
      _sepRef[si] = a;
      let bx = (a.x * invCellSz) | 0;
      if (bx < 0) bx = 0; else if (bx >= gw) bx = gw - 1;
      let by = (a.y * invCellSz) | 0;
      if (by < 0) by = 0; else if (by >= gh) by = gh - 1;
      const bIdx = by * gw + bx;
      _sepNext[si] = _sepHead[bIdx];
      _sepHead[bIdx] = si;
      si++;
    }
    const gwM1 = gw - 1, ghM1 = gh - 1;
    for (let i = 0; i < si; i++) {
      const ax = _sepX[i], ay = _sepY[i];
      let cx = (ax * invCellSz) | 0;
      if (cx < 0) cx = 0; else if (cx > gwM1) cx = gwM1;
      let cy = (ay * invCellSz) | 0;
      if (cy < 0) cy = 0; else if (cy > ghM1) cy = ghM1;
      const x0 = cx > 0 ? cx - 1 : 0, x1 = cx < gwM1 ? cx + 1 : gwM1;
      const y0 = cy > 0 ? cy - 1 : 0, y1 = cy < ghM1 ? cy + 1 : ghM1;
      let sx = 0, sy = 0;
      for (let by = y0; by <= y1; by++) {
        const ro = by * gw;
        for (let bx = x0; bx <= x1; bx++) {
          for (let j = _sepHead[ro + bx]; j !== -1; j = _sepNext[j]) {
            if (j <= i) break; // _sepHead lists are strictly decreasing in insertion order
            const dx = ax - _sepX[j], dy = ay - _sepY[j];
            const d2 = dx * dx + dy * dy;
            if (d2 < spacing2) {
              if (d2 > 1e-6) {
                const d = Math.sqrt(d2);
                const f = (spacing - d) * invSpacing / d;
                const fx = dx * f, fy = dy * f;
                sx += fx; sy += fy;
                _sepOutX[j] -= fx;
                _sepOutY[j] -= fy;
              } else {
                const angI = ((_sepRef[i].id * 2.39996) % (Math.PI * 2));
                sx += Math.cos(angI);
                sy += Math.sin(angI);
                const angJ = ((_sepRef[j].id * 2.39996) % (Math.PI * 2));
                _sepOutX[j] += Math.cos(angJ);
                _sepOutY[j] += Math.sin(angJ);
              }
            }
          }
        }
      }
      _sepOutX[i] += sx;
      _sepOutY[i] += sy;
    }
    for (let i = 0; i < si; i++) {
      const a = _sepRef[i];
      a._sepX = _sepOutX[i];
      a._sepY = _sepOutY[i];
    }
  }
  S.computeWarriorSpacing = computeWarriorSpacing;

  // Reusable scratch buffers & constants for decomposed TurboFan-compilable simulation passes
  const COS_065 = Math.cos(0.65);
  const SIN_065 = Math.sin(0.65);
  const COS_11 = Math.cos(1.1);
  const SIN_11 = Math.sin(1.1);
  let _foodAvoidMask = new Uint8Array(64);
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
    healFoodPerHp, healReserve, woundedAllies, breachedStructs, routineStructs
  ) {
    ant.healBeam = null;
    ant.healerFleeing = false;
    let moveScale = 1.0;
    let handled = false;

    // 1. Check nearby enemy ants (O(1) range-mask + per-bucket enemy bitmask skip)
    let nearEnX = 0, nearEnY = 0, nearEnD2 = healerFleeR2;
    if (warOn && S.colonies.length > 1 && S.warHead && S.warGridW > 0) {
      const invWarCell = 1 / S.WAR_CELL;
      const gw = S.warGridW, gh = S.warGridH, gwM1 = gw - 1, ghM1 = gh - 1;
      let hcx = (ant.x * invWarCell) | 0;
      if (hcx < 0) hcx = 0; else if (hcx > gwM1) hcx = gwM1;
      let hcy = (ant.y * invWarCell) | 0;
      if (hcy < 0) hcy = 0; else if (hcy > ghM1) hcy = ghM1;
      if (myColIdx >= 31 || healerFleeCells > S.warRangeRad || (S.warBucketRangeMask[hcy * gw + hcx] & healerEnemyMask) !== 0) {
        let bx0 = ((ant.x - healerFleeR) * invWarCell) | 0;
        if (bx0 < 0) bx0 = 0; else if (bx0 > gwM1) bx0 = gwM1;
        let bx1 = ((ant.x + healerFleeR) * invWarCell) | 0;
        if (bx1 < 0) bx1 = 0; else if (bx1 > gwM1) bx1 = gwM1;
        let by0 = ((ant.y - healerFleeR) * invWarCell) | 0;
        if (by0 < 0) by0 = 0; else if (by0 > ghM1) by0 = ghM1;
        let by1 = ((ant.y + healerFleeR) * invWarCell) | 0;
        if (by1 < 0) by1 = 0; else if (by1 > ghM1) by1 = ghM1;
        for (let by = by0; by <= by1; by++) {
          const ro = by * gw;
          for (let bx = bx0; bx <= bx1; bx++) {
            if (myColIdx < 31 && (S.warBucketColMask[ro + bx] & healerEnemyMask) === 0) continue;
            let h = S.warHead[ro + bx];
            while (h !== -1) {
              if (S.warCol[h] !== myColIdx) {
                const ex = S.warX[h], ey = S.warY[h];
                const edx = ex - ant.x, edy = ey - ant.y;
                const ed2 = edx * edx + edy * edy;
                if (ed2 < nearEnD2) { nearEnD2 = ed2; nearEnX = ex; nearEnY = ey; }
              }
              h = S.warNext[h];
            }
          }
        }
      }
    }
    if (nearEnD2 < healerFleeR2) {
      ant.healerFleeing = true;
      const fleeA = Math.atan2(ant.y - nearEnY, ant.x - nearEnX);
      ant.a += S.wrapAngle(fleeA - ant.a) * S.clampNum(11.0 * subDt, 0, 0.96)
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
        const ha2 = Math.atan2(hty - ant.y, htx - ant.x);
        ant.a += S.wrapAngle(ha2 - ant.a) * S.clampNum(9.0 * subDt, 0, 0.94)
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

  function steerWarFighterAnt(col, ant, subDt, sqrtSubDt, A, hx, hy, ownerVal, maxX, maxY, engR, stepLen, sepW, ringR, pStructEngR2, colGates) {
    let wtx = hx, wty = hy;
    let closeTurn = false;
    let applySep = true;
    let moveScale = 1.0;
    const tgt = ant.combatTarget;
    let localBoss = false, btx = 0, bty = 0, bd2 = Infinity, bStopR = 3.6;
    if (!tgt && col._bossAttack && S.bossState.boss && S.bossState.boss.hp > 0) {
      btx = S.bossState.boss.x; bty = S.bossState.boss.y;
      bd2 = (btx - ant.x) * (btx - ant.x) + (bty - ant.y) * (bty - ant.y);
      if (bd2 <= 36.0 * 36.0) localBoss = true;
      for (let mi = 0; mi < S.bossState.minis.length; mi++) {
        const mb = S.bossState.minis[mi];
        if (mb.hp <= 0) continue;
        const md2 = (mb.x - ant.x) * (mb.x - ant.x) + (mb.y - ant.y) * (mb.y - ant.y);
        if (md2 < bd2 && md2 < 18 * 18) { bd2 = md2; btx = mb.x; bty = mb.y; bStopR = 1.8; localBoss = true; }
      }
    }
    const localRallyR = (col._defendR || 10) + 12.0;
    const localSiege = !!(col._adjacentSiegeTarget && !col._nestThreatened && (
      ((ant.x - hx) * (ant.x - hx) + (ant.y - hy) * (ant.y - hy) <= localRallyR * localRallyR) ||
      ((ant.x - col._adjacentSiegeTarget.home.x) ** 2 + (ant.y - col._adjacentSiegeTarget.home.y) ** 2 <= 28.0 * 28.0)
    ));
    if (tgt && !tgt._dead && tgt.hp > 0) {
      wtx = tgt.x;
      wty = tgt.y;
      ant.steeringToEnemy = true;
      const td = Math.sqrt((wtx - ant.x) * (wtx - ant.x) + (wty - ant.y) * (wty - ant.y));
      if (td < 4.0) closeTurn = true;
      if (td <= engR * 1.35) {
        applySep = false;
        moveScale = td <= 0.65 ? 0.15 : S.clampNum((td - 0.45) / (stepLen || 1), 0.2, 0.75);
      }
    } else if (localBoss) {
      wtx = btx; wty = bty;
      ant.steeringToEnemy = true;
      const td = Math.sqrt(bd2);
      if (td < 6.0) closeTurn = true;
      if (td <= bStopR) {
        applySep = false;
        moveScale = 0.22;
      }
    } else if (ant.leashRetreatTimer > 0) {
      wtx = hx;
      wty = hy;
      const dHome2 = (ant.x - hx) * (ant.x - hx) + (ant.y - hy) * (ant.y - hy);
      if (dHome2 <= 36.0) ant.leashRetreatTimer = 0;
    } else if (ant.helpTarget && ant.helpTimer > 0) {
      wtx = ant.helpTarget.x;
      wty = ant.helpTarget.y;
      ant.steeringToEnemy = true;
      const td = Math.sqrt((wtx - ant.x) * (wtx - ant.x) + (wty - ant.y) * (wty - ant.y));
      if (td < 4.0) closeTurn = true;
      if (td <= 1.5) {
        moveScale = 0.35;
        if (ant.helpTimer > 0.5) ant.helpTimer = 0.5;
      }
    } else if (col._defendEnemyStructs && col._defendEnemyStructs.length > 0) {
      const structs = col._defendEnemyStructs;
      let bestS = null, bestD2 = Infinity, bestIsGate = false;
      for (let si = 0; si < structs.length; si++) {
        const s = structs[si];
        const dx = s.x - ant.x, dy = s.y - ant.y;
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
        wtx = S.clampNum(hx + Math.cos(spread) * guardR, 2, maxX - 1);
        wty = S.clampNum(hy + Math.sin(spread) * guardR, 2, maxY - 1);
        const gd2 = (wtx - ant.x) * (wtx - ant.x) + (wty - ant.y) * (wty - ant.y);
        if (gd2 < 4.84) moveScale = 0.32;
      }
    } else if (localSiege) {
      wtx = col._adjacentSiegeTarget.home.x;
      wty = col._adjacentSiegeTarget.home.y;
      ant.steeringToEnemy = true;
      const td = Math.sqrt((wtx - ant.x) * (wtx - ant.x) + (wty - ant.y) * (wty - ant.y));
      if (td < 4.0) closeTurn = true;
      if (td <= 1.2) { applySep = false; moveScale = 0.25; }
    } else {
      const spread = (((ant.id * 0.6180339887) % 1) - 0.5) * 6.283185;
      const guardAng = (col.lastThreatAngle || 0) + spread;
      const guardR = col._hasRing ? (ringR + 1.0) : Math.min(8.5, Math.max(4, S.CFG.sim.defendRadius - 2));
      wtx = S.clampNum(hx + Math.cos(guardAng) * guardR, 2, maxX - 1);
      wty = S.clampNum(hy + Math.sin(guardAng) * guardR, 2, maxY - 1);
      const gd2 = (wtx - ant.x) * (wtx - ant.x) + (wty - ant.y) * (wty - ant.y);
      if (gd2 < 4.84) moveScale = 0.32;
    }
    if (applySep && (ant._sepX !== 0 || ant._sepY !== 0)) {
      const sepScale = closeTurn ? sepW * 0.5 : sepW * 1.6;
      wtx = S.clampNum(wtx + ant._sepX * sepScale, 2, maxX - 1);
      wty = S.clampNum(wty + ant._sepY * sepScale, 2, maxY - 1);
      if (moveScale < 0.55) moveScale = 0.65;
    }
    if (colGates) {
      const dxH = ant.x - hx, dyH = ant.y - hy;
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
            const gdAnt2 = (nearG.x - ant.x) * (nearG.x - ant.x) + (nearG.y - ant.y) * (nearG.y - ant.y);
            if (gdAnt2 <= 0.64) {
              wtx = nearG.exitX;
              wty = nearG.exitY;
            } else {
              wtx = nearG.x;
              wty = nearG.y;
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
              const dx = g.x - ant.x, dy = g.y - ant.y;
              const d2 = dx * dx + dy * dy;
              if (d2 < nearGD2) { nearGD2 = d2; nearG = g; }
            }
            const antAng = Math.atan2(dyH, dxH);
            const angDiff = S.wrapAngle(nearG.ang - antAng);
            if (nearGD2 <= 0.64) {
              wtx = nearG.enterX;
              wty = nearG.enterY;
              closeTurn = true;
            } else if (Math.abs(angDiff) <= 0.38) {
              wtx = nearG.x;
              wty = nearG.y;
              closeTurn = true;
            } else {
              const stepAng = antAng + Math.sign(angDiff) * Math.min(Math.abs(angDiff), 0.45);
              const orbitR = ringR + 2.2;
              wtx = hx + Math.cos(stepAng) * orbitR;
              wty = hy + Math.sin(stepAng) * orbitR;
            }
            moveScale = 1.0;
          }
        }
      }
    }
    const wa = Math.atan2(wty - ant.y, wtx - ant.x);
    const turnGain = closeTurn ? S.clampNum(16.0 * subDt, 0, 0.98) : S.clampNum(8.5 * subDt, 0, 0.92);
    ant.a += S.wrapAngle(wa - ant.a) * turnGain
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
    const canScanWar = !!(warOn && S.colonies.length >= 2 && S.warHead && S.warGridW > 0 && S.warGridH > 0);
    const invWarCell = 1 / S.WAR_CELL;
    const gw = S.warGridW, gh = S.warGridH, gwM1 = gw - 1, ghM1 = gh - 1;
    const searchCells = Math.max(1, Math.ceil(aRange / S.WAR_CELL));
    const bk = S.world.blockKind;
    const bg = S.world.blockGrid;
    const nCol = S.colonies.length;
    const boss = S.bossState.boss;
    const minis = S.bossState.minis;

    // 1. Archer firing logic
    for (let ci = 0; ci < nCol; ci++) {
      const col = S.colonies[ci];
      const ants = col.ants;
      const nA = ants.length;
      const ownerVal = ci + 1;
      const colBit = ci < 31 ? (1 << ci) : 0;
      const enemyMask = ci < 31 ? ~colBit : -1;
      const attackingBoss = !!col._bossAttack;

      for (let ai = 0; ai < nA; ai++) {
        const ant = ants[ai];
        if (ant.role !== 'archer' || ant._dead || ant.building || ant.carrying) continue;
        if (ant.archerCooldown > 0) ant.archerCooldown = Math.max(0, ant.archerCooldown - dt);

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

        // Priority B: enemy ant within archerRange (O(1) range-mask skip when no enemies nearby)
        if (!tgtType && canScanWar) {
          let cx = (ant.x * invWarCell) | 0;
          if (cx < 0) cx = 0; else if (cx > gwM1) cx = gwM1;
          let cy = (ant.y * invWarCell) | 0;
          if (cy < 0) cy = 0; else if (cy > ghM1) cy = ghM1;
          if (ci >= 31 || searchCells > S.warRangeRad || (S.warBucketRangeMask[cy * gw + cx] & enemyMask) !== 0) {
            const x0 = cx > searchCells ? cx - searchCells : 0;
            const x1 = cx + searchCells < gwM1 ? cx + searchCells : gwM1;
            const y0 = cy > searchCells ? cy - searchCells : 0;
            const y1 = cy + searchCells < ghM1 ? cy + searchCells : ghM1;
            for (let by = y0; by <= y1; by++) {
              const rowOff = by * gw;
              for (let bx = x0; bx <= x1; bx++) {
                if ((S.warBucketColMask[rowOff + bx] & enemyMask) === 0) continue;
                for (let j = S.warHead[rowOff + bx]; j !== -1; j = S.warNext[j]) {
                  const eci = S.warCol[j];
                  if (eci === ci) continue;
                  const ecol = S.colonies[eci];
                  if (!ecol || S.areColoniesAllied(col, ecol)) continue;
                  const eAnt = S.warAntRef[j];
                  if (!eAnt || eAnt._dead || eAnt.hp <= 0) continue;
                  const dx = S.warX[j] - ant.x, dy = S.warY[j] - ant.y;
                  const d2 = dx * dx + dy * dy;
                  if (d2 <= aRange2 && d2 < bestD2) {
                    // SMOKE slice 2: Smoke-Search (smoke_search) — archers of a
                    // colony with this node shoot enemies inside dense smoke;
                    // without it, smoke-occluded targets are skipped.
                    if (!col._smokeSearchActive &&
                        S.smokeAt(S.warX[j], S.warY[j]) > S.CFG.sim.obstacleThreshold) continue;
                    bestD2 = d2;
                    tgtType = 'ant';
                    tgtRef = eAnt;
                    tgtCol = ecol;
                    tx = eAnt.x;
                    ty = eAnt.y;
                  }
                }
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
          ant.archerTarget = { type: tgtType, x: tx, y: ty, ref: tgtRef, colId: tgtCol ? tgtCol.id : null };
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
              for (let j = 0; j < defCol.ants.length; j++) {
                const a = defCol.ants[j];
                if (a._dead || a.hp <= 0) continue;
                const d2 = (a.x - ix) * (a.x - ix) + (a.y - iy) * (a.y - iy);
                if (d2 <= bestD2) { bestD2 = d2; hitAnt = a; }
              }
            }
            if (hitAnt) {
              hitAnt.hp -= aDmg;
              hitAnt.damageTaken = (hitAnt.damageTaken || 0) + aDmg;
              if (shooter && !shooter._dead) shooter.damageDealt = (shooter.damageDealt || 0) + aDmg;
              if (attackerCol) attackerCol.damageDealt = (attackerCol.damageDealt || 0) + aDmg;
              defCol.damageTaken = (defCol.damageTaken || 0) + aDmg;
              if (hitAnt.hp <= 0) {
                hitAnt.hp = 0;
                hitAnt._dead = true;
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
        S.acidProjectiles.splice(pi, 1);
      }
    }

    // 3. Step impact splats (sim-time!)
    for (let si = S.acidSplats.length - 1; si >= 0; si--) {
      S.acidSplats[si].age += dt;
      if (S.acidSplats[si].age >= S.acidSplats[si].maxAge) S.acidSplats.splice(si, 1);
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

  function steerArcherAnt(col, ant, subDt, sqrtSubDt, A, hx, hy, ownerVal, maxX, maxY, stepLen, sepW, ringR, colGates, myColIdx) {
    const kiteR = Math.max(1.5, S.CFG.sim.archerKiteDist ?? 4.0);
    const kiteR2 = kiteR * kiteR;
    const aRange = Math.max(kiteR + 2.0, S.CFG.sim.archerRange ?? 10.0);
    const optMin = kiteR + 1.5;
    const optMax = aRange * 0.88;
    let moveScale = 1.0;
    let closeTurn = false;
    ant.archerKiting = false;

    // 1. Check nearest threat within kite distance (enemy ants + boss/mini-boss)
    let nearThreatX = 0, nearThreatY = 0, nearThreatD2 = kiteR2;
    let hasCloseThreat = false;
    if (S.bossState.boss && S.bossState.boss.hp > 0) {
      const b = S.bossState.boss;
      const dx = b.x - ant.x, dy = b.y - ant.y;
      const d2 = dx * dx + dy * dy;
      const bossKite2 = (kiteR + 3.0) * (kiteR + 3.0);
      if (d2 < bossKite2) {
        hasCloseThreat = true;
        nearThreatD2 = d2;
        nearThreatX = b.x;
        nearThreatY = b.y;
      }
    }
    for (let mi = 0; mi < S.bossState.minis.length; mi++) {
      const mb = S.bossState.minis[mi];
      if (mb.hp <= 0) continue;
      const dx = mb.x - ant.x, dy = mb.y - ant.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < nearThreatD2) {
        hasCloseThreat = true;
        nearThreatD2 = d2;
        nearThreatX = mb.x;
        nearThreatY = mb.y;
      }
    }
    if (S.warHead && S.warGridW > 0 && S.warGridH > 0 && S.colonies.length >= 2) {
      const invWarCell = 1 / S.WAR_CELL;
      const gw = S.warGridW, gh = S.warGridH;
      const cx = S.clampNum((ant.x * invWarCell) | 0, 0, gw - 1);
      const cy = S.clampNum((ant.y * invWarCell) | 0, 0, gh - 1);
      const sc = Math.max(1, Math.ceil(kiteR / S.WAR_CELL));
      const colBit = myColIdx < 31 ? (1 << myColIdx) : 0;
      const enemyMask = myColIdx < 31 ? ~colBit : -1;
      if (myColIdx >= 31 || sc > S.warRangeRad || (S.warBucketRangeMask[cy * gw + cx] & enemyMask) !== 0) {
        const x0 = Math.max(0, cx - sc), x1 = Math.min(gw - 1, cx + sc);
        const y0 = Math.max(0, cy - sc), y1 = Math.min(gh - 1, cy + sc);
        for (let by = y0; by <= y1; by++) {
          const rowOff = by * gw;
          for (let bx = x0; bx <= x1; bx++) {
            if ((S.warBucketColMask[rowOff + bx] & enemyMask) === 0) continue;
            for (let j = S.warHead[rowOff + bx]; j !== -1; j = S.warNext[j]) {
              const eci = S.warCol[j];
              if (eci === myColIdx) continue;
              const ecol = S.colonies[eci];
              if (!ecol || S.areColoniesAllied(col, ecol)) continue;
              const eAnt = S.warAntRef[j];
              if (!eAnt || eAnt._dead || eAnt.hp <= 0) continue;
              const dx = S.warX[j] - ant.x, dy = S.warY[j] - ant.y;
              const d2 = dx * dx + dy * dy;
              if (d2 < nearThreatD2) {
                hasCloseThreat = true;
                nearThreatD2 = d2;
                nearThreatX = S.warX[j];
                nearThreatY = S.warY[j];
              }
            }
          }
        }
      }
    }

    let wtx = hx, wty = hy;
    if (hasCloseThreat) {
      // Kite directly away from close enemy!
      ant.archerKiting = true;
      const fx = ant.x - nearThreatX, fy = ant.y - nearThreatY;
      const fd = Math.hypot(fx, fy) || 0.01;
      wtx = S.clampNum(ant.x + (fx / fd) * 6.0, 2, maxX - 1);
      wty = S.clampNum(ant.y + (fy / fd) * 6.0, 2, maxY - 1);
      closeTurn = true;
      moveScale = 1.0;
    } else if (ant.archerTarget) {
      const tx = ant.archerTarget.x, ty = ant.archerTarget.y;
      const dx = tx - ant.x, dy = ty - ant.y;
      const dist = Math.hypot(dx, dy) || 0.01;
      if (dist > optMax) {
        wtx = tx; wty = ty;
        moveScale = 0.85;
      } else if (dist < optMin) {
        // Gentle step back into optimal standoff range
        wtx = S.clampNum(ant.x - (dx / dist) * 4.0, 2, maxX - 1);
        wty = S.clampNum(ant.y - (dy / dist) * 4.0, 2, maxY - 1);
        moveScale = 0.65;
      } else {
        // Hold firing position and face target
        const wa = Math.atan2(dy, dx);
        ant.a += S.wrapAngle(wa - ant.a) * S.clampNum(12.0 * subDt, 0, 0.95);
        return 0.12;
      }
    } else if (col._bossAttack && S.bossState.boss && S.bossState.boss.hp > 0 &&
               ((S.bossState.boss.x - ant.x) * (S.bossState.boss.x - ant.x) + (S.bossState.boss.y - ant.y) * (S.bossState.boss.y - ant.y) <= 36.0 * 36.0)) {
      wtx = S.bossState.boss.x;
      wty = S.bossState.boss.y;
      const dist = Math.hypot(wtx - ant.x, wty - ant.y);
      if (dist <= optMax) moveScale = 0.25;
    } else if (ant.helpTarget && ant.helpTimer > 0) {
      wtx = ant.helpTarget.x;
      wty = ant.helpTarget.y;
      const dist = Math.hypot(wtx - ant.x, wty - ant.y);
      if (dist <= optMax) moveScale = 0.3;
    } else if (col._adjacentSiegeTarget && !col._nestThreatened &&
               (((ant.x - hx) * (ant.x - hx) + (ant.y - hy) * (ant.y - hy) <= ((col._defendR || 10) + 12.0) ** 2) ||
                ((ant.x - col._adjacentSiegeTarget.home.x) ** 2 + (ant.y - col._adjacentSiegeTarget.home.y) ** 2 <= 28.0 * 28.0))) {
      wtx = col._adjacentSiegeTarget.home.x;
      wty = col._adjacentSiegeTarget.home.y;
      const dist = Math.hypot(wtx - ant.x, wty - ant.y);
      if (dist <= optMax) moveScale = 0.25;
    } else {
      // Patrol slightly inside/around defensive ring
      const spread = (((ant.id * 0.6180339887) % 1) - 0.5) * 6.283185;
      const guardR = col._hasRing ? (ringR + 0.5) : Math.min(7.5, Math.max(3.5, S.CFG.sim.defendRadius - 3));
      wtx = S.clampNum(hx + Math.cos(spread) * guardR, 2, maxX - 1);
      wty = S.clampNum(hy + Math.sin(spread) * guardR, 2, maxY - 1);
      if ((wtx - ant.x) * (wtx - ant.x) + (wty - ant.y) * (wty - ant.y) < 4.0) moveScale = 0.28;
    }

    const wa = Math.atan2(wty - ant.y, wtx - ant.x);
    const turnGain = closeTurn ? S.clampNum(16.0 * subDt, 0, 0.98) : S.clampNum(9.0 * subDt, 0, 0.92);
    ant.a += S.wrapAngle(wa - ant.a) * turnGain + (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * 0.6;
    return moveScale;
  }

  function steerForagerAnt(
    col, ant, subDt, sqrtSubDt, A, hx, hy, cols, rows, ownerVal, thresh, obsDist, obsStrength,
    ringR, foodSenseR, foodSenseR2, invFoodSenseR, foodPreR2, homeSenseR2, invHomeSenseR,
    alarmRepelW, alarmCells, trailAvoidThresh, trailAvoidW, useTrailAvoid, invTrailAvoidScale,
    sepW, avoidR2, hasAnyAvoidFood, nFoods, pherCur, pherExitCur, pherAlarmCur,
    colGates, colHubs, foods, cosSA, sinSA, ownBit, foreignMask
  ) {
    const ax = ant.x, ay = ant.y;
    const carrying = ant.carrying;
    const isWorker = (ant.role !== 'soldier');
    // Smoke-Sight (smoke_sight): computed once per colony step and passed in
    // via col._smokeSeeActive (set by stepColonyAnts) so ants detect food and
    // pheromones through smoke instead of having the signal suppressed.
    const colSmokeSee = !!col._smokeSeeActive;
    // 1. Antenna sensing (own return/exit + alarm avoidance + foreign-trail avoidance + food / hub)
    let bestSide = 0;
    const xi0 = ax | 0, yi0 = ay | 0;
    let bestVal = 0;
    if (xi0 >= 0 && yi0 >= 0 && xi0 < cols && yi0 < rows) {
      const gi0 = yi0 * cols + xi0;
      bestVal = pherCur[gi0] * 0.25;
      if (!carrying && pherExitCur) bestVal += pherExitCur[gi0] * 0.06;
      if (isWorker && col.alarmActive && pherAlarmCur) bestVal -= pherAlarmCur[gi0] * alarmRepelW * 0.5;
    }
    let foreignHere = 0, ownHereNorm = 0;
    if (useTrailAvoid && !carrying) {
      foreignHere = S.sampleForeignForAvoid(col, cols, rows, ax, ay, invTrailAvoidScale, ownBit, foreignMask);
      ownHereNorm = S._crossOwn;
    }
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
    const seedSenseR2 = foodSenseR2 * 2.25;
    const invSeedSenseR = invFoodSenseR / 1.5;
    if (!carrying) {
      if (curFoodsLen > 0) {
        for (let f = 0; f < curFoodsLen; f++) {
          if (isWorker && hasAnyAvoidFood && _foodAvoidMask[f]) continue;
          const fd = foods[f];
          if (!fd) continue;
          const fdx = fd.x - ax, fdy = fd.y - ay;
          if (fdx * fdx + fdy * fdy < foodPreR2) {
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
          if (fdx * fdx + fdy * fdy < foodPreR2) { hasNearFarm = true; break; }
        }
      }
      if (S.world.seeds.length > 0) {
        const seedPreR = foodSenseR * 1.5 + A.senseDist;
        const seedPreR2 = seedPreR * seedPreR;
        for (let si = 0; si < S.world.seeds.length; si++) {
          const sd = S.world.seeds[si];
          const sdx = sd.x - ax, sdy = sd.y - ay;
          if (sdx * sdx + sdy * sdy < seedPreR2) { hasNearSeed = true; break; }
        }
      }
    }
    const carryHub = carrying ? S.pickNearestHub(colHubs, ax, ay) : null;
    const senseDist = A.senseDist;
    const senseAngle = A.senseAngle;
    const ca0 = Math.cos(ant.a), sa0 = Math.sin(ant.a);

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
      if (sxi >= 0 && syi >= 0 && sxi < cols && syi < rows) {
        const sgi = syi * cols + sxi;
        val = pherCur[sgi];
        if (!carrying && pherExitCur) val += pherExitCur[sgi] * 0.22;
        if (isWorker && col.alarmActive && pherAlarmCur) {
          const al = pherAlarmCur[sgi];
          if (al > 4.0) val -= al * alarmRepelW;
        }
      }
      if (useTrailAvoid && !carrying) {
        const fn = S.sampleForeignForAvoid(col, cols, rows, sx, sy, invTrailAvoidScale, ownBit, foreignMask);
        const ownNormS = S._crossOwn;
        if (s === -1) fnLeft = fn;
        else if (s === 0) { fnCenter = fn; ownCenterNorm = ownNormS; }
        else fnRight = fn;
        if (fn > trailAvoidThresh && fn > ownNormS * 1.1) {
          const ex = fn - trailAvoidThresh;
          val -= (ex < 2.0 ? ex : 2.0) * trailAvoidW * 10.0;
        }
      }

      const sm = S.smokeAt(sx, sy, ownerVal);
      // Smoke-Sight (smoke_sight): ants detect food & pheromones THROUGH smoke,
      // so the smoke occlusion penalty on the antenna sample is skipped when the
      // tech is researched (food/pher signal is no longer suppressed by smoke).
      if (sm > thresh && !colSmokeSee) val -= (sm - thresh) * 45.0;

      if (!carrying) {
        if (nearFood0 !== -1) {
          const fd0 = foods[nearFood0];
          const dx0 = fd0.x - sx, dy0 = fd0.y - sy;
          const d20 = dx0 * dx0 + dy0 * dy0;
          if (d20 < foodSenseR2) {
            val += (1 - Math.sqrt(d20) * invFoodSenseR) * 18;
            haveFoodSense = true;
          }
          if (nearFood1 !== -1) {
            const fd1 = foods[nearFood1];
            const dx1 = fd1.x - sx, dy1 = fd1.y - sy;
            const d21 = dx1 * dx1 + dy1 * dy1;
            if (d21 < foodSenseR2) {
              val += (1 - Math.sqrt(d21) * invFoodSenseR) * 18;
              haveFoodSense = true;
            }
          }
        }
        // Sense own farms with harvestable pool (pre-filtered outside 3-antenna loop)
        if (hasNearFarm) {
          for (let fi = 0; fi < ownFarms.length; fi++) {
            const fm = ownFarms[fi];
            if (fm.ownerColId !== col.id || fm.pool < 1.0) continue;
            const fdx = fm.x - sx, fdy = fm.y - sy;
            const fd2 = fdx * fdx + fdy * fdy;
            if (fd2 < foodSenseR2) {
              val += (1 - Math.sqrt(fd2) * invFoodSenseR) * (fm.isBlack ? 26 : 19);
              haveFoodSense = true;
            }
          }
        }
        // Sense loose seeds on ground (pre-filtered outside 3-antenna loop)
        if (hasNearSeed) {
          for (let si = 0; si < S.world.seeds.length; si++) {
            const sd = S.world.seeds[si];
            const sdx = sd.x - sx, sdy = sd.y - sy;
            const sd2 = sdx * sdx + sdy * sdy;
            if (sd2 < seedSenseR2) {
              val += (1 - Math.sqrt(sd2) * invSeedSenseR) * (sd.isBlack ? 38 : 24);
              haveFoodSense = true;
            }
          }
        }
      } else {
        const dx = carryHub.x - sx, dy = carryHub.y - sy;
        const d2 = dx * dx + dy * dy;
        if (d2 < homeSenseR2) {
          val += (1 - Math.sqrt(d2) * invHomeSenseR) * 22;
        }
      }
      if (val > bestVal) { bestVal = val; bestSide = s * senseAngle; }
    }

    const trailTrustMult = (col.tactics && S.CFG.sim.tacticsEnabled) ? col.tactics.biases.trailTrustMult : 1.0;
    ant.a += bestSide * A.pherGlide * trailTrustMult * subDt * 2.2
           + (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * 3.2;

    if (useTrailAvoid && !carrying && !haveFoodSense) {
      const fnDomCenter = (fnCenter > trailAvoidThresh && fnCenter > ownCenterNorm * 1.1);
      if (fnDomCenter || foreignDomHere) {
        const rawEx = (fnCenter > foreignHere ? fnCenter : foreignHere) - trailAvoidThresh;
        const excess = rawEx < 1.8 ? rawEx : 1.8;
        if (foreignDomHere || (fnLeft > trailAvoidThresh && fnRight > trailAvoidThresh)) {
          const homeAng = Math.atan2(hy - ay, hx - ax);
          ant.a += S.wrapAngle(homeAng - ant.a) * S.clampNum(excess * trailAvoidW * 5.0 * subDt, 0, 0.82);
        } else {
          const steerDir = (fnLeft + 0.05 < fnRight) ? -1 : ((fnRight + 0.05 < fnLeft) ? 1 : (ant.turnBias >= 0 ? 1 : -1));
          ant.a += steerDir * S.clampNum(excess * trailAvoidW * 4.5 * subDt, 0, 0.85);
        }
        if (ant.target && (fnDomCenter || foreignDomHere)) {
          const tdx = ant.target.x - ax, tdy = ant.target.y - ay;
          if (tdx * Math.cos(ant.a) + tdy * Math.sin(ant.a) > 0 && (tdx * tdx + tdy * tdy) > foodSenseR2) {
            ant.target = null;
          }
        }
      }
    }

    if (!isWorker && (ant._sepX !== 0 || ant._sepY !== 0)) {
      const sepAng = Math.atan2(ant._sepY, ant._sepX);
      const sepMagRaw = Math.sqrt(ant._sepX * ant._sepX + ant._sepY * ant._sepY);
      const sepMag = sepMagRaw < 1.0 ? sepMagRaw : 1.0;
      ant.a += S.wrapAngle(sepAng - ant.a) * S.clampNum(sepW * 4.5 * sepMag * subDt, 0, 0.96);
    }

    if (isWorker && !carrying && hasAnyAvoidFood) {
      if (ant.target && S.shouldWorkerAvoidNode(ant.target, col)) {
        ant.target = null;
      }
      for (let f = 0; f < curFoodsLen; f++) {
        if (!_foodAvoidMask[f]) continue;
        const fd = foods[f];
        const fdx = ax - fd.x, fdy = ay - fd.y;
        if (fdx * fdx + fdy * fdy < avoidR2) {
          const awayA = Math.atan2(fdy, fdx);
          ant.a += S.wrapAngle(awayA - ant.a) * S.clampNum(7.5 * subDt, 0, 0.92);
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
        const awayA = Math.atan2(ay - nearAl.y, ax - nearAl.x);
        ant.a += S.wrapAngle(awayA - ant.a) * S.clampNum(5.5 * subDt, 0, 0.85);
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
            const angDiff = S.wrapAngle(nearG.ang - antAng);
            if (nearD2 <= 0.64) {
              tx = hx; ty = hy;
              threadingGate = true;
            } else if (Math.abs(angDiff) <= 0.34) {
              tx = nearG.x; ty = nearG.y;
              threadingGate = nearD2 < 30.25;
            } else {
              const stepAng = antAng + Math.sign(angDiff) * Math.min(Math.abs(angDiff), 0.42);
              const orbitR = ringR + 2.2;
              tx = hx + Math.cos(stepAng) * orbitR;
              ty = hy + Math.sin(stepAng) * orbitR;
              orbitingGate = true;
            }
          }
        }
      }
      const ha = Math.atan2(ty - ay, tx - ax);
      const pullGain = threadingGate
        ? S.clampNum(14.0 * subDt, 0, 0.95)
        : (orbitingGate ? S.clampNum(10.0 * subDt, 0, 0.88) : S.clampNum(A.homePull * subDt * 3.2, 0, 1));
      ant.a += S.wrapAngle(ha - ant.a) * pullGain;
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
              const angDiff = S.wrapAngle(nearG.ang - antAng);
              if (gdAnt2 <= 0.64) {
                tx = nearG.exitX; ty = nearG.exitY;
                threadingGate = true;
              } else if (Math.abs(angDiff) <= 0.36 || hd2 < (ringR - 3.5) * (ringR - 3.5)) {
                tx = nearG.x; ty = nearG.y;
                threadingGate = gdAnt2 < 25.0;
              } else {
                const stepAng = antAng + Math.sign(angDiff) * Math.min(Math.abs(angDiff), 0.45);
                const orbitR = Math.max(3, ringR - 2.2);
                tx = hx + Math.cos(stepAng) * orbitR;
                ty = hy + Math.sin(stepAng) * orbitR;
                orbitingGate = true;
              }
            }
          }
        }
        const ta = Math.atan2(ty - ay, tx - ax);
        const pullGain = threadingGate
          ? S.clampNum(14.0 * subDt, 0, 0.95)
          : (orbitingGate ? S.clampNum(9.0 * subDt, 0, 0.85) : S.clampNum(A.foodPull * subDt * 2.6, 0, 1));
        ant.a += S.wrapAngle(ta - ant.a) * pullGain;
      }
    } else if (!carrying && colGates) {
      const dxH = ax - hx, dyH = ay - hy;
      const hd2 = dxH * dxH + dyH * dyH;
      if (hd2 < (ringR - 0.6) * (ringR - 0.6) && hd2 > 16.0) {
        const ca = Math.cos(ant.a), sa = Math.sin(ant.a);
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
          const gain = nearD2 < 25.0 ? S.clampNum(12.0 * subDt, 0, 0.92) : S.clampNum(4.5 * subDt, 0, 0.65);
          ant.a += S.wrapAngle(ga - ant.a) * gain;
        }
      }
    }

    // 2. Smoke/wall obstacle avoidance (3 lookahead probes; gate-bbox early skip + deduplicated trig)
    let skipLookahead = false;
    if (colGates && ax >= col._gateMinX && ax <= col._gateMaxX && ay >= col._gateMinY && ay <= col._gateMaxY) {
      for (let gi = 0; gi < colGates.length; gi++) {
        const g = colGates[gi];
        const gdx = g.x - ax, gdy = g.y - ay;
        const gd2 = gdx * gdx + gdy * gdy;
        if (gd2 < 25.0) {
          if (gd2 < 6.25 || Math.abs(S.wrapAngle(Math.atan2(gdy, gdx) - ant.a)) < 1.35) {
            skipLookahead = true;
            break;
          }
        }
      }
    }
    if (!skipLookahead) {
      const caL = Math.cos(ant.a), saL = Math.sin(ant.a);
      const dC = S.smokeAt(ax + caL * obsDist, ay + saL * obsDist, ownerVal);
      const dL = S.smokeAt(ax + (caL * COS_065 + saL * SIN_065) * obsDist, ay + (saL * COS_065 - caL * SIN_065) * obsDist, ownerVal);
      const dR = S.smokeAt(ax + (caL * COS_065 - saL * SIN_065) * obsDist, ay + (saL * COS_065 + caL * SIN_065) * obsDist, ownerVal);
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
            const angDiff = S.wrapAngle(nearG.ang - antAng);
            const stepAng = antAng + Math.sign(angDiff) * Math.min(Math.abs(angDiff), 0.45);
            const orbitR = (dxH * dxH + dyH * dyH >= ringR * ringR) ? (ringR + 2.2) : Math.max(3, ringR - 2.2);
            gx = hx + Math.cos(stepAng) * orbitR;
            gy = hy + Math.sin(stepAng) * orbitR;
          }
          const ga = Math.atan2(gy - ay, gx - ax);
          ant.a += S.wrapAngle(ga - ant.a) * S.clampNum(7.5 * subDt, 0, 0.88);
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
          // SMOKE slice 2: Smoke Genes movement preference — when the colony has
          // a genetic smoke affinity, ants turn TOWARD the denser side instead of
          // away (repulsion flipped), so they move/fight inside smoke. Zero extra
          // smokeAt cost: reuses the already-computed L/R probes.
          if (col && col._smokeGeneActive && Math.abs(diffLR) > 0.015) {
            const aff = (col.tactics && col.tactics.biases.smokeAffinity) || 0;
            ant.a -= turnDir * excess * obsStrength * subDt * 2.2 * aff;
          } else {
            ant.a += turnDir * excess * obsStrength * subDt * 2.2;
          }
        }
      }
    }
    // Pheromone-sensed food flag for this sub-step, consumed by the Pheromone
    // Trails route-marking deposit below (myco_pherotrails).
    ant._sawFood = !carrying && haveFoodSense;
    return (carrying || nearFood0 !== -1) ? 1 : 0;
  }

  function steerInSmokeAnt(ant, subDt, sqrtSubDt, A, hx, hy, ownerVal, obsDist, obsStrength, ringR, dHere, colGates, colHubs) {
    ant.a += (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * 1.1;
    const nearHubSmoke = ant.carrying ? S.pickNearestHub(colHubs, ant.x, ant.y) : null;
    const thSx = nearHubSmoke ? nearHubSmoke.x : hx;
    const thSy = nearHubSmoke ? nearHubSmoke.y : hy;
    const dxH = ant.x - hx, dyH = ant.y - hy;
    const hd2 = dxH * dxH + dyH * dyH;
    const hubD2Smoke = (ant.x - thSx) * (ant.x - thSx) + (ant.y - thSy) * (ant.y - thSy);
    const hubInsideRingSmoke = !nearHubSmoke || nearHubSmoke.isHome || ((thSx - hx) * (thSx - hx) + (thSy - hy) * (thSy - hy) < (ringR - 0.5) * (ringR - 0.5));
    const nearRingLim2 = (ringR + 4.5) * (ringR + 4.5);
    if (ant.carrying && (hubD2Smoke < nearRingLim2 || hd2 < nearRingLim2)) {
      let tx = thSx, ty = thSy;
      let gain = S.clampNum(A.homePull * subDt * 4.5, 0, 0.85);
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
            const d2 = (g.x - ant.x) * (g.x - ant.x) + (g.y - ant.y) * (g.y - ant.y);
            if (d2 < nearD2) { nearD2 = d2; nearG = g; }
          }
          const antAng = Math.atan2(dyH, dxH);
          const angDiff = S.wrapAngle(nearG.ang - antAng);
          if (nearD2 <= 0.64) {
            tx = hx; ty = hy;
            gain = S.clampNum(12.0 * subDt, 0, 0.92);
          } else if (Math.abs(angDiff) <= 0.36) {
            tx = nearG.x; ty = nearG.y;
            gain = S.clampNum(12.0 * subDt, 0, 0.92);
          } else {
            const stepAng = antAng + Math.sign(angDiff) * Math.min(Math.abs(angDiff), 0.45);
            tx = hx + Math.cos(stepAng) * (ringR + 2.2);
            ty = hy + Math.sin(stepAng) * (ringR + 2.2);
            gain = S.clampNum(9.0 * subDt, 0, 0.85);
          }
        }
      }
      const ha = Math.atan2(ty - ant.y, tx - ant.x);
      ant.a += S.wrapAngle(ha - ant.a) * gain;
    } else {
      const caS = Math.cos(ant.a), saS = Math.sin(ant.a);
      const dC = S.smokeAt(ant.x + caS * obsDist, ant.y + saS * obsDist, ownerVal);
      const dL = S.smokeAt(ant.x + (caS * COS_065 + saS * SIN_065) * obsDist, ant.y + (saS * COS_065 - caS * SIN_065) * obsDist, ownerVal);
      const dR = S.smokeAt(ant.x + (caS * COS_065 - saS * SIN_065) * obsDist, ant.y + (saS * COS_065 + caS * SIN_065) * obsDist, ownerVal);
      if (dC > 5.0 || dL > 5.0 || dR > 5.0) {
        const diffLR = dL - dR;
        const turnDir = Math.abs(diffLR) > 0.015 ? (diffLR > 0 ? 1 : -1) : ant.turnBias;
        ant.a += turnDir * obsStrength * subDt * 3.0;
      } else if (dC > dHere + 0.08) {
        const diffLR = dL - dR;
        const turnDir = Math.abs(diffLR) > 0.015 ? (diffLR > 0 ? 1 : -1) : ant.turnBias;
        ant.a += turnDir * Math.min(0.6, dC - dHere) * obsStrength * subDt * 0.45;
      }
      const gx = S.smokeAt(ant.x + 1.5, ant.y, ownerVal) - S.smokeAt(ant.x - 1.5, ant.y, ownerVal);
      const gy = S.smokeAt(ant.x, ant.y + 1.5, ownerVal) - S.smokeAt(ant.x, ant.y - 1.5, ownerVal);
      if (gx * gx + gy * gy > 1e-6) {
        const escapeAngle = Math.atan2(-gy, -gx);
        const escGain = ant.carrying ? S.clampNum(1.1 * subDt, 0, 0.35) : S.clampNum(0.32 * subDt, 0, 0.12);
        ant.a += S.wrapAngle(escapeAngle - ant.a) * escGain;
      }
      if (ant.carrying) {
        const homeAng = Math.atan2(thSy - ant.y, thSx - ant.x);
        ant.a += S.wrapAngle(homeAng - ant.a) * S.clampNum(A.homePull * 1.6 * subDt, 0, 0.45);
      }
    }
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
    if (nFoods > S._foodInUserWall.length) S._foodInUserWall = new Uint8Array(nFoods * 2);
    let hasAnyAvoidFood = false;
    const precheckWallFood = S.hasWalls && S.antWallCount > 0;
    for (let f = 0; f < nFoods; f++) {
      const fd = foods[f];
      const av = S.shouldWorkerAvoidNode(fd, col) ? 1 : 0;
      _foodAvoidMask[f] = av;
      if (av) hasAnyAvoidFood = true;
      if (precheckWallFood) S._foodInUserWall[f] = S.wallAtSim(fd.x, fd.y) ? 1 : 0;
    }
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
    let hasHealers = false;
    let waCount = 0;
    for (let i = 0; i < antsArr.length; i++) {
      const a = antsArr[i];
      if (a.role === 'healer') hasHealers = true;
      // Wound threshold is per-ant (cost-scaled max), so expensive units are not
      // perpetually "wounded" against the global base HP.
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

    for (let sub = 0; sub < subSteps; sub++) {
      if (col.buildCooldown > 0) {
        const nb = col.buildCooldown - subDt;
        col.buildCooldown = nb > 0 ? nb : 0;
      }
      if (col.wallBuildCooldown > 0) {
        const nw = col.wallBuildCooldown - subDt;
        col.wallBuildCooldown = nw > 0 ? nw : 0;
      }
      const anySolid = S.hasWalls || S.antWallCount > 0 || S.antGateCount > 0;
      if (colStructDirty) {
        S.refreshColonyNavCaches(col, cols, rows, ownerVal, thresh, true);
        S.ensureSolidCoarse();
        colStructDirty = false;
      } else if (S._solidCoarseDirty) {
        S.ensureSolidCoarse();
      }
      if (sub > 0 && hasHealers && _woundedAllies.length > 0) {
        for (let k = 0; k < _woundedAllies.length; k++) {
          const wa = _woundedAllies[k];
          _waX[k] = wa.x; _waY[k] = wa.y;
        }
      }
      const colHubs = col._navHubs;
      const colGates = col._navGates;
      const hasLiveGate = col._hasLiveGate;
      const ringOwnCount = col._ringOwnCount;
      const urgentGateNeeded = (!hasLiveGate && ringOwnCount >= 12 && antsArr.length >= 10);
      const popMargin = Math.min(20, Math.ceil(antsArr.length * 0.05));
      const wallMinBank = S.CFG.sim.foodPerAnt + wallCostNow + popMargin;
      const pauseWalls = col.foodBank < wallMinBank;
      const gateReserveAmt = urgentGateNeeded ? gateCostNow : 0;

      for (let ai = antsArr.length - 1; ai >= 0; ai--) {
        const ant = antsArr[ai];
        if (ant._dead || ant.hp <= 0) {
          ant._dead = true;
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
          if (col.activeWallBuilder === ant) col.activeWallBuilder = null;
          // Swap-remove: move the last element into the freed slot. The loop
          // iterates downward (highest index first), so the last element was
          // already processed; moving it here and letting ai-- step past it
          // preserves splice semantics (each ant visited exactly once).
          if (ai !== antsArr.length - 1) antsArr[ai] = antsArr[antsArr.length - 1];
          antsArr.pop();
          continue;
        }
        ant.age += subDt;
        // Cost-proportional lifespan: expensive roles live proportionally longer.
        // lifeMult is stamped at spawn (makeAnt); default 1 keeps legacy ants at
        // the base lifespan. Spread stays applied on top of the scaled mean.
        const lifeMult = ant.lifeMult || 1;
        const maxAgeRaw = lifeMean * lifeMult + ant.lifeJitter * lifeMeanSpread;
        const maxAge = maxAgeRaw > 0.5 ? maxAgeRaw : 0.5;
        if (ant.age >= maxAge) {
          ant._dead = true;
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
            if (ant.building && S.canPlaceBlock(col, ant.building.x, ant.building.y, 1)) {
              col.pendingWallTarget = { x: ant.building.x, y: ant.building.y, kind: 1 };
            }
            col.activeWallBuilder = null;
          }
          // Swap-remove (see the death-cleanup branch above).
          if (ai !== antsArr.length - 1) antsArr[ai] = antsArr[antsArr.length - 1];
          antsArr.pop();
          continue;
        }
        let wasEjected = false;
        if (anySolid && S.isSolidForAnt(ant.x, ant.y, ownerVal)) {
          wasEjected = true;
          let escaped = false;
          for (let rad = 1; rad <= 14 && !escaped; rad++) {
            for (let k = 0; k < 8; k++) {
              const ang = k * (Math.PI * 0.25);
              const tx = S.clampNum(ant.x + Math.cos(ang) * rad, 1, maxX);
              const ty = S.clampNum(ant.y + Math.sin(ang) * rad, 1, maxY);
              if (!S.isSolidForAnt(tx, ty, ownerVal)) {
                ant.x = tx; ant.y = ty; ant.a = ang;
                escaped = true;
                break;
              }
            }
          }
        }

        const role = ant.role;
        const isHealer = (role === 'healer');
        const isArcher = (role === 'archer');
        const isSoldier = (role === 'soldier');
        const isRaider = !!(warOn && raidTargetCol && ant.raiding && isSoldier && !ant.building && !ant.carrying);
        let localBossSense = false;
        if (col._bossAttack && S.bossState.boss && S.bossState.boss.hp > 0 && isSoldier && !ant.building && !ant.carrying) {
          const bdx = S.bossState.boss.x - ant.x, bdy = S.bossState.boss.y - ant.y;
          if (bdx * bdx + bdy * bdy <= bossSenseR2) {
            localBossSense = true;
          } else if (S.bossState.minis.length > 0) {
            for (let mi = 0; mi < S.bossState.minis.length; mi++) {
              const mb = S.bossState.minis[mi];
              if (mb.hp <= 0) continue;
              const mdx = mb.x - ant.x, mdy = mb.y - ant.y;
              if (mdx * mdx + mdy * mdy <= bossMiniSenseR2) { localBossSense = true; break; }
            }
          }
        }
        // Boss Hunter (proj_bosshunter): a soldier that locally senses a boss /
        // mini-boss during a colony boss fight drops a help-pheromone beacon at
        // the contact point, so nearby allies converge on the fight through the
        // local pheromone channel only (Rule 2). Per-ant throttle: one pulse
        // every ~4 s. A new capability (boss marking), not a stat buff (Rule 1).
        if (localBossSense && col._bossHunterTech && isSoldier && !ant.building && !ant.carrying) {
          const bhT = S.worldSimTime;
          if (!ant._bossMarkT || bhT - ant._bossMarkT > 4.0) {
            ant._bossMarkT = bhT;
            if (typeof S.depositHelpPulse === 'function') S.depositHelpPulse(col, ant.x, ant.y, 120, 8.0);
          }
        }
        const nearOwnNest = ((ant.x - hx) * (ant.x - hx) + (ant.y - hy) * (ant.y - hy)) <= localRallyR2;
        const isTrailGuard = !!(ant.guardRole && isSoldier && !ant.building && !ant.carrying && !isRaider && !localBossSense && !(ant.helpTarget && ant.helpTimer > 0));
        const hasPersonalEngagement = !!(ant.combatTarget || (ant.helpTarget && ant.helpTimer > 0) || (ant.leashRetreatTimer > 0) || localBossSense);
        const isWarFighter = !!(warOn && !isRaider && !isTrailGuard && (hasPersonalEngagement || (aggroEnemies && nearOwnNest)) && isSoldier && !ant.building && !ant.carrying);
        let moveScale = 1.0;
        let nearFoodFound = 1;

        let healerHandled = false;
        if (isHealer) {
          const hScale = steerHealerAnt(
            col, ant, sub, subSteps, subDt, sqrtSubDt, A, hx, hy, cols,
            warOn, myColIdx, healerEnemyMask, healerFleeCells, healerFleeR, healerFleeR2,
            antMaxHpNow, healR, healR2, healSeekR2, antHealRate, nestHealRate, structHealRate,
            healFoodPerHp, healReserve, _woundedAllies, _breachedStructs, _routineStructs
          );
          if (hScale >= 0) {
            healerHandled = true;
            moveScale = hScale;
          }
        }

        // Tech-gated units (Workstream C): scout/leader/shieldguard/broodmother/saboteur.
        // Inert until S.isTechUnlocked exists; hatchery is a broodmother-rooted state.
        // moveScale below is a MULTIPLE of base speed (scout fast, guard sprint), so
        // the leader aura speed bonus must NOT be applied on top (it is applied to the
        // base step via the auraBuff multiplier in the effStep computation).
        let techHandled = false;
        if (!healerHandled && unitsEnabled && isTechUnitRole(role)) {
          if (techCtx === null) {
            techCtx = { A, cols, rows, ownerVal, hx, hy, warOn, raidTargetCol, aggroEnemies };
          }
          const techScale = stepTechUnit(col, ant, subDt, techCtx);
          if (techScale >= 0) {
            techHandled = true;
            moveScale = techScale;
          }
        }

        if (healerHandled || techHandled) {
          // Steering already set by healer/tech AI above
        } else if (isArcher && !ant.building && !ant.carrying) {
          moveScale = steerArcherAnt(
            col, ant, subDt, sqrtSubDt, A, hx, hy, ownerVal, maxX, maxY, stepLen, sepW, ringR, colGates, myColIdx
          );
        } else if (ant.plantingFarm) {
          const pf = ant.plantingFarm;
          const pdx = pf.x - ant.x, pdy = pf.y - ant.y;
          const pa = Math.atan2(pdy, pdx);
          ant.a += S.wrapAngle(pa - ant.a) * S.clampNum(8.0 * subDt, 0, 1)
                 + (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * 0.8;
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
            const ta = Math.atan2(tdy, tdx);
            ant.a += S.wrapAngle(ta - ant.a) * S.clampNum(8.0 * subDt, 0, 1)
                   + (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * 0.8;
            const tendR = Math.max(1.5, S.CFG.sim.farmTendRadius || 3.0);
            if (tdx * tdx + tdy * tdy <= tendR * tendR) {
              moveScale = 0.2;
            }
          }
        } else if (ant.building) {
          const bdx0 = ant.building.x + 0.5 - ant.x;
          const bdy0 = ant.building.y + 0.5 - ant.y;
          const ba = Math.atan2(bdy0, bdx0);
          ant.a += S.wrapAngle(ba - ant.a) * S.clampNum(7.5 * subDt, 0, 1)
                 + (Math.random() - 0.5) * A.turnNoise * sqrtSubDt * 1.1;
          if (ant.building.demolish && (bdx0 * bdx0 + bdy0 * bdy0 < 3.24)) {
            moveScale = 0.15;
          }
        } else if (isRaider) {
          steerRaiderAnt(ant, subDt, sqrtSubDt, A, hx, hy, ownerVal, ringR, raidTargetCol, raidTargetGates, colGates, foods);
        } else if (isTrailGuard) {
          moveScale = steerTrailGuardAnt(
            col, ant, subDt, sqrtSubDt, A, hx, hy, cols, rows, maxX, maxY, ownerVal,
            thresh, engR, stepLen, sepW, ringR, foodSenseR2, invFoodSenseR, pherCur, colGates, foods
          );
        } else if (isWarFighter) {
          moveScale = steerWarFighterAnt(
            col, ant, subDt, sqrtSubDt, A, hx, hy, ownerVal, maxX, maxY, engR, stepLen, sepW, ringR, pStructEngR2, colGates
          );
        } else {
          // Only evaluate smokeAt(ant.x, ant.y) for forager/unhandled ants that actually inspect dHere/inSmoke
          const dHere = S.smokeAt(ant.x, ant.y, ownerVal);
          if (dHere <= thresh) {
            ant._sawFood = false; // cleared per-step; set by steerForagerAnt when food is sensed (Pheromone Trails)
            nearFoodFound = steerForagerAnt(
              col, ant, subDt, sqrtSubDt, A, hx, hy, cols, rows, ownerVal, thresh, obsDist, obsStrength,
              ringR, foodSenseR, foodSenseR2, invFoodSenseR, foodPreR2, homeSenseR2, invHomeSenseR,
              alarmRepelW, alarmCells, trailAvoidThresh, trailAvoidW, useTrailAvoid, invTrailAvoidScale,
              sepW, avoidR2, hasAnyAvoidFood, nFoods, pherCur, pherExitCur, pherAlarmCur,
              colGates, colHubs, foods, cosSA, sinSA, ownBit, foreignMask
            );
          } else {
            steerInSmokeAnt(ant, subDt, sqrtSubDt, A, hx, hy, ownerVal, obsDist, obsStrength, ringR, dHere, colGates, colHubs);
          }
        }

        // 2b. Tunneling: a blocked forager/worker chews through an ant-built wall
        //     (never user-drawn walls) when the cost-benefit says tunnel beats detour.
        //     Gated on proj_sappers (Field Engineering): only colonies that researched
        //     the node can tunnel at all — the node is the capability, not a stat buff.
        if (S.antWallCount > 0 && role !== 'soldier' && !ant.carrying && !ant.building && !ant.tunnelCell
            && (typeof S.isTechUnlocked !== 'function' || S.isTechUnlocked(col, 'proj_sappers'))) {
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
          // Re-validate: cell must still be an ant-built wall (not rebuilt over, not user wall)
          if (!S.world.blockGrid || S.world.blockKind[tIdx] !== 1 || S.world.blockGrid[tIdx] === 0 ||
              (S.hasWalls && S.wallAtSim(tun.x + 0.5, tun.y + 0.5))) {
            ant.tunnelCell = null;
            ant.tunnelTime = 0;
          } else {
            tunneling = true;
            moveScale = 0.08; // nearly stationary while chewing
            // Face the wall cell
            const tcx = tun.x + 0.5 - ant.x, tcy = tun.y + 0.5 - ant.y;
            const tAng = Math.atan2(tcy, tcx);
            ant.a += S.wrapAngle(tAng - ant.a) * S.clampNum(10.0 * subDt, 0, 0.9);
            ant.tunnelTime = (ant.tunnelTime || 0) + subDt;
            const chewPerCell = Math.max(0.05, S.CFG.sim.tunnelPerCellTime || 0.8);
            if (ant.tunnelTime >= chewPerCell) {
              ant.tunnelTime = 0;
              const curHp = S.world.blockHp[tIdx] || 0;
              const dmg = Math.max(0.5, S.CFG.sim.tunnelDamagePerCell || 10.0);
              const newHp = curHp - dmg;
              if (newHp <= 0) {
                S.destroyTunneledWallCell(col, tun.x, tun.y, tIdx);
                ant.tunnelCell = null;
              } else {
                S.world.blockHp[tIdx] = newHp;
                col.health = Math.max(0, col.health - dmg);
                S.recomputeColonyHealth(col);
              }
            }
          }
        }

        // 3. Move + solid wall / foreign-gate & world boundary bounce
        const auraMoveMult = (ant.auraBuff > 0 && S.CFG.sim.units) ? (S.CFG.sim.units.leaderAuraSpeedMult || 1.18) : 1.0;
        // Trap slow (spec, lead merge): enemies crossing an enemy trap floor are slowed.
        // Guarded: inert (mult 1) until structures' trap system stamps the ant.
        const trapMult = (typeof S.trapSlowMult === 'function') ? S.trapSlowMult(col, ant) : 1;
        const effStep = stepLen * moveScale * auraMoveMult * trapMult;
        const moveCa = Math.cos(ant.a);
        const moveSa = Math.sin(ant.a);
        const nx = ant.x + moveCa * effStep;
        const ny = ant.y + moveSa * effStep;
        let angleChanged = false;
        if (anySolid && !tunneling && S.segmentHitsSolidForAnt(ant.x, ant.y, nx, ny, ownerVal)) {
          if ((isWarFighter || isRaider) && S.segmentHitsEnemySolid(ant.x, ant.y, nx, ny, ownerVal)) {
            // Wall-hug tangent slide (spec §5, lead merge): a raider blocked by an
            // enemy wall probes along the wall for a gap for up to wallHugMaxTime;
            // only when boxed in does it revert to the chew/bounce behavior.
            // Guarded: inert until raid-intel's wall-hug system exists.
            let hugged = false;
            if (isRaider && typeof S.raidWallHugSlide === 'function') {
              const slide = S.raidWallHugSlide(ant, ownerVal, subDt);
              if (slide && !S.segmentHitsSolidForAnt(ant.x, ant.y, slide.x, slide.y, ownerVal)) {
                ant.a = Math.atan2(slide.y - ant.y, slide.x - ant.x);
                ant.x = slide.x;
                ant.y = slide.y;
                hugged = true;
              }
            }
            if (!hugged) {
            const hx1 = ant.x + moveCa * (effStep * 0.5);
            const hy1 = ant.y + moveSa * (effStep * 0.5);
            if (!S.segmentHitsSolidForAnt(ant.x, ant.y, hx1, hy1, ownerVal)) {
              ant.x = hx1; ant.y = hy1;
            } else {
              const hx2 = ant.x + moveCa * (effStep * 0.25);
              const hy2 = ant.y + moveSa * (effStep * 0.25);
              if (!S.segmentHitsSolidForAnt(ant.x, ant.y, hx2, hy2, ownerVal)) {
                ant.x = hx2; ant.y = hy2;
              }
            }
            ant.a += (Math.random() - 0.5) * 0.35;
            angleChanged = true;
            }
          } else {
            const lx = ant.x + (moveCa * COS_11 + moveSa * SIN_11) * effStep;
            const ly = ant.y + (moveSa * COS_11 - moveCa * SIN_11) * effStep;
            if (!S.segmentHitsSolidForAnt(ant.x, ant.y, lx, ly, ownerVal)) {
              ant.a -= 1.1;
              ant.x = lx; ant.y = ly;
            } else {
              const rx = ant.x + (moveCa * COS_11 - moveSa * SIN_11) * effStep;
              const ry = ant.y + (moveSa * COS_11 + moveCa * SIN_11) * effStep;
              if (!S.segmentHitsSolidForAnt(ant.x, ant.y, rx, ry, ownerVal)) {
                ant.a += 1.1;
                ant.x = rx; ant.y = ry;
              } else {
                ant.a += Math.PI + (Math.random() - 0.5) * 0.6;
              }
            }
            angleChanged = true;
          }
        } else {
          ant.x = nx;
          ant.y = ny;
        }
        if (isSoldier && !isRaider && !ant.building && !ant.combatTarget && (ant._sepX !== 0 || ant._sepY !== 0)) {
          const smag = Math.sqrt(ant._sepX * ant._sepX + ant._sepY * ant._sepY);
          const pushRaw = smag * 0.55;
          const pushLim = effStep * 0.45;
          const push = pushRaw < pushLim ? pushRaw : pushLim;
          const px = ant.x + (ant._sepX / smag) * push;
          const py = ant.y + (ant._sepY / smag) * push;
          if (!anySolid || !S.isSolidForAnt(px, py, ownerVal)) {
            ant.x = px;
            ant.y = py;
          }
        }
        if (ant.x < 1 || ant.x > maxX) {
          ant.a = Math.PI - ant.a;
          ant.x = ant.x < 1 ? 1 : maxX;
          angleChanged = true;
        }
        if (ant.y < 1 || ant.y > maxY) {
          ant.a = -ant.a;
          ant.y = ant.y < 1 ? 1 : maxY;
          angleChanged = true;
        }

        // 4. Block/wall/gate building / farm planting & tending / food & seed pickup / nest dropoff
        let cachedHub = null;
        if (ant.plantingFarm) {
          const pf = ant.plantingFarm;
          const pdx = pf.x - ant.x, pdy = pf.y - ant.y;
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
            const tdx = tf.x - ant.x, tdy = tf.y - ant.y;
            if (tdx * tdx + tdy * tdy <= tendR * tendR) {
              ant.tendTimer = (ant.tendTimer || 0) + subDt;
              if (ant.tendTimer >= (S.CFG.sim.farmTendDuration || 2.0)) {
                tf.untendedTime = 0;
                tf.productivity = 1.0;
                tf.tendCount = (tf.tendCount || 0) + 1;
                tf.lastTendedAt = S.worldSimTime;
                S._farmMetrics.totalTends++;
                // Repair instinct: patch damaged farm HP while tending (cheap, food-free)
                if (tf.hp < tf.maxHp) {
                  const patch = Math.min(tf.maxHp - tf.hp, Math.max(1, S.CFG.sim.farmRepairPerTend || 15.0));
                  tf.hp += patch;
                  tf.repairedTotal = (tf.repairedTotal || 0) + patch;
                  S._farmMetrics.totalRepairs++;
                }
                if (tf._tendingAnt === ant) tf._tendingAnt = null;
                ant.tendingFarm = null;
                ant.tendTimer = 0;
                // Optionally grab 1 unit from farm pool on the way back
                if (tf.pool >= 1.0 && !ant.carrying) {
                  tf.pool -= 1.0;
                  tf.harvestedTotal = (tf.harvestedTotal || 0) + 1.0;
                  ant.carrying = true;
                  ant.carryAmount = tf.foodValue || 1.0;
                  ant.a += Math.PI;
                  angleChanged = true;
                }
              }
            }
          }
        } else if (ant.building) {
          if (S.handleAntBuilding(col, ant, subDt, cols, ownerVal)) colStructDirty = true;
        } else if (!ant.carrying) {
          let stoleFood = false;
          // 4a. Loose seed pickup (e.g. black boss spider seed or dropped seed)
          if (S.world.seeds.length > 0 && !isHealer && !isRaider) {
            for (let si = 0; si < S.world.seeds.length; si++) {
              const sd = S.world.seeds[si];
              // Any non-healer ant can grab a rare black seed; workers grab normal seeds
              if (!sd.isBlack && isSoldier) continue;
              const sdx = sd.x - ant.x, sdy = sd.y - ant.y;
              if (sdx * sdx + sdy * sdy <= 6.76) {
                ant.carrying = true;
                ant.carrySeed = sd.isBlack ? 'black' : 'normal';
                ant.carryAmount = 0;
                ant.target = null;
                ant.a += Math.PI;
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
          // 4b. Raider stealing from enemy farm pool (highest priority raid target) or enemy nest bank
          if (!stoleFood && isRaider && raidTargetCol) {
            // Check enemy farms first
            const enemyFarms = raidTargetCol._ownedFarms || S.world.farms;
            if (enemyFarms.length > 0) {
              for (let fi = 0; fi < enemyFarms.length; fi++) {
                const fm = enemyFarms[fi];
                if (fm.ownerColId !== raidTargetCol.id || fm.pool < 1.0) continue;
                const fdx = fm.x - ant.x, fdy = fm.y - ant.y;
                if (fdx * fdx + fdy * fdy <= 7.84) {
                  // Vault (myco_vault) reduces stolen fraction 30%->10% (lead merge).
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
                    ant.a += Math.PI;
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
              const tdx = raidTargetCol.home.x - ant.x, tdy = raidTargetCol.home.y - ant.y;
              if (tdx * tdx + tdy * tdy <= 9.0 && !S.segmentHitsSolidForAnt(ant.x, ant.y, raidTargetCol.home.x, raidTargetCol.home.y, ownerVal)) {
                // Vault (myco_vault) reduces stolen fraction 30%->10% (lead merge).
                const vaultFrac = S.CFG.sim.structs && S.CFG.sim.structs.vaultTheftFrac;
                const stealMax = Math.max(1, Math.round((S.CFG.sim.raidCarry || 5) * (raidTargetCol.tech && raidTargetCol.tech.unlocked.has('myco_vault') && vaultFrac ? vaultFrac / 0.30 : 1)));
                const stolen = Math.min(stealMax, raidTargetCol.foodBank);
                if (stolen > 0) {
                  raidTargetCol.foodBank = Math.max(0, raidTargetCol.foodBank - stolen);
                  // Lab siphon (proj_pillage): steal research points from the victim's
                  // lab pool and apply the blueprint-steal catch-up discount.
                  // Gated: only raiders that researched Lab Siphon can siphon the lab.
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
                  ant.a += Math.PI;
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
          // 4c. Own-farm food pool harvesting by workers
          const ownFarmsH = col._ownedFarms || S.world.farms;
          if (!stoleFood && !isSoldier && !isHealer && ownFarmsH.length > 0) {
            for (let fi = 0; fi < ownFarmsH.length; fi++) {
              const fm = ownFarmsH[fi];
              if (fm.ownerColId !== col.id || fm.pool < 1.0) continue;
              const fdx = fm.x - ant.x, fdy = fm.y - ant.y;
              if (fdx * fdx + fdy * fdy < 5.76) {
                fm.pool -= 1.0;
                fm.harvestedTotal = (fm.harvestedTotal || 0) + 1.0;
                ant.carrying = true;
                ant.carryAmount = fm.foodValue || 1.0;
                ant.raidStolenFrom = null;
                ant.target = null;
                ant.a += Math.PI;
                angleChanged = true;
                stoleFood = true;
                break;
              }
            }
          }
          if (!stoleFood && !(ant.guardRole && isSoldier) && (nearFoodFound !== 0 || wasEjected || !allowPickupSkip)) {
            const workerBackoffCheck = !isSoldier;
            for (let f = 0; f < foods.length; f++) {
              const fd = foods[f];
              if (fd.amount <= 0) continue;
              if (workerBackoffCheck && hasAnyAvoidFood && (f < nFoods ? _foodAvoidMask[f] : S.shouldWorkerAvoidNode(fd, col))) continue;
              const fdx = fd.x - ant.x, fdy = fd.y - ant.y;
              if (fdx * fdx + fdy * fdy < 4.84) {
                // Chance to harvest a natural SEED instead of food when at a natural spawner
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
                    ant.a += Math.PI;
                    angleChanged = true;
                    break;
                  }
                }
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
                ant.a += Math.PI;
                angleChanged = true;
                if (fromRaidNode) {
                  if (col.raidState) col.raidState.stolenTotal += takeAmt;
                  col.raidFoodStolen = (col.raidFoodStolen || 0) + takeAmt;
                }
                if (fd.amount <= 0) {
                  foods.splice(f, 1);
                  if (f < nFoods) {
                    for (let k = f; k < foods.length && k < nFoods; k++) {
                      _foodAvoidMask[k] = S.shouldWorkerAvoidNode(foods[k], col) ? 1 : 0;
                      if (k < S._foodInUserWallLen) S._foodInUserWall[k] = S.wallAtSim(foods[k].x, foods[k].y) ? 1 : 0;
                    }
                    if (S._foodInUserWallLen > foods.length) S._foodInUserWallLen = foods.length;
                  }
                  if (fd.spawnerId == null) S.scheduleFoodRespawn();
                }
                break;
              }
            }
          }
        } else {
          const dropHub = S.pickNearestHub(colHubs, ant.x, ant.y);
          cachedHub = dropHub;
          const hdx = dropHub.x - ant.x, hdy = dropHub.y - ant.y;
          if (hdx * hdx + hdy * hdy < 6.76) {
            S.handleAntDeliveryAndBuild(
              col, ant, dropHub, hx, hy, cols, warOn, antsDeclining, urgentGateNeeded,
              hasLiveGate, ringOwnCount, wallMinBank, pauseWalls, gateReserveAmt, wallCostNow, gateCostNow, popMargin
            );
            angleChanged = true;
          }
        }

        // 5. Deposit pheromone into this colony's own channel grids (reusing cachedHub & moveCa/moveSa)
        const xi = ant.x | 0, yi = ant.y | 0;
        if (xi >= 0 && yi >= 0 && xi < cols && yi < rows) {
          const gi = yi * cols + xi;
          if (ant.carrying) {
            if (depositAmt > 1e-6) {
              const nh = cachedHub || S.pickNearestHub(colHubs, ant.x, ant.y);
              const dHub = Math.sqrt((ant.x - nh.x) * (ant.x - nh.x) + (ant.y - nh.y) * (ant.y - nh.y));
              let frac = 1.0 - dHub * (1 / 14.0);
              if (frac < 0) frac = 0; else if (frac > 1) frac = 1;
              const nv = pherCur[gi] + depositAmt * (1.0 + 0.55 * frac);
              pherCur[gi] = nv < 255 ? nv : 255;
              if (xi < retX0) retX0 = xi;
              if (xi > retX1) retX1 = xi;
              if (yi < retY0) retY0 = yi;
              if (yi > retY1) retY1 = yi;
            }
          } else if (!ant.building && pherExitCur && exitDepositAmt > 1e-6) {
            const nh = cachedHub || S.pickNearestHub(colHubs, ant.x, ant.y);
            const dxH = ant.x - nh.x, dyH = ant.y - nh.y;
            const cDep = angleChanged ? Math.cos(ant.a) : moveCa;
            const sDep = angleChanged ? Math.sin(ant.a) : moveSa;
            const headingOut = (dxH * cDep + dyH * sDep) >= 0;
            const nv = pherExitCur[gi] + exitDepositAmt * (headingOut ? 1.25 : 0.75);
            pherExitCur[gi] = nv < 255 ? nv : 255;
            if (xi < exX0) exX0 = xi;
            if (xi > exX1) exX1 = xi;
            if (yi < exY0) exY0 = yi;
            if (yi > exY1) exY1 = yi;
          }
          // Tunneling ants mark the chewed route with food-trail pheromone, like normal foragers.
          if (tunneling && pherCur && depositAmt > 1e-6 && !ant.carrying) {
            const nv = pherCur[gi] + depositAmt * 0.6;
            pherCur[gi] = nv < 255 ? nv : 255;
            if (xi < retX0) retX0 = xi;
            if (xi > retX1) retX1 = xi;
            if (yi < retY0) retY0 = yi;
            if (yi > retY1) retY1 = yi;
          }
          // Pheromone Trails (myco_pherotrails): a forager that just sensed food
          // (steerForagerAnt sets ant._sawFood) marks the approach cell with
          // food-trail pheromone, building a visible route to the source for the
          // whole colony. New behaviour, not a stat buff (Rule 1); local sensing
          // only (Rule 2). The flag is cleared here so it fires once per detection.
          if (col._pheroTrailTech && pherCur && depositAmt > 1e-6 && !ant.carrying && !ant.building && ant._sawFood) {
            const nv = pherCur[gi] + depositAmt * 0.5;
            pherCur[gi] = nv < 255 ? nv : 255;
            if (xi < retX0) retX0 = xi;
            if (xi > retX1) retX1 = xi;
            if (yi < retY0) retY0 = yi;
            if (yi > retY1) retY1 = yi;
          }
          ant._sawFood = false;
        }
      }

      S.dispatchIdleBuilders(
        col, cols, antsDeclining, urgentGateNeeded, hasLiveGate, ringOwnCount,
        wallMinBank, pauseWalls, gateReserveAmt, gateCostNow, popMargin
      );
    }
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
