/* ==========================================================================
   MawaeNet Sim — spider.js
   Boss spider, mini-bosses, and temporary colony alliances.
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;
  if (!S || !S.glOk) return;

  // --- Boss spider & temporary alliance state (all timers sim-time) ---
  const bossState = {
    boss: null,
    minis: [],
    cooldown: 0,
    windowTimer: 0,
    nextId: 1,
    totalSpawns: 0,
    totalKills: 0,
    lastFoodDrop: null,
    alliance: {
      active: false,
      colonyIds: [],
      formedAt: 0,
      dissolvedAt: 0,
      totalStrength: 0,
      requiredStrength: 0
    }
  };
  S.bossState = bossState;
  function areColoniesAllied(colA, colB) {
    if (!bossState.alliance.active || !colA || !colB || colA.id === colB.id) return false;
    const ids = bossState.alliance.colonyIds;
    return ids.includes(colA.id) && ids.includes(colB.id);
  }
  S.areColoniesAllied = areColoniesAllied;
  function isColonyAlliedWithAny(col) {
    return !!(bossState.alliance.active && col && bossState.alliance.colonyIds.includes(col.id));
  }

  // World-area scaling for the boss spider: established worlds (bigger viewport -> more cells)
  // get a proportionally beefier spider (HP / attack radii / damage / crush), so the boss is no
  // longer a sitting duck there. Baseline = a reference viewport area; factor clamped to keep
  // small viewports near baseline.
  function bossWorldScaleFactor(cols, rows) {
    const base = Math.max(1, S.CFG.sim.bossScaleBaselineArea || (150 * 84));
    const area = Math.max(1, cols * rows);
    return S.clampNum(Math.sqrt(area / base), S.CFG.sim.bossScaleMin ?? 0.8, S.CFG.sim.bossScaleMax ?? 4.0);
  }
  // Effective per-spider stat bundle for the shader + attack code.
  function bossStats(boss) {
    const s = (boss && boss.scale) || 1;
    return {
      scale: s,
      stompR: Math.max(2.0, (S.CFG.sim.bossStompRadius || 5.0) * s),
      stompDmg: Math.max(1.0, (S.CFG.sim.bossStompDamage || 14.0) * s),
      stompCd: Math.max(1.0, S.CFG.sim.bossStompCooldown || 5.0),
      biteR: Math.max(3.0, (S.CFG.sim.bossBiteRange || 8.0) * s),
      biteDmg: Math.max(2.0, (S.CFG.sim.bossBiteDamage || 32.0) * s),
      biteCd: Math.max(1.5, S.CFG.sim.bossBiteCooldown || 6.5),
      crushDps: Math.max(10, (S.CFG.sim.bossCrushDps || 120.0) * s)
    };
  }
  S.bossStats = bossStats;

  function dissolveBossAlliance() {
    if (bossState.alliance.active) {
      bossState.alliance.active = false;
      bossState.alliance.colonyIds = [];
      bossState.alliance.dissolvedAt = S.worldSimTime;
      bossState.alliance.totalStrength = 0;
      bossState.alliance.requiredStrength = 0;
    }
    for (let i = 0; i < S.colonies.length; i++) {
      S.colonies[i]._bossAttack = false;
      S.colonies[i]._alliedWithBoss = false;
    }
  }

  function getColonyCombatStrength(col) {
    if (!col) return 0;
    let hpSum = 0;
    const ants = col.ants;
    for (let i = 0; i < ants.length; i++) {
      const a = ants[i];
      if (!a._dead && a.hp > 0 && (a.role === 'soldier' || a.role === 'archer')) {
        hpSum += a.hp;
      }
    }
    return hpSum;
  }

  function isColonyStarvingForBoss(col) {
    if (!col || col.ants.length < 15) return true;
    return (col.foodBank < S.getStarveBankThreshold() && S.isColonyPopDeclining30s(col));
  }

  function evaluateBossAlliances(boss) {
    if (!boss || boss.hp <= 0) {
      dissolveBossAlliance();
      return;
    }
    const ratio = Math.max(0.05, S.CFG.sim.bossAttackStrengthRatio ?? 0.5);
    const reqHp = Math.max(1, boss.hp * ratio);
    const weakCandidates = [];
    let weakSum = 0;

    for (let i = 0; i < S.colonies.length; i++) {
      const c = S.colonies[i];
      const wasAttacking = !!c._bossAttack;
      c._bossAttack = false;
      c._alliedWithBoss = false;
      if (isColonyStarvingForBoss(c)) continue;
      const str = getColonyCombatStrength(c);
      if (str <= 0) continue;
      const commitMult = wasAttacking ? 0.50 : 1.0;
      const tacticMult = (S.CFG.sim.tacticsEnabled && c.tactics) ? c.tactics.biases.bossRatioMult : 1.0;
      const colReqHp = Math.max(1, reqHp * commitMult * tacticMult);
      if (str >= colReqHp) {
        c._bossAttack = true;
      } else {
        weakCandidates.push({ col: c, str });
        weakSum += str;
      }
    }

    if (weakCandidates.length >= 2 && weakSum >= reqHp) {
      const ids = weakCandidates.map((w) => w.col.id);
      const wasActive = bossState.alliance.active;
      bossState.alliance.active = true;
      bossState.alliance.colonyIds = ids;
      if (!wasActive) bossState.alliance.formedAt = S.worldSimTime;
      bossState.alliance.totalStrength = +weakSum.toFixed(1);
      bossState.alliance.requiredStrength = +reqHp.toFixed(1);
      for (let i = 0; i < weakCandidates.length; i++) {
        const c = weakCandidates[i].col;
        c._bossAttack = true;
        c._alliedWithBoss = true;
        // End any raid targeting an ally and clear inter-ally combat targets
        if (c.raidState && ids.includes(c.raidState.targetId)) {
          S.endColonyRaid(c, false);
        }
        for (let ai = 0; ai < c.ants.length; ai++) {
          c.ants[ai].combatTarget = null;
        }
      }
      // Clear any existing aggro between allied colonies
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          S.colonyAggro.delete(S.aggroKey(ids[i], ids[j]));
          S.colonyAggro.delete(S.aggroKey(ids[j], ids[i]));
        }
      }
    } else if (bossState.alliance.active) {
      bossState.alliance.active = false;
      bossState.alliance.colonyIds = [];
      bossState.alliance.dissolvedAt = S.worldSimTime;
      bossState.alliance.totalStrength = 0;
      bossState.alliance.requiredStrength = +reqHp.toFixed(1);
    }
  }

  function spawnBossSpider(opts = {}) {
    if (bossState.boss && bossState.boss.hp > 0 && !opts.forceReplace) return bossState.boss;
    const cols = S.world.cols, rows = S.world.rows;
    const edges = ['left', 'right', 'top', 'bottom'];
    const edge = (opts.edge && edges.includes(opts.edge)) ? opts.edge : edges[Math.floor(Math.random() * 4)];
    let sx = cols * 0.5, sy = rows * 0.5;
    if (opts.x !== undefined && opts.y !== undefined) {
      sx = opts.x; sy = opts.y;
    } else if (edge === 'left') {
      sx = -6; sy = rows * (0.2 + Math.random() * 0.6);
    } else if (edge === 'right') {
      sx = cols + 6; sy = rows * (0.2 + Math.random() * 0.6);
    } else if (edge === 'top') {
      sx = cols * (0.2 + Math.random() * 0.6); sy = rows + 6;
    } else {
      sx = cols * (0.2 + Math.random() * 0.6); sy = -6;
    }
    // Walk toward map center / nearest colony area
    let tx = cols * 0.5, ty = rows * 0.5;
    if (S.colonies.length > 0) {
      let bestC = S.colonies[0], bestD = Infinity;
      for (let i = 0; i < S.colonies.length; i++) {
        const d = Math.hypot(S.colonies[i].home.x - sx, S.colonies[i].home.y - sy);
        if (d < bestD) { bestD = d; bestC = S.colonies[i]; }
      }
      tx = S.clampNum(bestC.home.x * 0.6 + cols * 0.5 * 0.4, 12, Math.max(12, cols - 12));
      ty = S.clampNum(bestC.home.y * 0.6 + rows * 0.5 * 0.4, 12, Math.max(12, rows - 12));
    }
    // Straight-line crossing: when entering from an edge, aim mostly ACROSS the screen
    // (opposite edge + small random offset) so the spider wanders in and traverses the map.
    let crossing = false;
    if (opts.x === undefined && opts.y === undefined) {
      crossing = true;
      if (edge === 'left') { tx = cols + 6; ty = S.clampNum(rows * (0.3 + Math.random() * 0.4), 8, Math.max(8, rows - 8)); }
      else if (edge === 'right') { tx = -6; ty = S.clampNum(rows * (0.3 + Math.random() * 0.4), 8, Math.max(8, rows - 8)); }
      else if (edge === 'top') { tx = S.clampNum(cols * (0.3 + Math.random() * 0.4), 8, Math.max(8, cols - 8)); ty = -6; }
      else { tx = S.clampNum(cols * (0.3 + Math.random() * 0.4), 8, Math.max(8, cols - 8)); ty = rows + 6; }
    }
    const scale = bossWorldScaleFactor(cols, rows);
    // Explicit opts.hp stays authoritative; only the default pool is world-scaled.
    const maxHp = Math.max(50, opts.hp !== undefined ? Number(opts.hp) : (S.CFG.sim.bossHp || 4000) * scale);
    bossState.minis.length = 0;
    const boss = {
      id: bossState.nextId++,
      x: sx,
      y: sy,
      a: Math.atan2(ty - sy, tx - sx),
      hp: maxHp,
      maxHp,
      scale,
      grievances: new Map(), // colonyId -> total damage dealt to this spider (vengeance targeting)
      lastVengeanceAt: -1e9, // worldSimTime of last grievance hit (lock duration)
      provoked: !!opts.provoked,
      provokeTimer: opts.provoked ? 25.0 : 0,
      walkPhase: 0,
      state: (sx < 2 || sx > cols - 2 || sy < 2 || sy > rows - 2) ? 'entering' : 'wandering',
      crossing: crossing,
      targetX: tx,
      targetY: ty,
      wanderTimer: 8.0,
      stompTimer: 2.0,
      stompFxTimer: 0,
      stompCount: 0,
      biteState: 'idle', // 'idle' | 'windup' | 'strike'
      biteTimer: 3.0,
      biteWindupRemaining: 0,
      biteFxTimer: 0,
      biteAngle: 0,
      biteCount: 0,
      miniSpawnTimer: 38.0,
      thresholdsTriggered: [false, false, false],
      spawnedMinisTotal: 0,
      glitchBoost: 0.6,
      lifetime: 0,
      maxLifetime: Math.max(60, opts.maxLifetime || 420.0),
      totalDamageTaken: 0
    };
    bossState.boss = boss;
    bossState.totalSpawns++;
    S.pushLiveEvent('A spider boss appears', '#a05cff', 'spider');
    S.wake();
    return boss;
  }
  S.spawnBossSpider = spawnBossSpider;

  function spawnMiniBoss(boss, count = 1) {
    if (!boss || boss.hp <= 0) return 0;
    const cols = S.world.cols, rows = S.world.rows;
    const mHp = Math.max(50, S.CFG.sim.miniBossHp || 400);
    let spawned = 0;
    for (let k = 0; k < count; k++) {
      if (bossState.minis.length >= S.MAX_MINI_BOSSES) break;
      const ang = Math.random() * Math.PI * 2;
      const dist = 3.0 + Math.random() * 2.5;
      const mx = S.clampNum(boss.x + Math.cos(ang) * dist, 2, Math.max(2, cols - 2));
      const my = S.clampNum(boss.y + Math.sin(ang) * dist, 2, Math.max(2, rows - 2));
      bossState.minis.push({
        id: bossState.nextId++,
        x: mx,
        y: my,
        a: ang,
        hp: mHp,
        maxHp: mHp,
        provoked: boss.provoked,
        provokeTimer: boss.provoked ? 25.0 : 0,
        walkPhase: Math.random() * 6.28,
        attackTimer: 0,
        targetX: mx,
        targetY: my
      });
      boss.spawnedMinisTotal++;
      spawned++;
    }
    return spawned;
  }

  function dropBossFood(bx, by) {
    // Boss spider kill drops exactly 1 special BLACK seed at the death site
    const cols = S.world.cols, rows = S.world.rows;
    const sx = S.clampNum(bx, 3, Math.max(3, cols - 3));
    const sy = S.clampNum(by, 3, Math.max(3, rows - 3));
    const sd = S.spawnLooseSeed(sx, sy, true);
    bossState.lastFoodDrop = {
      time: +S.worldSimTime.toFixed(2),
      total: sd ? 1 : 0,
      isBlackSeed: true,
      blackSeed: sd ? { id: sd.id, x: +sd.x.toFixed(1), y: +sd.y.toFixed(1) } : null,
      nodes: []
    };
  }

  function applyBossDamage(boss, dmg, attackerCol, attackerAnt) {
    if (!boss || boss.hp <= 0 || dmg <= 0) return;
    // Grievance bookkeeping: remember who hurt the spider so it can seek vengeance later.
    if (attackerCol && typeof attackerCol.id === 'number') {
      if (!boss.grievances) boss.grievances = new Map();
      boss.grievances.set(attackerCol.id, (boss.grievances.get(attackerCol.id) || 0) + dmg);
      boss.lastVengeanceAt = S.worldSimTime;
    }
    boss.hp = Math.max(0, boss.hp - dmg);
    boss.totalDamageTaken += dmg;
    boss.provoked = true;
    boss.provokeTimer = 25.0;
    boss.glitchBoost = 1.0;
    if (attackerAnt && !attackerAnt._dead) attackerAnt.damageDealt = (attackerAnt.damageDealt || 0) + dmg;
    if (attackerCol) attackerCol.damageDealt = (attackerCol.damageDealt || 0) + dmg;
    // Propagate provocation to existing minis
    for (let i = 0; i < bossState.minis.length; i++) {
      bossState.minis[i].provoked = true;
      bossState.minis[i].provokeTimer = 25.0;
    }
    // Check HP threshold mini-boss spawns (75%, 50%, 25%)
    const frac = boss.hp / Math.max(1, boss.maxHp);
    const thresholds = [0.75, 0.50, 0.25];
    for (let ti = 0; ti < thresholds.length; ti++) {
      if (!boss.thresholdsTriggered[ti] && frac <= thresholds[ti] && boss.hp > 0) {
        boss.thresholdsTriggered[ti] = true;
        spawnMiniBoss(boss, 2);
      }
    }
    // Handle boss death
    if (boss.hp <= 0) {
      if (attackerAnt && !attackerAnt._dead) attackerAnt.kills = (attackerAnt.kills || 0) + 1;
      if (S.CFG.sim.tacticsEnabled) {
        for (let ci = 0; ci < S.colonies.length; ci++) {
          const c = S.colonies[ci];
          if (c._bossAttack || c === attackerCol) {
            S.recordColonyOutcomePulse(c, 0.70, 'boss_killed');
            if (S.countArchers(c) > 0) S.recordColonyOutcomePulse(c, 0.45, 'boss_killed_archers');
          }
        }
      }
      dropBossFood(boss.x, boss.y);
      bossState.minis.length = 0;
      bossState.boss = null;
      bossState.totalKills++;
      bossState.cooldown = Math.max(30, S.CFG.sim.bossCooldown || 900);
      dissolveBossAlliance();
      S.pushLiveEvent(S.colNameOf(attackerCol) + ' slew the spider boss', S.colColorOf(attackerCol), 'kill');
    }
  }
  S.applyBossDamage = applyBossDamage;

  function applyMiniBossDamage(mb, dmg, attackerCol, attackerAnt) {
    if (!mb || mb.hp <= 0 || dmg <= 0) return;
    mb.hp = Math.max(0, mb.hp - dmg);
    mb.provoked = true;
    mb.provokeTimer = 25.0;
    if (bossState.boss && bossState.boss.hp > 0) {
      bossState.boss.provoked = true;
      bossState.boss.provokeTimer = 25.0;
    }
    if (attackerAnt && !attackerAnt._dead) attackerAnt.damageDealt = (attackerAnt.damageDealt || 0) + dmg;
    if (attackerCol) attackerCol.damageDealt = (attackerCol.damageDealt || 0) + dmg;
    if (mb.hp <= 0 && attackerAnt && !attackerAnt._dead) {
      attackerAnt.kills = (attackerAnt.kills || 0) + 1;
    }
    if (mb.hp <= 0 && !mb._killLogged) {
      mb._killLogged = true;
      S.pushLiveEvent(S.colNameOf(attackerCol) + ' slew a miniboss spider', S.colColorOf(attackerCol), 'kill');
    }
  }
  S.applyMiniBossDamage = applyMiniBossDamage;

  function stepBossSpiderAndAlliances(dt, cols, rows, warOn, structDmgMap) {
    // 1. Natural rare spawn check (all sim-time)
    if (!bossState.boss) {
      if (bossState.alliance.active) dissolveBossAlliance();
      if (S.CFG.sim.bossSpiderEnabled) {
        if (bossState.cooldown > 0) {
          bossState.cooldown = Math.max(0, bossState.cooldown - dt);
        } else {
          bossState.windowTimer += dt;
          const win = Math.max(30, S.CFG.sim.bossSpawnWindow || 600);
          if (bossState.windowTimer >= win) {
            bossState.windowTimer = 0;
            if (Math.random() < S.clampNum(S.CFG.sim.bossSpawnChance ?? 0.08, 0, 1)) {
              spawnBossSpider();
            }
          }
        }
      }
      return structDmgMap;
    }

    const boss = bossState.boss;
    if (!boss || boss.hp <= 0) return structDmgMap;

    boss.lifetime += dt;
    if (boss.glitchBoost > 0) boss.glitchBoost = Math.max(0, boss.glitchBoost - dt * 1.8);
    if (boss.stompFxTimer > 0) boss.stompFxTimer = Math.max(0, boss.stompFxTimer - dt);
    if (boss.biteFxTimer > 0) boss.biteFxTimer = Math.max(0, boss.biteFxTimer - dt);

    // 2. Evaluate colony strength gates & temporary alliances
    evaluateBossAlliances(boss);

    const anyColonyAttacking = S.colonies.some((c) => c._bossAttack);

    // A colony committed to the boss fight breaks off the spider's crossing so it must engage.
    // Without this the spider walks straight past its attackers (they can't catch it) and the
    // fight deadlocks: no melee lands -> no provocation -> no engagement.
    if (boss.state === 'crossing' && anyColonyAttacking) {
      boss.state = 'wandering';
    }

    // 3. Despawn if unprovoked & past maxLifetime
    if (!boss.provoked && !anyColonyAttacking && boss.lifetime >= boss.maxLifetime) {
      bossState.minis.length = 0;
      bossState.boss = null;
      bossState.cooldown = Math.max(30, S.CFG.sim.bossCooldown || 900);
      dissolveBossAlliance();
      return structDmgMap;
    }

    // 4. Provoke timer decay if calm
    if (boss.provoked) {
      boss.provokeTimer -= dt;
      if (boss.provokeTimer <= 0 && !anyColonyAttacking) {
        boss.provoked = false;
        boss.biteState = 'idle';
      }
    }

    // 5. Boss movement (stomps slowly through walls, crushing structures under its feet)
    const bStats = bossStats(boss);
    const baseSpeed = Math.max(1.5, S.CFG.sim.bossSpeed || 5.5);
    const gxB = S.clampNum(Math.floor(boss.x), 0, cols - 1);
    const gyB = S.clampNum(Math.floor(boss.y), 0, rows - 1);
    let onWall = false;
    if (S.world.blockGrid && boss.x >= 0 && boss.x < cols && boss.y >= 0 && boss.y < rows) {
      const bIdx = gyB * cols + gxB;
      if (S.world.blockGrid[bIdx] > 0) {
        onWall = true;
        if (boss.provoked) {
          if (!structDmgMap) structDmgMap = new Map();
          structDmgMap.set(bIdx, (structDmgMap.get(bIdx) || 0) + 25.0 * dt);
        }
      }
      // Walking catastrophe: the giant spider crushes ANY structure under its body as it walks,
      // provoked or not — a colony that underestimates it gets flattened. Scaled radius for 5x size.
      const crushR = Math.max(3, Math.floor(bStats.stompR * 0.6));
      const crushDps = bStats.crushDps;
      const gx0 = S.clampNum(gxB - crushR, 0, cols - 1), gx1 = S.clampNum(gxB + crushR, 0, cols - 1);
      const gy0 = S.clampNum(gyB - crushR, 0, rows - 1), gy1 = S.clampNum(gyB + crushR, 0, rows - 1);
      if (!structDmgMap) structDmgMap = new Map();
      for (let yy = gy0; yy <= gy1; yy++) {
        for (let xx = gx0; xx <= gx1; xx++) {
          const ddx = xx - boss.x, ddy = yy - boss.y;
          if (ddx * ddx + ddy * ddy > crushR * crushR) continue;
          const cIdx = yy * cols + xx;
          if (S.world.blockGrid[cIdx] > 0) {
            structDmgMap.set(cIdx, (structDmgMap.get(cIdx) || 0) + crushDps * dt);
          }
        }
      }
    }
    const effSpeed = (boss.biteState === 'windup' ? baseSpeed * 0.2 : baseSpeed) * (onWall ? 0.65 : 1.0);

    // Pick target waypoint
    if (boss.state === 'entering') {
      if (boss.x >= 6 && boss.x <= cols - 6 && boss.y >= 6 && boss.y <= rows - 6) {
        // Once fully on screen: keep crossing straight if this is a crossing spawn,
        // otherwise settle into wandering.
        boss.state = boss.crossing ? 'crossing' : 'wandering';
      }
    } else if (boss.state === 'crossing' && !boss.provoked) {
      // Mostly-straight traverse toward the far side; small wander jitter so it isn't robotic.
      // A provoked spider breaks off crossing and engages its attacker (vengeance branch below).
      boss.wanderTimer -= dt;
      if (boss.wanderTimer <= 0) {
        boss.wanderTimer = 6.0 + Math.random() * 6.0;
        boss.targetX = S.clampNum(boss.targetX + (Math.random() - 0.5) * 10, 6, Math.max(6, cols - 6));
        boss.targetY = S.clampNum(boss.targetY + (Math.random() - 0.5) * 10, 6, Math.max(6, rows - 6));
      }
      const dOut = Math.hypot(boss.targetX - boss.x, boss.targetY - boss.y);
      if (dOut < 8 || boss.x <= 2 || boss.x >= cols - 2 || boss.y <= 2 || boss.y >= rows - 2) {
        boss.state = 'wandering'; // finished crossing — now wander normally
      }
    } else if (boss.provoked) {
      // Retaliation + vengeance: prefer the colony with the HIGHEST grievance (damage dealt to the
      // spider) while its grudge lock is fresh; otherwise fall back to the nest of the colony
      // attacking it, then the nearest ant.
      const lockSec = Math.max(0, S.CFG.sim.bossVengeanceLockSec ?? 30);
      boss.vengeful = false;
      let bestCol = null, bestColD2 = Infinity;
      if (boss.grievances && boss.grievances.size > 0 && S.worldSimTime - boss.lastVengeanceAt <= lockSec) {
        let bestG = 0;
        for (let ci = 0; ci < S.colonies.length; ci++) {
          const c = S.colonies[ci];
          const g = boss.grievances.get(c.id) || 0;
          if (g > bestG) { bestG = g; bestCol = c; }
        }
        if (bestCol) boss.vengeful = true;
      }
      if (!bestCol) {
        for (let ci = 0; ci < S.colonies.length; ci++) {
          const c = S.colonies[ci];
          if (!c._bossAttack) continue;
          const d2 = (c.home.x - boss.x) * (c.home.x - boss.x) + (c.home.y - boss.y) * (c.home.y - boss.y);
          if (d2 < bestColD2) { bestColD2 = d2; bestCol = c; }
        }
      }
      if (bestCol) {
        boss.targetX = bestCol.home.x;
        boss.targetY = bestCol.home.y;
      } else {
        let bestAnt = null, bestD2 = 40 * 40;
        for (let ci = 0; ci < S.colonies.length; ci++) {
          const ants = S.colonies[ci].ants;
          for (let ai = 0; ai < ants.length; ai++) {
            const a = ants[ai];
            if (a._dead || a.hp <= 0) continue;
            const d2 = (a.x - boss.x) * (a.x - boss.x) + (a.y - boss.y) * (a.y - boss.y);
            if (d2 < bestD2) { bestD2 = d2; bestAnt = a; }
          }
        }
        if (bestAnt) {
          boss.targetX = bestAnt.x;
          boss.targetY = bestAnt.y;
        }
      }
    } else {
      boss.wanderTimer -= dt;
      if (boss.wanderTimer <= 0 || Math.hypot(boss.targetX - boss.x, boss.targetY - boss.y) < 4.0) {
        boss.wanderTimer = 8.0 + Math.random() * 8.0;
        boss.targetX = S.clampNum(10 + Math.random() * Math.max(4, cols - 20), 6, Math.max(6, cols - 6));
        boss.targetY = S.clampNum(10 + Math.random() * Math.max(4, rows - 20), 6, Math.max(6, rows - 6));
      }
    }

    const dxT = boss.targetX - boss.x, dyT = boss.targetY - boss.y;
    const distT = Math.hypot(dxT, dyT);
    if (distT > 0.5) {
      const wantA = Math.atan2(dyT, dxT);
      // Crossing spawns hold a near-straight heading; provoked pursuit is slow ("slowly head for the nest")
      // UNLESS it is in a vengeful lock-on — then it turns and moves at full aggression.
      const turnRate = (boss.state === 'crossing' && !boss.provoked) ? 1.2
                     : (boss.provoked && boss.state !== 'crossing') ? (boss.vengeful ? 3.2 : 1.6)
                     : 3.2;
      boss.a += S.wrapAngle(wantA - boss.a) * S.clampNum(turnRate * dt, 0, 1);
      const step = Math.min(distT, effSpeed * dt);
      boss.x += Math.cos(boss.a) * step;
      boss.y += Math.sin(boss.a) * step;
      boss.walkPhase += step * 0.45;
      if (boss.state !== 'entering') {
        // Crossing spiders may exit the far edge (despawn handled below); others stay clamped inside.
        if (boss.state !== 'crossing') {
          boss.x = S.clampNum(boss.x, 3, Math.max(3, cols - 3));
          boss.y = S.clampNum(boss.y, 3, Math.max(3, rows - 3));
        }
      }
    }
    // Crossing spider fully off the far side -> despawn (no food drop; it just left).
    if (boss.state === 'crossing' && (boss.x < -10 || boss.x > cols + 10 || boss.y < -10 || boss.y > rows + 10)) {
      bossState.minis.length = 0;
      bossState.boss = null;
      bossState.cooldown = Math.max(30, S.CFG.sim.bossCooldown || 900);
      dissolveBossAlliance();
      return structDmgMap;
    }

    // 6. Soldiers from attacking colonies deal melee DPS to boss & mini-bosses
    const dmgRate = Math.max(1.0, S.CFG.sim.antDamagePerSec || 6.0);
    const bossMeleeR = 4.5 + Math.max(0.5, S.CFG.sim.engageRadius || 1.5);
    const bossMeleeR2 = bossMeleeR * bossMeleeR;
    const miniMeleeR2 = 2.6 * 2.6;
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const col = S.colonies[ci];
      if (!col._bossAttack) continue;
      const ants = col.ants;
      for (let ai = 0; ai < ants.length; ai++) {
        const a = ants[ai];
        if (a.role !== 'soldier' || a._dead || a.hp <= 0 || a.building) continue;
        if (bossState.boss && bossState.boss.hp > 0) {
          const dx = a.x - bossState.boss.x, dy = a.y - bossState.boss.y;
          if (dx * dx + dy * dy <= bossMeleeR2) {
            applyBossDamage(bossState.boss, dmgRate * dt, col, a);
            if (!bossState.boss) return structDmgMap;
          }
        }
        for (let mi = 0; mi < bossState.minis.length; mi++) {
          const mb = bossState.minis[mi];
          if (mb.hp <= 0) continue;
          const dx = a.x - mb.x, dy = a.y - mb.y;
          if (dx * dx + dy * dy <= miniMeleeR2) {
            applyMiniBossDamage(mb, dmgRate * dt, col, a);
          }
        }
      }
    }
    if (!bossState.boss || bossState.boss.hp <= 0) return structDmgMap;

    // 7. Boss attacks (ONLY when provoked!)
    if (boss.provoked) {
      const stompR = bStats.stompR;
      const stompR2 = stompR * stompR;
      const stompDmg = bStats.stompDmg;
      const stompCd = bStats.stompCd;
      const biteR = bStats.biteR;
      const biteR2 = biteR * biteR;
      const biteDmg = bStats.biteDmg;
      const biteWindup = Math.max(0.25, S.CFG.sim.bossBiteWindup || 1.0);
      const biteCd = bStats.biteCd;

      // Cadence: strikes fire only on their cooldown timers (no proximity-based
      // zeroing — with 5x-scaled radii that fired a stomp+bite every tick). While
      // the grudge lock is fresh (vengeance), clamp the timers to a short fraction
      // for bounded relentless pounding.
      const lockSec = Math.max(0, S.CFG.sim.bossVengeanceLockSec ?? 30);
      const vengeActive = boss.vengeful === true && S.worldSimTime - boss.lastVengeanceAt <= lockSec;
      if (vengeActive) {
        if (boss.stompTimer > stompCd * 0.3) boss.stompTimer = stompCd * 0.3;
        if (boss.biteState === 'idle' && boss.biteTimer > biteCd * 0.3) boss.biteTimer = biteCd * 0.3;
      }

      // 7a. Leg Stomp AoE
      boss.stompTimer = Math.max(0, boss.stompTimer - dt);
      if (boss.stompTimer <= 0) {
        let hitAny = false;
        const affectedCols = new Set();
        for (let ci = 0; ci < S.colonies.length; ci++) {
          const col = S.colonies[ci];
          const ants = col.ants;
          for (let ai = 0; ai < ants.length; ai++) {
            const a = ants[ai];
            if (a._dead || a.hp <= 0) continue;
            const dx = a.x - boss.x, dy = a.y - boss.y;
            const d2 = dx * dx + dy * dy;
            if (d2 <= stompR2) {
              hitAny = true;
              a.hp -= stompDmg;
              a.damageTaken = (a.damageTaken || 0) + stompDmg;
              col.damageTaken = (col.damageTaken || 0) + stompDmg;
              // Knockback radially
              const d = Math.sqrt(d2) || 0.1;
              a.x = S.clampNum(a.x + (dx / d) * 2.5, 1, Math.max(1, cols - 2));
              a.y = S.clampNum(a.y + (dy / d) * 2.5, 1, Math.max(1, rows - 2));
              if (a.hp <= 0) {
                a.hp = 0; a._dead = true;
                col.combatDeaths = (col.combatDeaths || 0) + 1;
              }
              affectedCols.add(col);
            }
          }
        }
        // Structure stomp damage in radius
        if (S.world.blockGrid) {
          const rI = Math.ceil(stompR);
          const gx0 = Math.max(0, Math.floor(boss.x) - rI);
          const gx1 = Math.min(cols - 1, Math.floor(boss.x) + rI);
          const gy0 = Math.max(0, Math.floor(boss.y) - rI);
          const gy1 = Math.min(rows - 1, Math.floor(boss.y) + rI);
          for (let gy = gy0; gy <= gy1; gy++) {
            for (let gx = gx0; gx <= gx1; gx++) {
              const idx = gy * cols + gx;
              const own = S.world.blockGrid[idx];
              if (own === 0) continue;
              const dx = gx + 0.5 - boss.x, dy = gy + 0.5 - boss.y;
              if (dx * dx + dy * dy <= stompR2) {
                hitAny = true;
                if (!structDmgMap) structDmgMap = new Map();
                structDmgMap.set(idx, (structDmgMap.get(idx) || 0) + stompDmg * 2.0);
                if (S.colonies[own - 1]) affectedCols.add(S.colonies[own - 1]);
              }
            }
          }
        }
        if (hitAny) {
          boss.stompCount++;
          boss.stompFxTimer = 0.65;
          boss.stompTimer = stompCd;
          boss.glitchBoost = 0.85;
          for (const col of affectedCols) {
            S.triggerImpactAggro(col, null, boss.x, boss.y);
          }
        }
      }

      // 7b. Arcing Bite (windup -> strike)
      if (boss.biteState === 'windup') {
        boss.biteWindupRemaining -= dt;
        if (boss.biteWindupRemaining <= 0) {
          // Execute sweeping bite strike!
          const affectedCols = new Set();
          const bHitX = S.clampNum(boss.x + Math.cos(boss.biteAngle) * (biteR * 0.6), 1, cols - 1);
          const bHitY = S.clampNum(boss.y + Math.sin(boss.biteAngle) * (biteR * 0.6), 1, rows - 1);
          for (let ci = 0; ci < S.colonies.length; ci++) {
            const col = S.colonies[ci];
            const ants = col.ants;
            for (let ai = 0; ai < ants.length; ai++) {
              const a = ants[ai];
              if (a._dead || a.hp <= 0) continue;
              const dx = a.x - boss.x, dy = a.y - boss.y;
              const d2 = dx * dx + dy * dy;
              if (d2 <= biteR2) {
                const angTo = Math.atan2(dy, dx);
                if (Math.abs(S.wrapAngle(angTo - boss.biteAngle)) <= 0.96) {
                  a.hp -= biteDmg;
                  a.damageTaken = (a.damageTaken || 0) + biteDmg;
                  col.damageTaken = (col.damageTaken || 0) + biteDmg;
                  if (a.hp <= 0) {
                    a.hp = 0; a._dead = true;
                    col.combatDeaths = (col.combatDeaths || 0) + 1;
                  }
                  affectedCols.add(col);
                }
              }
            }
          }
          if (S.world.blockGrid) {
            const rI = Math.ceil(biteR);
            const gx0 = Math.max(0, Math.floor(boss.x) - rI);
            const gx1 = Math.min(cols - 1, Math.floor(boss.x) + rI);
            const gy0 = Math.max(0, Math.floor(boss.y) - rI);
            const gy1 = Math.min(rows - 1, Math.floor(boss.y) + rI);
            for (let gy = gy0; gy <= gy1; gy++) {
              for (let gx = gx0; gx <= gx1; gx++) {
                const idx = gy * cols + gx;
                const own = S.world.blockGrid[idx];
                if (own === 0) continue;
                const dx = gx + 0.5 - boss.x, dy = gy + 0.5 - boss.y;
                if (dx * dx + dy * dy <= biteR2 && Math.abs(S.wrapAngle(Math.atan2(dy, dx) - boss.biteAngle)) <= 0.96) {
                  if (!structDmgMap) structDmgMap = new Map();
                  structDmgMap.set(idx, (structDmgMap.get(idx) || 0) + biteDmg * 1.5);
                  if (S.colonies[own - 1]) affectedCols.add(S.colonies[own - 1]);
                }
              }
            }
          }
          for (const col of affectedCols) {
            S.triggerImpactAggro(col, null, bHitX, bHitY);
          }
          boss.biteCount++;
          boss.biteState = 'strike';
          boss.biteFxTimer = 0.45;
          boss.biteTimer = biteCd;
          boss.glitchBoost = 1.0;
        }
      } else if (boss.biteState === 'strike') {
        if (boss.biteFxTimer <= 0) boss.biteState = 'idle';
      } else {
        boss.biteTimer = Math.max(0, boss.biteTimer - dt);
        if (boss.biteTimer <= 0) {
          let nearA = null, nearD2 = biteR2;
          for (let ci = 0; ci < S.colonies.length; ci++) {
            const ants = S.colonies[ci].ants;
            for (let ai = 0; ai < ants.length; ai++) {
              const a = ants[ai];
              if (a._dead || a.hp <= 0) continue;
              const dx = a.x - boss.x, dy = a.y - boss.y;
              const d2 = dx * dx + dy * dy;
              if (d2 <= nearD2) { nearD2 = d2; nearA = a; }
            }
          }
          if (nearA) {
            boss.biteState = 'windup';
            boss.biteWindupRemaining = biteWindup;
            boss.biteAngle = Math.atan2(nearA.y - boss.y, nearA.x - boss.x);
            boss.a = boss.biteAngle;
          }
        }
      }

      // 7c. Periodic mini-boss spawn while provoked
      boss.miniSpawnTimer -= dt;
      if (boss.miniSpawnTimer <= 0) {
        boss.miniSpawnTimer = 38.0;
        if (bossState.minis.length < 6) spawnMiniBoss(boss, 1);
      }
    }

    // 8. Step mini-boss spiders (provoke-only aggression, stronger than soldiers)
    const miniSpd = Math.max(2.0, S.CFG.sim.miniBossSpeed || 9.0);
    const miniDmg = Math.max(2.0, S.CFG.sim.miniBossDamage || 16.0);
    for (let mi = bossState.minis.length - 1; mi >= 0; mi--) {
      const mb = bossState.minis[mi];
      if (mb.hp <= 0) {
        bossState.minis.splice(mi, 1);
        continue;
      }
      let nearAnt = null, nearCol = null, nearD2 = 16 * 16;
      if (mb.provoked) {
        for (let ci = 0; ci < S.colonies.length; ci++) {
          const col = S.colonies[ci];
          const ants = col.ants;
          for (let ai = 0; ai < ants.length; ai++) {
            const a = ants[ai];
            if (a._dead || a.hp <= 0) continue;
            const d2 = (a.x - mb.x) * (a.x - mb.x) + (a.y - mb.y) * (a.y - mb.y);
            if (d2 < nearD2) { nearD2 = d2; nearAnt = a; nearCol = col; }
          }
        }
      }
      const tx = nearAnt ? nearAnt.x : (boss.x + Math.cos(mb.id * 2.1 + S.worldSimTime * 0.4) * 6.0);
      const ty = nearAnt ? nearAnt.y : (boss.y + Math.sin(mb.id * 2.1 + S.worldSimTime * 0.4) * 6.0);
      const dx = tx - mb.x, dy = ty - mb.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 0.8) {
        mb.a += S.wrapAngle(Math.atan2(dy, dx) - mb.a) * S.clampNum(5.5 * dt, 0, 1);
        const step = Math.min(dist, miniSpd * dt);
        mb.x = S.clampNum(mb.x + Math.cos(mb.a) * step, 2, Math.max(2, cols - 2));
        mb.y = S.clampNum(mb.y + Math.sin(mb.a) * step, 2, Math.max(2, rows - 2));
      }
      if (mb.provoked && nearAnt && nearD2 <= 2.2 * 2.2) {
        const dealt = miniDmg * dt;
        nearAnt.hp -= dealt;
        nearAnt.damageTaken = (nearAnt.damageTaken || 0) + dealt;
        if (nearCol) nearCol.damageTaken = (nearCol.damageTaken || 0) + dealt;
        if (nearAnt.hp <= 0) {
          nearAnt.hp = 0; nearAnt._dead = true;
          if (nearCol) nearCol.combatDeaths = (nearCol.combatDeaths || 0) + 1;
        }
      }
    }

    return structDmgMap;
  }
  S.stepBossSpiderAndAlliances = stepBossSpiderAndAlliances;
})();
