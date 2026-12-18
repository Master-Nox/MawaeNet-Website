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

## Rule 4 — Shader uniform budget must stay under mobile GLES ceiling

**Every fragment shader must declare fewer than 224 unpacked vec4 uniforms
and fewer than 896 scalar components.** This is the OpenGL ES 3.0 / WebGL2
guaranteed minimum; mobile GPUs (Adreno, Mali) commonly cap at 256 vec4s.

- Violation example (fixed 2026-12-18): `NEST_FS` grew to 301 unpacked vec4s
  after `uHoverTechCells[128]` was added; `OVERLAY_FS` reached 266 vec4s from
  `uFarmLinks[96]`; `STRUCT_FS` hit 244 vec4s from `uSporeEmitters[32]` +
  `uSporeClouds[24]`. All three exceeded the mobile ceiling, causing Firefox
  for Android to fall back to the 2D smoke renderer.
- Fix pattern: split oversized uniform arrays into dedicated shader passes
  (e.g., `HOVER_FS`, `FARM_LINK_FS`, `SPORE_FS`) so each pass stays under budget.
- Audit checklist for any new feature that adds uniforms:
  1. Count unpacked vec4s (1 per array element, not packed) and scalar components.
  2. Compare against 224 vec4s / 896 components. If over, split the pass.
  3. Verify with `node --check` and headless WebGL2 test (`noGl: false`, all programs linked).
- Rationale: desktop GPUs have 1,024–4,096 vec4s; mobile has 224–256. A shader
  that works on desktop can silently break on mobile. The uniform-budget audit
  in `MOBILE-RENDER-FIX.md` is the reference for the counting method.

## Provenance

- Recorded 2026-12-17 from owner direction during the tech-tree verification pass.
- `myco_spores` removal: commit `46ef08c` (structures.js turret-buff revert,
  config.js node/prereq/cost removal, ui.js description removal).
- Rule 4 recorded 2026-12-18 after mobile uniform-budget regression (commits
  `0986db4`, `2ed3a92`, `57ce5f7` added uniforms that pushed three shaders over
  the mobile ceiling; fixed by splitting into HOVER/FARM_LINK/SPORE passes).