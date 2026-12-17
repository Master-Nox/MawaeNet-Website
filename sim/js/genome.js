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
})();
