/* ==========================================================================
   MawaeNet Sim — shaders.js
   WebGL2 GLSL shader sources (field, dither, overlay, vfx, ant, nest, wall, spider, blit).
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;

  // ---------------------------------------------------------------- shaders
  const VS = `#version 300 es
  precision highp float;
  precision highp int;
  in vec2 aPos;
  void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;
  S.VS = VS;

  // Pass 1: domain-warped fBm smoke field (pheromones rendered via unified map in Pass 3a, never injected into razzmatazz smoke)
  const FIELD_FS = `#version 300 es
  precision highp float;
  precision highp int;

  uniform vec2  uResolution;   // CSS pixels of viewport
  uniform float uCell;         // dither cell size in CSS pixels
  uniform vec3  uCam;          // (cam.x, cam.y, cam.zoom) in world CSS px (y-down)
  uniform float uTime;
  uniform float uWaveSpeed, uWaveFrequency, uWaveAmplitude;
  uniform float uScale, uContrast, uBrightness;
  uniform int   uEffect;
  uniform float uRadius, uStrength;
  uniform vec3  uTrail[${S.MAX_TRAILS}];
  uniform int   uTrailCount;
  uniform vec4  uRipples[${S.MAX_RIPPLES}];
  uniform int   uRippleCount;
  uniform vec4  uRaidRing[${S.MAX_COLONIES}]; // FEATURE 4a: xy = raider nest CSS px (y-down), z = target colony index (-1 = idle), w = phase 0..1
  uniform int   uRaidRingCount;
  uniform vec3  uAntColors[${S.MAX_COLONIES}]; // raid ring tint source (target colony color)
  uniform float uIntro;
  uniform float uReach;
  uniform sampler2D uInk;      // RG8 uv space: R=persistent drawn smoke, G=persistent erase mask
  uniform float uInkGain;      // density contribution of drawn smoke
  uniform sampler2D uWallFlowTex; // RGBA8 viewport space: RG=deflection, B=proximity, A=downwind wake
  uniform float uWallFlow;     // deflection warp strength in uv units
  uniform float uWallFadeFloor;// ambient smoke floor multiplier near/behind walls
  uniform int   uHasWalls;     // 0 = fast path (no walls), 1 = wall-aware flow
  out vec4 outColor;

  vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
  vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
  vec2 fadeCurve(vec2 t) { return t * t * t * (t * (t * 6.0 - 15.0) + 10.0); }

  float cnoise(vec2 P) {
    vec4 Pi = floor(P.xyxy) + vec4(0.0, 0.0, 1.0, 1.0);
    vec4 Pf = fract(P.xyxy) - vec4(0.0, 0.0, 1.0, 1.0);
    Pi = mod289(Pi);
    vec4 ix = Pi.xzxz, iy = Pi.yyww;
    vec4 fx = Pf.xzxz, fy = Pf.yyww;
    vec4 i = permute(permute(ix) + iy);
    vec4 gx = fract(i * (1.0 / 41.0)) * 2.0 - 1.0;
    vec4 gy = abs(gx) - 0.5;
    vec4 tx = floor(gx + 0.5);
    gx = gx - tx;
    vec2 g00 = vec2(gx.x, gy.x), g10 = vec2(gx.y, gy.y);
    vec2 g01 = vec2(gx.z, gy.z), g11 = vec2(gx.w, gy.w);
    vec4 norm = taylorInvSqrt(vec4(dot(g00,g00), dot(g01,g01), dot(g10,g10), dot(g11,g11)));
    g00 *= norm.x; g01 *= norm.y; g10 *= norm.z; g11 *= norm.w;
    float n00 = dot(g00, vec2(fx.x, fy.x));
    float n10 = dot(g10, vec2(fx.y, fy.y));
    float n01 = dot(g01, vec2(fx.z, fy.z));
    float n11 = dot(g11, vec2(fx.w, fy.w));
    vec2 fadeXY = fadeCurve(Pf.xy);
    vec2 nx = mix(vec2(n00, n01), vec2(n10, n11), fadeXY.x);
    return 2.3 * mix(nx.x, nx.y, fadeXY.y);
  }

  float fbm(vec2 p) {
    float value = 0.0;
    float amp = 1.0;
    for (int i = 0; i < 4; i++) {
      value += amp * abs(cnoise(p));
      p *= uWaveFrequency;
      amp *= uWaveAmplitude;
    }
    return value;
  }

  // Exact match to CPU obstacle mirror: p2 = p - vec2(uTime * uWaveSpeed, 0.0)
  float pattern(vec2 p) {
    vec2 p2 = p - vec2(uTime * uWaveSpeed, 0.0);
    return fbm(p + fbm(p2));
  }

  void main() {
    vec2 screenCorner = (gl_FragCoord.xy - 0.5) * uCell;
    vec2 camCenterUp = vec2(uCam.x, uResolution.y - uCam.y);
    vec2 corner = (screenCorner - uResolution * 0.5) / uCam.z + camCenterUp;
    vec2 uv = corner / uResolution - 0.5;
    uv.x *= uResolution.x / uResolution.y;

    float touch = 0.0;
    for (int i = 0; i < ${S.MAX_TRAILS}; i++) {
      if (i >= uTrailCount) break;
      vec3 pt = uTrail[i];
      float reach = uRadius * mix(0.55, 1.0, pt.z);
      touch = max(touch, pt.z * (1.0 - smoothstep(0.0, reach, length(uv - pt.xy))));
    }

    vec2 warp = vec2(0.0);
    float ring = 0.0;
    for (int i = 0; i < ${S.MAX_RIPPLES}; i++) {
      if (i >= uRippleCount) break;
      vec4 rp = uRipples[i];
      vec2 delta = uv - rp.xy;
      float dist = length(delta);
      float life = clamp(rp.z / ${S.RIPPLE_LIFE.toFixed(2)}, 0.0, 1.0);
      float d = (dist - rp.z * 0.9) / 0.07;
      float wave = exp(-d * d)
                 * (1.0 - life) * (1.0 - life) * rp.w;
      warp += (dist > 0.0001 ? delta / dist : vec2(0.0)) * wave * 0.035;
      ring += wave;
    }

    if (uEffect == 2 && touch > 0.0) {
      vec3 head = uTrail[0];
      vec2 delta = uv - head.xy;
      float dist = length(delta);
      warp += (dist > 0.0001 ? delta / dist : vec2(0.0))
            * sin(dist / max(uRadius, 0.001) * 16.0 - uTime * 7.0) * 0.04 * touch * uStrength;
    }

    vec2 ambWarp = warp;
    float wallFade = 0.0;
    if (uHasWalls != 0) {
      vec2 wallUv = corner / uResolution;
      if (wallUv.x >= 0.0 && wallUv.x <= 1.0 && wallUv.y >= 0.0 && wallUv.y <= 1.0) {
        vec4 wf = texture(uWallFlowTex, wallUv);
        vec2 defl = (wf.rg * 255.0 - 127.0) / 127.0;
        ambWarp += defl * uWallFlow;
        wallFade = max(wf.b, wf.a * 0.92);
      }
    }

    float f = pattern((uv + ambWarp) / uScale);
    if (uHasWalls != 0) {
      f *= mix(1.0, uWallFadeFloor, wallFade);
    }

    // --- persistent user-drawn smoke (R) & erase mask (G) in uv space ----
    vec2 inkP = (uv + warp) / uScale;
    vec2 inkTexUv = inkP * 0.5 + 0.5;
    float ink = 0.0;
    float eraseMask = 0.0;
    if (inkTexUv.x >= 0.0 && inkTexUv.x <= 1.0 && inkTexUv.y >= 0.0 && inkTexUv.y <= 1.0) {
      vec2 inkRg = texture(uInk, inkTexUv).rg;
      ink = inkRg.r;
      eraseMask = inkRg.g;
    }
    // linear blend, not squared: a full-density dab must read as solid cloud;
    // the noise pattern still modulates it so drawn smoke ebbs and flows
    f += ink * uInkGain;

    if (uEffect == 0) f -= 0.5 * touch * uStrength;
    if (uEffect == 1) f += 0.5 * touch * uStrength;
    f += ring * 0.55;

    // FEATURE 4a: raid pulse — ring in the raid TARGET's color expanding from each
    // raider's nest, periodic while raiding. Subtle ambient modulation, no warp.
    vec3 raidTint = vec3(0.0);
    for (int i = 0; i < ${S.MAX_COLONIES}; i++) {
      if (i >= uRaidRingCount) break;
      vec4 rr = uRaidRing[i];
      if (rr.z < -0.5) continue;
      int tc = clamp(int(rr.z + 0.5), 0, ${S.MAX_COLONIES - 1});
      vec3 tcol = uAntColors[tc];
      float rd = length(uv - rr.xy);
      float life = clamp(rr.w, 0.0, 1.0);
      float dd = (rd - rr.w * 0.055) / 0.030;
      float wv = exp(-dd * dd) * sin(life * 3.14159265) * 0.14;
      raidTint += wv * tcol;
    }

    f = (f - 0.5) * uContrast + 0.5 + uBrightness;

    float show = (uIntro >= 0.999) ? 1.0 : clamp((uIntro * uReach - length(uv)) / 0.45, 0.0, 1.0);
    float v = clamp(f, 0.0, 1.0) * (1.0 - eraseMask) * show * show * (3.0 - 2.0 * show);

    outColor = vec4(floor(v * 255.0) / 255.0, fract(v * 255.0), clamp(raidTint.r + raidTint.g * 0.5, 0.0, 1.0), 1.0);
  }`;
  S.FIELD_FS = FIELD_FS;

  // Pass 2: Bayer-dithered palette / linear-space scalar ramp quantization
  const DITHER_FS = `#version 300 es
  precision highp float;
  precision highp int;

  uniform sampler2D uField;
  uniform ivec2 uFieldSize;
  uniform float uCellDevice;
  uniform float uColorNum;
  uniform vec3  uWave;
  uniform vec3  uBackground;
  uniform vec3  uPalette[8];
  uniform int   uPaletteCount;
  out vec4 outColor;

  float threshold(vec2 cell) {
    ivec2 c = ivec2(mod(cell, 8.0));
    int x = c.x & 7;
    int y = c.y & 7;
    int v = x ^ y;
    int b = (((v & 1) << 5) | ((x & 1) << 4)
           | ((v & 2) << 2) | ((x & 2) << 1)
           | ((v & 4) >> 1) | ((x & 4) >> 2));
    return float(b) / 64.0;
  }

  vec3 toSrgb(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }

  void main() {
    vec2 cell = floor(gl_FragCoord.xy / uCellDevice);
    vec4 s = texelFetch(uField, clamp(ivec2(cell), ivec2(0), uFieldSize - 1), 0);
    float f = s.r + s.g / 255.0;
    float t = threshold(cell) - 0.25;

    if (uPaletteCount > 1) {
      float n = float(uPaletteCount);
      float v = f + t / (n - 1.0);
      v = clamp(v - mix(0.2, 0.0, smoothstep(0.45, 0.8, v)), 0.0, 1.0);
      int index = int(floor(v * (n - 1.0) + 0.5));
      outColor = vec4(toSrgb(uPalette[index]), 1.0);
      return;
    }

    float levels = max(uColorNum, 1.01) - 1.0;
    float baseL = dot(uBackground, vec3(0.2126, 0.7152, 0.0722));
    float waveL = dot(uWave, vec3(0.2126, 0.7152, 0.0722));

    // linear-space mix quantized along one scalar: every level keeps the hue
    float lum = dot(mix(uBackground, uWave, f), vec3(0.2126, 0.7152, 0.0722));
    float dither = (t / levels) * mix(0.2, 1.0, smoothstep(0.45, 0.8, lum));
    float m = floor(clamp((f + dither - baseL) / max(waveL - baseL, 1e-4), 0.0, 1.0) * levels + 0.5) / levels;

    outColor = vec4(toSrgb(mix(uBackground, uWave, m)), 1.0);
  }`;
  S.DITHER_FS = DITHER_FS;

  // Pass 3b-1: dither-grid-aligned ground overlay (spawners, farms, food blobs)
  // Kept well under GLES 3.0 MAX_FRAGMENT_UNIFORM_VECTORS (224 min / 256 Adreno) by:
  // - packing food vis + wither into uFoods.z and farm WH + pool + black + colIdx into uFarms/uFarmMeta
  // - splitting loose seeds, heal beams, and acid projectiles into VFX_FS (Pass 3b-2)
  const OVERLAY_FS = `#version 300 es
  precision highp float;
  precision highp int;

  uniform vec2  uResolution;           // CSS pixels
  uniform float uCellDevice;           // dither cell size in device px
  uniform float uCellCss;              // dither cell size in CSS px
  uniform vec3  uCam;                  // (cam.x, cam.y, cam.zoom)
  uniform vec4  uFoods[${S.MAX_FOODS}];  // xy = CSS px (y-down), z = round(baseR*64) + effVis(0..0.998), w = seed
  uniform int   uFoodCount;
  uniform vec3  uFoodColor;            // linear rgb
  uniform vec4  uSpawners[${S.MAX_SPAWNERS}]; // xy = CSS px (y-down), z = hasFood (0..1), w = seed
  uniform int   uSpawnerCount;
  uniform vec4  uFarms[${S.MAX_FARMS}];  // xy = CSS px (y-down), zw = footprint width/height in CSS px
  uniform vec4  uFarmMeta[${S.MAX_FARMS}]; // x = isBlack*64 + colIdx + poolFrac(0..0.998), y = hpFrac, z = productivity, w = seed
  uniform int   uFarmCount;
  uniform vec3  uAntColors[${S.MAX_COLONIES}]; // linear rgb per colony
  uniform float uTime;
  out vec4 outColor;

  float threshold(vec2 cell) {
    ivec2 c = ivec2(mod(cell, 8.0));
    int x = c.x & 7;
    int y = c.y & 7;
    int v = x ^ y;
    int b = (((v & 1) << 5) | ((x & 1) << 4)
           | ((v & 2) << 2) | ((x & 2) << 1)
           | ((v & 4) >> 1) | ((x & 4) >> 2));
    return float(b) / 64.0;
  }

  vec3 toSrgb(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }

  void main() {
    // Snap fragment to the exact same dither cell grid as pass 2
    vec2 cell = floor(gl_FragCoord.xy / uCellDevice);
    vec2 screenPosDown = vec2(
      (cell.x + 0.5) * uCellCss,
      uResolution.y - (cell.y + 0.5) * uCellCss
    );
    vec2 cellPos = (screenPosDown - uResolution * 0.5) / uCam.z + uCam.xy;
    float t = threshold(cell);

    vec3 outLinear = vec3(0.0);
    float alpha = 0.0;

    // --- 0. Natural seed SPAWNERS (permanent pulsing organic mound in muted earthy olive-ochre)
    for (int i = 0; i < ${S.MAX_SPAWNERS}; i++) {
      if (i >= uSpawnerCount) break;
      vec4 sp = uSpawners[i];
      vec2 dp = cellPos - sp.xy;
      float pulse = 1.0 + 0.09 * sin(uTime * 2.2 + sp.w);
      float baseR = 10.5 * pulse;
      if (abs(dp.x) > baseR * 1.35 || abs(dp.y) > baseR * 1.35) continue;
      float dist = length(dp);
      float ang = atan(dp.y, dp.x);
      float organic = 1.0 + 0.14 * sin(ang * 4.0 + sp.w) + 0.08 * cos(ang * 3.0 - sp.w);
      float r = baseR * organic;
      float cov = 1.0 - dist / max(r, 1.0);
      if (cov > 0.0) {
        if (cov > 0.56 + (t - 0.5) * 0.18) {
          outLinear = vec3(0.46, 0.41, 0.22) * (0.92 + 0.16 * sin(uTime * 3.0 + sp.w)); // warm ochre seed core
          alpha = 1.0;
        } else if (cov > t * 0.52) {
          outLinear = vec3(0.24, 0.23, 0.15); // muted organic mound edge
          alpha = 1.0;
        }
      }
    }

    // --- 0b. Ant-built FARMS (rectangular plots: normal green vs BLACK purple-black)
    for (int i = 0; i < ${S.MAX_FARMS}; i++) {
      if (i >= uFarmCount) break;
      vec4 fm = uFarms[i];
      vec4 meta = uFarmMeta[i];
      vec2 dp = cellPos - fm.xy;
      float metaXInt = floor(meta.x);
      bool isBlack = (metaXInt >= 63.5);
      int fColIdx = clamp(int(metaXInt - (isBlack ? 64.0 : 0.0) + 0.5), 0, ${S.MAX_COLONIES - 1});
      float poolFrac = fract(meta.x);
      float hpFrac = clamp(meta.y, 0.0, 1.0);
      float prod = clamp(meta.z, 0.0, 1.0);
      float fSeed = meta.w;
      // Farm footprint in CSS px (sim cells * cellSize)
      float fw = max(8.0, fm.z);
      float fh = max(8.0, fm.w);
      vec2 half2 = vec2(fw, fh) * 0.5;
      if (abs(dp.x) > half2.x * 1.3 || abs(dp.y) > half2.y * 1.3) continue;
      vec2 adp = abs(dp);
      // Rounded-rectangle coverage (soft edge via dither threshold t)
      float edgeX = 1.0 - adp.x / max(half2.x, 1.0);
      float edgeY = 1.0 - adp.y / max(half2.y, 1.0);
      float cov = min(edgeX, edgeY);
      // subtle internal furrow rows for texture
      float furrow = 0.04 * sin(dp.y * 0.9 + fSeed);
      if (cov > furrow) {
        if (isBlack) {
          float shimmer = 0.5 + 0.5 * sin(uTime * 4.5 + dp.x * 0.4 + fSeed);
          vec3 coreCol = mix(vec3(0.06, 0.015, 0.11), vec3(0.18, 0.05, 0.28), shimmer * 0.55 + poolFrac * 0.45);
          vec3 edgeCol = mix(vec3(0.32, 0.08, 0.54), vec3(0.64, 0.26, 0.90), shimmer);
          if (cov > 0.30 + (t - 0.5) * 0.16) {
            outLinear = mix(vec3(0.16, 0.10, 0.12), coreCol, 0.35 + 0.65 * prod);
            alpha = 1.0;
          } else if (cov > t * 0.34) {
            outLinear = mix(uAntColors[fColIdx] * 0.45, edgeCol, 0.78) * (0.45 + 0.55 * hpFrac);
            alpha = 1.0;
          }
        } else {
          vec3 healthyCore = mix(vec3(0.18, 0.36, 0.15), vec3(0.38, 0.68, 0.24), prod);
          vec3 witherCore = vec3(0.30, 0.24, 0.14);
          vec3 coreCol = mix(witherCore, healthyCore, prod);
          vec3 rimCol = mix(vec3(0.24, 0.42, 0.18), uAntColors[fColIdx], 0.32);
          if (cov > 0.32 + (t - 0.5) * 0.16) {
            outLinear = coreCol * (0.55 + 0.45 * hpFrac);
            alpha = 1.0;
          } else if (cov > t * 0.36) {
            outLinear = rimCol * (0.50 + 0.50 * prod);
            alpha = 1.0;
          }
        }
      }
    }

    // --- 1. Food blobs (dull green, lumpy, shrinking with remaining amount + wither)
    float bestFoodCov = 0.0;
    for (int i = 0; i < ${S.MAX_FOODS}; i++) {
      if (i >= uFoodCount) break;
      vec4 fd = uFoods[i];
      float baseR = floor(fd.z) / 64.0;
      float effVis = fract(fd.z);
      if (baseR <= 0.01 || effVis <= 0.01) continue;
      vec2 dp = cellPos - fd.xy;
      float maxR = baseR * 1.32;
      if (abs(dp.x) > maxR || abs(dp.y) > maxR) continue;
      float dist = length(dp);
      float ang = atan(dp.y, dp.x);
      float lump = 1.0
                 + 0.18 * sin(ang * 3.0 + fd.w)
                 + 0.12 * cos(ang * 5.0 - fd.w * 1.7);
      float r = baseR * lump;
      float cov = (1.0 - dist / max(r, 1.0)) * effVis;
      if (cov > bestFoodCov) bestFoodCov = cov;
    }

    if (bestFoodCov > 0.0) {
      if (bestFoodCov > 0.36 + (t - 0.5) * 0.24) {
        outLinear = uFoodColor * 1.15;      // core tone
        alpha = 1.0;
      } else if (bestFoodCov > t * 0.45) {
        outLinear = uFoodColor * 0.55;      // dithered edge tone
        alpha = 1.0;
      }
    }

    if (alpha < 0.5) discard;
    outColor = vec4(toSrgb(outLinear), alpha);
  }`;
  S.OVERLAY_FS = OVERLAY_FS;

  // Pass 3b-2: dither-grid-aligned loose seeds, healing beams, and acid projectiles/splats
  const VFX_FS = `#version 300 es
  precision highp float;
  precision highp int;

  uniform vec2  uResolution;           // CSS pixels
  uniform float uCellDevice;           // dither cell size in device px
  uniform float uCellCss;              // dither cell size in CSS px
  uniform vec3  uCam;                  // (cam.x, cam.y, cam.zoom)
  uniform vec4  uSeeds[${S.MAX_SEEDS}];  // xy = CSS px (y-down), z = isBlack (0/1), w = seed
  uniform int   uSeedCount;
  uniform vec4  uHealBeams[${S.MAX_HEAL_BEAMS}]; // xy = healer CSS px, zw = target CSS px (y-down)
  uniform int   uHealBeamCount;
  uniform vec4  uAcidProjs[${S.MAX_ACID_PROJS}]; // xy = CSS px (y-down), z = radius CSS px, w = splatFrac (0 = flying, >0 = impact splat)
  uniform int   uAcidProjCount;
  uniform float uTime;
  out vec4 outColor;

  float threshold(vec2 cell) {
    ivec2 c = ivec2(mod(cell, 8.0));
    int x = c.x & 7;
    int y = c.y & 7;
    int v = x ^ y;
    int b = (((v & 1) << 5) | ((x & 1) << 4)
           | ((v & 2) << 2) | ((x & 2) << 1)
           | ((v & 4) >> 1) | ((x & 4) >> 2));
    return float(b) / 64.0;
  }

  vec3 toSrgb(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }

  void main() {
    vec2 cell = floor(gl_FragCoord.xy / uCellDevice);
    vec2 screenPosDown = vec2(
      (cell.x + 0.5) * uCellCss,
      uResolution.y - (cell.y + 0.5) * uCellCss
    );
    vec2 cellPos = (screenPosDown - uResolution * 0.5) / uCam.z + uCam.xy;
    float t = threshold(cell);

    vec3 outLinear = vec3(0.0);
    float alpha = 0.0;

    // --- 1b. Loose dropped SEEDS on the ground (normal olive-gold pip, BLACK spider seed violet-obsidian diamond)
    for (int i = 0; i < ${S.MAX_SEEDS}; i++) {
      if (i >= uSeedCount) break;
      vec4 sd = uSeeds[i];
      vec2 dp = cellPos - sd.xy;
      bool isBlack = (sd.z > 0.5);
      float r = isBlack ? 9.0 : 6.0;
      if (abs(dp.x) > r * 1.2 || abs(dp.y) > r * 1.2) continue;
      float pulse = 0.5 + 0.5 * sin(uTime * (isBlack ? 5.2 : 3.2) + sd.w);
      if (isBlack) {
        float manh = (abs(dp.x) + abs(dp.y)) / r;
        float cov = 1.0 - manh;
        if (cov > 0.45) {
          outLinear = mix(vec3(0.07, 0.02, 0.12), vec3(0.22, 0.05, 0.34), pulse);
          alpha = 1.0;
        } else if (cov > t * 0.45) {
          outLinear = mix(vec3(0.45, 0.14, 0.72), vec3(0.80, 0.38, 1.0), pulse);
          alpha = 1.0;
        }
      } else {
        float cov = 1.0 - length(dp) / r;
        if (cov > 0.40) {
          outLinear = mix(vec3(0.68, 0.62, 0.24), vec3(0.88, 0.80, 0.36), pulse);
          alpha = 1.0;
        } else if (cov > t * 0.50) {
          outLinear = vec3(0.40, 0.38, 0.16);
          alpha = 1.0;
        }
      }
    }

    // --- 2. Subtle dithered white-mint healing beams (healer -> target)
    for (int i = 0; i < ${S.MAX_HEAL_BEAMS}; i++) {
      if (i >= uHealBeamCount) break;
      vec4 bm = uHealBeams[i];
      vec2 a = bm.xy;
      vec2 b = bm.zw;
      vec2 lo = min(a, b) - vec2(4.0);
      vec2 hi = max(a, b) + vec2(4.0);
      if (cellPos.x < lo.x || cellPos.x > hi.x || cellPos.y < lo.y || cellPos.y > hi.y) continue;
      vec2 ab = b - a;
      float len2 = dot(ab, ab);
      if (len2 < 1.0) continue;
      float proj = clamp(dot(cellPos - a, ab) / len2, 0.0, 1.0);
      float d = length(cellPos - (a + ab * proj));
      float beamW = 2.0;
      if (d < beamW) {
        float cov = 1.0 - d / beamW;
        float pulse = 0.56 + 0.44 * sin(proj * 10.0 - uTime * 9.0);
        if (cov * pulse > t * 0.80) {
          outLinear = mix(vec3(0.50, 0.72, 0.60), vec3(0.72, 0.84, 0.78), cov);
          alpha = 1.0;
        }
      }
    }

    // --- 3. Acid projectiles & impact splats (vivid yellow-green chartreuse, distinct from dull food green)
    for (int i = 0; i < ${S.MAX_ACID_PROJS}; i++) {
      if (i >= uAcidProjCount) break;
      vec4 pr = uAcidProjs[i];
      vec2 dp = cellPos - pr.xy;
      float r = pr.z;
      if (abs(dp.x) > r * 1.35 || abs(dp.y) > r * 1.35) continue;
      float dist = length(dp);
      float splat = pr.w;
      if (splat > 0.01) {
        // Expanding dithered acid splash ring on impact
        float ringR = r * mix(0.6, 1.25, splat);
        float cov = (1.0 - abs(dist - ringR * 0.65) / max(ringR * 0.55, 1.0)) * (1.0 - splat * 0.85);
        if (cov > t * 0.55) {
          outLinear = mix(vec3(0.54, 0.80, 0.08), vec3(0.84, 1.0, 0.22), clamp(cov, 0.0, 1.0));
          alpha = 1.0;
        }
      } else {
        // Flying acid glob: bright chartreuse core + darker yellow-green dithered edge
        float cov = 1.0 - dist / max(r, 1.0);
        if (cov > 0.35 + (t - 0.5) * 0.22) {
          outLinear = vec3(0.80, 0.98, 0.14);
          alpha = 1.0;
        } else if (cov > t * 0.50) {
          outLinear = vec3(0.46, 0.70, 0.06);
          alpha = 1.0;
        }
      }
    }

    if (alpha < 0.5) discard;
    outColor = vec4(toSrgb(outLinear), alpha);
  }`;
  S.VFX_FS = VFX_FS;

  // Pass 3b2: instanced dither-grid-aligned ant sprites (uncapped count; no uniform array truncation)
  // aAnt bit layout (zero extra attributes):
  //   xy = CSS px (y-down)
  //   z  = colorSlot (0..31) + angleOrPhaseBin (0..127) * 64.0
  //        - soldier/guard/raider: quantized y-down heading angle in [0, 2pi)
  //        - healer: deterministic pulse phase derived from ant.id
  //        - worker: 0
  //   w  = isRaider*32 + isGuard*16 + isSoldier*8 + isHealer*4 + carry*2 + dmgFrac*0.99
  const ANT_VS = `#version 300 es
  precision highp float;
  precision highp int;
  in vec2 aCorner;
  in vec4 aAnt;
  uniform vec2  uResolution;           // CSS pixels
  uniform ivec2 uFieldSize;            // overlayFbo dimensions (cols, rows)
  uniform float uCellCss;              // dither cell size in CSS px
  uniform vec3  uCam;                  // (cam.x, cam.y, cam.zoom)
  flat out vec4 vAnt;
  void main() {
    float wInt = floor(aAnt.w);
    // Workstream C tech-unit flags (>=512). Legacy layout tops out at 256
    // (carryBlackSeed), so these never collide. Extract + strip, leaving the
    // legacy low bits for the existing role cascade.
    float isTechUnit = step(32767.5, wInt); wInt -= isTechUnit * 32768.0;
    float isSaboteur = step(16383.5, wInt); wInt -= isSaboteur * 16384.0;
    float isHatchery = step(8191.5, wInt);  wInt -= isHatchery * 8192.0;
    float isBrood    = step(4095.5, wInt);  wInt -= isBrood    * 4096.0;
    float isShield   = step(2047.5, wInt);  wInt -= isShield   * 2048.0;
    float isLeader   = step(1023.5, wInt);  wInt -= isLeader   * 1024.0;
    float isScout    = step(511.5, wInt);   wInt -= isScout    * 512.0;
    float carryBlackSeed = step(255.5, wInt); wInt -= carryBlackSeed * 256.0;
    float carryNormSeed  = step(127.5, wInt); wInt -= carryNormSeed  * 128.0;
    float isArcher  = step(63.5, wInt); wInt -= isArcher  * 64.0;
    float isRaider  = step(31.5, wInt); wInt -= isRaider  * 32.0;
    float isGuard   = step(15.5, wInt); wInt -= isGuard   * 16.0;
    float isSoldier = step(7.5,  wInt); wInt -= isSoldier * 8.0;
    float isHealer  = step(3.5,  wInt); wInt -= isHealer  * 4.0;
    float carry     = step(1.5,  wInt);
    float rWorker   = mix(4.2, 6.0, carry);
    float rSoldier  = mix(6.8, 7.6, carry);
    float r = mix(mix(rWorker, rSoldier, isSoldier), 3.7, isHealer);
    r = mix(r, 7.8, isArcher);
    // Tech-unit size variants (silhouette-first, low-bit aesthetic).
    r = mix(r, 3.4, isScout);      // scout: slim fast body
    r = mix(r, 6.4, isLeader);     // leader: large commanding body
    r = mix(r, 5.6, isShield);     // shieldguard: broad tanky body
    r = mix(r, 6.0, isBrood);      // broodmother: heavy egg-laying body
    r = mix(r, 5.0, isSaboteur);   // saboteur: compact siege body
    float halfPx = (r * uCam.z) / max(uCellCss, 0.001) + 1.5;
    vec2 antScreen = (aAnt.xy - uCam.xy) * uCam.z + uResolution * 0.5;
    vec2 centerFbo = vec2(antScreen.x / uCellCss, (uResolution.y - antScreen.y) / uCellCss);
    vec2 fboPos = centerFbo + aCorner * halfPx;
    vec2 ndc = (fboPos / vec2(uFieldSize)) * 2.0 - 1.0;
    vAnt = aAnt;
    gl_Position = vec4(ndc, 0.0, 1.0);
  }`;
  S.ANT_VS = ANT_VS;

  const ANT_FS = `#version 300 es
  precision highp float;
  precision highp int;

  uniform vec2  uResolution;           // CSS pixels
  uniform float uCellDevice;           // dither cell size in device px
  uniform float uCellCss;              // dither cell size in CSS px
  uniform vec3  uCam;                  // (cam.x, cam.y, cam.zoom)
  uniform float uTime;                 // animation time for healer ~1.5 Hz pulse
  uniform vec3  uAntColors[${S.MAX_COLONIES}]; // linear rgb per colony
  flat in vec4  vAnt;
  out vec4 outColor;

  float threshold(vec2 cell) {
    ivec2 c = ivec2(mod(cell, 8.0));
    int x = c.x & 7;
    int y = c.y & 7;
    int v = x ^ y;
    int b = (((v & 1) << 5) | ((x & 1) << 4)
           | ((v & 2) << 2) | ((x & 2) << 1)
           | ((v & 4) >> 1) | ((x & 4) >> 2));
    return float(b) / 64.0;
  }

  vec3 toSrgb(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }

  void main() {
    vec2 cell = floor(gl_FragCoord.xy / uCellDevice);
    vec2 screenPosDown = vec2(
      (cell.x + 0.5) * uCellCss,
      uResolution.y - (cell.y + 0.5) * uCellCss
    );
    vec2 cellPos = (screenPosDown - uResolution * 0.5) / uCam.z + uCam.xy;
    float wInt = floor(vAnt.w);
    float dmg = clamp(vAnt.w - wInt, 0.0, 1.0);
    // Workstream C tech-unit flags (>=512). Legacy layout tops out at 256
    // (carryBlackSeed), so these never collide.
    float isTechUnit = step(32767.5, wInt); wInt -= isTechUnit * 32768.0;
    float isSaboteur = step(16383.5, wInt); wInt -= isSaboteur * 16384.0;
    float isHatchery = step(8191.5, wInt);  wInt -= isHatchery * 8192.0;
    float isBrood    = step(4095.5, wInt);  wInt -= isBrood    * 4096.0;
    float isShield   = step(2047.5, wInt);  wInt -= isShield   * 2048.0;
    float isLeader   = step(1023.5, wInt);  wInt -= isLeader   * 1024.0;
    float isScout    = step(511.5, wInt);   wInt -= isScout    * 512.0;
    float carryBlackSeed = step(255.5, wInt); wInt -= carryBlackSeed * 256.0;
    float carryNormSeed  = step(127.5, wInt); wInt -= carryNormSeed  * 128.0;
    float isArcher  = step(63.5, wInt); wInt -= isArcher  * 64.0;
    float isRaider  = step(31.5, wInt); wInt -= isRaider  * 32.0;
    float isGuard   = step(15.5, wInt); wInt -= isGuard   * 16.0;
    float isSoldier = step(7.5,  wInt); wInt -= isSoldier * 8.0;
    float isHealer  = step(3.5,  wInt); wInt -= isHealer  * 4.0;
    float carry     = step(1.5,  wInt);

    float zInt = floor(vAnt.z + 0.5);
    float angleBin = floor(zInt / 64.0);
    int colIdx = clamp(int(zInt - angleBin * 64.0 + 0.5), 0, ${S.MAX_COLONIES - 1});
    float ang = angleBin * 0.0490873852; // 2*PI / 128

    vec2 dp = cellPos - vAnt.xy;
    float t = threshold(cell);
    vec3 col = mix(uAntColors[colIdx], vec3(0.95, 0.08, 0.05), dmg * 0.85);
    vec3 outLinear;

    if (isTechUnit > 0.5) {
      // Workstream C tech units: silhouette/color variants on the low-bit
      // aesthetic (no new sprites). Each role = distinct body shape + accent.
      float rBody = mix(4.2, 6.0, carry);
      if (isScout > 0.5)      rBody = 3.4;
      else if (isLeader > 0.5)  rBody = 6.4;
      else if (isShield > 0.5)  rBody = 5.6;
      else if (isBrood > 0.5)   rBody = 6.0;
      else if (isSaboteur > 0.5) rBody = 5.0;
      else if (isHatchery > 0.5) rBody = 6.2;
      if (abs(dp.x) > rBody || abs(dp.y) > rBody) discard;
      float dist = length(dp);
      float cov = 1.0 - dist / rBody;
      if (cov <= 0.0) discard;
      vec3 accent;
      if (isScout > 0.5) {
        // Scout: slim cyan-tinted body with a faint forward sensor glint
        accent = vec3(0.30, 0.85, 1.00);
        bool inGlint = (dot(dp, vec2(cos(ang), sin(ang))) > rBody * 0.45 && abs(dot(dp, vec2(-sin(ang), cos(ang)))) < 0.9);
        outLinear = inGlint ? accent * 1.25 : (cov > 0.30 + (t - 0.5) * 0.16 ? mix(col, accent, 0.30) : col * 0.62);
      } else if (isLeader > 0.5) {
        // Leader: large body with a slow pulsing gold aura ring
        accent = vec3(1.00, 0.82, 0.30);
        float pulse = 0.5 + 0.5 * sin(uTime * 3.4 + ang);
        outLinear = dist <= rBody * 0.60 ? accent * mix(0.55, 1.0, pulse) : (cov > t * 0.55 ? mix(col, accent, 0.42) * (0.7 + 0.3 * pulse) : col * 0.5);
      } else if (isShield > 0.5) {
        // Shieldguard: broad body with a hard steel-blue perimeter band
        accent = vec3(0.62, 0.72, 0.92);
        outLinear = dist > rBody * 0.78 ? accent * 0.95 : (cov > 0.30 + (t - 0.5) * 0.12 ? col * 1.15 : col * 0.58);
      } else if (isBrood > 0.5 || isHatchery > 0.5) {
        // Broodmother/hatchery: heavy body with a soft amber egg-sac glow
        accent = vec3(0.98, 0.62, 0.30);
        float pulse = 0.5 + 0.5 * sin(uTime * 2.1 + ang);
        outLinear = dist <= rBody * 0.52 ? accent * mix(0.6, 1.05, pulse) : (cov > 0.28 + (t - 0.5) * 0.14 ? mix(col, accent, 0.35) : col * 0.55);
      } else {
        // Saboteur: compact body with a dark spiked wedge and red hazard tint
        accent = vec3(0.95, 0.25, 0.20);
        float px = dot(dp, vec2(cos(ang), sin(ang)));
        float py = dot(dp, vec2(-sin(ang), cos(ang)));
        bool inWedge = (px > rBody * 0.3 && abs(py) < rBody * 0.45 && px < rBody + 1.2);
        outLinear = inWedge ? accent * 0.9 : (cov > 0.30 + (t - 0.5) * 0.12 ? col * 1.1 : col * 0.55);
      }
    } else if (isArcher > 0.5) {
      // Archer: slender armored body + forward curved bow arc + bright yellow-green acid tip (distinct from food green)
      float rBody = 4.35;
      float pxTip = rBody + 3.2;
      if (abs(dp.x) > pxTip + 0.6 || abs(dp.y) > pxTip + 0.6) discard;
      vec2 fwd = vec2(cos(ang), sin(ang));
      vec2 rgt = vec2(-fwd.y, fwd.x);
      float px = dot(dp, fwd);
      float py = dot(dp, rgt);
      float bodyDist = length(vec2(px * 0.92, py * 1.12));
      float bodyCov = 1.0 - bodyDist / rBody;
      // Curved bow arc in front of body
      float bowDist = length(vec2(px - 1.2, py));
      bool inBow = (px >= 1.6 && abs(bowDist - 4.4) <= 1.05 && abs(py) <= 4.3);
      // Acid-tipped arrow/dart point extending forward
      bool inAcidTip = (px >= 4.2 && px <= pxTip && abs(py) <= mix(1.35, 0.35, clamp((px - 4.2) / 3.0, 0.0, 1.0)));
      if (inAcidTip) {
        outLinear = vec3(0.78, 0.98, 0.14); // vivid chartreuse acid tip
      } else if (inBow) {
        outLinear = mix(col * 0.42, vec3(0.55, 0.78, 0.12), 0.38);
      } else if (bodyCov > 0.28 + (t - 0.5) * 0.14) {
        outLinear = col * 1.06;
      } else if (bodyCov > t * 0.35) {
        outLinear = col * 0.56;
      } else {
        discard;
      }
    } else if (isHealer > 0.5) {
      // Healer (~0.85x worker): smaller body + soft pulsing colony-tinted glow ring + small secondary tinted '+' cross
      float r = 3.7;
      if (abs(dp.x) > r || abs(dp.y) > r) discard;
      float dist = length(dp);
      float cov = 1.0 - dist / r;
      if (cov <= 0.0) discard;
      float pulse01 = 0.5 + 0.5 * sin(uTime * 9.424778 + ang); // 1.5 Hz (period ~0.667s)
      float pGain = mix(0.22, 1.08, pulse01);
      vec2 adp = abs(dp);
      bool inCross = (min(adp.x, adp.y) <= 0.95 && max(adp.x, adp.y) <= 2.35);
      if (inCross) {
        // Secondary cross: small, dimmer, ~64% colony / 36% soft white-mint, gently pulsing
        outLinear = mix(col, vec3(0.95, 1.0, 0.97), 0.36) * pGain;
      } else if (dist <= r * 0.66) {
        // Small colony-colored core body
        outLinear = col * mix(0.24, 0.96, pulse01);
      } else if (cov > t * mix(0.32, 0.14, pulse01)) {
        // Soft pulsing colony-tinted glow ring
        outLinear = mix(col * 0.26, mix(col, vec3(0.94, 1.0, 0.96), 0.26) * 1.05, pulse01);
      } else {
        discard;
      }
    } else if (isSoldier > 0.5) {
      // Soldier (~1.25x worker): larger body + darkened facing mandible wedge + harder dithered edge
      // Sub-states: guard adds faint static ring; raider adds slight forward stretch
      float rBody = mix(4.75, 5.7, carry);
      float pxTip = rBody + mix(1.65, 1.85, isRaider);
      if (abs(dp.x) > pxTip + 0.6 || abs(dp.y) > pxTip + 0.6) discard;
      vec2 fwd = vec2(cos(ang), sin(ang));
      vec2 rgt = vec2(-fwd.y, fwd.x);
      float px = dot(dp, fwd);
      float py = dot(dp, rgt);
      float bodyDist = length(vec2(px * mix(1.0, 0.90, isRaider), py * mix(1.0, 1.08, isRaider)));
      float bodyCov = 1.0 - bodyDist / rBody;

      // Facing mandible/head wedge: triangular protrusion on front side (px > 0)
      float wedgeBase = rBody * 0.36;
      float uW = (px - wedgeBase) / max(pxTip - wedgeBase, 0.001);
      float wedgeHalfW = mix(rBody * 0.60, 0.45, clamp(uW, 0.0, 1.0));
      bool inWedge = (px >= wedgeBase && px <= pxTip && abs(py) <= wedgeHalfW);

      if (inWedge) {
        // Darkened colony tone so it reads as armed against any colony color and against dark background
        float onBody = step(bodyDist, rBody * 0.95);
        outLinear = mix(col * 0.30 + vec3(0.03), col * 0.14 + vec3(0.015), onBody);
      } else if (bodyCov > 0.26 + (t - 0.5) * 0.12) {
        // Subtle darker thorax stripe for segmented armored silhouette
        bool inStripe = (abs(px + rBody * 0.18) < 0.52 && abs(py) < rBody * 0.68);
        outLinear = inStripe ? (col * 0.38) : (col * mix(1.04, 1.38, carry));
      } else if (bodyCov > t * 0.32) {
        outLinear = col * mix(0.60, 0.80, carry);
      } else if (isGuard > 0.5 && bodyDist > rBody * 0.95 && bodyDist <= rBody + 0.55 && t < 0.45) {
        // Guard sub-state: faint static perimeter ring
        outLinear = mix(col * 0.72, vec3(0.72, 0.75, 0.80), 0.22);
      } else {
        discard;
      }
    } else {
      // Worker (unchanged baseline): plain colony-color body dot with subtle dithered edge
      float r = mix(4.2, 6.0, carry);
      if (abs(dp.x) > r || abs(dp.y) > r) discard;
      float dist = length(dp);
      float cov = 1.0 - dist / r;
      if (cov <= 0.0) discard;
      if (carryBlackSeed > 0.5 && dist <= 2.7) {
        // Carried BLACK spider seed glyph: dark purple-black core with bright violet highlight
        outLinear = (dist <= 1.4) ? vec3(0.10, 0.02, 0.18) : vec3(0.72, 0.28, 0.98);
      } else if (carryNormSeed > 0.5 && dist <= 2.4) {
        // Carried normal seed glyph: warm golden-olive pip
        outLinear = vec3(0.86, 0.80, 0.30);
      } else if (cov > 0.40 + (t - 0.5) * 0.22) {
        outLinear = col * mix(1.0, 1.38, carry); // bright core
      } else if (cov > t * 0.52) {
        outLinear = col * mix(0.55, 0.78, carry); // dithered edge
      } else {
        discard;
      }
    }
    outColor = vec4(toSrgb(outLinear), 1.0);
  }`;
  S.ANT_FS = ANT_FS;

  // Pass 3a: colony blocks + nest mounds — drawn UNDER ants/food so traffic visibly converges on them.
  const NEST_FS = `#version 300 es
  precision highp float;
  precision highp int;

  uniform vec2  uResolution;           // CSS pixels
  uniform float uCellDevice;
  uniform float uCellCss;
  uniform vec3  uCam;                  // (cam.x, cam.y, cam.zoom)
  uniform vec3  uSelAnt;               // xy = selected ant world CSS px (y-down), z = active (>0.5)
  uniform int   uNestCount;
  uniform vec4  uNests[${S.MAX_COLONIES}]; // xy = CSS px (y-down), z = colonyIdx, w = population fraction
  uniform vec3  uNestMeta[${S.MAX_COLONIES}]; // x = aggro (0..1), y = allied (0/1), z = genome archetype idx (0..5, 6 = Balanced clamps to 5, -1 = none)
  uniform int   uHoverColony;            // hovered colony index in uNests (-1 = none)
  uniform int   uHoverTechCount;         // tech-hover highlight: number of cells to pulse (0 = none)
  uniform vec2  uHoverTechCells[128];    // sim coords (x,y) of highlighted tech-structure cells
  uniform int   uHubCount;
  uniform vec4  uHubs[${S.MAX_HUBS_UNIFORM}]; // xy = CSS px (y-down), z = colonyIdx, w = 1.0
  uniform vec3  uAntColors[${S.MAX_COLONIES}];
  uniform sampler2D uBlockTex;         // RG8 sim-grid: R = owner+1 (0 = empty), G = kind (0=tendril, 1=wall, 2=gate, 3=hub, 4=reinf_wall, 5=trap, 6=turret, 7=watchtower, 8=oneway_gate, 9=decoy)
  uniform sampler2D uPherVis;          // RGBA8 sim-grid: RGB = colony-tinted exit/return trail, A = alarm intensity
  uniform vec2  uWorldSpan;            // (world.cols * cellSize, world.rows * cellSize) in CSS px
  uniform float uTime;                 // animation time for subtle alarm pulse
  uniform ivec2 uWorldGrid;            // (world.cols, world.rows)
  uniform float uSimCellSize;          // world.cellSize in CSS px
  out vec4 outColor;

  float threshold(vec2 cell) {
    ivec2 c = ivec2(mod(cell, 8.0));
    int x = c.x & 7;
    int y = c.y & 7;
    int v = x ^ y;
    int b = (((v & 1) << 5) | ((x & 1) << 4)
           | ((v & 2) << 2) | ((x & 2) << 1)
           | ((v & 4) >> 1) | ((x & 4) >> 2));
    return float(b) / 64.0;
  }

  vec3 toSrgb(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }

  void main() {
    vec2 cell = floor(gl_FragCoord.xy / uCellDevice);
    vec2 screenPosDown = vec2(
      (cell.x + 0.5) * uCellCss,
      uResolution.y - (cell.y + 0.5) * uCellCss
    );
    vec2 cellPos = (screenPosDown - uResolution * 0.5) / uCam.z + uCam.xy;
    float t = threshold(cell);

    vec3 outLinear = vec3(0.0);
    float alpha = 0.0;

    // 0. Three-channel pheromone visual layer (subtle Bayer-dithered tints under structures & ants)
    //    exit = faint colony-color haze, return = brighter colony-color trail, alarm = pulsing red/orange
    vec2 pherUv = vec2(cellPos.x, uResolution.y - cellPos.y) / max(uWorldSpan, vec2(1.0));
    if (pherUv.x >= 0.0 && pherUv.x <= 1.0 && pherUv.y >= 0.0 && pherUv.y <= 1.0) {
      vec4 pv = texture(uPherVis, pherUv);
      float trailMag = max(pv.r, max(pv.g, pv.b));
      if (trailMag > 0.045 && trailMag * 0.52 > t) {
        outLinear = pv.rgb;
        alpha = 1.0;
      }
      float alarm = pv.a;
      if (alarm > 0.045) {
        float pulse = 0.84 + 0.16 * sin(uTime * 6.5);
        if (alarm * 0.85 * pulse > t) {
          outLinear = mix(vec3(0.86, 0.14, 0.03), vec3(1.0, 0.42, 0.07), step(0.5, t));
          alpha = 1.0;
        }
      }
    }

    // 1. Colony structures (kind 0 = block, kind 1 = wall, kind 2 = gate)
    vec2 simPos = vec2(cellPos.x, uResolution.y - cellPos.y) / max(uSimCellSize, 1.0);
    ivec2 simCell = ivec2(floor(simPos));
    if (simCell.x >= 0 && simCell.y >= 0 && simCell.x < uWorldGrid.x && simCell.y < uWorldGrid.y) {
      vec2 bk = texelFetch(uBlockTex, simCell, 0).rg;
      int owner = int(floor(bk.r * 255.0 + 0.5));
      int kind = int(floor(bk.g * 255.0 + 0.5));
      if (owner > 0) {
        int colIdx = clamp(owner - 1, 0, ${S.MAX_COLONIES - 1});
        vec3 col = uAntColors[colIdx];
        vec2 localUv = fract(simPos);
        if (kind == 1 || kind == 4 || kind == 6 || kind == 7 || kind == 9) {
          // Ant-built wall (and wall-like tech: reinforced/turret/watchtower/decoy): dark
          // fortified ridge tinted ~38% toward owning colony color (still darker than blocks).
          float edge = min(min(localUv.x, 1.0 - localUv.x), min(localUv.y, 1.0 - localUv.y));
          vec3 baseWall = mix(vec3(0.10, 0.105, 0.115), vec3(0.19, 0.20, 0.22), step(0.5, t));
          if (edge < 0.22) baseWall = vec3(0.26, 0.275, 0.295);
          float wlum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          vec3 wTint = mix(vec3(wlum), col, 0.80) * 0.48;
          outLinear = mix(baseWall, wTint, 0.38);
          alpha = 1.0;
        } else if (kind == 2 || kind == 8) {
          // Colony-exclusive gate: bright colony-colored ring/arch glyph (readable at pixelSize 6)
          float r = length(localUv - 0.5);
          if (r >= 0.21) {
            // Bright vivid colony-color ring/pillars
            outLinear = col * ((t < 0.55) ? 1.15 : 0.92);
          } else {
            // Recessed dark portal core with subtle dithered glint so 1-cell hits stay readable
            outLinear = (t < 0.32) ? (col * 0.78) : (col * 0.20 + vec3(0.025));
          }
          alpha = 1.0;
        } else if (kind == 3) {
          // Colony hub cell: bright vivid colony color with dithered highlight core
          float r = length(localUv - 0.5);
          outLinear = (r < 0.28) ? (col * 1.25 + vec3(0.08)) : (col * ((t < 0.65) ? 1.05 : 0.85));
          alpha = 1.0;
        } else if (kind == 5) {
          // Trap tile (fort_traps): floor overlay — faint acid-green cross glyph over the tendril
          float r = length(localUv - 0.5);
          vec3 trapBase = mix(vec3(0.10, 0.16, 0.09), vec3(0.16, 0.24, 0.13), step(0.5, t));
          if (r < 0.30) trapBase = vec3(0.30, 0.52, 0.22);
          outLinear = trapBase;
          alpha = 1.0;
        } else {
          // Normal colony tendril/block: slight desaturation & darkening so bright ants and hubs read clearly
          float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          vec3 dull = mix(vec3(lum), col, 0.78);
          float shade = (t < 0.52) ? 0.62 : 0.48;
          outLinear = dull * shade;
          alpha = 1.0;
        }
      } else if (kind == 1 || kind == 2 || kind == 4 || kind == 6 || kind == 7 || kind == 8 || kind == 9) {
        // Neutral/abandoned wall or gate (owner 0): weathered desaturated gray-brown, distinct from colony & user walls
        vec2 localUv = fract(simPos);
        if (kind == 1 || kind == 4 || kind == 6 || kind == 7 || kind == 9) {
          float edge = min(min(localUv.x, 1.0 - localUv.x), min(localUv.y, 1.0 - localUv.y));
          vec3 baseN = mix(vec3(0.18, 0.16, 0.135), vec3(0.28, 0.25, 0.21), step(0.5, t));
          if (edge < 0.22) baseN = vec3(0.35, 0.31, 0.26);
          outLinear = baseN;
          alpha = 1.0;
        } else {
          float r = length(localUv - 0.5);
          if (r >= 0.21) {
            outLinear = (t < 0.55) ? vec3(0.36, 0.31, 0.25) : vec3(0.26, 0.22, 0.18);
          } else {
            outLinear = (t < 0.32) ? vec3(0.24, 0.21, 0.17) : vec3(0.08, 0.07, 0.06);
          }
          alpha = 1.0;
        }
      }
    }

    // 1b. Satellite / network hubs: slightly larger & brighter circular glyph over tendril junctions
    float hubR = max(10.5, uSimCellSize * 1.35);
    for (int i = 0; i < ${S.MAX_HUBS_UNIFORM}; i++) {
      if (i >= uHubCount) break;
      vec4 h = uHubs[i];
      vec2 dp = cellPos - h.xy;
      if (abs(dp.x) > hubR || abs(dp.y) > hubR) continue;
      float dist = length(dp);
      if (dist > hubR) continue;
      vec3 col = uAntColors[clamp(int(h.z + 0.5), 0, ${S.MAX_COLONIES - 1})];
      float cov = 1.0 - dist / hubR;
      if (cov > 0.56 + (t - 0.5) * 0.22) {
        outLinear = col * 1.18 + vec3(0.06);
        alpha = 1.0;
      } else if (cov > t * 0.68) {
        outLinear = col * 0.72;
        alpha = 1.0;
      }
    }

    // 2. Nest mounds (drawn over blocks at colony center) + subtle aggression meter bar
    for (int i = 0; i < ${S.MAX_COLONIES}; i++) {
      if (i >= uNestCount) break;
      vec4 n = uNests[i];
      vec2 dp = cellPos - n.xy;
      float dist = length(dp);
      float r = mix(13.0, 26.0, clamp(n.w, 0.0, 1.0));   // mound grows with population
      vec3 col = uAntColors[clamp(int(n.z + 0.5), 0, ${S.MAX_COLONIES - 1})];
      // FEATURE 4b: nest pulse-rate modulation keyed to dominant tactic
      vec3 nmeta = uNestMeta[i];
      float tac = nmeta.z;
      if (tac >= -0.5) {
        float tacIdx = clamp(tac, 0.0, 5.0);
        float pulseRate = 1.2 + tacIdx * 0.9;          // 1.2 .. 5.7 Hz
        float breathe = 0.5 + 0.5 * sin(uTime * pulseRate + n.z * 1.7);
        col = mix(col, col * (1.05 + 0.18 * breathe), 0.55);
      }
      if (dist <= r) {
        float cov = 1.0 - dist / r;
        if (cov > 0.52 + (t - 0.5) * 0.30) {
          outLinear = col * 0.85;          // mound body
          alpha = 1.0;
        } else if (cov > t * 0.62) {
          outLinear = col * 0.42;          // dithered rim
          alpha = 1.0;
        }
      }
      // Subtle pixel-art aggression meter bar just below the nest mound when aggression > 0.02
      float aggr = clamp(nmeta.x, 0.0, 1.0);
      if (aggr > 0.02) {
        float barY = r + max(5.0, uCellCss);
        float barHalfW = 14.0;
        float barHalfH = max(2.2, uCellCss * 0.45);
        if (abs(dp.x) <= barHalfW && abs(dp.y - barY) <= barHalfH) {
          float frac = (dp.x + barHalfW) / (2.0 * barHalfW);
          if (frac <= aggr) {
            vec3 barCol = (aggr >= 0.6) ? mix(col * 1.15, vec3(1.0, 0.35, 0.08), 0.32) : (col * 0.95);
            outLinear = barCol;
            alpha = 1.0;
          } else if (t < 0.45) {
            outLinear = col * 0.16 + vec3(0.03);
            alpha = 1.0;
          }
        }
      }
      // Subtle alliance badge above nest mound when colony is in an active temporary boss alliance
      if (nmeta.y > 0.5) {
        vec2 adp = dp - vec2(0.0, -(r + max(7.0, uCellCss * 1.15)));
        float diamond = abs(adp.x) + abs(adp.y);
        float aPulse = 0.78 + 0.22 * sin(uTime * 5.2);
        if (diamond <= 4.6) {
          outLinear = mix(col * 0.9, vec3(0.75, 0.96, 1.0), 0.65) * aPulse;
          alpha = 1.0;
        }
      }
      // Leaderboard / inspector hover highlight: pulsing outline ring + brightened halo around nest mound
      if (i == uHoverColony) {
        float pulse01 = 0.5 + 0.5 * sin(uTime * 6.5);
        float invZoomScale = clamp(1.0 / max(sqrt(uCam.z), 0.5), 0.45, 1.4);
        float ringR = r + (7.5 + 3.5 * pulse01) * invZoomScale;
        float ringW = max(2.6, uCellCss * 0.65) * invZoomScale;
        float haloR = ringR + 10.0 * invZoomScale;
        vec3 hiCol = mix(col * 1.35 + vec3(0.08), vec3(1.0, 0.98, 0.94), 0.42);
        if (abs(dist - ringR) <= ringW) {
          outLinear = hiCol;
          alpha = 1.0;
        } else if (dist > r && dist <= haloR) {
          float hCov = 1.0 - (dist - r) / max(haloR - r, 1.0);
          if (hCov * mix(0.45, 0.75, pulse01) > t * 0.85) {
            outLinear = mix(col * 1.1, hiCol, 0.35);
            alpha = 1.0;
          }
        }
      }
    }

    // 3. Selected ant reticle (crisp pixel-art ring around inspected/followed ant)
    if (uSelAnt.z > 0.5) {
      float selDist = length(cellPos - uSelAnt.xy) * uCam.z;
      float pulseR = 13.0 + 2.0 * sin(uTime * 5.0);
      if (abs(selDist - pulseR) <= max(2.2, uCellCss * 0.55)) {
        outLinear = vec3(1.0, 0.92, 0.96);
        alpha = 1.0;
      }
    }

    // 4. Tech-hover highlight: pulsing cyan ring drawn LAST so it sits on top
    //    of structures (turrets/walls/traps) whose tech the user is hovering.
    if (uHoverTechCount > 0) {
      vec2 simPosH = vec2(cellPos.x, uResolution.y - cellPos.y) / max(uSimCellSize, 1.0);
      for (int i = 0; i < 128; i++) {
        if (i >= uHoverTechCount) break;
        vec2 hc = uHoverTechCells[i];
        vec2 d = simPosH - hc;
        float dd = dot(d, d);
        float pulseH = 0.6 + 0.4 * sin(uTime * 7.0);
        float ringR = 0.62 + 0.10 * pulseH;
        if (dd <= ringR * ringR && dd >= (ringR - 0.22) * (ringR - 0.22)) {
          outLinear = mix(vec3(0.15, 0.85, 0.95), vec3(0.85, 0.98, 1.0), pulseH);
          alpha = 1.0;
        }
      }
    }

    if (alpha < 0.5) discard;
    outColor = vec4(toSrgb(outLinear), alpha);
  }`;
  S.NEST_FS = NEST_FS;

  // Pass 2b: solid user-drawn walls (neutral gray ridges, never drift)
  const WALL_FS = `#version 300 es
  precision highp float;
  precision highp int;

  uniform vec2      uResolution;
  uniform float     uCellDevice;
  uniform float     uCellCss;
  uniform vec3      uCam;
  uniform sampler2D uWall;   // RGBA8: R=occupancy, G=bedrock, B=owner+1, A=damaged
  uniform vec3      uWallTints[${S.MAX_COLONIES}]; // linear rgb per colony (claim tint)
  out vec4 outColor;

  float threshold(vec2 cell) {
    ivec2 c = ivec2(mod(cell, 8.0));
    int x = c.x & 7;
    int y = c.y & 7;
    int v = x ^ y;
    int b = (((v & 1) << 5) | ((x & 1) << 4)
           | ((v & 2) << 2) | ((x & 2) << 1)
           | ((v & 4) >> 1) | ((x & 4) >> 2));
    return float(b) / 64.0;
  }

  void main() {
    vec2 cell = floor(gl_FragCoord.xy / uCellDevice);
    vec2 screenPosUp = (cell + 0.5) * uCellCss;
    vec2 camCenterUp = vec2(uCam.x, uResolution.y - uCam.y);
    vec2 worldPosUp = (screenPosUp - uResolution * 0.5) / uCam.z + camCenterUp;
    vec2 cellUv = worldPosUp / uResolution;
    if (cellUv.x < 0.0 || cellUv.x > 1.0 || cellUv.y < 0.0 || cellUv.y > 1.0) discard;
    vec4 wv = texture(uWall, cellUv);
    float w = wv.r;
    if (w < 0.25) discard;
    float t = threshold(cell);
    float bedrock = step(0.5, wv.g);
    int owner = int(floor(wv.b * 255.0 + 0.5)) - 1;
    float damaged = step(0.5, wv.a);
    vec3 core, bevel;
    if (bedrock > 0.5) {
      // Bedrock: near-black (~0.25 luminance) with faint cool dither so it reads as stone
      core = mix(vec3(0.10, 0.105, 0.115), vec3(0.155, 0.16, 0.17), step(0.5, t));
      bevel = vec3(0.20, 0.205, 0.215);
    } else {
      // Neutral-gray core (#6b6f75 / #8a8f96) with lighter-gray dithered bevel (#adb2b8)
      core = mix(vec3(0.42, 0.435, 0.455), vec3(0.54, 0.56, 0.585), step(0.5, t));
      bevel = vec3(0.68, 0.70, 0.72);
    }
    vec3 col;
    if (w > 0.65) {
      col = core;
    } else if (w > 0.25 + t * 0.4) {
      col = bevel;
    } else {
      discard;
    }
    if (owner >= 0 && owner < ${S.MAX_COLONIES}) {
      // Claimed by a colony: mix toward that colony's color so ownership is visible
      col = mix(col, uWallTints[owner] * 0.9, 0.35);
    }
    if (damaged > 0.5 && bedrock < 0.5) {
      col = mix(col, vec3(0.85, 0.12, 0.10), 0.22);
    }
    outColor = vec4(col, 1.0);
  }`;
  S.WALL_FS = WALL_FS;

  // Pass 3b3: giant black glitch-effect boss spider + mini-bosses (only runs when spider event is active)
  const SPIDER_FS = `#version 300 es
  precision highp float;
  precision highp int;

  uniform vec2  uResolution;
  uniform float uCellDevice;
  uniform float uCellCss;
  uniform vec3  uCam;
  uniform float uTime;
  uniform vec4  uBossPos;    // xy = CSS px (y-down), z = angleDown, w = active (>0.5)
  uniform vec4  uBossState;  // x = hpFrac, y = walkPhase, z = provoked, w = glitchBoost
  uniform vec4  uBossStomp;  // x = stompFxFrac (0..1), y = stompRadiusPx, z = biteState (0/1/2), w = biteFxFrac
  uniform vec4  uBossBite;   // x = biteAngleDown, y = biteRangePx
  uniform float uBossScale;  // world-area body scale factor (>=1); 0 = legacy unscaled body
  uniform vec4  uMinis[${S.MAX_MINI_BOSSES}]; // xy = CSS px (y-down), z = angleDown, w = hpFrac
  uniform int   uMiniCount;
  out vec4 outColor;

  float threshold(vec2 cell) {
    ivec2 c = ivec2(mod(cell, 8.0));
    int x = c.x & 7;
    int y = c.y & 7;
    int v = x ^ y;
    int b = (((v & 1) << 5) | ((x & 1) << 4)
           | ((v & 2) << 2) | ((x & 2) << 1)
           | ((v & 4) >> 1) | ((x & 4) >> 2));
    return float(b) / 64.0;
  }

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float sdSeg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);
    return length(pa - ba * h);
  }

  // Evaluate signed-ish spider mask (returns >0 inside silhouette: 1 = body, 2 = leg, 3 = eye)
  float evalBossSpider(vec2 dp, float ang, float walkPhase) {
    float ca = cos(ang), sa = sin(ang);
    vec2 fwd = vec2(ca, sa);
    vec2 rgt = vec2(-sa, ca);
    vec2 lp = vec2(dot(dp, fwd), dot(dp, rgt));

    // Cephalothorax (front) + giant abdomen (rear) — 5x scale per user request
    float headD = length(vec2((lp.x - 55.0) / 52.5, lp.y / 47.5));
    float abdD  = length(vec2((lp.x + 57.5) / 90.0, lp.y / 72.5));
    if (headD <= 1.0 || abdD <= 1.0) {
      // Glowing crimson eye cluster on front of head
      if (lp.x > 72.5 && lp.x < 102.5) {
        float ay = abs(lp.y);
        if ((ay > 6.0 && ay < 18.0) || (ay > 24.0 && ay < 34.0 && lp.x < 92.5)) return 3.0;
      }
      return 1.0;
    }

    // 8 articulated 2-segment legs (4 per side) — 5x scale
    float legSide = lp.y >= 0.0 ? 1.0 : -1.0;
    float ay = abs(lp.y);
    for (int k = 0; k < 4; k++) {
      float fk = float(k);
      float baseAng = mix(0.45, 2.35, fk / 3.0);
      float swing = sin(walkPhase * 4.2 + fk * 1.65 + (legSide > 0.0 ? 0.0 : 3.14159)) * 0.22;
      float a1 = baseAng + swing;
      vec2 root = vec2(mix(50.0, -17.5, fk / 3.0), 35.0);
      vec2 knee = root + vec2(cos(a1) * 100.0, sin(a1) * 100.0);
      vec2 foot = knee + vec2(cos(a1 + 0.35 * (fk - 1.5)) * 120.0, sin(a1 + 0.15) * 95.0);
      float d1 = sdSeg(vec2(lp.x, ay), root, knee);
      float d2 = sdSeg(vec2(lp.x, ay), knee, foot);
      if (d1 <= 14.5 || d2 <= 10.5) return 2.0;
    }
    return 0.0;
  }

  vec3 toSrgb(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }

  void main() {
    vec2 cell = floor(gl_FragCoord.xy / uCellDevice);
    vec2 screenPosDown = vec2(
      (cell.x + 0.5) * uCellCss,
      uResolution.y - (cell.y + 0.5) * uCellCss
    );
    vec2 cellPos = (screenPosDown - uResolution * 0.5) / uCam.z + uCam.xy;
    float t = threshold(cell);

    vec3 outLinear = vec3(0.0);
    float alpha = 0.0;

    // 1. Giant Black Glitch-Effect Boss Spider
    if (uBossPos.w > 0.5) {
      vec2 dpRaw = cellPos - uBossPos.xy;
      float maxBox = max(310.0 * max(uBossScale, 0.001), max(uBossStomp.y, uBossBite.y) * uCellCss + 40.0);
      if (abs(dpRaw.x) <= maxBox && abs(dpRaw.y) <= maxBox) {
        float distRaw = length(dpRaw);

        // Stomp shockwave ring VFX
        if (uBossStomp.x > 0.01) {
          float sFrac = uBossStomp.x;
          // Gameplay stomp radius (~6*8*s px) is now far smaller than the 5x body (~130*s px core),
          // so the ring is tied to the body scale: starts at the carapace edge (150 local units)
          // and expands to 300, past the leg reach (~291) — reads as a shockwave from the body.
          float ringR = mix(150.0, 300.0, sFrac) * max(uBossScale, 0.001);
          float ringW = mix(7.0, 3.0, sFrac);
          float dRing = abs(distRaw - ringR);
          if (dRing < ringW) {
            float cov = (1.0 - dRing / ringW) * (1.0 - sFrac * 0.75);
            if (cov > t * 0.6) {
              outLinear = mix(vec3(0.95, 0.10, 0.25), vec3(0.98, 0.92, 0.96), step(0.55, cov));
              alpha = 1.0;
            }
          }
        }

        // Arcing bite telegraph (windup = 1) or strike flash (strike = 2)
        // Visual radius floored at the enlarged body's mouth (head front ~107.5 local units * scale),
        // else the arc is buried inside the 5x body.
        float biteArcR = max(uBossBite.y, 120.0 * max(uBossScale, 0.001));
        if (uBossStomp.z > 0.5 && distRaw <= biteArcR * 1.2 && distRaw >= 10.0) {
          float angP = atan(dpRaw.y, dpRaw.x);
          float dAng = abs(atan(sin(angP - uBossBite.x), cos(angP - uBossBite.x)));
          if (dAng <= 0.96) {
            float edge = 1.0 - dAng / 0.96;
            float rEdge = 1.0 - abs(distRaw - biteArcR * 0.85) / (biteArcR * 0.35);
            if (uBossStomp.z < 1.5) {
              // Wind-up telegraph: pulsing red/magenta dithered warning arc
              float pulse = 0.5 + 0.5 * sin(uTime * 18.0);
              if (max(edge * 0.45, rEdge * 0.75) * mix(0.5, 1.0, pulse) > t * 0.72) {
                outLinear = mix(vec3(0.85, 0.06, 0.22), vec3(1.0, 0.28, 0.45), pulse);
                alpha = 1.0;
              }
            } else {
              // Strike slash: bright white-crimson arc
              float sCov = clamp(rEdge + 0.35, 0.0, 1.0) * (1.0 - uBossStomp.w * 0.75);
              if (sCov > t * 0.55) {
                outLinear = mix(vec3(1.0, 0.14, 0.30), vec3(1.0, 0.96, 0.98), step(0.45, sCov));
                alpha = 1.0;
              }
            }
          }
        }

        // Glitch slice jitter + periodic burst
        float tStep = floor(uTime * 10.0);
        float burst = step(0.68, hash12(vec2(tStep, 7.3))) + uBossState.w * 0.85 + uBossState.z * 0.22;
        float sliceY = floor(cell.y * 0.5);
        float sliceHash = hash12(vec2(sliceY, tStep));
        float jitterX = (burst > 0.4 && sliceHash > 0.62) ? ((sliceHash - 0.81) * 26.0 * min(1.5, burst)) : 0.0;
        float snapX = (burst > 0.7 && hash12(vec2(tStep, 19.1)) > 0.78) ? ((hash12(vec2(tStep, 3.7)) - 0.5) * 8.0) : 0.0;
        vec2 dp = dpRaw + vec2(jitterX + snapX, 0.0);

        float bodyScale = max(uBossScale, 0.001);
        float bodyBox = 310.0 * bodyScale;
        if (abs(dp.x) <= bodyBox && abs(dp.y) <= bodyBox) {
          float mCenter = evalBossSpider(dp / bodyScale, uBossPos.z, uBossState.y);
          float rgbOff = (burst > 0.35) ? (2.6 + 2.4 * min(1.2, burst)) : 1.4;
          float mCyan = evalBossSpider((dp + vec2(rgbOff, 0.0)) / bodyScale, uBossPos.z, uBossState.y);
          float mMag  = evalBossSpider((dp - vec2(rgbOff, 0.0)) / bodyScale, uBossPos.z, uBossState.y);

          if (mCenter > 2.5) {
            // Glowing eyes
            outLinear = (uBossState.z > 0.5) ? vec3(1.0, 0.10, 0.22) : vec3(0.92, 0.22, 0.38);
            alpha = 1.0;
          } else if (mCenter > 0.5) {
            // Pitch black / dark obsidian carapace with subtle dithered glitch scanlines
            float scanGlitch = (burst > 0.5 && sliceHash > 0.82 && t > 0.45) ? 1.0 : 0.0;
            vec3 baseDark = (mCenter > 1.5)
              ? mix(vec3(0.02, 0.02, 0.03), vec3(0.07, 0.06, 0.09), step(0.55, t))
              : mix(vec3(0.01, 0.01, 0.015), vec3(0.055, 0.045, 0.075), step(0.62, t));
            outLinear = mix(baseDark, vec3(0.14, 0.92, 1.0) * 0.55, scanGlitch * 0.55);
            alpha = 1.0;
          } else if (mCyan > 0.5 && (burst > 0.35 || t < 0.42)) {
            // Cyan RGB-split glitch fringe
            outLinear = vec3(0.06, 0.88, 1.0);
            alpha = 1.0;
          } else if (mMag > 0.5 && (burst > 0.35 || t > 0.58)) {
            // Magenta RGB-split glitch fringe
            outLinear = vec3(1.0, 0.08, 0.52);
            alpha = 1.0;
          }
        }

        // Boss HP bar floating above carapace, scaled with the 5x body (abdomen top is -72.5 local units; -90 clears it)
        float hpBarY = -90.0 * bodyScale;
        float hpHalfW = 24.0 * bodyScale;
        float hpHalfH = max(2.4, uCellCss * 0.45);
        if (abs(dpRaw.x) <= hpHalfW && abs(dpRaw.y - hpBarY) <= hpHalfH) {
          float frac = (dpRaw.x + hpHalfW) / (2.0 * hpHalfW);
          if (frac <= uBossState.x) {
            outLinear = mix(vec3(0.95, 0.08, 0.24), vec3(1.0, 0.35, 0.50), step(0.5, t));
            alpha = 1.0;
          } else {
            outLinear = vec3(0.06, 0.04, 0.08);
            alpha = 1.0;
          }
        }
      }
    }

    // 2. Mini-boss spiders (smaller black glitch spiders, stronger than soldiers)
    for (int i = 0; i < ${S.MAX_MINI_BOSSES}; i++) {
      if (i >= uMiniCount) break;
      vec4 mb = uMinis[i];
      vec2 dp = cellPos - mb.xy;
      if (abs(dp.x) > 16.0 || abs(dp.y) > 16.0) continue;
      float ca = cos(mb.z), sa = sin(mb.z);
      vec2 lp = vec2(dp.x * ca + dp.y * sa, -dp.x * sa + dp.y * ca);
      float bodyD = length(vec2(lp.x / 7.5, lp.y / 6.0));
      float ay = abs(lp.y);
      bool inLeg = false;
      for (int k = 0; k < 3; k++) {
        float fk = float(k);
        float a1 = mix(0.55, 2.25, fk * 0.5) + sin(uTime * 11.0 + fk * 2.0 + float(i)) * 0.22;
        vec2 r0 = vec2(mix(3.0, -2.0, fk * 0.5), 3.0);
        vec2 tip = r0 + vec2(cos(a1) * 10.5, sin(a1) * 9.5);
        if (sdSeg(vec2(lp.x, ay), r0, tip) <= 1.5) inLeg = true;
      }
      if (bodyD <= 1.0) {
        if (lp.x > 3.2 && ay > 0.8 && ay < 2.6) {
          outLinear = vec3(1.0, 0.14, 0.28);
        } else {
          outLinear = mix(vec3(0.015, 0.015, 0.02), vec3(0.08, 0.06, 0.11), step(0.6, t));
        }
        alpha = 1.0;
      } else if (inLeg) {
        outLinear = vec3(0.03, 0.025, 0.045);
        alpha = 1.0;
      } else if (bodyD <= 1.28 && t < 0.25) {
        outLinear = (lp.x > 0.0) ? vec3(0.08, 0.86, 1.0) : vec3(1.0, 0.10, 0.52);
        alpha = 1.0;
      }
    }

    if (alpha < 0.5) discard;
    outColor = vec4(toSrgb(outLinear), alpha);
  }`;
  S.SPIDER_FS = SPIDER_FS;

  // Pass 3c: lightweight fullscreen blit for low-res dither-cell overlay FBO
  const BLIT_FS = `#version 300 es
  precision highp float;
  precision highp int;
  uniform sampler2D uOverlay;
  uniform ivec2 uFieldSize;
  uniform float uCellDevice;
  out vec4 outColor;
  void main() {
    ivec2 cell = clamp(ivec2(floor(gl_FragCoord.xy / uCellDevice)), ivec2(0), uFieldSize - 1);
    vec4 c = texelFetch(uOverlay, cell, 0);
    if (c.a < 0.5) discard;
    outColor = c;
  }`;
  S.BLIT_FS = BLIT_FS;
})();
