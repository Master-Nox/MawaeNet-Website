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
      foodCount: 8,            // initial shared food sources (scaled by screen area; see effectiveFoodCount)
      foodAreaRefW: 1280,      // reference viewport width for food-count scaling
      foodAreaRefH: 720,       // reference viewport height for food-count scaling
      foodAmount: 200,         // trips before a food source depletes
      foodRegrow: 7.0,         // food units/sim-sec regrown per active food node up to maxAmount
      foodRespawnDelay: 30,    // sim seconds before a depleted natural food source respawns elsewhere
      naturalFoodLifeMin: 60,  // min sim-sec lifetime of a naturally-spawned food node before it withers
      naturalFoodLifeMax: 180, // max sim-sec lifetime (randomized per node); spawner/farm food is exempt
      naturalFoodWitherFade: 6,// sim-sec shrink/fade animation before a withered node is removed
      pherGain: 0.85,          // pheromone contribution to smoke field
      pherUploadEvery: 2,      // upload pheromone texture every N frames
      simSpeed: 1.0,           // global time multiplier (sim + smoke drift)
      smokeCacheStride: 4,     // coarse smoke eval grid stride in sim cells
      obstacleThreshold: 0.62, // raw pattern density above which smoke acts as a wall
      obstacleSenseDist: 5,    // lookahead distance in sim cells for smoke walls
      obstacleStrength: 7.5,   // steering repulsion strength away from dense smoke
      brushRadiusCells: 3,     // compact brush radius (~5 ants across)
      inkAdvection: 6,         // how strongly the flow field drags drawn smoke
      foodPerAnt: 11,          // food units a delivery must cover to spawn one ant
      maxAntsPerColony: Infinity, // uncapped population per colony (practically bounded by food economy)
      antLifeMean: 145,        // mean ant lifespan in sim seconds
      antLifeSpread: 0.45,     // ±45% uniform spread around antLifeMean
      colonyRespawnDelay: 10,  // sim seconds to wait before respawning a dead colony
      respawnColonyCap: 5,     // max existing colonies for automatic dead-colony respawn (>5 skips scheduling/firing)
      wallFlow: 0.32,          // wall deflection warp strength in uv units
      wallFadeFloor: 0.12,     // ambient smoke floor multiplier near/behind walls
      eraseRegrow: 0.012,      // native smoke regrowth rate/sec in erased zones
      blockHp: 40,             // HP per colony tendril/block (summed into colony health pool)
      hubHp: 80,               // HP per colony hub cell (kind 3; food drop-off point)
      gateHp: 85,              // HP per colony-exclusive gate cell (kind 2; hardened vs wall's 40)
      blockCostFood: 12,       // banked food units spent to place one colony tendril/hub cell
      wallCostFood: 6,         // banked food units spent to place one ant-built wall
      gateCostFood: 20,        // banked food units spent to place one colony-exclusive gate
      wallDecayRate: 0.035,    // HP lost per sim second for ant-built walls (~19min untended at 40 HP)
      neutralWallDecay: 0.02,  // HP lost per sim second for neutral/abandoned walls & gates (~half wallDecayRate)
      gateDecayRate: 0.07,     // HP lost per sim second for colony gates (~20min untended at 85 HP)
      wallSmokeShield: 0.35,   // smoke damage multiplier for blocks/gates orthogonally adjacent to own wall
      wallSmokePressureThresh: 0.56, // ambient/ink smoke threshold near nest that biases building toward walls
      blockBuildCooldown: 3.8, // sim seconds between tendril/hub/gate placements per colony
      wallBuildCooldown: 3.8,  // sim seconds between perimeter wall placements per colony
      wallRingRadius: 11,      // default perimeter wall circle radius in sim cells around colony home
      maxGatesPerColony: 4,    // max simultaneous gates per colony (food bearing + compass directions)
      blockMaxDist: 14,        // legacy max build radius in sim cells from colony home (gates/compat)
      networkMaxDist: 60,      // max slime-mold network reach in sim cells from colony home
      branchChance: 0.30,      // per tendril placement chance to spawn a side branch tip
      maxTendrils: 12,         // max concurrent active tendril tips per colony
      hubSpacing: 18,          // distance in sim cells from origin hub to form a new hub
      maxHubs: 5,              // max simultaneous hubs per colony
      wallMaxDist: 28,         // max wall build radius in sim cells from colony home (detached fortifications fallback)
      blockSmokeDelay: 3.5,    // continuous dense-smoke seconds before a block takes damage
      blockHpDecay: 5.0,       // HP lost per sim second under sustained dense smoke
      blockDamageInkThreshold: 0.35, // drawn-ink density above which a block accumulates damage exposure
      claimRadius: 10,         // sim cells: an ant of colony C within this distance of a wall claims it
      wallClaimRegenPerSec: 2.0, // HP/sim-s passive regen on claimed walls when a colony ant is near
      wallHealRegenPerSec: 6.0,  // HP/sim-s healed on claimed walls while a healer is nearby
      splitterAnts: 20,        // starter ants spawned when a disconnected component mutates
      warEnabled: true,        // enable ant-vs-ant combat, colony aggression & structure/nest sieges
      warriorShare: 0.32,      // max fraction of colony ants designated as soldiers (rest remain civilian workers)
      antMaxHp: 30,            // starting & max HP per ant
      engageRadius: 1.5,       // sim cells: ant-vs-ant melee combat & group clustering radius
      antDamagePerSec: 6.5,    // HP/sim-s base soldier DPS per contact front
      groupDpsCap: 22.0,       // HP/sim-s base cap per contact pair (scales with relative force advantage up to 1.85x)
      groupAdvScale: 0.32,     // log2(effS / enemyEffS) DPS multiplier coefficient for larger force
      groupAdvMax: 1.85,       // max relative-force DPS multiplier per contact pair
      antHpRegen: 0.5,         // HP/sim-s regenerated per member when out of contact and colony foodBank > 0
      defendRadius: 10.0,      // sim cells outside own ring/home within which soldiers detect & engage enemies
      aggroDetectRadius: 8.0,  // legacy knob retained for contract compatibility
      aggroWindow: 20.0,       // sim seconds: duration of defensive aggression window without enemy contact
      aggroCooldown: 20.0,     // legacy alias for aggroWindow
      chaseTimeout: 4.0,       // sim seconds: drop evading target if no close contact (<= 1.0 cell)
      targetCooldown: 8.0,     // sim seconds: per-ant cooldown before re-acquiring a dropped target
      structureAttackRadius: 1.2, // sim cells: enemy soldier distance to damage enemy wall/gate/block
      structureDamagePerSec: 4.0, // HP/sim-s dealt per attacking enemy soldier to an enemy structure
      nestHp: 200,             // colony nest core HP; reaching 0 transfers capital to surviving hub or kills colony
      maxCapitalTransfers: 2,  // max capital transfers per colony before nest destruction is fatal
      nestDpsCap: 18.0,        // HP/sim-s cap on incoming nest core siege DPS regardless of attacker count
      nestHpRegen: 1.0,        // HP/sim-s nest core regen when no enemy soldier within nestRegenSafeRadius and foodBank > 0
      nestRegenSafeRadius: 8.0,// sim cells around home that must be free of enemy soldiers for nest regen
      nestAttackRadius: 2.0,   // sim cells: enemy soldier distance to damage enemy nest core
      starveInvasionEnabled: true, // starving colonies dispatch soldiers to raid food from rich colonies
      starveBankThreshold: 8,      // foodBank threshold (default = foodPerAnt) below which a declining colony is starving
      raidTargetThreshold: 20,     // min target colony (foodBank + nearby food nodes) to be worth raiding
      raidDuration: 60.0,          // sim seconds: max duration of a starvation raid
      raidCooldown: 140.0,         // sim seconds: per-colony cooldown after a raid ends before another can start
      raidRingPeriod: 3.2,         // sim seconds: period of the raid pulse ring emitted from a raider's nest (FEATURE 4a)
      raidGracePeriod: 0,          // removed (0): new colonies have no raid grace period; readiness gate prevents insta-raids
      raidBankReserve: 1.15,       // surplus food-bank multiplier required above population needs before raiding
      raidArmyReadiness: 0.55,     // min fraction of maxSoldiers (warriorShare cap) ready to march for a raid
      raidStarveArmyMin: 0.3,      // min fraction of maxSoldiers required even for survival/starvation raids
      starterFoodBank: 20,         // initial foodBank for newly spawned colonies (prevents instant raid on arrival)
      raidCarry: 5,                // max food units a raider can steal per trip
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
      ampleFoodThreshold: 48,      // min foodBank to build satellite hub rings & branch walls
      hubWallRadius: 4,            // radius in sim cells of satellite hub wall circles (3-4)
      branchWallSpacing: 5,        // min spacing in sim cells between branch wall shelters along tendrils
      maxBranchWalls: 18,          // max branch-wall cells per colony
      // --- Food-node contention & fighting ---
      foodContentionWindow: 10.0,  // sim seconds window for tracking multi-colony food-node users
      foodContentionBackoff: 15.0, // sim seconds workers back off a contested node after a death there
      foodContentionRadius: 6.5,   // sim cells around a food node for death attribution & worker back-off
      // --- Trail-guard warriors (reverse-trail patrols) ---
      guardSquadSize: 8,           // target soldiers per colony assigned to reverse-trail food-node guard duty
      guardReevalInterval: 20.0,   // sim seconds between guard target node re-evaluations
      guardNodeRadius: 4.5,        // sim cells from food node to enter guard mode
      guardMaxPathDist: 65.0,      // max distance from home for reverse-trail patrol
      // --- Aggression meter & raid escalation ---
      aggressionGain: 0.12,        // aggression added when enemy soldier kills own ant near a food node
      aggressionGainContested: 0.08, // aggression added when own ant dies at a contested food node
      aggressionGainEpisode: 0.05, // aggression added to each side when a contention episode ends with deaths
      aggressionDecay: 0.0025,     // passive aggression decay per sim second
      raidAggrMin: 0.45,           // minimum aggression to initiate non-starvation raid against rich target
      raidAggrBonus: 55,           // foodBank threshold bonus scaled by aggression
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
      healerShare: 0.10,           // target fraction of colony ants designated as healers (separate from warriorShare)
      healRadius: 4.0,             // sim cells: range within which a healer heals allied ants/nest/structures
      antHealPerSec: 8.0,          // HP/sim-s restored to damaged allied ant (never extends lifespan)
      nestHealPerSec: 4.0,         // HP/sim-s restored to colony nest core up to maxNestHp
      structHealPerSec: 6.0,       // HP/sim-s restored to damaged own walls/gates/hubs/tendrils
      healFoodCostPerHp: 0.06,     // foodBank units consumed per HP healed
      healFoodReserve: 1.0,        // min foodBank reserve below which healers stop healing and idle/forage
      healerFleeRadius: 6.0,       // sim cells: healers flee enemies within this radius (non-combatant)
      healerSeekRadius: 24.0,      // sim cells: max distance a healer seeks wounded allies or damaged structures
      convertTime: 4.0,            // sim seconds a healer must remain adjacent to a neutral wall/gate to convert it
      convertFoodCost: 15,         // foodBank units spent by colony to convert a neutral wall/gate
      convertRestoreHpFrac: 0.75,  // converted neutral wall/gate HP restored to at least 75% of max HP
      // --- Unified pheromone map & foreign trail-avoidance steering ---
      trailAvoidThreshold: 0.5,    // normalized combined foreign-colony pheromone density above which ants steer away
      trailAvoidWeight: 1.5,       // soft steering penalty weight against dense foreign trails (0 = disabled; never a hard wall)
      trailAvoidNormScale: 16.0,   // raw combined pheromone units corresponding to 1.0 normalized density
      // --- Archer ant caste (costly ranged acid siege unit) ---
      archerShare: 0.08,           // target fraction of colony ants designated as archers (separate from warrior/healer)
      archerFoodCost: 22,          // foodBank units spent to spawn one archer (~2x worker foodPerAnt)
      archerRange: 10.0,           // sim cells: ranged acid firing distance
      archerKiteDist: 4.0,         // sim cells: flee/kite distance when enemy closes in
      archerDamage: 12.0,          // HP burst per acid hit against ants/spiders
      archerCooldown: 1.5,         // sim seconds between acid shots
      archerStructMult: 3.0,       // bonus multiplier vs enemy walls/gates/hubs/tendrils (36 HP/hit)
      archerProjSpeed: 22.0,       // sim cells/s acid projectile travel speed
      archerSplashRadius: 1.4,     // sim cells: impact splash radius for ant hits
      // --- Rare boss spider event & temporary alliances ---
      bossSpiderEnabled: true,     // allow rare off-screen giant glitch spider boss events
      bossSpawnWindow: 600.0,      // sim seconds (~10 min) between natural spawn rolls
      bossSpawnChance: 0.30,       // probability per spawn window
      bossCooldown: 900.0,         // sim seconds (~15 min) cooldown after boss death/despawn
      bossHp: 3000,                // giant spider HP pool (raised: with fixed attack cadence the boss needed more survivability to be a threat; developed colonies can still win with losses)
      bossSpeed: 5.0,              // sim cells/s movement speed
      bossStompRadius: 6.0,        // sim cells: leg stomp AoE radius
      bossStompDamage: 7.0,         // HP dealt to ants on leg stomp (wounds, rarely one-shots full-HP ants)
      bossStompCooldown: 6.0,       // sim seconds between leg stomps when provoked
      bossBiteRange: 9.5,          // sim cells: arcing bite reach
      bossBiteWindup: 1.0,         // sim seconds: telegraphed wind-up before strike
      bossBiteDamage: 14.0,        // HP dealt to ants in bite arc (lethal to weakened ants)
      bossBiteCooldown: 7.5,       // sim seconds between arcing bites when provoked
      bossCrushDps: 22.0,          // HP/s dealt to structures directly under the giant spider
      bossScaleBaselineArea: 150.0 * 84.0, // world area (cols*rows) of the baseline reference viewport
      bossScaleMin: 0.8,           // clamp on world-area scaling factor
      bossScaleMax: 4.0,           // clamp on world-area scaling factor
      bossVengeanceLockSec: 30.0,  // sim seconds the vengeance target lock persists without fresh grievance
      miniBossHp: 320,             // mini-boss spider HP (much stronger than 30 HP soldiers)
      miniBossDamage: 12.0,        // mini-boss melee DPS (> soldier 6.5 DPS)
      miniBossSpeed: 9.0,          // mini-boss movement speed (sim cells/s)
      bossFoodDrop: 1800,          // total food units dropped across nodes on boss death (meaningful, not game-breaking)
      bossAttackStrengthRatio: 0.18, // colony (or alliance) soldier+archer HP >= ratio * boss.hp to attack (must be reachable by a developed colony, else the spider is unkillable)
      // --- Colony genome learning (9-lever ES + inheritance) ---
      tacticsEnabled: true,        // enable per-colony genome learning & derived behavioral biases
      tacticsLearningRate: 0.18,   // ES sigma adaptation base (raises when losing, lowers when winning)
      tacticsEvalInterval: 25.0,   // sim seconds per fitness-evaluation window (ES step cadence)
      tacticsMinWeight: 0.35,      // unused (kept for config compat)
      tacticsMaxWeight: 2.50,      // unused (kept for config compat)
      genomeSigmaStart: 0.15,      // initial per-lever perturbation size for the (1+1)-ES
      genomeSigmaMin: 0.02,        // lower clamp on adaptive ES sigma
      genomeSigmaMax: 0.40,        // upper clamp on adaptive ES sigma
      genomeSplitMutation: 0.08,   // per-lever mutation magnitude on colony split inheritance
      // --- Natural seed spawners, loose seeds & ant-built farms ---
      spawnerFoodRate: 7.0,        // food units/sim-sec grown by each natural spawner into its food blob (economy parity with foodRegrow)
      spawnerRegrowDelay: 25.0,    // sim seconds before a depleted spawner sprouts a fresh food blob
      seedPickupChance: 0.012,     // chance per harvest near a natural spawner to pick up a normal seed instead of food
      seedPickupCooldown: 18.0,    // sim seconds per spawner between natural seed yields
      maxFarmsPerColony: 5,        // max active farms (normal + black) per colony
      farmFoodPerSec: 2.0,         // steady food units/sim-sec produced into a normal farm's local harvestable pool
      farmPoolMax: 60,             // max food units stored in a normal farm's local pool
      farmHp: 60,                  // max HP of a normal farm (chewable by enemy soldiers)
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
      blackFarmFoodPerSec: 4.0,    // 2.0x normal farm food production rate (units/sim-sec)
      blackFoodValue: 2.0,         // food units delivered per 1 unit harvested from a black farm (nutritious 2x value)
      blackFarmPoolMax: 80,        // max food units stored in a black farm's local pool
      blackFarmHp: 75,             // max HP of a black farm
      blackFarmTendInterval: 22.0, // ~half normal tend interval (requires more frequent tending)
      blackFarmWitherTime: 65.0,   // faster withering under neglect than normal farm
      // --- Protect cores & farms intelligence ---
      farmGuardRadius: 8.0,        // sim cells: enemy within this distance of an owned farm triggers LOCAL farm-defense aggro
      farmGuardAggroRange: 22.0,   // sim cells: max distance from threatened farm for own soldiers to locally converge (no telepathy)
      farmRaidWeightNormal: 2.2,   // raid target priority weight for enemy normal farms
      farmRaidWeightBlack: 5.0,    // highest raid target priority weight for enemy black farms
      // --- Tunneling through ant-built walls (foragers/workers only) ---
      tunnelPerCellTime: 0.8,      // sim seconds to tunnel through one ant-wall cell
      tunnelDamagePerCell: 10.0,   // HP removed per chew cycle (fixed; wall dies after ~4 cycles)
      tunnelDetourRatio: 1.5,      // if a detour is <= this x straight-line, go around instead of tunneling
      ownWallTunnelPenalty: 8.0,   // cost multiplier for chewing the colony's OWN walls (heavily discouraged default)
      tunnelSenseR: 26.0,          // sim cells: wall search radius around a blocked forager
      // --- WORKSTREAM C: tech-gated units (scout/leader/shieldguard/broodmother/hatchery/saboteur) ---
      // All spawns gated on S.isTechUnlocked(col, node) — the core tech engine (Workstream A)
      // may not exist yet; units stay inert until it lands. See docs/tech-tree-spec.md §8.
      units: {
        enabled: true,
        // --- Scout (brood_scout): fast, long-vision, non-combat recon ---
        scoutShare: 0.03,              // max fraction of colony ants designated scouts
        scoutFoodCost: 8,              // foodBank units to spawn one scout (< foodPerAnt: cheap recon)
        scoutSpeedMult: 1.6,           // movement speed multiplier vs baseline
        scoutSenseMult: 2.2,           // vision/sense multiplier (long-vision recon)
        scoutIntelRadius: 40.0,        // sim cells: radius around scout that reveals enemy Lab/Turret intel
        scoutIntelInterval: 2.0,       // sim seconds between intel updates (coarse cadence)
        // --- Leader (brood_leader): costly aura unit that draws enemy aggro ---
        leaderShare: 0.02,             // max fraction of colony ants designated leaders
        leaderFoodCost: 44,            // foodBank units to spawn one leader (~4x worker foodPerAnt)
        leaderAuraRadius: 9.0,         // sim cells: allied ants inside get +move/+dmg aura
        leaderAuraSpeedMult: 1.18,     // movement bonus to auraed allies
        leaderAuraDmgMult: 1.25,       // attack bonus to auraed allies
        leaderAggroRadius: 16.0,       // sim cells: enemies inside this radius aggro onto the leader
        leaderAggroWindow: 8.0,        // sim seconds the leader keeps drawing enemy attention
        // --- Shieldguard (brood_bodyguard): intercepts hits aimed at Leader/Broodmother ---
        guardShare: 0.02,              // max fraction of colony ants designated shieldguards
        guardFoodCost: 26,             // foodBank units to spawn one shieldguard
        guardProtectRadius: 10.0,      // sim cells: radius around protected VIP within which a shieldguard intercepts
        guardHpMult: 1.45,             // shieldguard max-HP multiplier (tanky bodyguard)
        // --- Broodmother (brood_broodmother): mobile supplementary egg layer ---
        broodmotherShare: 0.01,        // fraction of colony used to scale broodmother cap
        broodmotherMax: 3,             // absolute max broodmothers per colony (eggs are supplementary)
        broodmotherFoodCost: 60,       // foodBank units to spawn one broodmother
        broodmotherEggInterval: 6.0,   // sim seconds between egg conversions
        broodmotherEggFoodCost: 22,    // foodBank units consumed per egg (converted from food)
        broodmotherFrontLineR: 30.0,   // sim cells: max distance from colony home to count as "front line"
        // --- Field Hatchery (brood_nursery): broodmother roots in during a raid ---
        hatcheryRootTime: 3.0,         // sim seconds for a broodmother to root into a hatchery
        hatcheryEggInterval: 2.5,      // sim seconds between eggs while rooted (reinforcement rate)
        hatcheryMaxActive: 3,          // max simultaneous hatcheries per colony
        // --- Saboteur (proj_saboteur): structure-sabotage siege unit ---
        saboteurShare: 0.03,           // max fraction of colony ants designated saboteurs
        saboteurFoodCost: 30,          // foodBank units to spawn one saboteur
        saboteurStructDmgMult: 4.0,    // structure damage multiplier (spec: 4x)
        saboteurSenseR: 14.0,          // sim cells: saboteur acquires nearest enemy structure within this radius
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
})();
