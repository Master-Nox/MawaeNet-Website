/* ==========================================================================
   MawaeNet Sim — genome.js
   Colony lever-genome learning, mutation, hall-of-fame, and archetype classification.
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;
  if (!S || !S.glOk) return;
  /*
   * =========================================================================
   * COLONY LEARNING — PER-COLONY LEVER GENOME + HYBRID (1+1)-ES LEARNING
   * =========================================================================
   * Architecture (chosen over the previous 6-tactic bandit):
   *   Each colony carries col.genome = Float32Array(9) in [0,1] — nine
   *   continuous behavioral levers the colony evolves through its lifetime.
   *   A (1+1)-ES step runs once per ~25 sim-seconds per colony:
   *     1. Windowed fitness ΔF: bounded, normalized terms (pop growth via
   *        tanh of net pop rate, net food rate, combat exchange, nest-HP
   *        retention) summed into [-1,1], plus discrete outcome pulses
   *        (raid end, boss kills, nest damage) added to the current window.
   *     2. Perturb 1-2 random levers by ±sigma; if ΔF improved, keep,
   *        else revert from col.genomePrev. Sigma adapts: raised when the
   *        colony is losing (ants/HP), lowered while winning.
   *   Derived behavior biases (same cached field names as the old bandit)
   *   are recomputed ONLY when the genome changes, so hot paths read cached
   *   floats at O(1). Five new cached floats (trailTrustMult,
   *   forageRangeMult, expansionDriveMult, repairUrgencyMult,
   *   riskToleranceMult) feed the new behavior hooks.
   *   Inheritance: colony splits mutate the parent genome (±0.08/lever);
   *   respawns seed ~70% from a mutated top-fitness genome (living or
   *   hall-of-fame), ~30% fresh random. col.parentId / col.gen track lineage.
   *   Archetype labels (Fortress/Swarm/Siege/Forager/Expansionist/Slayer)
   *   are descriptive-only: nearest prototype by cosine similarity with
   *   hysteresis, never constraining behavior.
   *   Memory: O(colonies * 9) floats. Deterministic per colony, pause-safe
   *   (all timers in worldSimTime). Learning never runs per-ant.
   * =========================================================================
   */
  const LEVER_KEYS = ['aggression', 'defenseInvestment', 'unitMix', 'trailTrust', 'forageRange', 'expansionDrive', 'bossResponse', 'repairUrgency', 'riskTolerance'];
  S.LEVER_KEYS = LEVER_KEYS;
  const K_LEVERS = 9;
  S.K_LEVERS = K_LEVERS;
  // Descriptive archetype prototypes over the 9 levers (read-only labels; never constrain behavior).
  const ARCHETYPES = [
    { name: 'Fortress',     v: [0.15, 0.90, 0.30, 0.55, 0.35, 0.20, 0.30, 0.85, 0.25] },
    { name: 'Swarm',        v: [0.45, 0.25, 0.15, 0.75, 0.65, 0.45, 0.20, 0.25, 0.70] },
    { name: 'Siege',        v: [0.45, 0.45, 0.85, 0.45, 0.35, 0.20, 0.60, 0.40, 0.60] },
    { name: 'Forager',      v: [0.05, 0.20, 0.10, 0.80, 0.95, 0.55, 0.10, 0.20, 0.15] },
    { name: 'Expansionist', v: [0.20, 0.30, 0.35, 0.55, 0.50, 0.95, 0.15, 0.35, 0.40] },
    { name: 'Slayer',       v: [0.90, 0.40, 0.55, 0.35, 0.30, 0.25, 0.85, 0.30, 0.80] }
  ];
  const ARCHETYPE_BALANCED_IDX = 6;

  function genomeRandomFill() {
    const g = new Float32Array(K_LEVERS);
    for (let i = 0; i < K_LEVERS; i++) g[i] = 0.35 + Math.random() * 0.45;
    return g;
  }
  function genomeMutate(src, mag) {
    const g = new Float32Array(K_LEVERS);
    for (let i = 0; i < K_LEVERS; i++) g[i] = S.clampNum(src[i] + (Math.random() * 2 - 1) * mag, 0, 1);
    return g;
  }
  S.genomeMutate = genomeMutate;
  // col.tactics is kept as the biases container (same field names) so the ~6 existing
  // behavior read sites are unchanged; only the derivation (genome -> biases) is new.
  function initColonyGenome(col, inherit, parentId, gen) {
    col.genome = inherit ? new Float32Array(inherit) : genomeRandomFill();
    col.genomePrev = new Float32Array(col.genome);
    col.parentId = (parentId !== undefined && parentId !== null) ? parentId : null;
    col.gen = gen || 0;
    col.fitnessEMA = 0;
    col.tactics = {
      biases: {
        wallBuildMult: 1.0, archerShareMult: 1.0, warriorShareMult: 1.0,
        guardSquadMult: 1.0, raidAggrMult: 1.0, bossRatioMult: 1.0,
        trailTrustMult: 1.0, forageRangeMult: 1.0, expansionDriveMult: 1.0,
        repairUrgencyMult: 1.0, riskToleranceMult: 1.0
      }
    };
    col.learn = {
      sigma: S.clampNum(S.CFG.sim.genomeSigmaStart ?? 0.15, 0.01, 1.0),
      trialActive: false,
      baselineDF: 0,
      baselineEMA: 0,
      windowPulses: 0,
      lastEvalSimTime: S.worldSimTime,
      lastDeliveries: 0,
      lastDamageDealt: 0,
      lastDamageTaken: 0,
      lastCombatDeaths: 0,
      lastNestHp: Math.max(1, S.CFG.sim.nestHp),
      lastDefTurretKills: 0,
      lastDefUnderFire: 0,
      lastDefRaidRepels: 0,
      trials: 0,
      accepted: 0,
      history: [],
      lastDelta: 0,
      lastMutations: []
    };
    recomputeColonyBiases(col);
  }
  S.initColonyGenome = initColonyGenome;
  function recomputeColonyBiases(col) {
    const g = col.genome, b = col.tactics.biases;
    b.wallBuildMult = S.clampNum(0.55 + 1.00 * g[1], 0.55, 1.55);            // defenseInvestment
    b.archerShareMult = S.clampNum(0.60 + 0.85 * g[2], 0.60, 1.45);          // unitMix (high = archers)
    b.warriorShareMult = S.clampNum(0.78 + 0.44 * g[0], 0.78, 1.22);         // aggression
    b.guardSquadMult = S.clampNum(0.65 + 0.75 * g[1], 0.65, 1.40);           // defenseInvestment
    b.raidAggrMult = S.clampNum(0.60 + 0.90 * g[0], 0.60, 1.50);             // aggression -> raid propensity
    b.bossRatioMult = S.clampNum(0.78 + 0.52 * g[6], 0.78, 1.30);            // bossResponse
    // New hooks (cached floats; behavior sites read O(1)):
    b.trailTrustMult = S.clampNum(0.35 + 1.40 * g[3], 0.35, 1.75);           // trailTrust
    b.forageRangeMult = S.clampNum(0.65 + 0.75 * g[4], 0.65, 1.40);          // forageRange
    b.expansionDriveMult = S.clampNum(0.55 + 1.00 * g[5], 0.55, 1.55);       // expansionDrive
    b.repairUrgencyMult = S.clampNum(0.50 + 1.10 * g[7], 0.50, 1.60);        // repairUrgency
    b.riskToleranceMult = S.clampNum(1.45 - 0.75 * g[8], 0.70, 1.45);        // riskTolerance (high = fight longer = lower retreat HP threshold)
    // SMOKE slice 2: genetic smoke preference (smoke_genes). Rides the
    // frozen 9-lever genome — no 10th lever. Derived from riskTolerance (g[8]:
    // high = bold = smoke-tolerant) blended with aggression (g[0]): colonies
    // that fight hard AND don't retreat live in smoke and want to. Cached
    // 0..1; read by getWarriorShare (spawn bias) and stepColonyAnts
    // (movement preference: extra nav relaxation + smoke-seeking drift).
    b.smokeAffinity = S.clampNum(0.7 * g[8] + 0.3 * g[0], 0, 1); // bold (high g[8]) + aggression
  }
  // Discrete outcome hooks (reward sources): add a pulse to the current window's ΔF.
  function recordColonyOutcomePulse(col, reward, reason) {
    if (!S.CFG.sim.tacticsEnabled || !col || !col.genome || !col.learn) return false;
    col.learn.windowPulses += S.clampNum(Number(reward) || 0, -1.5, 1.5);
    return true;
  }
  S.recordColonyOutcomePulse = recordColonyOutcomePulse;
  function colonyPopRate(col) {
    const h = col.popHistory;
    if (!h || h.length < 2) return 0;
    const dt = h[h.length - 1].t - h[0].t;
    if (dt <= 0) return 0;
    return (h[h.length - 1].n - h[0].n) / dt;
  }
  // Hall of fame: (genome, fitnessEMA) of dead colonies, kept for respawn seeding.
  const genomeHallOfFame = [];
  function recordGenomeHallOfFame(col) {
    if (!col || !col.genome) return;
    genomeHallOfFame.push({ genome: new Float32Array(col.genome), fitnessEMA: +(col.fitnessEMA || 0).toFixed(3), name: col.name, color: col.spec ? col.spec.color : null });
    genomeHallOfFame.sort((a, b) => b.fitnessEMA - a.fitnessEMA);
    while (genomeHallOfFame.length > 8) genomeHallOfFame.pop();
  }
  S.recordGenomeHallOfFame = recordGenomeHallOfFame;
  function pickRespawnGenome() {
    // ~70%: mutated top-fitness genome (best living or hall-of-fame); ~30%: fresh random.
    if (Math.random() < 0.70) {
      let bestLiving = null;
      for (let i = 0; i < S.colonies.length; i++) {
        const c = S.colonies[i];
        if (!c.genome) continue;
        if (!bestLiving || (c.fitnessEMA || 0) > (bestLiving.fitnessEMA || 0)) bestLiving = c;
      }
      const hof = genomeHallOfFame.length ? genomeHallOfFame[0] : null;
      let src = null;
      if (bestLiving && hof) src = (bestLiving.fitnessEMA || 0) >= hof.fitnessEMA ? bestLiving.genome : hof.genome;
      else if (bestLiving) src = bestLiving.genome;
      else if (hof) src = hof.genome;
      if (src) {
        return { genome: genomeMutate(src, S.clampNum(S.CFG.sim.genomeSplitMutation ?? 0.08, 0.01, 0.5)), parentId: null };
      }
    }
    return { genome: genomeRandomFill(), parentId: null };
  }
  S.pickRespawnGenome = pickRespawnGenome;
  function stepColonyLearning() {
    if (!S.CFG.sim.tacticsEnabled) return;
    const interval = Math.max(2.0, S.CFG.sim.tacticsEvalInterval ?? 25.0);
    const sigmaBase = S.clampNum(S.CFG.sim.genomeSigmaStart ?? 0.15, 0.01, 1.0);
    const sigmaMin = S.clampNum(S.CFG.sim.genomeSigmaMin ?? 0.02, 0.005, 1.0);
    const sigmaMax = S.clampNum(S.CFG.sim.genomeSigmaMax ?? 0.40, 0.05, 2.0);
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const col = S.colonies[ci];
      const g = col.genome;
      const L = col.learn;
      if (!g || !L) continue;
      if (S.worldSimTime - L.lastEvalSimTime < interval) continue;
      L.lastEvalSimTime = S.worldSimTime;

      // --- 1. Windowed fitness ΔF (bounded terms, sum ~[-1,1]) ---
      const pop = col.ants.length;
      const popRate = colonyPopRate(col);
      const popTerm = Math.tanh(popRate * 0.5);
      const dDelivered = Math.max(0, (col.deliveries || 0) - L.lastDeliveries);
      const foodTerm = S.clampNum(pop > 0 ? dDelivered / (pop * 0.5) : 0, 0, 1);
      const dealtNow = col.damageDealt || 0;
      const takenNow = col.damageTaken || 0;
      const dDealt = Math.max(0, dealtNow - L.lastDamageDealt);
      const dTaken = Math.max(0, takenNow - L.lastDamageTaken);
      const combatTerm = (dDealt + dTaken > 0) ? (dDealt - dTaken) / Math.max(30, dDealt + dTaken) : 0;
      const dNestLost = Math.max(0, L.lastNestHp - col.nestHp);
      const nestTerm = S.clampNum(1 - 2 * dNestLost / Math.max(1, L.lastNestHp), -1, 1);
      let dF = 0.30 * popTerm + 0.30 * foodTerm + 0.25 * S.clampNum(combatTerm, -1, 1) + 0.15 * nestTerm;
      // --- Phase 2.4: OUTCOME-BASED DEFENSE FITNESS (actual in-raid outcomes only;
      // never peacetime wall counts or path length — those would be gameable).
      // Turret-assist kills + raider attrition near nest + raid repels, measured
      // per food spent on defense (raid repels per food spent). Cadenced here.
      if (S.CFG.sim.raidIntel) {
        const ri24 = S.CFG.sim.raidIntel;
        const dTurretKills = Math.max(0, (col._defTurretKills || 0) - (L.lastDefTurretKills || 0));
        const dUnderFire = Math.max(0, (col._defUnderFireDmg || 0) - (L.lastDefUnderFire || 0));
        const dRepels = Math.max(0, (col._defRaidRepels || 0) - (L.lastDefRaidRepels || 0));
        const defTerm = S.clampNum(
          (ri24.defTurretKillWeight !== undefined ? ri24.defTurretKillWeight : 0.55) * Math.min(dTurretKills, 3) / 3 +
          (ri24.defUnderFireWeight !== undefined ? ri24.defUnderFireWeight : 0.45) * Math.min(dUnderFire, 100) / 100 +
          0.35 * Math.min(dRepels, 2) / 2,
          0, 1);
        dF += 0.12 * defTerm;
        L.lastDefTurretKills = col._defTurretKills || 0;
        L.lastDefUnderFire = col._defUnderFireDmg || 0;
        L.lastDefRaidRepels = col._defRaidRepels || 0;
      }
      dF += L.windowPulses;
      L.windowPulses = 0;
      dF = S.clampNum(dF, -1.5, 1.5);
      L.lastDelta = dF;

      // --- 2. (1+1)-ES with alternating baseline/trial windows ---
      // Window N (parent): measure baseline fitness. Window N+1 (trial): measure the
      // mutant launched in window N, then judge it against the baseline. The baseline
      // is a rolling EMA so a saturating colony isn't compared against a stale value.
      if (L.trialActive) {
        // Trial window: judge the mutant against the parent baseline.
        if (dF > L.baselineDF) {
          L.accepted++;
          L.sigma = S.clampNum(L.sigma * 0.92, sigmaMin, sigmaMax);
        } else {
          col.genome = new Float32Array(col.genomePrev);
          recomputeColonyBiases(col);
          L.sigma = S.clampNum(L.sigma * 1.15, sigmaMin, sigmaMax);
        }
        L.trialActive = false;
        // Next window is a baseline window — no new trial launched here.
      } else {
        // Parent window: update rolling baseline, then launch a trial for the next window.
        L.baselineEMA = L.baselineEMA * 0.5 + dF * 0.5;
        L.baselineDF = L.baselineEMA;
        col.genomePrev = new Float32Array(col.genome);
        const nMut = 1 + ((Math.random() < 0.5) ? 1 : 0);
        const mutIdx = [];
        for (let m = 0; m < nMut; m++) {
          const idx = (Math.random() * K_LEVERS) | 0;
          if (mutIdx.indexOf(idx) === -1) mutIdx.push(idx);
        }
        const deltas = [];
        for (let m = 0; m < mutIdx.length; m++) {
          const i = mutIdx[m];
          const d = (Math.random() < 0.5 ? -1 : 1) * L.sigma * (0.5 + Math.random() * 0.5);
          const nv = S.clampNum(col.genome[i] + d, 0, 1);
          deltas.push({ i, lever: LEVER_KEYS[i], d: +(nv - col.genome[i]).toFixed(4), t: +S.worldSimTime.toFixed(1) });
          col.genome[i] = nv;
        }
        recomputeColonyBiases(col);
        L.trialActive = true;
        L.trials++;
        L.lastMutations = deltas;
        if (L.lastMutations.length > 6) L.lastMutations = L.lastMutations.slice(-6);
      }

      // Sigma adaptation: losing (ants/HP) raises sigma, winning lowers it.
      const dDeaths = Math.max(0, (col.combatDeaths || 0) - L.lastCombatDeaths);
      const losing = (dDeaths >= 2 || col.nestHp < L.lastNestHp - 10 || popRate < -0.05);
      if (losing) L.sigma = S.clampNum(L.sigma * 1.18, sigmaMin, sigmaMax);
      else if (dF > L.baselineDF) L.sigma = S.clampNum(L.sigma * 0.90, sigmaMin, sigmaMax);
      else L.sigma = S.clampNum(L.sigma + (sigmaBase - L.sigma) * 0.10, sigmaMin, sigmaMax);

      // --- bookkeeping ---
      L.history.push(+dF.toFixed(3));
      if (L.history.length > 24) L.history.shift();
      col.fitnessEMA = +(col.fitnessEMA * 0.7 + dF * 0.3).toFixed(4);
      L.lastDeliveries = col.deliveries || 0;
      L.lastDamageDealt = dealtNow;
      L.lastDamageTaken = takenNow;
      L.lastCombatDeaths = col.combatDeaths || 0;
      L.lastNestHp = col.nestHp;
    }
  }
  S.stepColonyLearning = stepColonyLearning;
  // Descriptive archetype labels: cosine similarity to prototypes, hysteresis margin +0.08.
  function genomeArchetypeIdx(col) {
    if (!col || !col.genome) return -1;
    const g = col.genome;
    let norm = 0;
    for (let i = 0; i < K_LEVERS; i++) norm += g[i] * g[i];
    norm = Math.sqrt(norm);
    if (norm < 1e-6) return -1;
    const simOf = (v) => {
      let dot = 0, pn = 0;
      for (let i = 0; i < K_LEVERS; i++) { dot += g[i] * v[i]; pn += v[i] * v[i]; }
      return dot / (norm * Math.sqrt(pn));
    };
    let best = 0, bestSim = -Infinity;
    for (let a = 0; a < ARCHETYPES.length; a++) {
      const s = simOf(ARCHETYPES[a].v);
      if (s > bestSim) { bestSim = s; best = a; }
    }
    if (bestSim < 0.72) return ARCHETYPE_BALANCED_IDX;
    const cur = col._archetypeIdx;
    if (typeof cur === 'number' && cur >= 0 && cur < ARCHETYPES.length && cur !== best) {
      if (bestSim < simOf(ARCHETYPES[cur].v) + 0.08) return cur;
    }
    col._archetypeIdx = best;
    return best;
  }
  S.genomeArchetypeIdx = genomeArchetypeIdx;
  function archetypeLabel(idx) {
    if (idx === null || idx === undefined || idx < 0) return null;
    if (idx >= ARCHETYPES.length) return 'Balanced';
    return ARCHETYPES[idx].name;
  }
  S.archetypeLabel = archetypeLabel;
  // Nest shader index (0..5 prototype, 6 = Balanced -> shader clamps to 5) — contract unchanged.
  function dominantTacticIdx(col) {
    return genomeArchetypeIdx(col);
  }
  S.dominantTacticIdx = dominantTacticIdx;

  /*
   * =========================================================================
   * WORKSTREAM A — TECH CORE (docs/tech-tree-spec.md §0-§3)
   * =========================================================================
   * col.tech = { unlocked: Set<string>, researching: {id,progress}|null, researchPts }
   * Research economy: the Research Lab (a DEFAULT building, auto-placed at colony
   * start — not a tech-tree node) converts
   * food surplus into a shared point pool; ONE node is researched at a time and
   * completes when the pool covers the escalating cost. AI tech choice runs on
   * the ES cadence (score = branchAffinity(genome) + pressureBonus + noise) so
   * selection pressure steers colonies into genome-fitting tech paths. Split
   * inheritance drops the deepest node; respawns seed catch-up nodes. All
   * updates on the coarse stepColonyLearning cadence (no hot-path cost).
   *
   * BLOCK PLACEMENT (structures.js) — no edit made. The lab is a block-grid
   * cell placed through the existing S.placeBlockCell/S.canPlaceBlock API
   * (guarded: only if those are present) with a lab-cell marker recorded in
   * col.tech.labCell; other workstreams can gate special behavior on that.
   * =========================================================================
   */
  // === HOOK: WORKSTREAM B/C/D ===
  // Tech-core integration points (documented for parallel workstreams):
  //   - stealResearchPoints(victim, amount)      — raid-intel: raiders siphon the lab pool
  //   - isTechUnlocked / canResearchTech / techCostOf / techProgressOf — structures/units gates
  //   - col.tech.labCell                          — structures: the auto-placed Research Lab cell
  //   - techStealDiscountFor(victim)              — raid-intel: +discount on victim's unlocked nodes
  //   - stepColonyTechTick(col, dt)               — per-tick economy/research accrual

  function techEnabled() {
    return !!(S.CFG && S.CFG.sim && S.CFG.sim.techEnabled !== false && S.TECH_NODES && S.TECH_BY_ID);
  }

  function initTechState(col) {
    if (!col) return null;
    col.tech = {
      unlocked: new Set(),
      researching: null,
      researchPts: 0,
      unlockedAt: {},
      labCell: null,
      foodSpent: 0,
      _lastSteal: -1e9
    };
    return col.tech;
  }

  function ensureTechState(col) {
    if (!col) return null;
    if (!col.tech) initTechState(col);
    else if (!col.tech.unlocked) {
      col.tech.unlocked = new Set();
      col.tech.unlockedAt = {};
      col.tech.labCell = null;
      col.tech.foodSpent = 0;
      col.tech._lastSteal = -1e9;
    }
    return col.tech;
  }

  // Inheritance: the child keeps the parent's unlocked set, dropping nodes
  // proportional to the fragment's size (a 5-cell fragment should not carry a
  // 200-cell colony's full tech stack). Drop order: deepest first, then most
  // recently unlocked. `keepCount` (optional) caps how many nodes survive.
  function inheritTechFrom(parentTech, keepCount) {
    if (!parentTech) return null;
    const ids = [];
    parentTech.unlocked.forEach((id) => ids.push(id));
    // Sort by depth desc, then unlockedAt desc (deepest/newest dropped first).
    ids.sort((a, b) => {
      const na = S.TECH_BY_ID[a], nb = S.TECH_BY_ID[b];
      const da = na ? (na.depth | 0) : 0, db = nb ? (nb.depth | 0) : 0;
      if (db !== da) return db - da;
      const pa = parentTech.unlockedAt ? (parentTech.unlockedAt[a] || 0) : 0;
      const pb = parentTech.unlockedAt ? (parentTech.unlockedAt[b] || 0) : 0;
      return pb - pa;
    });
    let dropN = 1; // always drop at least the deepest node
    if (keepCount !== undefined && keepCount !== null) {
      dropN = Math.max(1, ids.length - Math.max(1, keepCount | 0));
    }
    if (dropN >= ids.length) dropN = ids.length - 1;
    // Drop the FIRST dropN entries (deepest, since the list is sorted desc).
    ids.splice(0, dropN);
    const unlocked = new Set();
    const unlockedAt = {};
    for (let i = 0; i < ids.length; i++) {
      unlocked.add(ids[i]);
      unlockedAt[ids[i]] = 0;
    }
    return { unlocked, researching: null, researchPts: 0, unlockedAt, labCell: null, foodSpent: 0, _lastSteal: -1e9 };
  }

  // Respawn catch-up seeding lives in raid-intel.js (S.seedRespawnTech — the
  // load-order winner); this file only calls it from the spawnRespawnedColony
  // wrapper below.

  function isTechUnlocked(col, nodeId) {
    if (!col || !col.tech || !nodeId) return false;
    if (!col.tech.unlocked.has(nodeId)) return false;
    // Physical-presence gate (2026-12-17): structure techs only ACT while the
    // colony still holds at least one live instance of that structure. When a
    // colony is broken up and loses its turrets/watchtowers/etc., the tech goes
    // inert automatically instead of keeping stale gates on.
    if (typeof S.techPhysicallyHeld === 'function') {
      try { if (!S.techPhysicallyHeld(col, nodeId)) return false; } catch (_) { return true; }
    }
    return true;
  }
  S.isTechUnlocked = isTechUnlocked;

  function techPrereqsMet(col, node) {
    if (!node || !node.prereq) return true;
    // Research-only gate: prereqs are satisfied by the RESEARCH unlock flag
    // (col.tech.unlocked), never by physical presence. Physical-presence
    // gating (isTechUnlocked / techPhysicallyHeld) remains where EFFECTS are
    // gated (turret fire, unit spawns, structures) — NOT here. This keeps the
    // research tree deadlock-free (e.g. fort_maze never blocks on a live
    // watchtower; smoke_branch chains never block on live emitters).
    for (let i = 0; i < node.prereq.length; i++) {
      if (!col.tech.unlocked.has(node.prereq[i])) return false;
    }
    return true;
  }

  function canResearchTech(col, nodeId) {
    if (!techEnabled() || !col || !col.tech) return false;
    const node = S.TECH_BY_ID[nodeId];
    if (!node) return false;
    if (col.tech.unlocked.has(nodeId)) return false;
    if (!techPrereqsMet(col, node)) return false;
    return true;
  }
  S.canResearchTech = canResearchTech;

  // Cost escalates with total unlocked: base * (1 + 0.20 * unlocked.size).
  function techDepthOf(nodeId) {
    const n = S.TECH_BY_ID[nodeId];
    return n ? (n.depth | 0) : 0;
  }
  S.techDepthOf = techDepthOf;

  function techCostOf(col, nodeId) {
    if (!col || !col.tech) return 0;
    const node = S.TECH_BY_ID[nodeId];
    if (!node) return 0;
    const base = Number(S.CFG.sim.techCost && S.CFG.sim.techCost[nodeId]) || 0;
    const scale = 1 + (S.CFG.sim.techCostScale ?? 0.20) * col.tech.unlocked.size;
    // Blueprint-steal catch-up (lead merge): after a raid steals the colony's
    // tech, its already-unlocked nodes get a temporary discount so it can
    // recover. Guarded: no-op until raid-intel sets the window.
    let disc = 1;
    if (typeof S.techStealDiscountFor === 'function') {
      try { disc = S.techStealDiscountFor(col); } catch (_) { disc = 1; }
    }
    return base * scale * disc;
  }
  S.techCostOf = techCostOf;

  function techProgressOf(col, nodeId) {
    if (!col || !col.tech) return 0;
    const r = col.tech.researching;
    if (!r || r.id !== nodeId) return 0;
    return S.clampNum(r.progress, 0, 1);
  }

  function beginResearch(col, nodeId, force = false) {
    if (!canResearchTech(col, nodeId)) return false;
    // One node at a time: re-targeting is refused unless forced (AI re-evaluation).
    if (col.tech.researching && !force) return false;
    col.tech.researching = { id: nodeId, progress: 0 };
    return true;
  }

  function completeResearch(col) {
    const t = col.tech;
    const r = t.researching;
    if (!r) return false;
    const node = S.TECH_BY_ID[r.id];
    t.unlocked.add(r.id);
    t.unlockedAt[r.id] = S.worldSimTime;
    t.researching = null;
    if (typeof S.recordColonyOutcomePulse === 'function') {
      S.recordColonyOutcomePulse(col, 0.12, 'tech_unlock_' + r.id);
    }
    return !!node;
  }

  // ---- Research economy --------------------------------------------------
  // The lab converts food SPENT BY LAB-ASSIGNED WORKERS into points, on the
  // COARSE cadence only (dt = the stepColonyLearning interval). THROTTLE per
  // spec §2: only convert when foodBank > foodPerAnt * techReserveAnts. A small
  // margin keeps the conversion bounded so a single spend can't drop the bank
  // below the reserve. Points accrue at researchFoodRate per food unit spent.
  // NOTE: under the DEFAULT tight food economy (bank peaks ~45 vs reserve 33)
  // the throttle fires rarely; raise foodPerAnt or lower techReserveAnts to see
  // steady accrual. The mechanism is verified with a forced-surplus test.
  function stepColonyTechEconomy(col, dt) {
    const t = ensureTechState(col);
    if (!t || dt <= 0) return;
    const pop = col.ants.length;
    // Workers assigned to research: steady share of the workforce.
    const staffing = Math.min(pop, Math.max(1, Math.round(pop * 0.18)));
    if (staffing <= 0) return;
    const foodPerAnt = Math.max(1, S.CFG.sim.foodPerAnt || 11);
    const reserve = (S.CFG.sim.techReserveAnts ?? 3) * foodPerAnt;
    const margin = S.CFG.sim.techReserveMargin ?? 8;
    if (col.foodBank <= reserve) return; // spec §2 throttle: no surplus headroom
    const surplus = col.foodBank - reserve;
    const rate = Math.min(S.CFG.sim.techMaxSpendPerSec ?? 0.6, surplus * (S.CFG.sim.techSpendRate ?? 0.02));
    if (rate <= 0) return;
    // Catch-up: respawned colonies below the world median tech count research faster.
    let mult = 1;
    if (S.CFG.sim.techRespawnSpeedMult) {
      const counts = [];
      for (let i = 0; i < S.colonies.length; i++) {
        const ct = S.colonies[i].tech;
        if (!ct) continue;
        counts.push(ct.unlocked.size);
      }
      if (counts.length) {
        counts.sort((a, b) => a - b);
        const median = counts[(counts.length / 2) | 0];
        if (t.unlocked.size < median) mult = S.CFG.sim.techRespawnSpeedMult;
      }
    }
    // Spend is bounded so the bank can't fall below reserve (margin optional).
    const spend = Math.min(rate * dt, surplus - (margin > 0 ? Math.min(margin, surplus) : 0));
    if (spend <= 0) return;
    col.foodBank = Math.max(0, col.foodBank - spend);
    t.foodSpent += spend;
    // Points accrue into the SHARED POOL (raidable). Progress is driven by the
    // pool in stepColonyTechResearch (accumulate-then-spend), so the pool is
    // never fully drained into progress — unspent points stay stealable.
    t.researchPts += spend * (S.CFG.sim.researchFoodRate ?? 0.05) * mult;
  }

  // Research progress is accumulate-then-spend: the pool grows in the economy,
  // progress = pool / cost (display), and when the pool covers the cost the node
  // unlocks and the cost is spent from the pool. This keeps unspent points in the
  // pool (raidable via stealResearchPoints) instead of draining them to 0.
  function stepColonyTechResearch(col, dt) {
    const t = ensureTechState(col);
    if (!t || dt <= 0) return;
    const r = t.researching;
    if (!r) return;
    const node = S.TECH_BY_ID[r.id];
    const cost = node ? techCostOf(col, r.id) : 0;
    if (cost <= 0) { completeResearch(col); return; }
    // Progress reflects how much of the cost the pool has saved up.
    r.progress = S.clampNum(t.researchPts / cost, 0, 1);
    if (t.researchPts >= cost) {
      t.researchPts -= cost; // spend the pool on the unlocked node
      completeResearch(col);
    }
  }

  // ---- AI tech choice (genome-coupled + pressure-driven) ------------------
  function techBranchAffinity(col, branch) {
    if (!col || !col.genome) return 0.5;
    const g = col.genome;
    // Existing levers only: defenseInvestment->fort, aggression+bossResponse->proj,
    // expansionDrive->brood, forageRange/repairUrgency/trailTrust->myco,
    // riskTolerance/aggression->smoke (bold + aggressive = smoke-tolerant).
    if (branch === 'fort') return g[1];
    // proj: aggression-led, with a bossResponse term — boss-fighters are
    // offensive (slayer niche), so proj tech rewards colonies that hunt bosses.
    if (branch === 'proj') return (g[0] + 0.3 * g[6]) / 1.3;
    if (branch === 'brood') return g[5];
    if (branch === 'smoke') return g[8]; // smoke: bold (high riskTolerance = fights in smoke)
    // myco: forageRange / repairUrgency / trailTrust — trailTrust fits the
    // foraging/network niche (swarm trails weave through farmed networks).
    return (g[4] + g[7] + g[3]) / 3;
  }

  function techPressureBonus(col, node) {
    if (!col || !node) return 0;
    let bonus = 0;
    // Recently raided -> fort / myco_vault. colLastAttacker is written by
    // raid-intel (damage attribution); fall back to raidState if present.
    let lastHit = -1e9;
    if (S.colLastAttacker && S.colLastAttacker.has(col.id)) {
      const rec = S.colLastAttacker.get(col.id);
      if (rec && rec.attackerId !== col.id) lastHit = rec.at;
    }
    if (col.raidState) lastHit = Math.max(lastHit, S.worldSimTime - 30);
    const recentRaidHit = (S.worldSimTime - lastHit) < 60;
    if (recentRaidHit) {
      if (node.branch === 'fort') bonus += 0.4;
      if (node.id === 'myco_vault') bonus += 0.4;
    }
    // High pop + surplus food -> proj / brood.
    const pop = col.ants.length;
    const foodPerAnt = Math.max(1, S.CFG.sim.foodPerAnt || 11);
    const surplus = col.foodBank > foodPerAnt * (pop + (S.CFG.sim.techReserveAnts ?? 3));
    if (pop >= 60 && surplus) {
      if (node.branch === 'proj') bonus += 0.3;
      if (node.branch === 'brood') bonus += 0.3;
    }
    // Local smoke pressure -> smoke branch. Sample smoke density at the nest
    // and lab (strictly local, Rule 2). Colonies living in smoke get a research
    // push toward smoke tech, mirroring the raid->fort / pop->proj patterns.
    if (node.branch === 'smoke' && typeof S.smokeAt === 'function') {
      const t = col.tech;
      let maxSmoke = S.smokeAt(col.home.x, col.home.y);
      if (t && t.labCell) {
        const lx = (t.labCell % S.world.cols) + 0.5;
        const ly = ((t.labCell / S.world.cols) | 0) + 0.5;
        maxSmoke = Math.max(maxSmoke, S.smokeAt(lx, ly));
      }
      if (maxSmoke > 0.5 * (S.CFG.sim.obstacleThreshold || 0.35)) bonus += 0.35;
    }
    // Farming pressure -> myco branch. Colonies that farm heavily (many farms
    // or a big food bank) get a research push toward myco tech, mirroring the
    // raid->fort / pop+surplus->proj / smoke-density->smoke patterns. Farm
    // count and foodBank are colony-local state (Rule 2).
    if (node.branch === 'myco') {
      const farmCount = (typeof S.countColonyFarmsAndPending === 'function')
        ? S.countColonyFarmsAndPending(col) : 0;
      if (farmCount >= 3 || col.foodBank > foodPerAnt * (pop + 6)) bonus += 0.3;
    }
    return bonus;
  }

  // Depth-completion drive: gentle nudge toward deeper nodes so a colony with
  // high branch affinity commits to one chain instead of ping-ponging between
  // same-depth siblings (e.g. fort Maze vs Reinforced, both depth 2). Weight is
  // a config knob (S.CFG.sim.techDepthWeight, default 0.12); the term spans
  // ~0..DEPTH_WEIGHT, so branch affinity (0-1) and pressure (up to ~0.4) still
  // dominate — depth is a tie-breaker, not the driver. MAX_DEPTH is derived from
  // the deepest declared node, so it tracks TECH_NODES automatically.
  function techDepthBonus(node) {
    if (!node) return 0;
    const w = Number(S.CFG.sim.techDepthWeight);
    const weight = Number.isFinite(w) ? w : 0.12;
    if (weight <= 0) return 0;
    let maxDepth = 1;
    for (let i = 0; i < S.TECH_NODES.length; i++) {
      const d = S.TECH_NODES[i].depth | 0;
      if (d > maxDepth) maxDepth = d;
    }
    return weight * ((node.depth | 0) / maxDepth);
  }

  function pickTechChoice(col) {
    const t = ensureTechState(col);
    if (!t) return null;
    let bestId = null, bestScore = -Infinity;
    for (let i = 0; i < S.TECH_NODES.length; i++) {
      const n = S.TECH_NODES[i];
      if (!canResearchTech(col, n.id)) continue;
      // Prereq awareness: a node whose prereqs are PARTIALLY met (some unlocked,
      // some not) gets a small boost so the AI keeps pushing toward deep nodes
      // instead of bouncing between shallow ones. Fully-met prereqs (the common
      // case for canResearchTech) get no bonus — they're already eligible.
      let prereqBonus = 0;
      if (n.prereq && n.prereq.length) {
        let met = 0;
        for (let pi = 0; pi < n.prereq.length; pi++) {
          if (t.unlocked.has(n.prereq[pi])) met++;
        }
        if (met > 0 && met < n.prereq.length) prereqBonus += 0.15; // partially-met: keep pushing
      }
      const score = techBranchAffinity(col, n.branch)
        + techPressureBonus(col, n)
        + prereqBonus
        + techDepthBonus(n)
        + Math.random() * (S.CFG.sim.techChoiceNoise ?? 0.06);
      if (score > bestScore) { bestScore = score; bestId = n.id; }
    }
    return bestId;
  }

  // Coarse cadence entry point: pick/continue the colony's research target.
  function stepColonyTech(col) {
    if (!techEnabled()) return;
    const t = ensureTechState(col);
    if (!t) return;
    // Lazy lab placement: at creation the tendril network may not exist yet, so
    // retry on the coarse cadence until a tendril cell is available (t=0 works).
    if (t.labCell === null && S.worldSimTime - (t.lastLabTry || -1e9) > 5) {
      t.lastLabTry = S.worldSimTime;
      try { placeResearchLab(col); } catch (_) {}
    }
    if (!t.researching) {
      const id = pickTechChoice(col);
      if (id) beginResearch(col, id);
    }
  }

  // Per-tick economy/research accrual (called on the coarse cadence).
  function stepColonyTechTick(col, dt) {
    if (!techEnabled()) return;
    stepColonyTechEconomy(col, dt);
    stepColonyTechResearch(col, dt);
  }

  // ---- Raid hook: steal unspent research points ---------------------------
  // Raiders steal stealFraction of the victim's unspent points; the victim's
  // already-unlocked nodes get a +discount (blueprint stealing / catch-up).
  function stealResearchPoints(victim, amount) {
    if (!victim || !victim.tech) return 0;
    const t = victim.tech;
    const avail = Math.max(0, t.researchPts);
    const want = Math.max(0, Number(amount) || 0);
    const stolen = Math.min(avail, want);
    if (stolen > 0) {
      t.researchPts -= stolen;
      t._lastSteal = S.worldSimTime;
    }
    return stolen;
  }
  S.stealResearchPoints = stealResearchPoints;

  // Blueprint-steal discount: fraction off the victim's already-unlocked nodes.
  function techStealDiscountFor(victim) {
    if (!victim || !victim.tech) return 1;
    // Raid-intel window (lead merge): the discount only applies during the
    // catch-up window set by applyBlueprintDiscount after a lab steal.
    if (victim._blueprintDiscountUntil !== undefined &&
        S.worldSimTime < victim._blueprintDiscountUntil &&
        victim._blueprintDiscount !== undefined) {
      return victim._blueprintDiscount;
    }
    return 1;
  }
  S.techStealDiscountFor = techStealDiscountFor;

  // ---- Research Lab auto-placement (colony start) -------------------------
  // Places the lab ~techLabDist cells from home via the existing block-
  // placement API (guarded). Records col.tech.labCell. No edit to
  // structures.js — uses S.canPlaceBlock / S.placeBlockCell.
  function placeResearchLab(col) {
    const t = ensureTechState(col);
    if (!t || !S.world || !S.world.blockGrid) return false;
    if (t.labCell !== null && t.labCell !== undefined) return true; // already placed
    const cols = S.world.cols, rows = S.world.rows;
    if (!cols || !rows) return false;
    const hx = Math.round(col.home.x), hy = Math.round(col.home.y);
    const want = S.CFG.sim.techLabDist ?? 6;
    // Prefer a tendril direction: pick the tip furthest from home (a real
    // tendril), then walk along that bearing to the target distance. This puts
    // the lab on a tendril as the spec asks.
    let dirX = 0, dirY = 0, foundDir = false;
    if (Array.isArray(col.tendrilTips) && col.tendrilTips.length) {
      let best = null, bestD = -1;
      for (let i = 0; i < col.tendrilTips.length; i++) {
        const tip = col.tendrilTips[i];
        const d = Math.hypot((tip.x || 0) - col.home.x, (tip.y || 0) - col.home.y);
        if (d > bestD) { bestD = d; best = tip; }
      }
      if (best) {
        const dx = (best.x || 0) - col.home.x, dy = (best.y || 0) - col.home.y;
        const len = Math.hypot(dx, dy);
        if (len > 0.5) { dirX = dx / len; dirY = dy / len; foundDir = true; }
      }
    }
    if (!foundDir) { dirX = 1; dirY = 0; } // fallback: +x bearing
    // Walk along the tendril direction to the target distance; place the first
    // free placeable cell found (a seed place bypasses adjacency requirements).
    const retries = Math.max(1, S.CFG.sim.techLabMaxRetries ?? 8);
    for (let step = 0; step < retries; step++) {
      const rad = Math.max(2, want + step);
      const cx = Math.round(hx + dirX * rad);
      const cy = Math.round(hy + dirY * rad);
      if (cx < 1 || cx >= cols - 1 || cy < 1 || cy >= rows - 1) continue;
      // Adjacency: a free tendril needs >=1 same-colony neighbor UNLESS it is a
      // seed place (seedColonyBlocks-style), which bypasses adjacency. We place
      // with isSeed=true so the lab lands cleanly on an otherwise-empty tendril.
      if (typeof S.placeBlockCell === 'function' && S.placeBlockCell(col, cx, cy, true, 0)) {
        t.labCell = cy * cols + cx;
        return true;
      }
    }
    // Last resort: any free cell near home via canPlaceBlock (if available).
    if (typeof S.canPlaceBlock === 'function') {
      for (let k = 0; k < 12; k++) {
        const ang = (k / 12) * Math.PI * 2;
        const rad = Math.max(2, want);
        const cx = Math.round(hx + Math.cos(ang) * rad);
        const cy = Math.round(hy + Math.sin(ang) * rad);
        if (cx < 1 || cx >= cols - 1 || cy < 1 || cy >= rows - 1) continue;
        if (S.canPlaceBlock(col, cx, cy, 0) && S.placeBlockCell(col, cx, cy, true, 0)) {
          t.labCell = cy * cols + cx;
          return true;
        }
      }
    }
    return false;
  }

  // Wire inheritance + respawn seeding + lab placement into colony creation
  // without editing world.js/structures.js:
  //  - tech STATE is initialized in initColonyGenome (always called by the real
  //    createColony), so even the internal (non-S.createColony) paths are covered.
  //  - the LAB CELL is placed when the colony's blocks are seeded (createColony
  //    post-step via S.createColony wrapper) or lazily on first use.
  const _origInitColonyGenome = S.initColonyGenome;
  S.initColonyGenome = function (col, inherit, parentId, gen) {
    _origInitColonyGenome(col, inherit, parentId, gen);
    // Inheritance fires for split children (colony-split passes the parent's
    // mutated genome) AND respawns seeded from the hall of fame (parentId set).
    // Distinguish via col.parentId (set by initColonyGenome for splits) vs the
    // respawn path (parentId is a hall-of-fame entry id, not a live colony id).
    const parent = (parentId !== null && parentId !== undefined)
      ? S.colonies.find((c) => c.id === parentId)
      : null;
    if (parent && parent.tech && parent.id !== col.id) {
      // Size-proportional inheritance: keepCount comes from col._techKeepCount,
      // set by the split path from the fragment's block count (a small fragment
      // keeps fewer nodes). Fallback: drop just the deepest node.
      const keep = (col._techKeepCount !== undefined && col._techKeepCount !== null) ? col._techKeepCount : undefined;
      const inherited = inheritTechFrom(parent.tech, keep);
      if (inherited) { col.tech = inherited; col._techKeepCount = null; return; }
    }
    initTechState(col);
  };

  // Respawn catch-up seeding: wrap spawnRespawnedColony. The respawn genome is
  // picked from the hall of fame (parentId is a hall entry, not a live colony),
  // so initColonyGenome already ran initTechState; we add catch-up nodes here.
  const _origSpawnRespawnedColony = S.spawnRespawnedColony;
  if (typeof _origSpawnRespawnedColony === 'function') {
    S.spawnRespawnedColony = function () {
      const before = S.colonies.length;
      const ok = _origSpawnRespawnedColony();
      if (ok && S.colonies.length > before) {
        const fresh = S.colonies[S.colonies.length - 1];
        // Anti-snowball respawn seeding (lead merge): S.seedRespawnTech is the
        // raid-intel.js implementation (riEnabled-guarded, no-op when the tech
        // engine is off). Call it exactly once — no double-seeding.
        if (typeof S.seedRespawnTech === 'function') { try { S.seedRespawnTech(fresh); } catch (_) {} }
        try { placeResearchLab(fresh); } catch (_) {}
      }
      return ok;
    };
  }

  // Lab auto-placement on colony start: wrap createColony so the lab is placed
  // right after the colony's blocks are seeded. This covers every call site that
  // goes through S.createColony (splits, user placement, respawn). Internal
  // resize-time creation is covered by the lazy retry in ensureTechState users.
  const _origCreateColony = S.createColony;
  if (typeof _origCreateColony === 'function') {
    S.createColony = function (spec, index, skipSeed, genomeInherit, parentId, gen) {
      const col = _origCreateColony(spec, index, skipSeed, genomeInherit, parentId, gen);
      try { placeResearchLab(col); } catch (_) { /* never break colony creation */ }
      return col;
    };
  }

  // Drive the coarse tech step from the ES cadence (stepColonyLearning).
  const _origStepColonyLearning = S.stepColonyLearning;
  if (typeof _origStepColonyLearning === 'function') {
    S.stepColonyLearning = function () {
      _origStepColonyLearning();
      if (!techEnabled()) return;
      const interval = Math.max(2.0, S.CFG.sim.tacticsEvalInterval ?? 25.0);
      for (let i = 0; i < S.colonies.length; i++) {
        const col = S.colonies[i];
        const t = ensureTechState(col);
        if (!t) continue;
        if (typeof t.lastTickSim !== 'number') t.lastTickSim = -1e9;
        if (S.worldSimTime - t.lastTickSim < interval) continue;
        const dt = Math.min(interval * 1.5, S.worldSimTime - t.lastTickSim);
        t.lastTickSim = S.worldSimTime;
        stepColonyTechEconomy(col, dt);
        stepColonyTechResearch(col, dt);
        stepColonyTech(col); // picks a target only when idle
      }
    };
  }
})();
