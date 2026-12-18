# Tech Tree Restructure Spec (v2) — Brain-Driven Strategy Trees

> Status: DRAFT for owner review. Not implemented.
> Governing rule: DESIGN-RULES Rule 1 — every node grants a CAPABILITY (new unit,
> building, behaviour, or interaction). No stat buffs. Depth-3+ nodes introduce
> genuinely new gameplay.

## Design intent

- **Brain = identity, tech = tools.** The 9-lever genome + ES learning + per-colony
  bandit weights decide the colony's learned strategy; the tech tree supplies the
  units/buildings/interactions that push that strategy into reality.
- **Build variety, not full-tree monoculture.** Colonies may specialize in one tree
  or spread across 2-3. When a stable multi-tree build emerges, we NAME it (feature
  below).
- **Shape per tree:** symbol unit (depth 1) → two branches (depth 2) → two new
  capabilities each (depth 3) → open deeper tiers (future content).
- **Migration:** existing units/buildings are RELOCATED into the tree that fits their
  strategy, not deleted. Archer becomes gated (was free). Soldier/worker stay free.
- **AUTHORITATIVE SHAPE:** see "v4 LOCKED DECISIONS" below — it supersedes the v2/v3
  node tables earlier in this file (kept for history).

## Rule 1 cleanup flags (pre-existing numeric effects, NOT introduced by this redesign)

- `fort_reinforced` (Reinforced Walls): "2.8x wall HP" — structure durability, arguably
  inherent to a wall, but numeric. FLAG for cleanup pass.
- `myco_vault` (Hardened Vault Lab): "theft 30%→10%" — numeric modifier on an existing
  stat. FLAG for cleanup pass.
- `leader` (Leader Aura): "+move/+dmg bubble" — a stat buff already in the live game.
  FLAG for cleanup pass (leader should become a capability unit, e.g. aggro-magnet +
  coordination, not a multiplier).

These are pre-existing; this restructure does not worsen them. A separate Rule 1 cleanup
pass will rework them.

---

## FORT — strategy: turtle / defense

Symbol unit: **Bulwark** (NEW). Root strategy: hold ground, plug breaches, shield soft units.

```
fort_bulwark   [unit]   Bulwark            depth 1  — root
fort_walls     [bldg]   Reinforced Walls   depth 2  prereq: bulwark   (RELOCATED)
fort_tower     [bldg]   Watchtower         depth 2  prereq: bulwark   (RELOCATED)
fort_breachwall[unit]   Sapper-Bulwark     depth 3  prereq: fort_walls   — NEW UNIT
fort_alarm     [bldg]   Alarm Spire        depth 3  prereq: fort_tower  — NEW BUILDING
```

### fort_bulwark — Bulwark (NEW UNIT)
- **Role:** defensive specialist. Cheap, slow, high-HP.
- **Behaviour 1 — wall breach plug:** senses a hole/gap in a nearby wall (a cell that
  was a wall but is now empty/damaged). Moves to occupy it and PLUGS it (blocks enemy
  passage through that cell) until a worker arrives to rebuild the wall there. On
  rebuild-complete, the Bulwark releases and returns to normal duty. (Grounded: wall
  breach/hole detection exists via blockKind; worker rebuild is the existing wall-build
  track.)
- **Behaviour 2 — defensive bubble (automatic local):** when 2+ Bulwarks are near
  allies (archers/healers), they self-organize into a ring/circle around the soft
  units, forming a moving protective bubble. Pure local steering — no broadcast
  (Rule 2). Archers shoot from inside; healers heal from inside.
- **Not a buff:** it's a new unit with new behaviours (plug, bubble), not a multiplier.

### fort_walls — Reinforced Walls (RELOCATED from fort)
- Existing structure. Kept as-is for now (Rule 1 flag above). Grants the reinforced-wall
  block kind.

### fort_tower — Watchtower (RELOCATED from fort)
- Existing structure. Kept as-is. Grants watchtower block kind (alert + LOS).

### fort_breachwall — Sapper-Bulwark (NEW UNIT, depth 3)
- **Role:** offensive Bulwark variant. A Bulwark that can chew through ENEMY walls.
- **Behaviour:** instead of plugging holes, it attacks/breaks enemy wall cells to open
  paths for the colony. New unit type (Bulwark-lineage) with an offensive steering mode.
- **Capability:** enables wall-breaking by a unit (previously only mortars/breach-charges).

### fort_alarm — Alarm Spire (NEW BUILDING, depth 3)
- **Role:** early-warning structure.
- **Behaviour:** when an enemy enters its detection radius, it emits a pheromone "alarm"
  that nearby COLONY ants sense and react to (defensive recall via local pheromone,
  Rule 2). Also visible to the owner as a raid-warning marker.
- **Capability:** a new interaction (colony-wide early warning via pheromone), not a stat.

---

## SMOKE — strategy: assassin / swarm

Symbol unit: **Broodmother** (RELOCATED from brood). Root strategy: fight inside smoke,
swarm with smoke-born units.

```
smoke_broodmother[unit]  Broodmother       depth 1  — root (RELOCATED from brood)
smoke_stack      [bldg]  Smokestack        depth 2  prereq: broodmother (RELOCATED)
smoke_spore      [bldg]  Spore Emitter     depth 2  prereq: broodmother (RELOCATED)
smoke_wall       [bldg]  Smoke Wall        depth 3  prereq: smoke_stack  — NEW BUILDING
smoke_minion     [unit]  Spore-Minion      depth 3  prereq: smoke_spore  — NEW UNIT
```

### smoke_broodmother — Broodmother (RELOCATED)
- Existing mobile spawn point. Moved from brood→smoke so both swarm trees have a
  distinct symbol unit. Keeps its mobile-spawn behaviour.

### smoke_stack — Smokestack (RELOCATED)
- Existing smoke-emitting structure. Kept as-is.

### smoke_spore — Spore Emitter (RELOCATED)
- Existing spore-cloud structure. Kept as-is.

### smoke_wall — Smoke Wall (NEW BUILDING, depth 3)
- **Role:** a walkable smoke barrier.
- **Behaviour:** a structure that generates a dense smoke wall the colony's own ants can
  route THROUGH (smoke-adapted) but that blocks/damages enemies. An interactive terrain
  feature, not a passive emitter.
- **Capability:** new interaction (colony-shaped smoke terrain).

### smoke_minion — Spore-Minion (NEW UNIT, depth 3)
- **Role:** a small smoke-born combat unit.
- **Behaviour:** spawns from spore emitters / smoke walls; fights effectively INSIDE
  smoke clouds (smoke-tolerant steering), weak outside. A new unit type.
- **Capability:** new unit that gives smoke a native combatant.

---

## BROOD — strategy: expansion / swarm

Symbol unit: **Scout** (existing root). Root strategy: spread, mark, expand.

```
brood_scout    [unit]   Scout              depth 1  — root (existing)
brood_hatchery [bldg]   Field Hatchery     depth 2  prereq: scout   (RELOCATED)
brood_leader   [bldg]   Leader Aura        depth 2  prereq: scout   (RELOCATED)
brood_nest     [bldg]   Royal Nest         depth 3  prereq: brood_hatchery — NEW BUILDING
brood_herald   [unit]   Herald             depth 3  prereq: brood_leader   — NEW UNIT
```

### brood_scout — Scout (existing root)
- Existing recon unit. Kept as-is.

### brood_hatchery — Field Hatchery (RELOCATED)
- Existing broodmother-rooting structure. Kept as-is.

### brood_leader — Leader Aura (RELOCATED)
- Existing leader structure. NOTE: leader currently grants +move/+dmg aura (Rule 1 flag).
  Relocated here; cleanup pass will rework the aura into a capability.

### brood_nest — Royal Nest (NEW BUILDING, depth 3)
- **Role:** a queen-producing structure.
- **Behaviour:** produces a QUEEN unit (new) that anchors expansion — nearby brood
  cells grow faster / new tendril branches spawn from the nest. A new unit + new
  expansion interaction.
- **Capability:** new unit (queen) + new expansion behaviour.

### brood_herald — Herald (NEW UNIT, depth 3)
- **Role:** a scout-variant that marks raid targets.
- **Behaviour:** when it spots an enemy colony/structure, it deposits a "mark" pheromone
  that the colony's raiders sense and follow (local pheromone, Rule 2). A targeting
  interaction, not a stat.
- **Capability:** new unit + new raid-targeting interaction.

---

## PROJ — strategy: siege / raiding

Symbol unit: **Archer** (NEW gated unit, was free). Root strategy: ranged pressure,
break structures.

```
proj_archer    [unit]   Archer             depth 1  — root (NOW GATED, was free)
proj_mortar    [bldg]   Acid Mortar        depth 2  prereq: archer   (RELOCATED)
proj_sapper    [unit]   Saboteur           depth 2  prereq: archer   (RELOCATED)
proj_siege     [bldg]   Siege Ram          depth 3  prereq: proj_mortar  — NEW BUILDING
proj_demo      [unit]   Demolisher         depth 3  prereq: proj_sapper  — NEW UNIT
```

### proj_archer — Archer (NOW GATED)
- Existing archer unit, moved from free→tech-gated (owner approved). Ranged acid unit.
- Soldier/worker stay free.

### proj_mortar — Acid Mortar (RELOCATED)
- Existing entity structure. Kept as-is.

### proj_sapper — Saboteur (RELOCATED)
- Existing unit. Kept as-is.

### proj_siege — Siege Ram (NEW BUILDING, depth 3)
- **Role:** a mobile wall-breaker for raids.
- **Behaviour:** a deployable structure that advances toward an enemy wall and breaks
  it (a slower, heavier alternative to breach charges). New structure with siege
  behaviour.
- **Capability:** new structure (mobile wall-breaker).

### proj_demo — Demolisher (NEW UNIT, depth 3)
- **Role:** a saboteur-variant that plants breach charges on structures.
- **Behaviour:** instead of general sabotage, it specifically places breach charges on
  enemy walls/gates (interacts with the existing breach-charge system). New unit type.
- **Capability:** new unit + new structure-targeting interaction.

---

## MYCO — strategy: forage / economy

Symbol unit: **Tender** (NEW UNIT). Root strategy: make farming permanent, scale food.

```
myco_tender    [unit]   Tender             depth 1  — root (NEW UNIT)
myco_farmnet   [bldg]   Farm Network       depth 2  prereq: tender   (RELOCATED)
myco_vault     [bldg]   Hardened Vault Lab depth 2  prereq: tender   (RELOCATED)
myco_graft     [bldg]   Graft Hub          depth 3  prereq: myco_farmnet — NEW BUILDING
myco_synthesis [bldg]   Synthesis Lab      depth 3  prereq: myco_vault  — NEW BUILDING
```

### myco_tender — Tender (NEW UNIT)
- **Role:** the ONLY unit that can TEND farms.
- **Farming gate (owner-approved design):** anyone can grab seeds and PLANT a farm, but
  only a Tender can TEND it. Untended farms wither and die over time (the wither
  mechanic already exists). So Myco is "make farms LAST," not "access farms."
- **Capability:** new unit + new farming-tend interaction. Preserves early-game
  (seeds still plantable) and build variety (Myco not forced).

### myco_farmnet — Farm Network (RELOCATED)
- Existing farm-linking structure. Kept as-is.

### myco_vault — Hardened Vault Lab (RELOCATED)
- Existing lab structure. NOTE: currently reduces theft 30%→10% (Rule 1 flag). Kept as-is
  for now; cleanup pass will rework.

### myco_graft — Graft Hub (NEW BUILDING, depth 3)
- **Role:** links two farms into a shared super-farm.
- **Behaviour:** a structure that bonds two nearby farms into one larger output entity
  (shared storage + combined food rate). A new farm-interaction structure.
- **Capability:** new structure + new farm-linking interaction.

### myco_synthesis — Synthesis Lab (NEW BUILDING, depth 3)
- **Role:** converts food into research via a new process.
- **Behaviour:** a lab that runs a distinct food→research conversion (a new research
  pathway, not a faster version of the existing one). New building + new conversion
  interaction.
- **Capability:** new building + new food→research interaction.

---

## Brain→tech coupling (how strategy picks the tree)

The genome already has `techBranchAffinity` (genome.js ~585): fort←g[1], proj←(g[0]+0.3·g[6])/1.3,
brood←g[5], smoke←g[8], myco←(g[4]+g[7]+g[3])/3. This restructure keeps that hook but:
- Each tree's symbol unit + its two buildings form a COHERENT CLUSTER the affinity pulls
  toward together (a defense-leaning colony wants Bulwark + Reinforced Walls + Watchtower).
- Scores stay per-node, so multi-tree spread is still possible (owner's "spread across
  3 trees" case). The affinity makes the coherent cluster naturally dominant; it does not
  forbid cross-tree picks.
- The depth-completion drive (techDepthWeight, shipped earlier) pushes colonies to finish
  a chain rather than ping-pong siblings.

## Build-naming feature (owner request, follow-up)

When a colony's unlocked set spans ≥3 trees with ≥2 nodes each (a stable multi-tree
build), NAME it (e.g. "Assassin-Turtle", "Swarm-Siege") and surface it in inspect. This
is a separate feature, tracked here, not part of the node-table implementation.

## Implementation order (proposed, for owner approval)

1. Config: restructure TECH_NODES per the tables above (relocations + new node ids).
2. New units: Bulwark, Sapper-Bulwark, Spore-Minion, Royal-Nest-queen, Herald, Demolisher,
   Tender (role registration, steering, render).
3. New buildings: Alarm Spire, Smoke Wall, Royal Nest, Siege Ram, Graft Hub, Synthesis Lab
   (structure kinds / entity structures, build tracks, render).
4. Farming-tend gate (Tender-only tend; untended wither — extend existing wither mechanic).
5. AI coupling: verify branch affinity + depth drive pick the new clusters.
6. Build-naming feature (separate).
7. Rule 1 cleanup pass (fort_reinforced, myco_vault, leader aura) — separate, after.

## v4 LOCKED DECISIONS (owner-confirmed 2026-12-18)

The node tables above (v2/v3) are SUPERSEDED by the following locked decisions. This is
the authoritative shape.

### FORT — turtle / defense
```
fort_bulwark   [unit]  Bulwark            depth 1 — plugs wall holes + variable-size protection
                       bubble (any protectee; size = Bulwark count; gap refills on death)
fort_walls     [bldg]  Reinforced Walls   depth 2 prereq: bulwark   (RELOCATED)
fort_tower     [bldg]  Watchtower         depth 2 prereq: bulwark   (RELOCATED)
fort_turret    [bldg]  Turret             depth 3 prereq: fort_walls  — SHOOTING structure
fort_carrier   [unit]  Carrier            depth 3 prereq: fort_tower  — NEW UNIT: carries &
                       deploys a turret/structure on its back, walks it into position, retracts.
                       Mobile siege/defense platform; pairs with the Bulwark bubble.
```
- Bulwark bubble: any protectee type (not just ranged); size 1..N Bulwarks ring the
  protectee; large sizes form a concrete barrier enemies must chew through, gap refills.
- Defender idea CUT (Healer already repairs units+structures). Colossus-as-wall CUT (not
  new gameplay). Carrier (mobile structure platform) is the game-changing depth-3 unit.

### SMOKE — assassin / swarm
```
smoke_wisp     [unit]  Wisp               depth 1 — cheap, fast, weak, short-range smoke-sight
smoke_stack    [bldg]  Smokestack         depth 2 prereq: wisp     (Spore Emitter MERGED in)
smoke_smoker   [unit]  Smoker             depth 2 prereq: wisp     — trades its own HP for smoke
                       clouds (mobile smoke generation while raiding; own units see through it)
smoke_minion   [unit]  Spore-Minion       depth 3 prereq: smoke_stack — fights inside clouds
smoke_broodmother[unit] Broodmother       depth 3 prereq: smoke_smoker — RELOCATED; pumps out
                       wisps + workers ONLY at a fast rate (no other units; distinct from Queen)
```
- Wisp is the cheap root (not Broodmother). Smokestack kept over Spore Emitter (merged).
- Broodmother at depth 3, wisp+worker spawner only.

### BROOD — expansion / swarm
```
brood_scout    [unit]  Scout              depth 1 — recon: gather+REPORT intel (raid locations,
                       incoming attacks), fast + weak. BEHAVIOR FIX: stop drifting far away.
brood_warcamp  [bldg]  War-Camp           depth 2 prereq: scout    — War-Drum: raider
                       coordination beacon; units near it pick a SHARED target as a group
                       (local pheromone "war-call", Rule 2), march coordinated.
brood_leader   [unit]  Leader             depth 2 prereq: scout    — aura ACCEPTED as-is (tactical
                       mind-game); ADD VISUAL for aura-affected units (auraBuff flag exists, not
                       yet rendered — hook a glow/tint).
brood_queen    [unit]  Queen              depth 3 prereq: brood_warcamp — 5x unit, spawns
                       LEADERS + SOLDIERS on the battlefield, huge HP, slow, ONE at a time,
                       large food cost, CONSUMES food to produce while fielded.
brood_hivespire[bldg]  Hive-Spire         depth 3 prereq: brood_leader — wide-spread pheromone
                       waves: relays/amplifies a local pheromone signal across a much larger
                       radius (swarm grows its coordination reach; still pheromone-based, Rule 2).
```
- Scout behavior fix is mandatory (gather+report, not drift).
- War-Camp = War-Drum (group target coordination). Hive-Spire = wide pheromone waves.
- Nursery CUT (same as Broodmother but worse). Swarm-Ling CUT (competes with Wisp).
- Leader aura kept but aura-affected units get a visual.

### PROJ — siege / raiding
```
proj_archer    [unit]  Archer             depth 1 — ranged acid (NOW GATED, was free)
proj_mortar    [bldg]  Acid Mortar        depth 2 prereq: archer   (RELOCATED)
proj_sapper    [unit]  Saboteur           depth 2 prereq: archer   — structure-chewing raider
                       (clarify desc: no projectiles, siege specialist)
proj_extraction[bldg]  Extraction Point   depth 3 prereq: proj_mortar — NEW BUILDING: a forward
                       loot node; workers collect from it (treated like a farm/enticing
                       structure) so raiders don't carry loot back themselves.
proj_demo      [unit]  Demolisher         depth 3 prereq: proj_sapper — plants breach charges
                       on structures (interacts with existing breach-charge system).
```
- Breach-Ramp CUT ("going over a wall adds nothing when we already break walls").
- Acid-Minefield CUT ("doesn't work for raiding").
- Extraction Point = forward loot node workers collect from (raiding-value logistics).

### MYCO — forage / economy
```
myco_farmer    [unit]  Farmer             depth 1 — ONLY unit that tends farms (untended wither).
                       Anyone can plant seeds/farms; only Farmer makes them LAST. (Renamed from Tender.)
myco_farmnet   [bldg]  Farm Network       depth 2 prereq: farmer   (RELOCATED)
myco_vault     [bldg]  Hardened Vault Lab depth 2 prereq: farmer   (RELOCATED; Rule 1 cleanup later)
myco_compost   [bldg]  Compost Hub        depth 3 prereq: myco_farmnet — turns ENEMY KILLS into
                       food (recycling interaction).
myco_trade     [bldg]  Trade Alliance     depth 3 prereq: myco_vault — PERMANENT colony alliance +
                       food trade network (both prosper). Builds on existing boss-alliance system
                       (spider.js areColoniesAllied / warAlliedMask) generalized to permanent+trade.
```
- Graft Hub CUT ("Farm Network but worse"). Compost Hub (enemy kills→food) confirmed.
- Trade Alliance SCOPED IN: generalize existing temporary boss-alliance into permanent + trade.

### BRAIN BEHAVIORS vs NODES (owner-confirmed 2026-12-18)

Some existing capabilities move from tech nodes to **genome-driven brain behaviors**
(brain = identity; these are learned, not purchased). The rest stay as nodes.

**BECOME BRAIN BEHAVIORS (cut as nodes, re-gated on genome levers):**
- **Maze/baffle building** (was `fort_maze`) → `defenseInvestment` (g[1]). Peacetime
  auto-baffles; gate-asymmetric (own ants pass gates freely = short internal paths,
  enemies navigate long maze). High-defense colonies maze-ify, low-defense don't.
- **Smoke behaviors** (`smoke_trails`, `smoke_sight`, `smoke_genes`, `smoke_search`) →
  `smokeAffinity` (derived from riskTolerance g[8] + aggression g[0]). Smoke-tolerance
  is a learned identity: colonies that lean bold/aggressive become smoke-adapted over
  time. (smoke_blight had no live effect → CUT.)
- **Boss Hunter** (`proj_bosshunter`) → `bossResponse` (g[6]). Boss-marking pheromone
  beacon; boss-hunting is a learned identity, not purchased.

**STAY AS NODES:**
- `proj_pillage` (Lab Siphon — raiders steal research), `proj_breach` (Breach Charges)
  → deeper Proj tiers.
- `myco_overclock` (Myco Vat), `myco_traplab` (Volatile Spores), `myco_pherotrails`
  (Pheromone Trails — forager route-marking) → Myco nodes.
- Traps → Fort node (owner confirmed "should be a node").

**CUT:**
- `fort_oneway` (One-Way Gates), Shieldguard unit (`brood_bodyguard`, replaced by
  Bulwark), `smoke_blight` (dead), `brood_nursery` (Field Hatchery).
- Decoy Beacon (`fort_decoy`) — KEEP for later (not cut, just deferred).

### Build-naming feature — CONFIRMED, going for it.
Threshold: when a colony's unlocked set spans ≥3 trees with ≥2 nodes each (a stable
multi-tree build), NAME it (e.g. "Assassin-Turtle", "Swarm-Siege") and surface in inspect.

### POST-RESTRUCTURE: balance pass (owner flagged)
Raids are currently very attacker-sided. After the whole restructure lands, run a balance
pass on raid offense/defense equilibrium. Tracked here so it isn't forgotten.

## Implementation order (proposed, for owner approval)

1. Config: restructure TECH_NODES per the locked v4 tables (relocations + new node ids).
2. New units: Bulwark, Carrier, Wisp, Smoker, Spore-Minion, Scout-fix, Queen, Demolisher,
   Farmer (role registration, steering, render).
3. New buildings: Turret(fort), War-Camp, Hive-Spire, Extraction Point, Compost Hub,
   Trade Alliance (structure kinds / entity structures, build tracks, render).
4. Farming-tend gate (Farmer-only tend; untended wither — extend existing wither mechanic).
5. Aura visual for aura-affected units (hook existing auraBuff flag).
6. Trade Alliance: generalize boss-alliance (spider.js) into permanent + food-trade.
7. AI coupling: verify branch affinity + depth drive pick the new clusters.
8. Build-naming feature (separate).
9. Rule 1 cleanup pass (fort_reinforced 2.8x HP, myco_vault theft-reduction, leader aura)
   — separate, after.
10. Raid balance pass (attacker-sided raids) — after the restructure lands.