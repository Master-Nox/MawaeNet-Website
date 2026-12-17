# Mobile WebGL2 Rendering Failure — Root Cause & Fix

Date: 2026-12-17
Target: `sim/sim.html` (WebGL2 ant-colony simulation background, Samsung Galaxy S26 / Firefox for Android fallback to 2D smoke renderer)

---

## Executive Summary

On mobile WebGL2 (Firefox for Android on Samsung Galaxy S26), `sim/sim.html` fell back to the 2D canvas renderer (`window.__noGl = true` -> `startFallback()`) because **`OVERLAY_FS` exceeded the OpenGL ES 3.0 / mobile GPU fragment uniform budget (`GL_MAX_FRAGMENT_UNIFORM_VECTORS` / `GL_MAX_FRAGMENT_UNIFORM_COMPONENTS`)**.

Specifically, before this fix:
- **`OVERLAY_FS` declared 1,265 scalar uniform components / 326 ESSL-packed `vec4` vectors / 396 unpacked (1-`vec4`-per-array-element) vectors** — plus a dynamically indexed `const float bayer8[64]` array (16–64 extra constant-bank vectors on Adreno/Mali).
- OpenGL ES 3.0 / WebGL2 only guarantees **`MAX_FRAGMENT_UNIFORM_VECTORS >= 224`** (`MAX_FRAGMENT_UNIFORM_COMPONENTS >= 896`), and Qualcomm Adreno native GLES drivers (used by Firefox for Android) commonly cap at **`256` vectors (`1,024` components)** (with strict driver register banks around 256–384 vec4s).
- Commit `3c8258d` (`wt/farms`) added `uFoodWither[32]` (+32 unpacked vec4s / +32 comps) and `uFarmWH[32]` (+32 unpacked vec4s / +64 comps) to `OVERLAY_FS`, pushing it from 293 -> **326 ESSL-packed vec4s** (332 -> **396 unpacked vec4s**, 1,169 -> **1,265 components**).
- **`NEST_FS` was also over/near the 224/256 mobile ceiling** at **236 unpacked vec4s** (+16–64 from `bayer8[64]`) after commit `caf403c` added `uNestTactic[32]`, and `nestProg` was not checked in the program-link fallback guard (which would have thrown a `TypeError` in `draw()` if `nestProg` failed alone).
- Additionally, commit `9cce073`'s switch from `precision highp float` to `precision mediump float` was both unnecessary for WebGL2 (ESSL 3.00 §4.5.2 **mandates** full IEEE-754 `highp float` and 32-bit `highp int` in both vertex and fragment shaders) and actively harmful on true-FP16 mobile GPUs (where `FIELD_FS`'s `permute(x)` reaches `((288*34)+1)*288 = 2,820,384 > 65,504` FP16 max -> `Inf`/`NaN` smoke, and `ANT_VS`/`ANT_FS`'s bit-packed `aAnt.z` up to `8,159` exceeds FP16's exact integer limit of `2,048`).

---

## Full Shader Audit (Before vs After)

### Spec & Mobile Hardware Limits
| Limit | GLES 3.0 / WebGL2 Guaranteed Min | Common Mobile (Adreno GLES / Firefox Android) | Desktop Chrome (D3D11/OpenGL) |
| --- | ---: | ---: | ---: |
| `MAX_FRAGMENT_UNIFORM_VECTORS` | **224** | **256** (some 512) | 1,024–4,096 |
| `MAX_FRAGMENT_UNIFORM_COMPONENTS` | **896** | **1,024** | 4,096–16,384 |
| `MAX_TEXTURE_IMAGE_UNITS` | **16** | 16–32 | 16–32 |
| `MAX_VARYING_VECTORS` | **15** | 15–31 | 31 |

> Note: On mobile GLES drivers (notably Adreno and Mali), dynamically indexed `float[N]` / `vec2[N]` / `vec3[N]` uniform arrays are frequently allocated at **1 full `vec4` register per element** (16-byte stride), so both the ESSL 3.00 spec-packed count *and* the conservative 1-`vec4`-per-element count must stay below **224**.

### Before Fix
| Shader | Scalar Comps (min 896) | ESSL-Packed Vec4s (min 224) | 1-Vec4/Elem Unpacked (min 224) | `bayer8[64]` Const Array | Samplers (min 16) | Status vs Mobile GLES 3.0 |
| --- | ---: | ---: | ---: | :---: | ---: | --- |
| `FIELD_FS` | 449 | 120 | 140 | No | 2 | Pass (32 wasted vec4s from unused `uNests[32]`) |
| `DITHER_FS` | 35 | 11 | 14 | Yes (+16..64) | 1 | Pass |
| **`OVERLAY_FS`** | **1,265** | **326** | **396** | **Yes (+16..64)** | 0 | **FAIL (>224/256 vec4s & >896/1024 comps)** |
| `ANT_FS` | 104 | 34 | 37 | Yes (+16..64) | 0 | Pass |
| **`NEST_FS`** | 595 | 149 | **236** | **Yes (+16..64)** | 2 | **AT RISK / FAIL (>224 unpacked; >256 w/ bayer8)** |
| `WALL_FS` | 103 | 34 | 36 | Yes (+16..64) | 1 | Pass |
| `SPIDER_FS` | 58 | 15 | 19 | Yes (+16..64) | 0 | Pass |
| `BLIT_FS` | 3 | 1 | 2 | No | 1 | Pass |

### After Fix
| Shader | Scalar Comps (min 896) | ESSL-Packed Vec4s (min 224) | 1-Vec4/Elem Unpacked (min 224) | `bayer8[64]` Const Array | Samplers (min 16) | Headroom under 224 min (Unpacked) |
| --- | ---: | ---: | ---: | :---: | ---: | ---: |
| `VS` | 0 | 0 | 0 | No | 0 | 224 |
| `FIELD_FS` | 321 | 88 | 108 | No | 2 | +116 (48% used) |
| `DITHER_FS` | 35 | 11 | 14 | No (bitwise) | 1 | +210 (6% used) |
| **`OVERLAY_FS`** (Pass 3b-1) | **622** | **163** | **169** | No (bitwise) | 0 | **+55 (75% used)** |
| **`VFX_FS`** (Pass 3b-2) | **523** | **131** | **136** | No (bitwise) | 0 | **+88 (61% used)** |
| `ANT_VS` | 8 | 2 | 4 | No | 0 | +220 |
| `ANT_FS` | 104 | 34 | 37 | No (bitwise) | 0 | +187 (17% used) |
| **`NEST_FS`** | **595** | **164** | **172** | No (bitwise) | 2 | **+52 (77% used)** |
| `WALL_FS` | 103 | 34 | 36 | No (bitwise) | 1 | +188 (16% used) |
| `SPIDER_FS` | 58 | 15 | 19 | No (bitwise) | 0 | +205 (8% used) |
| `BLIT_FS` | 3 | 1 | 2 | No | 1 | +222 (1% used) |

Other GLES 3.0 checks verified clean:
- **Texture units**: At most 2 samplers per shader (`FIELD_FS`, `NEST_FS`); highest bound texture unit is `gl.TEXTURE6` (< `MAX_TEXTURE_IMAGE_UNITS` min 16).
- **Varyings**: At most 1 varying (`flat vec4 vAnt` in `ANT_VS`/`ANT_FS`) (< `MAX_VARYING_VECTORS` min 15).
- **Texture formats**: Only `RGBA8` and `RG8` (`UNSIGNED_BYTE`) — both core color-renderable/filterable WebGL2 formats.
- **Loop bounds**: All shader loops use compile-time constant upper bounds (`MAX_*`) with uniform early `break`.
- **`#version 300 es`**: Confirmed on line 1 with zero preceding whitespace/newlines in all 11 shaders.

---

## Fixes Applied in `sim/sim.html`

1. **Packed `OVERLAY_FS` food & farm uniforms (zero capacity or visual loss)**:
   - **Food**: Pre-computed `baseR` (incorporating `fd.z` and `witherScale`) and `effVis` (incorporating `vis` and wither fade) on the CPU in `packOverlayUniforms()`, and packed both into `uFoods[i].z = Math.round(baseR * 64) + clamp(effVis, 0, 0.998)` (decoded in GLSL via `floor(fd.z) / 64.0` and `fract(fd.z)`). Eliminated `uFoodVis[32]` and `uFoodWither[32]` (**−64 unpacked vec4s**).
   - **Farms**: Moved `uFarmWH[i]` (`fw, fh`) into `uFarms[i].zw`, packed `isBlack * 64 + colIdx + clamp(poolFrac, 0, 0.998)` into `uFarmMeta[i].x`, and moved `fm.seed` into `uFarmMeta[i].w`. Eliminated `uFarmWH[32]` (**−32 unpacked vec4s**).
2. **Split `OVERLAY_FS` into two compositing passes into `overlayFbo` (exact draw order preserved)**:
   - **Pass 3b-1 (`OVERLAY_FS` / `overlayProg`)**: Spawners, farms, and food blobs (**169 unpacked / 163 packed vec4s, 622 comps**).
   - **Pass 3b-2 (`VFX_FS` / `vfxProg`)**: Loose seeds, healing beams, and acid projectiles/splats (**136 unpacked / 131 packed vec4s, 523 comps**). Only draws when `seedCount > 0 || healBeamCount > 0 || acidProjCount > 0`.
   - All `MAX_*` caps (`MAX_FOODS=32`, `MAX_FARMS=32`, `MAX_SPAWNERS=32`, `MAX_SEEDS=32`, `MAX_COLONIES=32`, `MAX_HEAL_BEAMS=32`, `MAX_ACID_PROJS=64`, `MAX_HUBS_UNIFORM=64`) remain completely unchanged.
3. **Packed `NEST_FS` per-colony metadata**:
   - Merged `uNestAggro[32]`, `uNestAllied[32]`, and `uNestTactic[32]` into a single `uniform vec3 uNestMeta[32]` (`x = aggro`, `y = allied`, `z = tactic`), dropping `NEST_FS` from **236 -> 172 unpacked vec4s** (**−64 unpacked vec4s**).
4. **Removed dead uniform from `FIELD_FS`**:
   - Removed unused `uniform vec4 uNests[32]` (**−32 vec4s / −128 comps**).
5. **Replaced `const float bayer8[64]` in all 6 dithered shaders with bit-exact integer Bayer formula**:
   - Replaced the dynamically indexed 64-float constant array in `DITHER_FS`, `OVERLAY_FS`, `VFX_FS` (new), `ANT_FS`, `NEST_FS`, `WALL_FS`, and `SPIDER_FS` with 6 lines of GLSL ES 3.00 bitwise math (`x ^ y` bit-interleave), verified 0/64 mismatches against the original table. Eliminates constant-bank pressure on Adreno/Mali.
6. **Restored uniform `precision highp float; precision highp int;` across all 11 shaders (both VS and all 9 FS)**:
   - Guaranteed mandatory by WebGL2 / ESSL 3.00 §4.5.2.
   - Matching precision in `VS`/`ANT_VS` and every fragment shader prevents any cross-stage precision link error.
   - Prevents FP16 overflow in `FIELD_FS` `permute()` (`2.82e6 > 65,504`) and FP16 precision loss in `ANT_VS`/`ANT_FS` bit-packed `aAnt.z`/`aAnt.w` and high-DPI coordinates on Galaxy S26.
7. **Added detailed shader/program failure diagnostics to `window.__mawaeDiag`**:
   - `compile()` and `buildProgram()` now accept a `progName` and record `{ prog, stage: 'VS'|'FS'|'LINK', log }` into `window.__mawaeDiag.shaderErrors` (and concise strings into `window.__mawaeDiag.errs`).
   - WebGL2 context setup records `window.__mawaeDiag.glLimits` (`maxFragUniVecs`, `maxFragUniComps`, `maxVertUniVecs`, `maxTexUnits`, `maxTexSize`, `renderer`, `version`).
   - The fallback guard now checks **all 9 programs** (including `vfxProg`, `nestProg`, and `spiderProg`), records `window.__mawaeDiag.failedProgs` and `window.__mawaeDiag.shaderFail` (with failing program name + first GL info log), and `startFallback()` records the failing shader name into `window.__mawaeDiag.shaderFail` and `window.__mawaeDiag.fallbackReason`.

---

## Verification

- **Syntax check (`node --check`)**: All 3 `<script>` blocks extracted from `sim/sim.html` passed `node --check` cleanly.
- **Uniform budget verification**: Automated parser confirmed all 11 shaders are strictly below the GLES 3.0 minimum (`<= 172/224` unpacked vec4s, `<= 164/224` ESSL-packed vec4s, `<= 622/896` components), with 0 unused uniforms and 0 `bayer8` arrays remaining.
- **JS <-> GLSL uniform cross-check**: Verified every `gl.uniform*()` call in `draw()` matches an existing uniform name and type in its corresponding shader, with zero missing uploads and zero dead uniform buffers.
- **Bitwise Bayer & FP32 packing verification**: Unit-tested all 64 `(x, y)` Bayer cells (0 mismatches) and IEEE-754 `Math.fround()` round-trip packing for food (`baseR`/`effVis`) and farm (`isBlack`/`colIdx`/`poolFrac`) boundary values.
