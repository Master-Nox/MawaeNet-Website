# Tech Tree + Raid Intelligence — Implementation Spec (v1.1, HISTORICAL)

> **Status: HISTORICAL RECORD.** This spec was the design contract for the tech-tree / raid-intel
> feature build. Its work has shipped (branches `feat/tech-core`, `feat/tech-raid`,
> `feat/tech-structs`, `feat/tech-units`; see commits `dbdc132`, `89f4452`, `f71b7cc`, `464fee0`).
> The code no longer matches the original single-file premise below — the sim was split into modules
> under `sim/js/`. The node registry, unlock contract, and design rationale are preserved here as the
> authoritative *intent*; the "Where things live now" section (§14) maps each hook to its current
> module. For live code, trust `sim/js/` over this document.

The original contract (kept for provenance): every node ID is stable and referenced by ID;
`col.tech.unlocked` is a `Set<string>` of node IDs; a tech is researchable only if ALL its `prereq`
IDs are unlocked; every node unlocks a TANGIBLE capability — no flat stat boosts.

> **BINDING OVERRIDE (2026-12-17):** `docs/DESIGN-RULES.md` is the authoritative design
> contract and supersedes this historical spec where they conflict. Two cardinal rules:
> (1) **no tech node may grant a straight stat buff** — capabilities only; (2) **no instant
> colony-wide communication** — all coordination via local pheromones. The `myco_spores`
> node was removed under rule (1); `fort_turret` now prereqs only `fort_traps`, and the
> Mycology branch roots at `myco_vault`. Registry text below is historical.

## Fixed constraints (as originally written; single-file premise is now historical)

- ~~Single-file vanilla JS (`sim.html`, ~19,800 lines)~~ — **superseded:** `sim/sim.html` is now an
  888-line loader; the sim is 18 ordered modules under `sim/js/` (config, art, shaders, helpers,
  gl-env, world, genome, structures, farms, raid-intel, units, spider, render, ui, main, fallback,
  diag-watchdog, page-bridge), loaded by `<script>` tags in `sim/sim.html`. Zero deps, 60fps @ 2000
  ants still holds.
- State updates on coarse cadence only; behavior reads O(1) cached floats. No per-ant learning.
- Reuse: genome (`col.genome`), biases (`col.tactics.biases`), `raidState` (raid-intel.js),
  `endColonyRaid` pulses (raid-intel.js), `pickRaidTarget` (raid-intel.js),
  `pickBlockPlacementCell` (structures.js), tendril network, block grid, blockKind.
- Parallel work uses git worktrees; each workstream touches disjoint regions and commits.
- **Workstream A must land the refactor prerequisites FIRST** (see §10) so B/C/D can merge safely.

## 0. Tech node registry (THE CONTRACT)

Each node has a stable string ID. Subagents reference nodes by ID. `col.tech.unlocked` is a
`Set<string>` of node IDs. A tech is researchable only if ALL its `prereq` IDs are unlocked.
Every node below unlocks a TANGIBLE capability — no stat boosts, no already-shipped features.
The registry now lives in `sim/js/config.js` (`S.TECH_NODES`, with `TECH_BY_ID` lookup).

```
FORTIFICATION (branch 'fort')
  fort_watchtower    "Watchtower"           prereq: []                    root: early vision + wide alarm relay (moved to T1)
  fort_reinforced    "Reinforced Walls"     prereq: [fort_watchtower]     Upgraded Walls: 3x HP, anti-tunnel, raiders prefer walking around
  fort_traps         "Traps"                prereq: [fort_reinforced]     Acid/Spike Pit tiles: damage + slow on contact
  fort_turret        "Turret"               prereq: [fort_traps, myco_spores]  LOS-gated auto-turret (cross-edge: bio-acid ammo)
  fort_maze          "Maze Walls"           prereq: [fort_watchtower]     Interior baffle walls + killbox placement inside tendril territory
  fort_oneway        "One-Way Gates"        prereq: [fort_maze]           One-way gates: friendlies exit, enemies trapped inside killbox
  fort_decoy         "Decoy Beacon"         prereq: [fort_oneway]         Pheromone lure / choke beacon that pulls raiders into the killbox

PROJECTION (branch 'proj')
  proj_sappers       "Field Engineering"    prereq: []                    root: raid squads carry a food satchel to build forward structures
  proj_saboteur      "Saboteur"             prereq: [proj_sappers]        Saboteur unit: prioritizes enemy walls/turrets/labs, 4x struct dmg, ignores enemy ants
  proj_mortar        "Acid Mortar"          prereq: [proj_saboteur, brood_scout]  Forward siege structure deployed by sappers (cross-edge: spotter range)
  proj_breach        "Breach Charges"       prereq: [proj_mortar]         Tunneling sappers: instant wall-cracking corridor entry
  proj_pillage       "Lab Siphon"           prereq: [proj_sappers]        Raiders specifically target & drain enemy Research Labs, 2x carry
  proj_smoke         "Spore Cloud"          prereq: [proj_pillage]        Temporary LOCAL dust/spore cloud (NOT user ink) that breaks turret LOS for 8s

BROOD (branch 'brood')
  brood_scout        "Scout"                prereq: []                    root: fast, long-vision, non-combat unit that reveals enemy Lab/Turret positions
  brood_leader       "Leader"               prereq: [brood_scout]         Costly unit: +movement/attack aura to nearby allies, draws enemy aggro
  brood_bodyguard    "Shieldguard"          prereq: [brood_leader]        Intercepts incoming hits/turret shots aimed at nearby Leader or Broodmother
  brood_broodmother  "Broodmother"          prereq: [brood_scout]         Mobile supplementary spawn point: converts food into eggs near the front line
  brood_nursery      "Field Hatchery"       prereq: [brood_broodmother]   Broodmother roots into a Field Hatchery during a raid to reinforce attackers

MYCO (branch 'myco')
  myco_lab           "Research Lab"         — NOT a tree node: a DEFAULT building auto-placed at colony start (see §1 / f71b7cc)
  myco_spores        "Cultivated Spores"    prereq: []                    MYCO branch root: workers synthesize Black Farm seeds from food (no boss spider needed)
  myco_farmnet       "Farm Network"         prereq: [myco_spores]         Connected farms auto-balance pools & route food to nearest hub/lab
  myco_overclock     "Myco Vat"             prereq: [myco_farmnet]        Second distributed Lab on a satellite hub, splitting theft risk
  myco_vault         "Hardened Vault Lab"   prereq: []                    root (shipped): lab gets fortified shell + immediate local alarm + cuts stolen fraction 30%->10%
  myco_traplab       "Volatile Spores"      prereq: [myco_vault]          Raiding an enemy's vaulted lab releases a blinding/damaging spore burst on raiders
```

> **Shipped divergence (f71b7cc):** the Research Lab was reclassified from a Mycology tech node to a
> **default building** auto-placed at colony start (`placeResearchLab`, ~6 cells from home, no
> pop-60 builder gate). The Mycology branch therefore roots at `myco_spores` (depth 1), not
> `myco_lab`. The original v1.1 text above listed `myco_lab` as a root node; that is superseded.

Cross-edges (historical; `fort_turret`'s `myco_spores` edge was removed 2026-12-17 — see DESIGN-RULES.md):
- ~~`fort_turret` requires `myco_spores` (bio-acid chemistry to arm turrets).~~ REMOVED — `fort_turret` prereqs only `fort_traps`.
- `proj_mortar` requires `brood_scout` (artillery needs forward spotters to outrange walls).

## 1. Per-colony tech state

```
col.tech = {
  unlocked: Set<string>,          // node IDs
  researching: { id, progress } | null,   // one at a time
  researchPts: number             // accumulated points (raidable by enemies)
}
```
- Shape lives in `sim/js/genome.js` (`col.tech = { unlocked, researching, researchPts, unlockedAt,
  labCell, foodSpent, _lastSteal }`).
- Updated on the coarse cadence of `stepColonyLearning` (genome.js). No hot-path cost.
- Tech is SEPARATE from the genome (genome = how they play; tech = what they can build).
- Inheritance: on split, child inherits parent's unlocked set (drop the deepest node; on depth
  ties drop the most recently unlocked). On respawn, seed `min(2, medianUnlockedDepth)` random
  low-tier nodes (catch-up, prevents spawn-camping) — see §7 anti-snowball.
- `myco_lab` unlocked from start. Lab auto-placed ~6 cells from home on a tendril at colony start
  so t=0 works (no pop-60 builder gate).

## 2. Research economy (shared pool) + AI tech choice

- ONE shared point pool per colony (`col.tech.researchPts`). Colonies allocate food into it.
- `myco_lab` generates points: `researchPts += foodSpent * CFG.sim.researchFoodRate`
  (shipped value `0.16`, ~6.25 food/pt), gated by workers assigned to research.
- **Food allocation throttle:** Lab only converts food when surplus exceeds a reserve
  (`CFG.sim.techReserveAnts`/`techReserveMargin`); spend rate scales with surplus up to
  `CFG.sim.techMaxSpendPerSec`. (Never starves the colony.)
- **AI tech choice (genome-coupled + pressure-driven):** score each currently researchable node
  `n` on the `stepColonyLearning` cadence:
  `score(n) = branchAffinity(col.genome, n.branch) + pressureBonus(col, n) + smallNoise`.
  - `branchAffinity` from EXISTING genome levers (zero new levers): `defenseInvestment`→fort,
    `aggression`→proj, `expansionDrive`→brood, `forageRange/repairUrgency`→myco.
  - `pressureBonus` reactive: recently raided → boost fort/myco_vault; high pop & surplus food →
    boost proj/brood.
  - ES immediately selects for colonies whose genome steers them into winning tech paths.
- Researching a node costs `CFG.sim.techCost[nodeId]` points, ESCALATING with total unlocked:
  `baseCost * (1 + CFG.sim.techCostScale * unlocked.size)` (shipped `techCostScale = 0.14`).
  One node at a time; progress accrues from the pool.
- Raidable: `stealResearchPoints(col, amount)` hook; raiders steal 30% of unspent points AND grant
  the victim's unlocked nodes a +50% discount (blueprint stealing / catch-up) — see §7.
  (Shipped knobs: `CFG.sim.techStealFraction = 0.30`, `techStealDiscount = 0.50`.)

## 3. Tech tree UI (visible)

- Inspector panel (`sim/js/ui.js`): the 4 branches as a tree, nodes light up when unlocked, current
  research shows a progress bar. Pairs with the existing Brain panel (ui.js).
- Rendered only when the inspector is open (gated). No hot-path cost.

## 4. Turret (LOS-gated) — fort_turret

- Structure in `sim/js/structures.js`. Auto-attacks nearest enemy in range WITH line-of-sight over
  the block grid (short raycast using existing wall/smoke density). CANNOT shoot through walls →
  forces maze play.
- **Coarse tick:** turrets run on a coarse tick reusing the existing `warHead`/`warBucketColMask`
  spatial hash before raycasting LOS. Cap active turrets per colony.
- Cost: expensive (food). HP: destroyable.
- Requires `fort_traps` + `myco_spores` (cross-edge).

## 5. Maze emergence (NEWT mechanics — the funnel reward is REPLACED)

The original "funnel reward" (BFS path lengthening) is mechanically incompatible with the sim
(raiders chew walls; own workers tunnel mazes; per-candidate BFS is a frame bomb). Replaced with:

1. **Own-wall tunnel ban:** in `tunnelableWallCellIdx` (structures.js), forbid workers from
   tunneling their own colony's `fort_maze` / `fort_reinforced` walls (they use gates/corridors).
2. **Wall-hugging raid steering (no A*):** when a raider hits an enemy wall (`fort_reinforced` /
   high HP), give it a cheap 2-probe tangent slide (left/right along the wall for up to 3-4s if a
   gap/corridor exists within sight; only chew if boxed in or if it's a Saboteur). Now corridors
   actually funnel enemies.
3. **Proactive peacetime killbox placement (no per-candidate BFS):** track a per-colony 8-bin
   **threat bearing histogram** (`col._threatBins`, updated O(1) when enemies enter territory or
   attack). When `fort_maze` is unlocked, build short 3-5 cell **baffle wings** perpendicular to the
   hottest threat bearing, offset 2-4 cells in front of turrets/gates, with one cheap raycast check:
   "does this cell stay outside every own turret's immediate muzzle (dist >= 2) while keeping the
   corridor in front of a turret's LOS cone?"
4. **ES-learnable maze geometry:** 2 compact cached geometry biases (from genome or derived):
   `baffleDepth` (shallow funnel vs deep labyrinth) and `turretSpacing`. Reward **turret-assisted
   kills** directly in `stepColonyLearning` (`turretKills / enemyIntrusions`) — immediate signal
   during every skirmish, not delayed 140s.

## 6. Risk/reward raid targeting (TWO-STAGE) + defense reward

### Stage 1: pick victim colony
Upgrade `pickRaidTarget` (raid-intel.js) — keep colony-level scoring.

### Stage 2: pick objective INSIDE victim
- Candidates: `outer_farm`, `research_lab`, `core_nest`.
- Score each objective: `value + confidence * depthBonus - wallAndTurretExposure(victim, obj)`.
- `confidence = clamp(log2(attackerStrength / max(1, defenderStrength)) * aggressionLever, 0, 1)`
  using `getColonyCombatStrength` (raid-intel.js) so Leaders/Archers count, not just raw workers.
- Store `raidState.objectiveType = 'farm' | 'lab' | 'core'` and `raidState.objectivePos`.
- **Make `steerRaiderAnt` (units.js) OBEY `raidState.objectiveType`** instead of unconditionally
  overriding to farms. This is the fix that lets a 5x-pop colony rush the core.

### Defense reward (fix the existing bug first)
- **BUG (fixed in dbdc132):** `endColonyRaid` called `recordColonyOutcomePulse` TWICE per outcome
  and awarded `+0.80` POSITIVE fitness for losing >15% nest HP. Fixed so nest-HP loss is a NEGATIVE
  pulse, and the double-pulse was removed.
- Record `raidState.mobilizedHp` (sum of HP of ants actually flagged `a.raiding = true`, updated if
  reinforcements join).
- Scale the defender's `survived_raid` pulse: `0.20 + 0.80 * clamp(mobilizedHp / max(1, defenderStrengthAtStart), 0, 1.5)`,
  kept inside `[-1.5, 1.5]` without saturating.
- Feeds `recordColonyOutcomePulse` (genome.js) → dF → genome ES.

## 7. Anti-snowball & catch-up

- **Blueprint stealing:** raiding a Research Lab steals 30% of unspent `researchPts` AND grants a
  +50% discount on any node the victim already unlocked. Tech leaders become juicy raid targets.
- **Escalating node costs:** `baseCost * (1 + techCostScale * unlocked.size)` forces real
  specialization.
- **Respawn tech seeding:** on respawn in a mature world, seed a fresh colony with
  `min(2, medianUnlockedDepth)` random low-tier nodes (or 2x catch-up research speed while below
  world median tech count) so respawned colonies aren't spawn-camped. **Canonical implementation:
  `S.seedRespawnTech` in `sim/js/raid-intel.js`** (raid-intel kept verbatim as the load-order
  winner); `genome.js` only calls it from the respawn wrapper. Root-tier seed candidates are
  `fort_watchtower`, `proj_sappers`, `brood_scout` (not `myco_lab`, which is a default building).

## 8. New units (role flag + behavior; cheap)

| Unit | Node | Role |
|---|---|---|
| Scout | brood_scout | Fast, long-vision, non-combat; reveals enemy Lab/Turret positions, updates `col._enemyIntel` |
| Leader | brood_leader | Costly; +movement/attack aura to nearby allies, draws enemy aggro |
| Shieldguard | brood_bodyguard | Intercepts incoming hits/turret shots aimed at nearby Leader or Broodmother |
| Broodmother | brood_broodmother | Mobile supplementary spawn point; converts food into eggs near the front line |
| Field Hatchery | brood_nursery | Broodmother roots into a Field Hatchery during a raid to reinforce attackers |
| Saboteur | proj_saboteur | Prioritizes enemy walls/turrets/labs, 4x struct dmg, ignores enemy ants |

**Refactor prerequisite (Workstream A) — shipped (89f4452):** ant roles are packed into one float32
via `packAntW` (units.js); `ANT_VS`/`ANT_FS` (shaders.js) decode the role. The 4-bit `roleId` enum
(0..15) + flags landed as designed, so C could add visuals without breaking bitmask math.

## 9. New structures (block-grid + shader; the expensive part)

| Structure | Node | Effect |
|---|---|---|
| Research Lab | myco_lab | Generates tech points (from start, auto-placed) |
| Reinforced Walls | fort_reinforced | 3x HP, anti-tunnel, raiders prefer walking around |
| Traps | fort_traps | Acid/Spike Pit tiles: damage + slow on contact |
| Turret | fort_turret | LOS-gated auto-attack (coarse tick + spatial hash) |
| Watchtower | fort_watchtower | Early vision + wide alarm relay |
| One-Way Gates | fort_oneway | Friendlies exit, enemies trapped |
| Decoy Beacon | fort_decoy | Pheromone lure pulling raiders into the killbox |
| Acid Mortar | proj_mortar | FORWARD-deployed field structure (see below) |
| Spore Cloud | proj_smoke | Temporary LOCAL cloud (NOT user ink) breaking turret LOS for 8s |
| Farm Network | myco_farmnet | Connected farms, shared storage |
| Myco Vat | myco_overclock | Second distributed Lab |
| Hardened Vault Lab | myco_vault | Fortified lab shell + alarm + reduced theft |
| Volatile Spores | myco_traplab | Spore burst on raiders hitting a vaulted lab |

**Acid Mortar = forward-deployed field structure** (NOT a block-grid cell bound by `canPlaceBlock`):
- Shipped as `world.fieldMortars[]` in `sim/js/structures.js` (per-colony `mortars: []` list is the
  owner tag), capped at `MAX_MORTARS = 16` globally (art.js `S.MAX_MORTARS` / `S.mortarData`
  buffer). Deployed by a raiding Saboteur/Sapper within ~18-22 cells of the objective, holds
  position 3s (food from `col.foodBank`).
- Fires slow high-arc acid shells (reuse `uAcidProjs` VFX, render.js/shaders.js) that IGNORE LOS
  walls (the counter to maze+turret turtles), destructible HP, auto-decays when the raid ends
  (`raidEndedAt` decay anchor).

**Spore Cloud = lightweight per-cloud circle array** (NOT user `ink` — ink is the persistent GPU
fluid canvas that damages blocks; injecting raider smoke would corrupt drawings).

## 10. Workstreams (parallel via git worktrees) — A FIRST, then B/C/D

**Workstream A (core, FIRST, sequential) — must land the refactor prerequisites:**
1. `col.tech` state + node registry (§0) + research economy + AI tech choice (§2) + tree UI (§3).
2. **Refactor `blockKind` checks** — shipped differently than planned: the hardcoded
   `bk[idx] === 1 || bk[idx] === 2` sites were centralized into the `K_*` constants + `isWallKind(k)`
   / `isSolidStructKind(k)` helpers in `sim/js/structures.js` (not a `BLOCK_SPECS[k].isWall` table).
3. **Refactor `aAnt.w`** from bitflags to a 4-bit `roleId` enum (0..15) + flags — shipped via
   `packAntW` (units.js).
4. Add explicit named hook blocks (`// === HOOK: WORKSTREAM B/C/D ===`) + dedicated config
   sub-objects (`CFG.sim.tech`, `CFG.sim.structs`, `CFG.sim.units`, `CFG.sim.raidIntel`).
5. Auto-place Research Lab at colony start (`placeResearchLab`, genome.js).

**Workstream B (parallel):** structures — Reinforced Walls, Traps, Turret, Watchtower, One-Way
Gates, Decoy Beacon, Acid Mortar (field structure), Spore Cloud, Farm Network, Myco Vat, Vault
Lab, Volatile Spores.

**Workstream C (parallel):** units — Scout, Leader, Shieldguard, Broodmother, Field Hatchery,
Saboteur.

**Workstream D (parallel):** raid intelligence — two-stage targeting (obeyed by `steerRaiderAnt`),
fixed + raid-size-scaled `endColonyRaid` defense reward, proactive turret-baffle maze placement,
wall-hugging raiders, own-wall tunnel ban.

B/C/D start only after A lands. Each commits in its own worktree; lead merges. Every workstream
runs an invariant assertion pass (no orphan `blockCells`, valid `blockKind`, finite coordinates).

## 11. Performance

- Tech state: O(colonies), coarse cadence. Negligible.
- Units: role flag + behavior. Cheap.
- Structures: block-grid + shader. The expensive part.
- **Ban per-candidate BFS** in `pickBlockPlacementCell`. Turrets on a coarse tick reusing the
  spatial hash; cap active turrets/mortars per colony.
- Raid targeting: per-raid-decision, not per-ant-per-frame.

## 12. Testing (headless soak)

Add a headless soak test (Playwright/Node fast-sim, 600-1200 sim-seconds) asserting concrete
telemetry: tech unlocks progress per branch; turrets register kills WITHOUT shooting through walls;
5x-pop raids choose `core`/`lab` objectives over outer farms; defender `survived_raid` pulses scale
monotonically with `mobilizedHp` while nest-HP loss produces negative pulses.

## 13. Tuning (post-approval)
researchFoodRate, techCost[nodeId], turret cost/HP, baffleDepth/turretSpacing bias ranges,
confidence constants, node ordering, field-struct caps.

## 14. Where things live now (post-refactor map — authoritative for live code)

The sim was split from one ~19,800-line file into 18 modules under `sim/js/`, loaded by ordered
`<script>` tags in `sim/sim.html` (load order is load-bearing; see DESIGN-SPEC.md §4.3 / deploy
CACHE-BUST chain). Hook → current location:

| Symbol / hook | Current location |
|---|---|
| `col.tech` state, `isTechUnlocked`, `canResearchTech`, `techCostOf`, `techProgressOf` | `sim/js/genome.js` |
| `stepColonyLearning`, `recordColonyOutcomePulse`, respawn wrapper (calls `seedRespawnTech`) | `sim/js/genome.js` |
| `raidState`, `endColonyRaid`, `pickRaidTarget`, `getColonyCombatStrength`, `seedRespawnTech` (canonical), `applyBlueprintDiscount` | `sim/js/raid-intel.js` |
| `pickBlockPlacementCell`, `tunnelableWallCellIdx`, `K_*` block kinds, `isWallKind`, `isSolidStructKind`, `world.fieldMortars[]` | `sim/js/structures.js` |
| `steerRaiderAnt`, `packAntW`, unit roles | `sim/js/units.js` |
| `TECH_NODES` / `TECH_BY_ID` registry, `CFG.sim.tech*` knobs, `CFG.sim.structs`, `CFG.sim.units`, `CFG.sim.raidIntel` | `sim/js/config.js` |
| `ANT_VS` / `ANT_FS` shaders, `uAcidProjs` VFX | `sim/js/shaders.js` (+ `render.js`, `art.js` buffers) |
| Tech tree / Brain / inspector UI panels | `sim/js/ui.js` |
| `window.smokeWorld` API export, `stepSim` orchestrators | `sim/js/main.js` |
| Gallery renderer (extracted from `gallery.html` inline IIFE) | `sim/js/gallery.js` |

**Removed / renamed during the refactor (do not reintroduce):**
- The `techUnlocked` double-wrapper and two dead aliases (a pheromone-grid wrapper and a
  generic field-structures alias) were removed (commit `464fee0`). `seedRespawnTech` duality was
  resolved — the raid-intel.js implementation is the single canonical one, called from genome.js.
- Field structures are `world.fieldMortars[]` (structures.js), not the older generic field-array
  name; `myco_lab` is a default building, not a tech node.