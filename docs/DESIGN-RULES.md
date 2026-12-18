# MawaeNet Sim — Cardinal Design Rules

> **Binding contract.** These rules override any conflicting design text in
> `docs/tech-tree-spec.md` (which is a historical record) and in code comments.
> When a proposed change conflicts with a rule here, the rule wins.

## Rule 1 — Tech nodes grant capabilities, never stat buffs

**No tech node may grant a flat/straight stat buff.** A node must unlock a *tangible
capability* — a new unit, structure, behaviour, or interaction — not a numeric
multiplier on an existing stat.

- Violation example (removed 2026-12-17): `myco_spores` granting `+40% turret damage`
  was a stat buff. The node was deleted; `fort_turret` now prereqs only `fort_traps`.
- Allowed: a node that adds a structure (turret), a unit type (scout), a behaviour
  (wall-hugging raiders), or an interaction (gates, decoys).
- Not allowed: `+X% damage`, `+X% speed`, `+X HP`, `xN carry`, or any pure multiplier
  on an existing stat. If a node's only effect is a number, it is a stat buff — cut it.

This is the "cardinal rule" referenced by the owner. It applies to every branch of
`S.TECH_NODES` in `sim/js/config.js`.

## Rule 2 — No instant colony-wide communication; everything via local pheromones

**Colonies and ants must not receive instant, colony-wide notifications or state
changes.** Coordination happens through **local pheromones** only.

- An individual ant may only react to what it senses locally (pheromone gradient,
  nearby allies, visible threat). It must NOT be told "the colony decided X" and
  instantly switch behaviour.
- Raid mobilization, defense recall, and retreat are radius/leash-based decisions made
  per-ant from local state — not a broadcast that flips every ant at once.
- "Call for help" is a pheromone deposit that nearby ants can sense and follow, not a
  global flag.
- This preserves the pheromone design as the single coordination channel. Any feature
  that would require a colony-wide instant message is out of scope by design.

## Rule 3 — Sim tests must run at maximum supported speed

**Automated/headless sim tests must NOT run at regular speed (1.0x).** Use the
sim speed system to compress test time.

- The sim speed slider (`sim/js/config.js` `CFG.sim.simSpeed`, UI `slider-simSpeed`)
  ranges 0–20x. **20x is the maximum supported** — do not exceed it.
- Mechanism: frame `dt` is clamped to `[0.0005, 0.05]` (render.js), and
  `stepSim` chunks any `scaledDt > 0.25` into ≤24 sub-chunks (main.js). At 20x
  with a 50ms frame, `scaledDt = 1.0` → 4 chunks of 0.25. This is the ceiling.
- For headless test harnesses: set `S.CFG.sim.simSpeed = 20` (or the highest
  value the harness can sustain without frame-drop) before running.
- Rationale: keeps test wall-clock time down; the sim is deterministic enough
  that speed does not change outcomes, only compresses them.

## Provenance

- Recorded 2026-12-17 from owner direction during the tech-tree verification pass.
- `myco_spores` removal: commit `46ef08c` (structures.js turret-buff revert,
  config.js node/prereq/cost removal, ui.js description removal).