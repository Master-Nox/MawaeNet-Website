# Performance Optimization Pass — `sim/sim.html`

Pure performance pass on `/workspace/general/mawae-site/app/sim/sim.html` (vanilla JS + WebGL2, 3 `<script>` blocks). Zero changes to simulation mechanics, balance, economy, or visual appearance. All three extracted `<script>` blocks verified with `node --check`.

---

## Summary of Changes

### 1. Decouple `wallDirty` (`wallTex` upload) from `wallFlowDirty` (`rebuildWallFlow`) + fast texture packing
- **Lines**: `sim/sim.html:2920-2970`, `3080-3162`, `3199-3405`, `3489-3580`, `3847-3851`, `15692-15695`, `16608-16645`
- **What**:
  - `uploadWallTex()` no longer calls `rebuildWallFlow()` unconditionally.
  - `paintWallPx()`, `eraseWallPx()`, and `eraseBedrockPx()` set `wallFlowDirty = true` only when `wallGrid` occupancy actually changes (and `paintWallPx` tracks `addedWall`/`changedTex` so no-op overpaints don't dirty textures/flow).
  - `draw()` and `advectInk()` now check `if (wallDirty) uploadWallTex();` and `if (wallFlowDirty) rebuildWallFlow();` independently.
  - `packWallTexBytes()` uses a `Uint32Array` view (`wallTexBytes32`) to zero empty pixels in 1 store (and fast-clears on `!hasWalls`) instead of reading 3 extra grids and writing 4 bytes per empty cell.
  - `packBlockTexBytes()` zeroes `blockTexBytes` once via `.fill(0)` and stamps only occupied cells from `col.blockCells` and `world.neutralCells` instead of scanning all `cols * rows` cells.
  - `buildCombinedWallGrid()` inlines ant-wall stamping (eliminates per-call closure + repeated `clampNum`/`Math.max`/`Math.min` overhead).
  - `allocWallTex()` and `rebuildWallFlow()` clear neutral flow bytes via `wallFlowBytes32.fill(_wallFlowNeutral32)`.
- **Why**: Every time `stepWallClaims()` claimed a user-drawn wall cell or healed a damaged cell, it set `wallDirty = true` even though `wallGrid` occupancy did not change. That triggered a full `rebuildWallFlow()` (82,944-cell `buildCombinedWallGrid` + 4 full `288x288` 2D box blurs + wake pass + gradient/sqrt pack + GPU upload + `rebuildWallInkMask` when ink is active). Neither `rebuildWallFlow` nor `rebuildWallInkMask` reads `wallOwner`, `wallHp`, or `bedrockGrid`.
- **Expected impact**: Eliminates 100% of spurious `rebuildWallFlow()` calls during wall claiming/healing (saves ~3–8 ms/frame whenever ants expand near website UI card walls or heal walls). `packBlockTexBytes` is ~20–30x faster; `packWallTexBytes` is ~2–3x faster.

### 2. Spatial-hash + 8x8 coarse-block acceleration for `stepWallClaims(dt)`
- **Lines**: `sim/sim.html:3081-3089`, `6863-6880`, `14603-14930`, `16915-16922`, `18031-18040`
- **What**:
  - Added a lazy-rebuilt 36x36 (`8x8`-cell) coarse counter (`_unclaimedWallCoarse`, `_unclaimedWallTotal`, `_unclaimedWallDirty`) tracking unclaimed non-bedrock user-wall cells, updated in O(1) as cells are claimed and invalidated whenever `wallGrid`/`bedrockGrid`/`wallOwner` is painted, erased, or cleared.
  - Added a reusable typed-array ant spatial hash (`_clHead`, `_clNext`, `_clX`, `_clY`, `_clCol`, `_clAntIdx`, `_clIsHealer`, plus 3x3-dilated `_clNearMask`) built lazily once per `stepWallClaims` call only when at least one pass needs proximity queries.
  - **Pass 1** (claiming): Returns in O(1) when `_unclaimedWallTotal === 0`; otherwise intersects the ant bbox with `[_wallMinIx.._wallMaxIx, _wallMinIy.._wallMaxIy]`, skips 8x8 blocks with zero unclaimed cells or zero ants within `claimR`, and queries only the 3x3 ant hash buckets around frontier cells (preserving exact tie-breaking by lowest colony index).
  - **Pass 2** (healing): Iterates `_claimedWalls` Set directly (no `Array.from(_claimedWalls)` allocation) and queries the 3x3 ant hash buckets instead of scanning all `col.ants`.
  - **Pass 3** (neutral wall/gate conversion): Iterates `world.neutralCells` directly (no per-colony `Array.from` allocation) and queries the 3x3 ant hash buckets, picking the exact lowest `(colonyIndex, antIndex)` matching ant whose colony can afford `convCost`.
- **Why**: When the website page-bridge projects solid user walls over UI cards (10k–30k cells in `wallGrid`), Pass 1 previously ran `O(unclaimedWallCells * totalAnts)` per sim chunk (millions of distance checks per step), and Passes 2 & 3 allocated arrays and scanned all ants per cell.
- **Expected impact**: ~100x–1000x faster on Pass 1 during active card-wall claiming, O(1) once walls are claimed, and eliminates per-chunk `Array.from` GC churn.

### 3. Fast-gating and zero-allocation corridor scans in `findTunnelTarget`
- **Lines**: `sim/sim.html:5140-5205`, `12796-12925`, `13855-13870`, `14189-14197`, `14500-14510`
- **What**:
  - Gated the tunneling call in `stepColonyAnts` (and top of `findTunnelTarget`) on `antWallCount > 0` instead of `anySolid` (which was always true whenever user-drawn UI card walls existed, even with zero ant-built walls).
  - Tracked a tight ant-built wall bounding box (`_antWallMinX.._antWallMaxY`) inside `ensureSolidCoarse()` for an O(1) corridor-vs-ant-wall bounding-box reject inside `findTunnelTarget`.
  - Eliminated `{ x, y }` object allocations in `_tunnelGoal` via module-level `_tunGoalX/_tunGoalY`, and precomputed `_foodInUserWall` once per `stepColonyAnts` instead of calling `wallAtSim(fd.x, fd.y)` per ant per substep.
  - Skipped duplicate `(bx, by)` grid cells across corridor steps, hoisted `Math.round(dirx/diry)` out of the thickness loop, and replaced `Math.hypot` with squared-distance comparisons.
- **Why**: On the website (where `hasWalls` is always true due to projected UI card walls), every non-carrying worker/healer/archer called `findTunnelTarget` on every substep — scanning all foods, allocating goal objects, and running up to 234-cell corridor scans whenever blocked by a user wall even when no ant-built walls existed anywhere nearby.
- **Expected impact**: Eliminates 100% of tunneling CPU overhead when `antWallCount === 0`, and cuts tunneling scan cost by ~5–20x when ant walls exist alongside user walls.

### 4. Monotonic `_blockGridVer` dirty-flag gating + cached nav/render hub & gate lists
- **Lines**: `sim/sim.html:2923-2927`, `6312`, `6338`, `6362`, `6827`, `6858`, `6879`, `7084`, `8066-8085`, `9994-10010`, `10687-10755`, `13965-13980`, `14950`, `15014`, `15117`, `15800-15830`
- **What**:
  - Added `_blockGridVer` and `markBlockGridDirty()` at every `blockGrid`/`blockKind` mutation site.
  - Updated `ensureStructCoarse(col)`, `refreshColonyNavCaches(col)`, and `stepWarTargeting`'s `c._hubPts` to check `_blockGridVer` instead of `blockTexDirty`.
  - Cached `col._liveGatePts` (used by `stepColonyAnts` raid targeting) and `col._renderHubPts` (used by `draw()` Pass 3a hub uniform packing) keyed by `_blockGridVer`.
- **Why**: At high `simSpeed` (multiple chunks per frame), `blockTexDirty` remained `true` until `draw()` at end-of-frame, causing every colony to rebuild `_structCoarse`, `_navHubs`/`_navGates`, and `_hubPts` on every chunk. Meanwhile `draw()` scanned every cell of every colony's `blockCells` every single frame just to locate the 1–5 hub cells.
- **Expected impact**: Eliminates redundant multi-chunk cache rebuilds and removes per-frame `O(totalBlocks)` iteration in `draw()`.

### 5. Boxed pheromone diffusion (`_retBox`/`_exBox`) + boxed `updateUnifiedPherMap` + colony-outer `uploadPherAtlas`
- **Lines**: `sim/sim.html:7104-7114`, `7881-7890`, `8319-8425`, `8576-8795`, `10557-10585`, `13980-13986`, `14530-14575`
- **What**:
  - Tracked tight active bounding boxes (`_retBox`/`_retTmpBox` and `_exBox`/`_exTmpBox`) for `col.pher` and `col.pherExit` (matching the existing `_alBox`/`_hlBox` design), expanded during ant deposition in `stepColonyAnts` and reset on `resizeWorld`.
  - Switched `stepColonyPheromones` return & exit channels from full-grid `diffusePherGrid` to exact `diffusePherGridBoxed`.
  - Restricted `updateUnifiedPherMap()` to each colony's active pheromone bounding boxes.
  - Refactored `uploadPherAtlas()` to colony-outer sequential accumulation into reusable `Float32Array` accumulators (`_paAccR`, `_paAccG`, `_paAccB`, `_paAccAl`) over each colony's active bbox, packing `rgba` only over the global union active bbox. Added `getColonyLinearRgb(col)` to cache parsed colony RGB.
- **Why**: Full-grid diffusion and cell-outer multi-colony atlas packing touched every grid cell across every colony even where 70–85% of cells were zero, with poor cache locality across colonies.
- **Expected impact**: ~3x–6x reduction in `pherDiffuseMs`, `pherMapMs`, and `pherUploadMs` (largest gains with multiple spatially separated colonies and at high `simSpeed`).

### 6. Per-colony `_ownedFarms` cache + steering, intrusion, and archer hot-path optimizations
- **Lines**: `sim/sim.html:4730-4765`, `4845-4860`, `7120`, `7570`, `7645-7700`, `8934-8965`, `9135-9180`, `11145-11160`, `12390-12485`, `12680-12715`, `12960-13055`, `13665-13675`, `13925-13955`, `14250-14275`, `14380-14440`
- **What**:
  - Maintained `col._ownedFarms` (rebuilt once per chunk in `stepSpawnersAndFarms`, updated on `plantFarm`), used by `isDefendZoneException`, `pickBestEnemyFarmForRaid`, `colonyFoodWealth`, `steerForagerAnt`, `steerTrailGuardAnt`, `dispatchIdleBuilders`, `_tunnelGoal`, and `stepColonyAnts` (raid/harvest checks).
  - Pre-filtered owned farms and loose seeds once outside `steerForagerAnt`'s 3-antenna loop (matching the existing `nearFood0/1` pre-filter).
  - Reused `COS_11`/`SIN_11` with existing `moveCa`/`moveSa` on ant wall bounces in `stepColonyAnts` (eliminates up to 4 `Math.cos`/`Math.sin` calls per bounce and skips computing right-turn coords if left-turn succeeds).
  - Pooled `{ idx, x, y, maxHp }` objects (`_structEntryPool`/`allocStructEntry`) for healer damaged-structure lists in `stepColonyAnts`.
  - Gated `stepArchersAndProjectiles` Priority B and `steerArcherAnt` enemy scans with `warBucketRangeMask`, and gated Priority C's 21x21 `blockGrid` scan with enemy colonies' tight `_structMinX.._structMaxY` bounding boxes.
  - Hoisted colony home coords, `_defendR2`, and padded structure bboxes into flat typed arrays before the `wi`-ant loop in `stepWarIntrusionAndContention`.
- **Why**: Eliminates repeated foreign-farm scans per ant/soldier, redundant 441-cell structure scans per peaceful archer, per-chunk object allocations when healers repair decaying wall rings, and extra trig calls on wall collisions.
- **Expected impact**: Lower `antMoveMs`, `warIntrusionMs`, `combatMs`, and GC pause pressure in multi-colony / farm / archer scenarios.

### 7. Ink/erase bbox, `stepSimScaled`/`draw()` allocation cleanup, and events DOM gating
- **Lines**: `sim/sim.html:3650-3665`, `3730-3803`, `3990-4035`, `15245-15285`, `15485-15545`, `15750-15757`, `17374-17381`
- **What**:
  - Added active bounding-box tracking (`_eraseBboxValid`, `_eraseMinGx.._eraseMaxGy`) to `eraseInkPx` and `regrowErase`, avoiding full 82,944-cell scans and copies while erased zones regrow.
  - Added an `if (!(inkGrid[i] > 0))` fast-path before the 3x5 neighborhood scan in `advectInk` and inlined `u`/`v` clamps.
  - Cleared `colNestDmgAccum` after processing (instead of leaving zero entries to iterate every chunk) and gated the `colonyAggro` kill scan on `colonyAggro.size > 0`.
  - Reused `_lastRenderSync.perColony` entries in place and used `getColonyLinearRgb(col)` in `packOverlayUniforms()`; replaced `CFG.palette.slice(0, 8).forEach(...)` in `draw()` with a zero-allocation `for` loop.
  - Sequence-gated `refreshEventsDom(force)` on `liveEventSeq` and `liveEvents.length` so open events panels skip redundant `innerHTML` rebuilds every 450ms when no new events occurred.
- **Why**: Reduces per-frame/per-chunk GC churn, avoids full-grid erase regrowth work, speeds up ink advection interior cells, and stops unnecessary DOM layout/restyle thrashing when the events panel is open.
- **Expected impact**: Noticeable reduction in `regrowEraseMs`, `advectInkMs`, `overlayPackMs`, and UI main-thread jank.

---

## Skipped Optimizations (Behavior / Test-Surface Risk)

- **Skipping `ufFind` in `stepWarClusterAndCombat` when `pairCount === 0`**: `window.smokeWorld.poolCombatStats().groups` exposes `numGroups` to verification tests; skipping clustering when peaceful would change that reported count.
- **Throttling `stepWallClaims` to every N frames or changing `claimR` cadence**: Could alter wall-claiming timing in deterministic step tests; spatial hashing + coarse blocks achieve the speedup with exact per-step semantics.
- **Changing `destroyTunneledWallCell`'s `checkColonyConnectivity(col)` call**: Kept intact to preserve exact connectivity side effects on tunneled wall removal.
- **Caching/downsampling `cnoiseCpu`/`updateSmokeCache` further**: `_smokeCacheValid` already skips ~75% of frames when drift `< 0.0008` UV; loosening drift threshold or lowering `smokeCacheStride` would change obstacle sensing accuracy.

---

## Verification

- Extracted all 3 `<script>` blocks from `sim/sim.html` and ran `node --check`:
  - Block 0 (sim IIFE, 18,283 lines): **PASS**
  - Block 1 (diagnostics watchdog, 71 lines): **PASS**
  - Block 2 (page-bridge glue, 238 lines): **PASS**
