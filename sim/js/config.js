/* ==========================================================================
   MawaeNet Sim — config.js
   Simulation & rendering configuration (CFG) and shader/sim capacity constants.
   ========================================================================== */
(() => {
  'use strict';
  const S = (window.SIM = window.SIM || {});

  // ---------------------------------------------------------------- config
  const CFG = {
    waveColor: '#e3256b',      // razzmatazz
    backgroundColor: '#150411',// near-black with a red cast
    palette: null,             // optional exact-color array (max 8)
    colorNum: 4,               // quantization levels when no palette
    pixelSize: 6,              // CSS px per dither cell — chunky low-res look

    waveSpeed: 0.012,          // drift speed of the smoke clouds (slow)
    waveFrequency: 2.6,        // octave growth per fBm level
    waveAmplitude: 0.32,       // octave amplitude falloff
    scale: 1.6,                // zoom of the noise field
    contrast: 1.05,
    brightness: -0.5,          // negative = mostly dark background, smoke clouds form walls

    mouseEffect: 'none',       // flashlight disabled — the whole scene is always visible
    mouseRadius: 0.35,         // light radius in normalized viewport units
    mouseStrength: 0.6,
    trail: 0.7,                // 0 = dot follows cursor, 1 = long comet tail
    clickRipple: false,        // pulse removed — clicks/drag paint persistent smoke instead
    drawSmokeGain: 0.95,       // how much density a brush dab adds to the ink layer
    intro: true,               // radial reveal on load
    maxDpr: 2,                 // cap device-pixel-ratio for perf

    // --- shared world / obstacle sim settings -----------------------------
    sim: {
      cellSize: 8,             // CSS px per sim grid cell (independent of pixelSize)
      foodColor: '#4d7a3f',    // dull green food blobs
      foodCount: 9,            // initial shared food sources (scaled by screen area; better spatial spread)
      foodAreaRefW: 1280,      // reference viewport width for food-count scaling
      foodAreaRefH: 720,       // reference viewport height for food-count scaling
      foodAmount: 220,         // trips before a food source depletes
      foodRegrow: 6.5,         // food units/sim-sec regrown per active food node up to maxAmount
      foodRespawnDelay: 24,    // sim seconds before a depleted natural food source respawns elsewhere
      naturalFoodLifeMin: 60,  // min sim-sec lifetime of a naturally-spawned food node before it withers
      naturalFoodLifeMax: 180, // max sim-sec lifetime (randomized per node); spawner/farm food is exempt
      naturalFoodWitherFade: 6,// sim-sec shrink/fade animation before a withered node is removed
      pherGain: 0.85,          // pheromone contribution to smoke field
      pherUploadEvery: 2,      // upload pheromone texture every N frames
      simSpeed: 1.0,           // global time multiplier (sim + smoke drift)
      antOpacity: 1.0,         // ant unit opacity (1 = full, 0 = hidden); UI slider-antOpacity
      smokeCacheStride: 4,     // coarse smoke eval grid stride in sim cells
      obstacleThreshold: 0.62, // raw pattern density above which smoke acts as a wall
      obstacleSenseDist: 5,    // lookahead distance in sim cells for smoke walls
      obstacleStrength: 7.5,   // steering repulsion strength away from dense smoke
      // Smoke-Trail Adaptation (smoke_trails): per-colony bias read in
      // stepColonyAnts — higher threshold + weaker repulsion = navigate smoke easier
      smokeNavThresholdMult: 1.5,
      smokeNavStrengthMult: 0.55,
      // --- SMOKE slice 2 (read from CFG.sim.*) ---
      // Smoke Blight (smoke_blight): enemy ants inside dense smoke lose HP.
      // Colony-symmetric: only enemies of colonies that researched the node are
      // checked (raw smoke density via smokeAt, no ownerVal wall exemption —
      // blight applies to any ant in dense foreign smoke, visible via pulse).
      smokeBlightDps: 3.0,         // HP/sec lost by blighted ants (scaled by density over threshold)
      smokeBlightDensityGain: 2.2, // multiplier on (density - threshold) for damage scaling
      smokeBlightCadence: 0.5,     // sim seconds between blight ticks (coarse cadence)
      smokeBlightPulseHold: 0.9,   // seconds a blighted ant keeps its visual pulse after last tick
      // Smoke Genes (smoke_genes): genetic smoke preference. Rides the frozen
      // 9-lever genome via col.tactics.biases.smokeAffinity (derived in genome.js
      // from the riskTolerance + aggression levers, no 10th lever). Spawn bias:
      // colonies with affinity > 0 spawn extra smoke-tolerant warriors; movement:
      // ants of such colonies turn toward denser smoke (repulsion flipped) and
      // treat smoke as far more passable terrain.
      smokeGeneAffinitySpawnBonus: 0.35, // max warrior-share boost at affinity 1
      smokeGeneNavMult: 0.75,     // extra nav-threshold relaxation multiplier at affinity 1
      brushRadiusCells: 3,     // compact brush radius (~5 ants across)
      inkAdvection: 6,         // how strongly the flow field drags drawn smoke
      foodPerAnt: 10,          // food units a delivery must cover to spawn one ant
      maxAntsPerColony: 1500, // soft cap per colony; units beyond this are not spawned, pushing colonies toward infrastructure/research
      antLifeMean: 140,        // mean ant lifespan in sim seconds
      antLifeSpread: 0.45,     // ±45% uniform spread around antLifeMean
      unitHpCostMultMax: 3.0,  // clamp on cost-proportional HP scaling (hpMult = clamp(cost/foodPerAnt, 1, max))
      unitLifeCostMultMax: 2.5,// clamp on cost-proportional lifespan scaling (lifeMult = clamp(cost/foodPerAnt, 1, max))
      colonyRespawnDelay: 12,  // sim seconds to wait before respawning a dead colony
      respawnColonyCap: 5,     // max existing colonies for automatic dead-colony respawn (>5 skips scheduling/firing)
      wallFlow: 0.32,          // wall deflection warp strength in uv units
      wallFadeFloor: 0.12,     // ambient smoke floor multiplier near/behind walls
      eraseRegrow: 0.012,      // native smoke regrowth rate/sec in erased zones
      blockHp: 50,             // HP per colony tendril/block (summed into colony health pool)
      hubHp: 100,              // HP per colony hub cell (kind 3; food drop-off point)
      gateHp: 105,             // HP per colony-exclusive gate cell (kind 2; hardened vs wall's 50)
      blockCostFood: 10,       // banked food units spent to place one colony tendril/hub cell
      wallCostFood: 5,         // banked food units spent to place one ant-built wall
      gateCostFood: 16,        // banked food units spent to place one colony-exclusive gate
      wallDecayRate: 0.04,     // HP lost per sim second for ant-built walls (~21min untended at 50 HP)
      neutralWallDecay: 0.02,  // HP lost per sim second for neutral/abandoned walls & gates (~half wallDecayRate)
      gateDecayRate: 0.08,     // HP lost per sim second for colony gates (~22min untended at 105 HP)
      wallSmokeShield: 0.35,   // smoke damage multiplier for blocks/gates orthogonally adjacent to own wall
      wallSmokePressureThresh: 0.56, // ambient/ink smoke threshold near nest that biases building toward walls
      blockBuildCooldown: 3.4, // sim seconds between tendril/hub/gate placements per colony
      wallBuildCooldown: 3.2,  // sim seconds between perimeter wall placements per colony
      wallRingRadius: 11,      // default perimeter wall circle radius in sim cells around colony home
      farmWallEnabled: true,   // extend the defensive perimeter with a walled enclosure around exposed farms (capability only; gates keep farms tending)
      maxGatesPerColony: 999,  // cap removed; balance via gate food cost (16/built)
      blockMaxDist: 14,        // legacy max build radius in sim cells from colony home (gates/compat)
      networkMaxDist: 60,      // max slime-mold network reach in sim cells from colony home
      branchChance: 0.30,      // per tendril placement chance to spawn a side branch tip
      maxTendrils: 999,        // cap removed; balance via tendril food cost (10/cell)
      hubSpacing: 18,          // distance in sim cells from origin hub to form a new hub
      maxHubs: 999,            // cap removed; balance via hub food cost + hub spacing
      wallMaxDist: 28,         // max wall build radius in sim cells from colony home (detached fortifications fallback)
      blockSmokeDelay: 3.5,    // continuous dense-smoke seconds before a block takes damage
      blockHpDecay: 5.0,       // HP lost per sim second under sustained dense smoke
      blockDamageInkThreshold: 0.35, // drawn-ink density above which a block accumulates damage exposure
      claimRadius: 10,         // sim cells: an ant of colony C within this distance of a wall claims it
      wallClaimRegenPerSec: 2.0, // HP/sim-s passive regen on claimed walls when a colony ant is near
      wallHealRegenPerSec: 5.0,  // HP/sim-s healed on claimed walls while a healer is nearby
      splitterAnts: 24,        // starter ants spawned when a disconnected component mutates
      splitMinFragmentCells: 4, // fragments below this size never become colonies (absorbed as neutral blocks)
      neutralClaimWorkTime: 3.0, // seconds a worker must physically work a neutral cell before claiming it
      warEnabled: true,        // enable ant-vs-ant combat, colony aggression & structure/nest sieges
      warriorShare: 0.32,      // max fraction of colony ants designated as soldiers (rest remain civilian workers)
      antMaxHp: 32,            // starting & max HP per ant
      engageRadius: 1.5,       // sim cells: ant-vs-ant melee combat & group clustering radius
      antDamagePerSec: 7.0,    // HP/sim-s base soldier DPS per contact front
      groupDpsCap: 24.0,       // HP/sim-s base cap per contact pair (scales with relative force advantage up to 1.90x)
      groupAdvScale: 0.35,     // log2(effS / enemyEffS) DPS multiplier coefficient for larger force
      groupAdvMax: 1.90,       // max relative-force DPS multiplier per contact pair
      antHpRegen: 0.6,         // HP/sim-s regenerated per member when out of contact and colony foodBank > 0
      defendRadius: 10.0,      // sim cells outside own ring/home within which soldiers detect & engage enemies
      aggroDetectRadius: 8.0,  // legacy knob retained for contract compatibility
      aggroWindow: 20.0,       // sim seconds: duration of defensive aggression window without enemy contact
      aggroCooldown: 20.0,     // legacy alias for aggroWindow
      chaseTimeout: 4.0,       // sim seconds: drop evading target if no close contact (<= 1.0 cell)
      targetCooldown: 8.0,     // sim seconds: per-ant cooldown before re-acquiring a dropped target
      structureAttackRadius: 1.2, // sim cells: enemy soldier distance to damage enemy wall/gate/block
      structureDamagePerSec: 4.5, // HP/sim-s dealt per attacking enemy soldier to an enemy structure
      nestHp: 240,             // colony nest core HP; reaching 0 transfers capital to surviving hub or kills colony
      maxCapitalTransfers: 999, // cap removed; balance via nest cost/HP (was hard 2)
      nestDpsCap: 20.0,        // HP/sim-s cap on incoming nest core siege DPS regardless of attacker count
      nestHpRegen: 0.8,        // HP/sim-s nest core regen when no enemy soldier within nestRegenSafeRadius and foodBank > 0
      nestRegenSafeRadius: 8.0,// sim cells around home that must be free of enemy soldiers for nest regen
      nestAttackRadius: 2.0,   // sim cells: enemy soldier distance to damage enemy nest core
      starveInvasionEnabled: true, // starving colonies dispatch soldiers to raid food from rich colonies
      starveBankThreshold: 9,      // foodBank threshold (just below foodPerAnt) below which a declining colony is starving
      raidTargetThreshold: 22,     // min target colony (foodBank + nearby food nodes) to be worth raiding
      raidDuration: 55.0,          // sim seconds: max duration of a starvation raid
      raidCooldown: 120.0,         // sim seconds: per-colony cooldown after a raid ends before another can start
      raidRingPeriod: 3.2,         // sim seconds: period of the raid pulse ring emitted from a raider's nest (FEATURE 4a)
      raidGracePeriod: 0,          // removed (0): new colonies have no raid grace period; readiness gate prevents insta-raids
      raidBankReserve: 0.85,       // surplus food-bank multiplier required above population needs before raiding
      raidArmyReadiness: 0.50,     // min fraction of maxSoldiers (warriorShare cap) ready to march for a raid
      raidStarveArmyMin: 0.3,      // min fraction of maxSoldiers required even for survival/starvation raids
      starterFoodBank: 28,         // initial foodBank for newly spawned colonies (prevents instant raid; allows early tech trickle)
      raidCarry: 6,                // max food units a raider can steal per trip
      exitDeposit: 22,             // exit pheromone deposit/s when leaving base/hubs (lower than return trail)
      exitEvaporate: 0.20,         // exit pheromone evaporation rate/s
      exitDiffusion: 0.06,         // exit pheromone diffusion rate
      alarmDeposit: 180,           // alarm pheromone pulse on combat damage or enemy soldier sight
      alarmEvaporate: 0.14,        // alarm pheromone evaporation rate/s
      alarmDiffusion: 0.08,        // alarm pheromone diffusion rate
      alarmSenseRadius: 4.0,       // sim cells: distance at which seeing an enemy soldier triggers alarm
      alarmCooldown: 5.0,          // sim seconds: per-ant cooldown between alarm depositions
      alarmRallyRadius: 10.0,      // sim cells: soldiers within this distance of an alarm cell rally toward it
      alarmRepelWeight: 0.48,      // worker steering avoidance weight against alarm pheromone
      wallDemolishChance: 0.75,    // probability to demolish own wall blocking a needed gate slot
      demolishTime: 2.0,           // sim seconds of builder work to demolish an own wall cell (no food cost)
      // --- Branch & hub fortifications (ample-food defense) ---
      ampleFoodThreshold: 20,      // min foodBank to build satellite hub rings & branch walls (Phase 1: was 40, above the ~18 foodBank colonies actually reach — outer fortification never unlocked)
      hubWallRadius: 4,            // radius in sim cells of satellite hub wall circles (3-4)
      branchWallSpacing: 5,        // min spacing in sim cells between branch wall shelters along tendrils
      maxBranchWalls: 999,         // cap removed; balance via branch-wall spacing
      // --- Food-node contention & fighting ---
      foodContentionWindow: 10.0,  // sim seconds window for tracking multi-colony food-node users
      foodContentionBackoff: 15.0, // sim seconds workers back off a contested node after a death there
      foodContentionRadius: 6.5,   // sim cells around a food node for death attribution & worker back-off
      // --- Trail-guard warriors (reverse-trail patrols) ---
      guardSquadSize: 7,           // target soldiers per colony assigned to reverse-trail food-node guard duty
      guardReevalInterval: 20.0,   // sim seconds between guard target node re-evaluations
      guardNodeRadius: 4.5,        // sim cells from food node to enter guard mode
      guardMaxPathDist: 65.0,      // max distance from home for reverse-trail patrol
      // --- Aggression meter & raid escalation ---
      aggressionGain: 0.12,        // aggression added when enemy soldier kills own ant near a food node
      aggressionGainContested: 0.08, // aggression added when own ant dies at a contested food node
      aggressionGainEpisode: 0.05, // aggression added to each side when a contention episode ends with deaths
      aggressionDecay: 0.0025,     // passive aggression decay per sim second
      raidAggrMin: 0.42,           // minimum aggression to initiate non-starvation raid against rich target
      raidAggrBonus: 45,           // foodBank threshold bonus scaled by aggression
      // --- Food-node skirmish escalation ---
      skirmishDrawRadius: 15.0,    // sim cells from an escalating contested food node to draw nearby idle soldiers
      skirmishWindow: 60.0,        // sim seconds window for repeated clashes at a food node to escalate skirmish mode
      skirmishExpiry: 30.0,        // sim seconds without further clashes before node skirmish mode expires
      skirmishMinClashes: 2,       // repeated clashes within skirmishWindow required to escalate a node skirmish
      // --- Warrior chase leash ---
      chaseLeashRadius: 18.0,      // sim cells from chaseOrigin before a chasing soldier disengages
      enemyHomeSafeRadius: 12.0,   // sim cells around enemy colony home/hubs that non-raiding soldiers won't chase into
      // --- Distributed warrior defense (personal radius, spacing & call-for-help) ---
      personalAggroRadius: 5.0,    // sim cells: each soldier's own enemy detection/engagement radius
      warriorSpacing: 2.5,         // sim cells: desired separation between same-colony soldiers
      warriorSpacingWeight: 2.6,   // steering weight for warrior separation force
      helpCallRadius: 12.0,        // sim cells: radius within which nearby soldiers respond to a HELP signal
      helpFollowTime: 8.0,         // sim seconds: max duration a soldier follows a HELP signal
      helpDeposit: 200,            // HELP pheromone pulse deposited on soldier damage or enemy kill
      helpEvaporate: 0.16,         // HELP pheromone evaporation rate/s
      helpDiffusion: 0.06,         // HELP pheromone diffusion rate
      // --- Intelligent contextual wall placement ---
      wallThreatSmokeThresh: 0.58, // smoke density on windward side of structures triggering threat-facing walls
      wallThreatInkThresh: 0.25,   // drawn ink density on windward side triggering threat-facing walls
      // --- Healer caste ---
      healerShare: 0.09,           // target fraction of colony ants designated as healers (separate from warriorShare)
      healRadius: 4.0,             // sim cells: range within which a healer heals allied ants/nest/structures
      antHealPerSec: 6.5,          // HP/sim-s restored to damaged allied ant (strong sustain, below 7.0 soldier DPS)
      nestHealPerSec: 3.5,         // HP/sim-s restored to colony nest core up to maxNestHp
      structHealPerSec: 5.0,       // HP/sim-s restored to damaged own walls/gates/hubs/tendrils
      healFoodCostPerHp: 0.05,     // foodBank units consumed per HP healed
      healFoodReserve: 6.0,        // min foodBank reserve below which healers stop healing (prevents starvation drain)
      healerFleeRadius: 6.0,       // sim cells: healers flee enemies within this radius (non-combatant)
      healerSeekRadius: 24.0,      // sim cells: max distance a healer seeks wounded allies or damaged structures
      convertTime: 4.0,            // sim seconds a healer must remain adjacent to a neutral wall/gate to convert it
      convertFoodCost: 12,         // foodBank units spent by colony to convert a neutral wall/gate
      convertRestoreHpFrac: 0.75,  // converted neutral wall/gate HP restored to at least 75% of max HP
      // --- Unified pheromone map & foreign trail-avoidance steering ---
      trailAvoidThreshold: 0.5,    // normalized combined foreign-colony pheromone density above which ants steer away
      trailAvoidWeight: 1.5,       // soft steering penalty weight against dense foreign trails (0 = disabled; never a hard wall)
      trailAvoidNormScale: 16.0,   // raw combined pheromone units corresponding to 1.0 normalized density
      // --- Archer ant caste (costly ranged acid siege unit) ---
      archerShare: 0.09,           // target fraction of colony ants designated as archers (separate from warrior/healer)
      archerFoodCost: 20,          // foodBank units spent to spawn one archer (2x worker foodPerAnt)
      archerRange: 10.5,           // sim cells: ranged acid firing distance
      archerKiteDist: 4.5,         // sim cells: flee/kite distance when enemy closes in
      archerDamage: 11.0,          // HP burst per acid hit against ants/spiders (~7.6 DPS)
      archerCooldown: 1.45,        // sim seconds between acid shots
      archerStructMult: 2.2,       // bonus multiplier vs enemy walls/gates/hubs/tendrils (24.2 HP/hit; preserves saboteur niche)
      archerProjSpeed: 22.0,       // sim cells/s acid projectile travel speed
      archerSplashRadius: 1.3,     // sim cells: impact splash radius for ant hits
      // --- Rare boss spider event & temporary alliances ---
      bossSpiderEnabled: true,     // allow rare off-screen giant glitch spider boss events
      bossSpawnWindow: 420.0,      // sim seconds (~7 min) between natural spawn rolls
      bossSpawnChance: 0.35,       // probability per spawn window
      bossCooldown: 660.0,         // sim seconds (~11 min) cooldown after boss death/despawn
      bossHp: 2400,                // giant spider base HP pool (scaled by viewport; challenging fight w/ losses, beatable)
      bossSpeed: 4.8,              // sim cells/s movement speed (melee swarm can surround it)
      bossStompRadius: 5.5,        // sim cells: leg stomp AoE radius
      bossStompDamage: 6.5,        // HP dealt to ants on leg stomp (wounds melee swarm; 3-5 stomps to kill)
      bossStompCooldown: 7.5,      // sim seconds between leg stomps when provoked (2.25s under vengeance clamp)
      bossBiteRange: 8.5,          // sim cells: arcing bite reach
      bossBiteWindup: 1.1,         // sim seconds: telegraphed wind-up before strike
      bossBiteDamage: 11.5,        // HP dealt to ants in bite arc (lethal to weakened ants, never one-shots full HP)
      bossBiteCooldown: 9.0,       // sim seconds between arcing bites when provoked (2.7s+windup under vengeance)
      bossCrushDps: 28.0,          // HP/s dealt to structures directly under the giant spider
      bossScaleBaselineArea: 180.0 * 100.0, // world area (cols*rows) of baseline ~1440x800 viewport
      bossScaleMin: 0.85,          // clamp on world-area scaling factor
      bossScaleMax: 1.75,          // upper clamp prevents 1440p/4K spider AoE & damage from becoming colony-wipers
      bossVengeanceLockSec: 22.0,  // sim seconds the vengeance target lock persists without fresh grievance
      miniBossHp: 220,             // mini-boss spider HP (~7x a 32-HP soldier; 6 threshold spawns stay manageable)
      miniBossDamage: 10.0,        // mini-boss melee DPS (> soldier 7.0 DPS)
      miniBossSpeed: 8.5,          // mini-boss movement speed (sim cells/s)
      bossFoodDrop: 1800,          // total food units dropped across nodes on boss death (legacy compat; now drops black seed)
      bossAttackStrengthRatio: 0.30, // colony (or alliance) soldier+archer HP >= ratio * boss.hp to attack (avoids tiny-colony suicide, rewards alliances)
      // --- Colony genome learning (9-lever ES + inheritance) ---
      tacticsEnabled: true,        // enable per-colony genome learning & derived behavioral biases
      tacticsLearningRate: 0.18,   // ES sigma adaptation base (raises when losing, lowers when winning)
      tacticsEvalInterval: 20.0,   // sim seconds per fitness-evaluation & tech-economy cadence
      tacticsMinWeight: 0.35,      // unused (kept for config compat)
      tacticsMaxWeight: 2.50,      // unused (kept for config compat)
      genomeSigmaStart: 0.15,      // initial per-lever perturbation size for the (1+1)-ES
      genomeSigmaMin: 0.02,        // lower clamp on adaptive ES sigma
      genomeSigmaMax: 0.40,        // upper clamp on adaptive ES sigma
      genomeSplitMutation: 0.08,   // per-lever mutation magnitude on colony split inheritance
      // --- Natural seed spawners, loose seeds & ant-built farms ---
      spawnerFoodRate: 6.5,        // food units/sim-sec grown by each natural spawner into its food blob (parity with foodRegrow)
      spawnerRegrowDelay: 20.0,    // sim seconds before a depleted spawner sprouts a fresh food blob
      seedPickupChance: 0.018,     // chance per harvest near a natural spawner to pick up a normal seed instead of food
      seedPickupCooldown: 15.0,    // sim seconds per spawner between natural seed yields
      maxFarmsPerColony: 999,      // cap removed; balance via farm seed cost + spacing
      farmFoodPerSec: 2.4,         // steady food units/sim-sec produced into a normal farm's local harvestable pool
      farmPoolMax: 60,             // max food units stored in a normal farm's local pool
      farmHp: 75,                  // max HP of a normal farm (chewable by enemy soldiers, gives time to defend)
      farmTendInterval: 45.0,      // sim seconds a normal farm stays at 100% productivity before neglect decay
      farmWitherTime: 120.0,       // sim seconds untended before a normal farm withers and dies
      farmTendRadius: 3.0,         // sim cells within which a worker tends a farm
      farmTendDuration: 2.0,       // sim seconds of worker tending to fully refresh a farm
      farmRepairPerTend: 15.0,     // HP restored to a damaged farm when tended (food-free repair instinct)
      farmPlantTime: 2.5,          // sim seconds for a builder to plant a banked seed into a farm
      farmSizeW: 4,               // farm footprint width in sim cells (rectangular plot, larger = sprawl)
      farmSizeH: 3,               // farm footprint height in sim cells
      farmMinSpacing: 9.0,        // min center-to-center distance between farms (their own little structures)
      farmSpacingFromSpawner: 6.0,// min center distance farm <-> natural spawner
      // --- Special black seed (boss spider drop) & black farm ---
      // Note: farms.js scales black farm stats by (w-1)*(h-1)/12 = 0.5x footprint, so base values are sized accordingly.
      blackFarmFoodPerSec: 5.5,    // base rate -> 2.75 pool units/s * 2x blackFoodValue = 5.5 effective food/s (>2x normal farm)
      blackFoodValue: 2.0,         // food units delivered per 1 unit harvested from a black farm (nutritious 2x value)
      blackFarmPoolMax: 120,       // base cap -> 60 actual pool units (120 effective food value)
      blackFarmHp: 150,            // base HP -> 75 actual HP (matches normal farm durability instead of half)
      blackFarmTendInterval: 28.0, // requires more frequent tending than normal farm (45s) without instant neglect
      blackFarmWitherTime: 85.0,   // faster withering under neglect than normal farm (120s)
      // --- Protect cores & farms intelligence ---
      farmGuardRadius: 8.0,        // sim cells: enemy within this distance of an owned farm triggers LOCAL farm-defense aggro
      farmGuardAggroRange: 22.0,   // sim cells: max distance from threatened farm for own soldiers to locally converge (no telepathy)
      farmRaidWeightNormal: 2.2,   // raid target priority weight for enemy normal farms
      farmRaidWeightBlack: 5.0,    // highest raid target priority weight for enemy black farms
      // --- Tunneling through ant-built walls (foragers/workers only) ---
      tunnelPerCellTime: 0.8,      // sim seconds to tunnel through one ant-wall cell
      tunnelDamagePerCell: 12.5,   // HP removed per chew cycle (fixed; 50-HP wall dies after 4 cycles)
      tunnelDetourRatio: 1.5,      // if a detour is <= this x straight-line, go around instead of tunneling
      ownWallTunnelPenalty: 8.0,   // cost multiplier for chewing the colony's OWN walls (heavily discouraged default)
      tunnelSenseR: 26.0,          // sim cells: wall search radius around a blocked forager
      // --- WORKSTREAM A: tech tree (node registry lives in TECH_NODES below) ---
      techEnabled: true,           // master switch for the tech system
      researchFoodRate: 0.16,      // researchPts gained per food unit spent by lab-assigned workers (~6.25 food/pt)
      techReserveAnts: 1.5,        // conversion throttle: surplus must exceed foodPerAnt * 1.5 (= 15 food; protects starving colonies)
      techReserveMargin: 3,        // extra food units above reserve kept unspent (effective floor = 18 food; healthy colonies actively research)
      techSpendRate: 0.035,        // share of surplus food converted to research points per step (rate = min(maxSpendPerSec, surplus * techSpendRate))
      techMaxSpendPerSec: 1.0,     // cap on food units/s converted into research points (~9.6 pts/sim-min at cap)
      techCostScale: 0.14,         // node cost escalation: baseCost * (1 + techCostScale * unlocked.size)
      techStealFraction: 0.30,     // raiders steal this fraction of the victim's unspent researchPts
      techStealDiscount: 0.50,     // victim's already-unlocked nodes get this discount when a raider siphons its lab
      techRespawnSpeedMult: 2.0,   // respawn catch-up: research conversion multiplier while unlocked count < world median
      techLabDist: 6,              // sim cells from home for the auto-placed research lab at colony start
      techLabMaxRetries: 8,        // outward search steps before giving up on a lab placement
      techChoiceNoise: 0.06,       // small random jitter added to AI tech-choice scores (tie-break diversity)
      techDepthWeight: 0.12,       // AI tech-choice depth nudge: DEPTH_WEIGHT * (node.depth / MAX_DEPTH); tie-breaker toward deeper chain nodes (affinity/pressure stay dominant)
      techCost: {
        // FORTIFICATION
        fort_watchtower: 10, fort_reinforced: 14, fort_traps: 18, fort_turret: 24,
        fort_maze: 14, fort_oneway: 18, fort_decoy: 22,
        // PROJECTION
        proj_sappers: 10, proj_saboteur: 16, proj_mortar: 24, proj_breach: 26,
        proj_pillage: 14, proj_bosshunter: 20,
        // SMOKE (own branch)
        smoke_spore: 18, smoke_stack: 20, smoke_trails: 16, smoke_sight: 18,
        smoke_blight: 18, smoke_genes: 14, smoke_search: 20,
        // BROOD
        brood_scout: 10, brood_leader: 16, brood_bodyguard: 20, brood_broodmother: 18, brood_nursery: 22,
        // MYCO (myco_lab is a default building, not a tree node — no cost entry)
        myco_farmnet: 16, myco_overclock: 22,
        myco_vault: 14, myco_traplab: 18, myco_pherotrails: 18
      },
      // --- Raid intelligence (workstream D): two-stage targeting, defense reward, baffle mazes ---
      raidIntel: {
        enabled: true,             // master switch for the raid-intel layer
        // --- proj_mortar: forward-deploy cadence while a raid is active ---
        raidMortarInterval: 5.0,    // sim seconds between mortar deployment attempts
        // --- Stage 2 objective scoring (spec §6) ---
        objValueFarm: 1.0,         // base value: outer_farm objective
        objValueLab: 1.5,          // base value: research_lab objective
        objValueCore: 2.2,         // base value: core_nest objective (deepest = most valuable)
        objDepthBonusCore: 0.5,    // extra bonus applied scaled by confidence to deep objectives
        objDepthBonusLab: 0.25,
        objDepthBonusFarm: 0.0,
        objExposurePerCell: 0.02,  // wall-and-turret exposure penalty per distance unit (cell->home)
        objExposureMax: 1.2,       // clamp on total exposure penalty
        objTurretExposure: 0.5,    // penalty when enemy turrets (future fort_turret cells) are near the objective
        aggressionLeverMin: 0.6,   // clamp on col.tactics.biases.raidAggrMult
        aggressionLeverMax: 1.5,
        strengthMinRatio: 0.0,     // no-op guard: attacker strength floor for the log2 ratio
        // --- Defense reward fix + scaling (spec §6) ---
        pulseAttackSuccess: 0.55,  // single attacker success pulse (was double-pulsed 0.55+0.30)
        pulseAttackFail: 0.40,     // single attacker failure pulse (NEGATIVE; was -0.40 + +0.25 double)
        pulseSurviveBase: 0.20,    // survived_raid floor regardless of mobilized strength
        pulseSurviveScale: 0.80,   // scaled by clamp(mobilizedHp/defenderStrengthAtStart, 0, 1.5)
        pulseNestLoss: 0.55,       // NEGATIVE pulse when a raid costs the defender >15% nest HP (was +0.45/+0.35)
        pulseNestHpFrac: 0.85,     // survived when nestHp >= maxNestHp * this (else nest-loss pulse)
        pulseCap: 1.5,             // hard clamp inside recordColonyOutcomePulse too
        // --- Proactive peacetime baffle mazes (spec §5) ---
        baffleEnabled: true,
        baffleMinLen: 3,           // shortest baffle wing length (cells)
        baffleMaxLen: 5,           // longest baffle wing length (cells)
        baffleOffsetMin: 2,        // cells in front of the anchor (turret/gate) where the wing starts
        baffleOffsetMax: 4,
        baffleBuildInterval: 18.0, // sim seconds between baffle placement attempts per colony
        baffleMaxPerColony: 12,    // max live baffle cells placed per colony (O(1) tracked on col; Phase 3: raised 8->12 to allow deeper multi-tier wings within the liveness-correct cap)
        baffleTurretMuzzleR: 2.0,  // cells: wing cells must stay >= this from every own turret/gate anchor
        baffleCorridorKeep: 2.0,   // cells: corridor in front of an anchor LOS cone kept clear of wings
        // --- Phase 3: interior multi-tier baffles (deeper maze expressiveness) ---
        baffleDeepEnabled: true,   // master switch: deeper interior wings anchored across owned territory
        baffleDeepOffsetMin: 4,    // cells OUTSIDE the anchor (threat side) where a deep wing starts
        baffleDeepOffsetMax: 10,   // longest deep offset; wings stay inside wallMaxDist of home
        baffleDeepChance: 0.55,    // probability an attempt builds a deep wing instead of a ring-hugging one
        baffleMinLenDeep: 4,       // shortest deep wing length (cells)
        baffleMaxLenDeep: 7,       // longest deep wing length (cells)
        baffleCorridorClearR: 3,   // cells: foraging corridor radius kept free of baffles around food/farm/nest/hub cells
        // --- Wall-hugging raid steering (spec §5) ---
        wallHugEnabled: true,
        wallHugMaxTime: 3.5,       // sim seconds of tangent slide before a raider gives up and chews
        wallHugProbeDist: 2.5,     // cells ahead per tangent probe
        wallHugChewFrac: 0.85,     // high-HP wall threshold: fort_reinforced (kind 4/5) or block HP >= this * blockHp
        // --- Own-wall tunnel ban (spec §5) ---
        ownWallTunnelBan: true,    // workers never tunnel their own colony's maze/reinforced walls
        // --- Phase 2.1: routing preference over chewing (raiders prefer corridors) ---
        corridorDetourMult: 2.2,   // detour up to this many x straight-line is still preferred over chewing a wall
        chewExposureR: 9.0,        // turret aggro bonus radius around wall-chewing raiders
        // --- Phase 2.2: reward-vs-depth raid targeting (replaces flat easiest-target) ---
        rewardDepthEnabled: true,  // master switch for the reward-vs-depth objective scorer
        objValuePerFoodCore: 0.05, // prize value per food unit available at the objective (core: victim foodBank)
        objValuePerFoodFarm: 0.02, // prize value per food unit available at the objective (farm: pool)
        objFarmPrizeCap: 1.4,      // cap on farm prize (shallow targets stay shallow; depth prize comes from the core)
        objCorePrizeCap: 2.0,      // cap on core prize (a huge bank cannot make a weak raid suicidal)
        objPathWeight: 0.10,       // penalty per cell of effective path depth
        objBreachCost: 0.35,       // penalty per wall/gate cell assumed along the path (chew time + turret exposure)
        objTurretNearPenalty: 0.6, // penalty per enemy turret inside turretAggroR of the objective
        objTurretAggroR: 14.0,     // radius used to count turrets near the objective
        objMinPrizeRatio: 0.30,    // weak raids (confidence below this) score deep prizes with an extra penalty
        objDeepSkipCore: 3.5,      // extra penalty on the core prize when confidence < objMinPrizeRatio
        objDeepSkipLab: 1.5,       // extra penalty on the lab prize when confidence < objMinPrizeRatio
        objConfWeight: 1.0,        // how strongly confidence amplifies the depth-prize balance (legacy objDepthBonus)
        // --- Phase 2.3: mid-raid LOCAL per-ant re-evaluation (no colony broadcast) ---
        raidReevalEnabled: true,   // master switch for per-ant mid-raid re-evaluation
        raidReevalInterval: 6.0,   // sim seconds between per-ant re-evaluation ticks (cadenced, O(1) per ant)
        raidReevalHpFrac: 0.22,    // abort when own HP falls below this fraction of max (no carrying)
        raidReevalCarryHpFrac: 0.12, // abort threshold when carrying loot
        raidReevalTimeFrac: 0.75,  // abort when elapsed raid time exceeds this fraction of raid duration
        // --- Phase 2.4: outcome-based defense fitness (genome window deltas) ---
        defTurretKillWeight: 0.55, // fitness delta per turret-attributed kill
        defUnderFireWeight: 0.45,  // fitness delta per 100 damage raiders took while inside the defense radius
        defTurretKillR: 14.0,      // radius around a turret that attributes a kill to turret assistance
        defUnderFireR: 16.0,       // radius around home counted as "time/damage under fire near nest"
      },
      // --- Tech structures (Workstream B; gated on S.isTechUnlocked, inert until core lands) ---
      structs: {
        // Reinforced walls (fort_reinforced): 2.8x wall HP (140 HP), anti-tunnel, raiders prefer walking around
        reinforcedHpMult: 2.8,
        reinforcedTunnelCostMult: 6.0, // chewing cost multiplier on a reinforced wall (anti-tunnel)
        // Traps (fort_traps): floor tiles on colony floors; damage+slow enemies crossing
        trapHp: 35,                // trap durability (chewed away by enemies standing on it)
        trapDamagePerSec: 10.0,    // HP/sim-s damage to enemies standing on the trap cell
        trapSlowFactor: 0.50,      // speed multiplier applied to enemies on a trap cell
        trapTouchRadius: 0.9,      // sim cells: contact radius around a trap cell center
        trapCooldown: 0.35,        // sim seconds between trap damage ticks per ant
        maxTrapsPerColony: 999,    // cap removed; balance via trap food cost
        // Turret (fort_turret): LOS-gated auto-attack, coarse tick + spatial hash, cannot shoot through walls
        turretCostFood: 55,        // expensive (food) placement cost (achievable by established colonies)
        turretHp: 130,             // destroyable HP
        turretRange: 12.0,         // sim cells firing range
        turretDamagePerShot: 13.0, // acid burst per shot (~11.8 DPS; 3 shots per 32-HP ant)
        turretCooldown: 1.1,       // sim seconds between shots
        turretTickInterval: 0.35,  // coarse tick (0.25-0.5s per spec)
        maxTurretsPerColony: 999,  // cap removed; balance via turret food cost (55)
        // Watchtower (fort_watchtower): early vision + wide alarm relay
        watchtowerCostFood: 28,
        watchtowerHp: 95,
        watchtowerVisionRadius: 22.0, // sim cells: vision/alarm reach (wide)
        watchtowerAlarmDeposit: 240,  // alarm pulse strength relayed by the tower
        watchtowerAlarmInterval: 2.0, // sim seconds between alarm relays while enemies visible
        maxWatchtowersPerColony: 999, // cap removed; balance via watchtower food cost
        // One-way gates (fort_oneway): friendlies exit, enemies trapped
        onewayCostFood: 22,
        onewayHp: 115,
        maxOnewaysPerColony: 999,  // cap removed; balance via oneway food cost
        // Decoy beacon (fort_decoy): pheromone lure pulling raiders into the killbox
        decoyCostFood: 34,
        decoyHp: 85,
        decoyLureRadius: 26.0,     // sim cells: pull radius for raiders
        decoyLureDeposit: 150,     // lure pheromone pulse strength
        decoyDepositInterval: 1.5, // sim seconds between lure pulses
        maxDecoysPerColony: 999,   // cap removed; balance via decoy food cost
        // Acid mortar (proj_mortar): forward-deployed field structure (NOT a block-grid cell)
        mortarCostFood: 45,        // deployment cost (food from owner colony bank)
        mortarHp: 115,             // destructible (vulnerable to defender sallies)
        mortarRange: 30.0,         // sim cells: high-arc shell reach (ignores LOS walls)
        mortarDamage: 17.0,        // splash damage per shell
        mortarSplashRadius: 3.0,   // sim cells impact splash
        mortarCooldown: 2.8,       // sim seconds between shells (slow high-arc)
        maxMortarsPerColony: 999,  // cap removed; balance via mortar food cost (45)
        maxMortarsGlobal: 999,     // cap removed; balance via mortar food cost
        mortarDecayDelay: 20.0,    // sim seconds after the owner's raid ends before auto-decay
        // Spore cloud (smoke_spore): temporary LOCAL cloud breaking turret LOS for 8s
        cloudRadius: 4.5,          // sim cells per cloud
        cloudLifeSec: 8.0,         // spec: breaks turret LOS for 8s
        maxClouds: 999,             // per-colony active cloud cap removed; balance via emitter interval
        // Spore emitter (smoke_spore): structure kind 11 that spawns a local spore cloud
        // on an interval — ONLY when an enemy is sensed within sporeEmitterEmitRadiusCells.
        sporeEmitterCostFood: 26,      // food placement cost (between smokestack 30 and oneway 22)
        sporeEmitterHp: 75,            // destructible HP (decays like other wall-like structures)
        sporeEmitterEmitInterval: 2.0, // sim seconds between emission attempts per emitter
        sporeEmitterEmitRadiusCells: 10.0, // sim cells: enemy-sense radius (no enemy nearby = no cloud)
        maxSporeEmittersPerColony: 999, // cap removed; balance via emitter food cost
        // Smokestack (smoke_stack): structure kind 10 that emits smoke into the
        // ink grid (reuses paintStroke's paintInkPx path — zero shader work)
        smokestackCostFood: 30,    // food placement cost
        smokestackHp: 70,          // destructible HP (decays like other structures)
        smokestackEmitInterval: 0.5,  // sim seconds between emission dabs per stack
        smokestackEmitGain: 0.35,      // ink density added per dab (scaled by CFG.drawSmokeGain)
        smokestackEmitRadiusCells: 2.5, // emission dab radius in sim cells
        maxSmokestacksPerColony: 999, // cap removed; balance via smokestack food cost
        // Field Hatchery (brood_nursery): structure kind 12 that broodmothers
        // root in during raids to reinforce the raid position with eggs.
        hatcheryCostFood: 30,
        hatcheryHp: 95,
        maxHatcheriesPerColony: 999, // cap removed; balance via hatchery food cost
        // --- Breach Charges (proj_breach): a raider places a charge on an enemy
        // wall/gate cell; the cell turns non-solid for breachWindowSec, then restores. ---
        breachWindowSec: 4.0,       // sim seconds the breached cell stays passable
        breachCostFood: 12,         // foodBank units spent per charge placed
        breachRadius: 1.5,          // sim cells: charge placement/acquire radius around the wall cell
        breachCooldown: 6.0,        // sim seconds between charges per raider
        // Farm network (myco_farmnet): connected farms share storage & route food
        farmnetBalanceRate: 0.35,  // fraction of surplus pool moved per second between connected farms
        farmnetLinkRadius: 26.0,   // sim cells: farms within this distance of a colony hub are "connected"
        // Myco Vat (myco_overclock): second distributed lab — handled by core research; structure flag only
        // Hardened vault lab (myco_vault): fortified shell + alarm + theft 30%->10%
        vaultTheftFrac: 0.10,      // stolen fraction with vaulted labs (vs 0.30 default)
        vaultShellHp: 150,         // fortified shell HP bonus around the lab cell
        // Volatile spores (myco_traplab): spore burst when raiders hit a vaulted lab
        volatileBurstDamage: 10.0, // HP burst damage to raiders on the lab shell
        volatileBurstRadius: 3.5,  // sim cells burst radius
        volatileBurstCooldown: 3.0 // sim seconds between bursts per lab
      },
      // --- WORKSTREAM C: tech-gated units (scout/leader/shieldguard/broodmother/hatchery/saboteur) ---
      // All spawns gated on S.isTechUnlocked(col, node) — the core tech engine (Workstream A)
      // may not exist yet; units stay inert until it lands. See docs/tech-tree-spec.md §8.
      // The *Share values below are PERMISSIVE BACKSTOPS only: the real spawn limiter
      // is each role's food cost plus the strategy-weighted pick in units.js
      // (pickSpawnRole scores roles from the colony genome). Keep shares high so
      // food cost, not the cap, decides how many tech units a colony fields.
      units: {
        enabled: true,
        // --- Scout (brood_scout): fast, long-vision, non-combat recon ---
        scoutShare: 0.25,              // permissive backstop cap; food cost (7) is the real limiter
        scoutFoodCost: 7,              // foodBank units to spawn one scout (< foodPerAnt: cheap recon)
        scoutSpeedMult: 1.6,           // movement speed multiplier vs baseline
        scoutSenseMult: 2.2,           // vision/sense multiplier (long-vision recon)
        scoutIntelRadius: 40.0,        // sim cells: radius around scout that reveals enemy Lab/Turret intel
        scoutIntelInterval: 2.0,       // sim seconds between intel updates (coarse cadence)
        scoutAvoidRadius: 7.0,         // sim cells: enemy this close → scout breaks contact at speed (non-combatant)
        // --- Leader (brood_leader): costly aura unit that draws enemy aggro ---
        leaderShare: 0.25,             // permissive backstop cap; food cost (32) is the real limiter
        leaderFoodCost: 32,            // foodBank units to spawn one leader (~3.2x worker foodPerAnt)
        leaderAuraRadius: 10.5,        // sim cells: allied ants inside get +move/+dmg aura
        leaderAuraSpeedMult: 1.20,     // movement bonus to auraed allies
        leaderAuraDmgMult: 1.30,       // attack bonus to auraed allies
        leaderAggroRadius: 14.0,       // sim cells: enemies inside this radius aggro onto the leader
        leaderAggroWindow: 8.0,        // sim seconds the leader keeps drawing enemy attention
        leaderAvoidRadius: 9.0,        // sim cells: enemy this close → leader backs off (stands behind the line)
        // --- Shieldguard (brood_bodyguard): intercepts hits aimed at Leader/Broodmother ---
        guardShare: 0.25,              // permissive backstop cap; food cost (22) is the real limiter
        guardFoodCost: 22,             // foodBank units to spawn one shieldguard
        guardProtectRadius: 11.0,      // sim cells: radius around protected VIP within which a shieldguard intercepts
        guardHpMult: 1.85,             // shieldguard max-HP multiplier (~59 HP tanky bodyguard)
        guardThreatRadius: 10.0,       // sim cells: threat sense radius for shield positioning (stand between threat and VIP)
        // --- Broodmother (brood_broodmother): mobile supplementary egg layer ---
        broodmotherShare: 0.15,        // permissive backstop cap; broodmotherMax stays the absolute ceiling
        broodmotherMax: 3,             // absolute max broodmothers per colony (eggs are supplementary)
        broodmotherFoodCost: 45,       // foodBank units to spawn one broodmother
        broodmotherEggInterval: 5.5,   // sim seconds between egg conversions
        broodmotherEggFoodCost: 14,    // foodBank units consumed per egg (small field-spawn premium over foodPerAnt)
        broodmotherFrontLineR: 36.0,   // sim cells: max distance from colony home to count as "front line"
        broodmotherStandOffRange: 10.0, // sim cells: enemy this close → broodmother keeps distance & spawns (mobile spawner, not melee)
        // --- Field Hatchery (brood_nursery): broodmother roots in during a raid ---
        hatcheryRootTime: 2.5,         // sim seconds for a broodmother to root into a hatchery
        hatcheryEggInterval: 2.8,      // sim seconds between eggs while rooted (reinforcement rate)
        hatcheryMaxActive: 3,          // max simultaneous hatcheries per colony
        // --- Saboteur (proj_saboteur): structure-sabotage siege unit ---
        saboteurShare: 0.25,           // permissive backstop cap; food cost (24) is the real limiter
        saboteurFoodCost: 24,          // foodBank units to spawn one saboteur
        saboteurStructDmgMult: 4.5,    // structure damage multiplier (20.25 DPS vs enemy walls/gates/hubs)
        saboteurSenseR: 18.0,          // sim cells: saboteur acquires nearest enemy structure within this radius
        saboteurAvoidRadius: 7.0,      // sim cells: enemy this close → saboteur withdraws (siege specialist, no open-field fights)
      }
    },

    // --- colonies (multi-colony capable; ships with 1 enabled) ------------
    colonies: [
      {
        name: 'gold',
        color: '#f5c542',      // golden ants
        count: 160,            // ants in this colony
        speed: 24,             // sim cells per second
        turnNoise: 0.55,       // random wander strength
        senseAngle: 0.62,      // half-angle of antennae (rad)
        senseDist: 7,          // antenna reach in sim cells
        deposit: 95,           // pheromone deposit/s when carrying food
        scoutDeposit: 24,      // pheromone deposit/s when scouting
        evaporate: 0.18,       // fraction of pheromone lost per second
        diffusion: 0.05,       // blur rate toward 4-neighborhood
        homePull: 0.9,         // homing urge when carrying
        foodPull: 1.1,         // pull toward remembered food site
        pherGlide: 2.2,        // steering weight toward sensed pheromone
        nest: { fx: 0.5, fy: 0.5 }
      }
    ]
  };
  S.CFG = CFG;

  const MAX_TRAILS = 16;
  S.MAX_TRAILS = MAX_TRAILS;
  const MAX_RIPPLES = 6;
  S.MAX_RIPPLES = MAX_RIPPLES;
  const MAX_FOODS = 32;
  S.MAX_FOODS = MAX_FOODS;
  const MAX_SPAWNERS = 32;
  S.MAX_SPAWNERS = MAX_SPAWNERS;
  const MAX_FARMS = 32;
  S.MAX_FARMS = MAX_FARMS;
  const MAX_SEEDS = 32;
  S.MAX_SEEDS = MAX_SEEDS;
  const MAX_COLONIES = 32;
  S.MAX_COLONIES = MAX_COLONIES;
  // Canonical colony palette — single source of truth for BOTH sim (world.js)
  // and gallery (gallery.js). Hex strings; consumers convert to linear RGB via
  // S.parseColor when feeding shader uAntColors/uWallTints uniforms.
  const COLONY_PALETTE = [
    '#f5c542', '#42d4f5', '#b96bff', '#ff6b6b',
    '#5ce68a', '#ff9f43', '#70a1ff', '#48dbfb',
    '#ffeaa7', '#a29bfe', '#55efc4', '#7bed9f'
  ];
  S.COLONY_PALETTE = COLONY_PALETTE;
  const MAX_HUBS_UNIFORM = 64;
  S.MAX_HUBS_UNIFORM = MAX_HUBS_UNIFORM;
  const MAX_HEAL_BEAMS = 32;
  S.MAX_HEAL_BEAMS = MAX_HEAL_BEAMS;
  const MAX_ACID_PROJS = 64;
  S.MAX_ACID_PROJS = MAX_ACID_PROJS;
  const MAX_MINI_BOSSES = 8;
  S.MAX_MINI_BOSSES = MAX_MINI_BOSSES;
  const RIPPLE_LIFE = 1.6;
  S.RIPPLE_LIFE = RIPPLE_LIFE;
  const INTRO_SECS = 1.2;
  S.INTRO_SECS = INTRO_SECS;
  const EFFECTS = { erase: 0, reveal: 1, ripple: 2, none: 3 };
  S.EFFECTS = EFFECTS;

  // ---------------------------------------------------------------- tech tree
  // === TECH NODE REGISTRY — docs/tech-tree-spec.md §0, THE CONTRACT ===
  // Stable string IDs; prereqs are ALL-must-be-unlocked. Each branch is
  // self-contained: no cross-branch prereqs. Intra-branch chain edges stay
  // (e.g. fort_turret needs fort_traps — a same-branch fort chain edge).
  // No stat-boost nodes — each node unlocks a tangible capability (built by
  // the parallel structure/unit workstreams).
  //   CARDINAL RULE: tech nodes must NOT grant straight stat buffs. They grant
  //   tangible capabilities only.
  // depth is only used for split inheritance ("drop the deepest node"), so it is
  // derived from the longest prereq chain below; keep it in sync if the table changes.
  const TECH_NODES = [
    // FORTIFICATION
    { id: 'fort_watchtower', name: 'Watchtower',        branch: 'fort', depth: 1, prereq: [] },
    { id: 'fort_reinforced', name: 'Reinforced Walls',  branch: 'fort', depth: 2, prereq: ['fort_watchtower'] },
    { id: 'fort_traps',      name: 'Traps',             branch: 'fort', depth: 3, prereq: ['fort_reinforced'] },
    { id: 'fort_turret',     name: 'Turret',            branch: 'fort', depth: 4, prereq: ['fort_traps'] },
    { id: 'fort_maze',       name: 'Maze Walls',        branch: 'fort', depth: 2, prereq: ['fort_watchtower'] },
    { id: 'fort_oneway',     name: 'One-Way Gates',     branch: 'fort', depth: 3, prereq: ['fort_maze'] },
    { id: 'fort_decoy',      name: 'Decoy Beacon',      branch: 'fort', depth: 4, prereq: ['fort_oneway'] },
    // PROJECTION
    { id: 'proj_sappers',    name: 'Field Engineering', branch: 'proj', depth: 1, prereq: [] },
    { id: 'proj_saboteur',   name: 'Saboteur',          branch: 'proj', depth: 2, prereq: ['proj_sappers'] },
    { id: 'proj_mortar',     name: 'Acid Mortar',       branch: 'proj', depth: 3, prereq: ['proj_saboteur'] },
    { id: 'proj_breach',     name: 'Breach Charges',    branch: 'proj', depth: 4, prereq: ['proj_mortar'] },
    { id: 'proj_pillage',    name: 'Lab Siphon',        branch: 'proj', depth: 2, prereq: ['proj_sappers'] },
    // SMOKE (own branch, re-rooted at depth 1; Spore Cloud is the branch root)
    { id: 'smoke_spore',     name: 'Spore Cloud',       branch: 'smoke', depth: 1, prereq: [] },
    { id: 'smoke_stack',     name: 'Smokestack',        branch: 'smoke', depth: 2, prereq: ['smoke_spore'] },
    { id: 'smoke_trails',    name: 'Smoke-Trail Adaptation', branch: 'smoke', depth: 2, prereq: ['smoke_spore'] },
    { id: 'smoke_sight',     name: 'Smoke-Sight',       branch: 'smoke', depth: 3, prereq: ['smoke_trails'] },
    { id: 'smoke_blight',    name: 'Smoke Blight',      branch: 'smoke', depth: 3, prereq: ['smoke_stack'] },
    { id: 'smoke_genes',     name: 'Smoke Genes',       branch: 'smoke', depth: 3, prereq: ['smoke_trails'] },
    { id: 'smoke_search',    name: 'Smoke-Search',      branch: 'smoke', depth: 4, prereq: ['smoke_sight'] },
    // BROOD
    { id: 'brood_scout',     name: 'Scout',             branch: 'brood', depth: 1, prereq: [] },
    { id: 'brood_leader',    name: 'Leader',            branch: 'brood', depth: 2, prereq: ['brood_scout'] },
    { id: 'brood_bodyguard', name: 'Shieldguard',       branch: 'brood', depth: 3, prereq: ['brood_leader'] },
    { id: 'brood_broodmother', name: 'Broodmother',     branch: 'brood', depth: 2, prereq: ['brood_scout'] },
    { id: 'brood_nursery',   name: 'Field Hatchery',    branch: 'brood', depth: 3, prereq: ['brood_broodmother'] },
    // MYCO
    // NOTE: the Research Lab is NOT a tree node — it is a DEFAULT building,
    // unlocked and auto-placed from colony start (genome.js initTechState /
    // placeResearchLab). The Mycology branch roots at myco_vault.
    { id: 'myco_farmnet',    name: 'Farm Network',      branch: 'myco', depth: 2, prereq: ['myco_vault'] },
    { id: 'myco_overclock',  name: 'Myco Vat',          branch: 'myco', depth: 3, prereq: ['myco_farmnet'] },
    { id: 'myco_vault',      name: 'Hardened Vault Lab', branch: 'myco', depth: 1, prereq: [] },
    { id: 'myco_traplab',    name: 'Volatile Spores',   branch: 'myco', depth: 2, prereq: ['myco_vault'] },
    // --- Niche-support nodes (strategy/research/niche fix pass) ---
    // Swarm/trail niche: pheromone-marked food routes (capability, Rule 1).
    { id: 'myco_pherotrails', name: 'Pheromone Trails', branch: 'myco', depth: 3, prereq: ['myco_farmnet'] },
    // Siege/boss niche: boss-mark pheromone beacon (capability, Rule 1/2).
    { id: 'proj_bosshunter',  name: 'Boss Hunter',      branch: 'proj', depth: 3, prereq: ['proj_saboteur'] }
  ];
  S.TECH_NODES = TECH_NODES;
  // Lookup maps (O(1) reads; rebuilt once at load).
  const TECH_BY_ID = {};
  for (let i = 0; i < TECH_NODES.length; i++) TECH_BY_ID[TECH_NODES[i].id] = TECH_NODES[i];
  S.TECH_BY_ID = TECH_BY_ID;
  // Branch order for the tree UI.
  const TECH_BRANCHES = [
    { key: 'fort',  label: 'Fortification' },
    { key: 'proj',  label: 'Projection' },
    { key: 'brood', label: 'Brood' },
    { key: 'myco',  label: 'Mycology' },
    { key: 'smoke', label: 'Smoke' }
  ];
  S.TECH_BRANCHES = TECH_BRANCHES;
})();
