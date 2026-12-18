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
  uniform vec4  uFarmMeta[${S.MAX_FARMS}]; // x = typeBand*32 + colIdx + poolFrac(0..0.998) [band 0=normal, 1=vat, 2=black], y = hpFrac, z = productivity, w = seed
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

    // --- 0. Natural seed SPAWNERS (root-ringed organic caldera with pulsing amber-gold seed bud)
    for (int i = 0; i < ${S.MAX_SPAWNERS}; i++) {
      if (i >= uSpawnerCount) break;
      vec4 sp = uSpawners[i];
      vec2 dp = cellPos - sp.xy;
      float hasFood = sp.z;
      float pulse = 1.0 + 0.08 * sin(uTime * 2.4 + sp.w);
      float baseR = 11.8 * pulse;
      if (abs(dp.x) > baseR * 1.45 || abs(dp.y) > baseR * 1.45) continue;
      float dist = length(dp);
      float ang = atan(dp.y, dp.x);
      // 5 radiating organic root spurs around the caldera
      float rootWave = pow(max(0.0, cos(ang * 5.0 + sp.w)), 3.0);
      float r = baseR * (0.86 + 0.42 * rootWave);
      float cov = 1.0 - dist / max(r, 1.0);
      if (cov > 0.0) {
        if (dist <= 4.4 * pulse) {
          // Glowing warm amber-gold central seed bud (brighter when active)
          float budGlow = 0.86 + 0.18 * sin(uTime * 3.6 + sp.w);
          vec3 activeBud = vec3(0.76, 0.64, 0.22) * budGlow;
          vec3 dormBud   = vec3(0.36, 0.30, 0.16);
          outLinear = mix(dormBud, activeBud, hasFood) * ((dist < 2.2) ? 1.25 : 0.92);
          alpha = 1.0;
        } else if (dist <= 6.8 * pulse) {
          // Dark sunken caldera crater rim
          outLinear = (t < 0.45) ? vec3(0.14, 0.11, 0.07) : vec3(0.22, 0.19, 0.11);
          alpha = 1.0;
        } else if (cov > t * 0.48) {
          // Earthy olive-ochre root spurs & organic mound
          outLinear = (rootWave > 0.45 && t < 0.65) ? vec3(0.34, 0.29, 0.16) : vec3(0.20, 0.20, 0.12);
          alpha = 1.0;
        }
      }
    }

    // --- 0b. Ant-built FARMS (enclosed terraced agricultural plots: normal green vs BLACK fungal monolith garden)
    for (int i = 0; i < ${S.MAX_FARMS}; i++) {
      if (i >= uFarmCount) break;
      vec4 fm = uFarms[i];
      vec4 meta = uFarmMeta[i];
      vec2 dp = cellPos - fm.xy;
      float metaXInt = floor(meta.x);
      bool isBlack = (metaXInt >= 63.5);
      bool isVat = (metaXInt >= 31.5 && metaXInt < 63.5); // myco_overclock vat-farm band (32..62)
      int fColIdx = clamp(int(mod(metaXInt, 32.0) + 0.5), 0, ${S.MAX_COLONIES - 1});
      float poolFrac = fract(meta.x);
      float hpFrac = clamp(meta.y, 0.0, 1.0);
      float prod = clamp(meta.z, 0.0, 1.0);
      float fSeed = meta.w;
      float fw = max(12.0, fm.z);
      float fh = max(10.0, fm.w);
      vec2 half2 = vec2(fw, fh) * 0.5;
      if (abs(dp.x) > half2.x + 3.0 || abs(dp.y) > half2.y + 3.0) continue;
      vec2 adp = abs(dp);
      float borderDx = half2.x - adp.x;
      float borderDy = half2.y - adp.y;
      float minEdge = min(borderDx, borderDy);
      if (minEdge >= -1.2) {
        vec3 ownerCol = uAntColors[fColIdx];
        bool isCornerPost = (adp.x >= half2.x - 3.6 && adp.y >= half2.y - 3.6);
        bool isBorder = (minEdge < 2.6);
        if (isBlack) {
          float shimmer = 0.5 + 0.5 * sin(uTime * 4.5 + dp.x * 0.45 + fSeed);
          if (isCornerPost) {
            // Glowing void-violet corner beacons tinted by owner
            outLinear = mix(vec3(0.76, 0.26, 1.0), ownerCol, 0.25) * (0.75 + 0.25 * shimmer);
            alpha = 1.0;
          } else if (isBorder) {
            // Jagged obsidian frame
            if (minEdge >= 0.0 || t < 0.45) {
              outLinear = mix(vec3(0.10, 0.03, 0.16), vec3(0.38, 0.10, 0.62), step(0.55, t)) * (0.55 + 0.45 * hpFrac);
              alpha = 1.0;
            }
          } else {
            // Alternating obsidian troughs + bioluminescent violet mushroom rows
            float rowBand = sin(dp.y * 1.15 + fSeed);
            float capDot = cos(dp.x * 0.95 + floor((dp.y + half2.y) * 0.35) * 1.9 + fSeed);
            bool isMushroom = (rowBand > 0.15 && capDot > (0.35 - 0.55 * poolFrac));
            if (isMushroom) {
              outLinear = mix(vec3(0.46, 0.14, 0.78), vec3(0.84, 0.38, 1.0), shimmer * 0.65 + prod * 0.35);
            } else {
              vec3 soilDark = vec3(0.05, 0.015, 0.09);
              vec3 soilMid  = vec3(0.14, 0.04, 0.22);
              outLinear = mix(soilDark, soilMid, step(0.45, rowBand * 0.5 + 0.5) * (0.4 + 0.6 * prod));
            }
            outLinear *= (0.50 + 0.50 * hpFrac);
            alpha = 1.0;
          }
        } else {
          if (isCornerPost) {
            // Colony-colored corner boundary stakes
            outLinear = mix(vec3(0.45, 0.36, 0.20), ownerCol, 0.70) * (0.65 + 0.35 * hpFrac);
            alpha = 1.0;
          } else if (isBorder) {
            // Raised timber/chitin terrace fence
            if (minEdge >= 0.0 || t < 0.42) {
              outLinear = mix(vec3(0.24, 0.19, 0.11), vec3(0.38, 0.30, 0.17), step(0.5, t)) * (0.55 + 0.45 * hpFrac);
              alpha = 1.0;
            }
          } else if (isVat) {
            // MYCO VAT farm (myco_overclock): enclosed bio-vat plot — glass-teal
            // nutrient columns with floating spore bubbles. A distinct farm TYPE
            // (visual variant); output rates are identical to a normal farm.
            float slosh = 0.5 + 0.5 * sin(uTime * 2.8 + dp.x * 0.6 + fSeed);
            if (isCornerPost) {
              // Glowing teal corner vent caps
              outLinear = mix(vec3(0.10, 0.72, 0.66), ownerCol, 0.20) * (0.80 + 0.20 * slosh);
              alpha = 1.0;
            } else if (isBorder) {
              // Glass-teal vat rim with faint internal glow
              if (minEdge >= 0.0 || t < 0.45) {
                outLinear = mix(vec3(0.05, 0.20, 0.22), vec3(0.10, 0.44, 0.44), step(0.5, t)) * (0.60 + 0.40 * hpFrac);
                alpha = 1.0;
              }
            } else {
              // Vertical nutrient columns + rising bubble dots
              float colBand = sin(dp.x * 1.55 + fSeed);
              float bub = cos(dp.y * 1.35 - uTime * 2.2 + floor((dp.x + half2.x) * 0.5) * 2.3 + fSeed);
              vec3 brothDark = vec3(0.03, 0.10, 0.11);
              vec3 brothMid  = vec3(0.07, 0.24, 0.24);
              if (colBand > 0.25) {
                outLinear = mix(brothMid, vec3(0.16, 0.62, 0.58), prod * 0.7 + 0.3 * slosh);
              } else if (bub > 0.72) {
                outLinear = vec3(0.55, 0.95, 0.88) * (0.5 + 0.5 * prod);
              } else {
                outLinear = mix(brothDark, brothMid, step(0.45, colBand * 0.5 + 0.5) * (0.4 + 0.6 * prod));
              }
              outLinear *= (0.52 + 0.48 * hpFrac);
              alpha = 1.0;
            }
          } else {
            // Clear alternating tilled soil furrows + sprouting lush green crop tufts
            float furrowBand = sin(dp.y * 1.25 + fSeed);
            float sproutNode = cos(dp.x * 0.90 + floor((dp.y + half2.y) * 0.40) * 1.7 + fSeed);
            vec3 soilCol = vec3(0.18, 0.14, 0.09);
            vec3 cropCol = mix(vec3(0.32, 0.28, 0.13), vec3(0.36, 0.74, 0.22), prod);
            vec3 budCol  = mix(vec3(0.42, 0.36, 0.16), vec3(0.56, 0.90, 0.28), prod);
            if (furrowBand > 0.05 && sproutNode > (0.30 - 0.60 * poolFrac)) {
              outLinear = mix(cropCol, budCol, step(0.45, t));
            } else if (furrowBand > -0.15) {
              outLinear = mix(soilCol, cropCol * 0.72, 0.55 + 0.45 * prod);
            } else {
              outLinear = soilCol * ((t < 0.4) ? 1.15 : 0.82);
            }
            outLinear *= (0.55 + 0.45 * hpFrac);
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

  // Pass 3b-0: farm-network veins (myco_farmnet) — split out of OVERLAY_FS so
  // OVERLAY_FS stays well under the GLES 3.0 mobile uniform ceiling (224 vec4s).
  const FARM_LINK_FS = `#version 300 es
  precision highp float;
  precision highp int;

  uniform vec2  uResolution;           // CSS pixels
  uniform float uCellDevice;           // dither cell size in device px
  uniform float uCellCss;              // dither cell size in CSS px
  uniform vec3  uCam;                  // (cam.x, cam.y, cam.zoom)
  uniform vec4  uFarmLinks[${S.MAX_FARM_LINKS || 96}]; // xy = start CSS px, zw = end CSS px (dull green vein)
  uniform int   uFarmLinkCount;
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
    float halfW = max(1.15, uCellCss * 0.55);
    float halfW2 = halfW * halfW;

    for (int i = 0; i < ${S.MAX_FARM_LINKS || 96}; i++) {
      if (i >= uFarmLinkCount) break;
      vec4 ln = uFarmLinks[i];
      vec2 a = ln.xy, b = ln.zw;
      vec2 ab = b - a;
      float len2 = max(1e-4, dot(ab, ab));
      float tt = clamp(dot(cellPos - a, ab) / len2, 0.0, 1.0);
      vec2 cp = a + ab * tt;
      float d2 = dot(cellPos - cp, cellPos - cp);
      if (d2 > halfW2) continue;
      float pulse = 0.72 + 0.28 * sin(uTime * 1.6 + float(i) * 2.1);
      float core = 1.0 - sqrt(d2) / halfW;
      vec3 veinCol = vec3(0.16, 0.30, 0.13) * (0.55 + 0.45 * core) * pulse;
      float lnAlpha = 0.34 * core * (0.55 + 0.45 * t);
      outLinear = mix(outLinear, veinCol, lnAlpha);
      alpha = max(alpha, 0.52 * core);
    }

    if (alpha < 0.5) discard;
    outColor = vec4(toSrgb(outLinear), alpha);
  }`;
  S.FARM_LINK_FS = FARM_LINK_FS;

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

    // --- 1b. Loose dropped SEEDS on the ground (normal pointed acorn-gold pip, BLACK 4-point obsidian-violet star crystal)
    for (int i = 0; i < ${S.MAX_SEEDS}; i++) {
      if (i >= uSeedCount) break;
      vec4 sd = uSeeds[i];
      vec2 dp = cellPos - sd.xy;
      bool isBlack = (sd.z > 0.5);
      float r = isBlack ? 9.5 : 6.8;
      if (abs(dp.x) > r * 1.25 || abs(dp.y) > r * 1.25) continue;
      float pulse = 0.5 + 0.5 * sin(uTime * (isBlack ? 5.2 : 3.2) + sd.w);
      if (isBlack) {
        vec2 adp = abs(dp);
        // Sharp 4-point star-diamond crystal
        float starD = (adp.x + adp.y + max(adp.x, adp.y) * 0.35) / (r * 1.15);
        float cov = 1.0 - starD;
        if (cov > 0.42) {
          outLinear = mix(vec3(0.06, 0.015, 0.12), vec3(0.28, 0.06, 0.44), pulse);
          alpha = 1.0;
        } else if (cov > t * 0.40) {
          outLinear = mix(vec3(0.54, 0.16, 0.86), vec3(0.92, 0.48, 1.0), pulse);
          alpha = 1.0;
        }
      } else {
        // Pointed teardrop/acorn seed pip with top sprout glint
        float sx = dp.x * (1.0 + 0.25 * clamp(-dp.y / r, -0.4, 0.8));
        float cov = 1.0 - length(vec2(sx * 1.25, dp.y * 0.92)) / r;
        if (dp.y < -r * 0.55 && abs(dp.x) < 1.6 && cov > -0.1) {
          outLinear = vec3(0.50, 0.82, 0.22); // tiny green sprout tip
          alpha = 1.0;
        } else if (cov > 0.36) {
          outLinear = mix(vec3(0.72, 0.64, 0.22), vec3(0.96, 0.88, 0.38), pulse);
          alpha = 1.0;
        } else if (cov > t * 0.48) {
          outLinear = vec3(0.38, 0.33, 0.14);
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
    // SMOKE slice 2: smoke-blight flag (65536) sits above UF_IS_TECH; strip first.
    float smokeBlight = step(65535.5, wInt); wInt -= smokeBlight * 65536.0;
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
    float rWorker   = mix(${(S.ART ? S.ART.UNIT_RADII.worker : 6.2).toFixed(1)}, ${(S.ART ? S.ART.UNIT_RADII.workerCarry : 7.4).toFixed(1)}, carry);
    float rSoldier  = mix(${(S.ART ? S.ART.UNIT_RADII.soldier : 8.8).toFixed(1)}, ${(S.ART ? S.ART.UNIT_RADII.soldierCarry : 9.6).toFixed(1)}, carry);
    float r = mix(mix(rWorker, rSoldier, isSoldier), ${(S.ART ? S.ART.UNIT_RADII.healer : 6.6).toFixed(1)}, isHealer);
    r = mix(r, ${(S.ART ? S.ART.UNIT_RADII.archer : 9.8).toFixed(1)}, isArcher);
    // Tech-unit quad bounds (generous enough for wings, crowns, shields, egg sacs, roots, drills).
    r = mix(r, ${(S.ART ? S.ART.UNIT_RADII.scout : 8.4).toFixed(1)}, isScout);
    r = mix(r, ${(S.ART ? S.ART.UNIT_RADII.leader : 11.0).toFixed(1)}, isLeader);
    r = mix(r, ${(S.ART ? S.ART.UNIT_RADII.shieldguard : 9.8).toFixed(1)}, isShield);
    r = mix(r, ${(S.ART ? S.ART.UNIT_RADII.broodmother : 10.6).toFixed(1)}, isBrood);
    r = mix(r, ${(S.ART ? S.ART.UNIT_RADII.hatchery : 11.6).toFixed(1)}, isHatchery);
    r = mix(r, ${(S.ART ? S.ART.UNIT_RADII.saboteur : 9.6).toFixed(1)}, isSaboteur);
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
  uniform float uAntOpacity;           // ant unit opacity (CFG.sim.antOpacity, 0..1)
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

  float sdSeg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);
    return length(pa - ba * h);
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
    // SMOKE slice 2: smoke-blight flag (65536) sits above UF_IS_TECH; strip first.
    float smokeBlight = step(65535.5, wInt); wInt -= smokeBlight * 65536.0;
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
    // SMOKE slice 2: smoke-blight pulse — gray tint pulsing while the ant is
    // taking smoke damage (UF_SMOKE_BLIGHT bit packed by packAntW).
    if (smokeBlight > 0.5) {
      float bPulse = 0.55 + 0.45 * sin(uTime * 7.0 + ang * 2.0);
      col = mix(col, vec3(0.52, 0.55, 0.62), bPulse * 0.75);
    }
    vec2 fwd = vec2(cos(ang), sin(ang));
    vec2 rgt = vec2(-fwd.y, fwd.x);
    vec2 lp = vec2(dot(dp, fwd), dot(dp, rgt));
    float ay = abs(lp.y);
    vec3 outLinear;

    if (isTechUnit > 0.5) {
      if (isScout > 0.5) {
        // SCOUT: sleek dart-bodied recon ant with swept-back cyan glider wings + long forward sensor antennae
        if (abs(dp.x) > 8.4 || abs(dp.y) > 8.4) discard;
        vec3 cyanAcc = vec3(0.22, 0.92, 1.00);
        // Slim 3-part dart body (head + narrow thorax + tapered abdomen)
        float dHead = length(vec2((lp.x - 3.0) * 0.95, lp.y * 1.25));
        float dBody = length(vec2((lp.x + 0.8) * 0.52, lp.y * 1.35));
        // Swept-back glider wings (chevron silhouette)
        float dWing = sdSeg(vec2(lp.x, ay), vec2(0.8, 0.9), vec2(-4.8, 5.8));
        float dWingInner = sdSeg(vec2(lp.x, ay), vec2(0.2, 1.2), vec2(-3.2, 4.0));
        // Long sweeping forward antennae
        float dAnt = sdSeg(vec2(lp.x, ay), vec2(3.2, 0.7), vec2(6.8, 2.5));
        bool isTip = (length(vec2(lp.x - 6.7, ay - 2.4)) <= 1.25);
        float pulse = 0.72 + 0.28 * sin(uTime * 8.0 + ang);
        if (isTip) {
          outLinear = cyanAcc * (1.20 * pulse);
        } else if (dHead <= 2.1 || dBody <= 2.6) {
          bool ridge = (abs(lp.x - 1.2) < 0.55);
          outLinear = ridge ? (col * 0.42) : mix(col * 1.05, cyanAcc, 0.22);
        } else if (dWing <= 1.35 || dWingInner <= 1.1) {
          // Dithered translucent cyan glider wings
          if (dWing <= 0.72 || t < 0.62) {
            outLinear = mix(cyanAcc * 0.88, col * 0.9, 0.25);
          } else {
            discard;
          }
        } else if (dAnt <= 0.68) {
          outLinear = mix(col * 0.5, cyanAcc, 0.65);
        } else {
          discard;
        }
      } else if (isLeader > 0.5) {
        // LEADER: commanding armored body + 3-prong royal gold crown crest + rotating golden command aura ring
        if (abs(dp.x) > 11.0 || abs(dp.y) > 11.0) discard;
        vec3 goldAcc = vec3(1.00, 0.84, 0.22);
        float dist = length(dp);
        float pulse = 0.5 + 0.5 * sin(uTime * 3.6 + ang);
        // Regal 3-part body: broad head, mantled thorax, stately abdomen
        float dHead = length(vec2((lp.x - 3.6) * 0.92, lp.y * 0.92));
        float dThorax = length(vec2((lp.x - 0.2) * 0.78, lp.y * 0.72));
        float dAbd = length(vec2((lp.x + 3.8) * 0.72, lp.y * 0.82));
        float bodyD = min(dHead, min(dThorax, dAbd));
        // 3-prong royal crown jutting forward from head
        float dCrownC = sdSeg(vec2(lp.x, ay), vec2(4.0, 0.0), vec2(7.6, 0.0));
        float dCrownS = sdSeg(vec2(lp.x, ay), vec2(3.4, 1.4), vec2(6.6, 3.8));
        // Rotating aura ring with 4 cardinal command pips
        float ringR = 9.2 + 0.5 * pulse;
        float aRot = atan(dp.y, dp.x) - uTime * 1.4;
        float pipWave = pow(max(0.0, cos(aRot * 4.0)), 6.0);
        if (dCrownC <= 1.05 || dCrownS <= 1.0) {
          outLinear = goldAcc * mix(0.95, 1.22, pulse);
        } else if (bodyD <= 3.1) {
          // Gilded dorsal stripe & dark segment bands
          bool dorsalGold = (ay <= 1.05 && lp.x >= -3.8 && lp.x <= 3.6);
          bool segNotch = (abs(lp.x - 2.0) < 0.45 || abs(lp.x + 1.8) < 0.45);
          if (dorsalGold) outLinear = mix(goldAcc, col * 1.2, 0.22);
          else if (segNotch) outLinear = col * 0.35;
          else outLinear = (bodyD <= 2.25) ? (col * 1.12) : mix(col * 0.65, goldAcc * 0.75, 0.35);
        } else if (abs(dist - ringR) <= 1.15 && (pipWave > 0.35 || t < 0.36)) {
          outLinear = goldAcc * mix(0.65, 1.15, pipWave);
        } else {
          discard;
        }
      } else if (isShield > 0.5) {
        // SHIELDGUARD: broad heavy beetle tank with massive curved front steel-blue tower-shield carapace
        if (abs(dp.x) > 9.8 || abs(dp.y) > 9.8) discard;
        vec3 steelAcc = vec3(0.55, 0.78, 0.98);
        vec3 steelHi  = vec3(0.84, 0.94, 1.00);
        // Massive curved front tower shield spanning wide across the entire front arc
        float shRad = length(vec2(lp.x + 1.4, lp.y * 0.92));
        bool inShield = (lp.x >= 1.6 && shRad >= 4.2 && shRad <= 7.8 && ay <= 6.2);
        bool shieldBevel = (lp.x >= 2.2 && shRad >= 6.4 && shRad <= 7.8 && ay <= 6.0);
        bool shieldRivet = (lp.x >= 3.2 && lp.x <= 5.2 && (abs(ay - 3.6) < 0.9 || ay < 0.85));
        // Broad armored pauldron body behind the shield
        float boxD = max(abs(lp.x + 1.4) / 3.8, ay / 4.8);
        if (inShield) {
          if (shieldRivet) outLinear = vec3(0.18, 0.26, 0.38);
          else if (shieldBevel) outLinear = (t < 0.65) ? steelHi : steelAcc;
          else outLinear = mix(steelAcc * 0.75, col * 0.8, 0.25);
        } else if (boxD <= 1.0) {
          // Segmented armored plates
          bool seam = (abs(lp.x + 1.4) < 0.55 || abs(ay - 2.6) < 0.45);
          if (seam) outLinear = col * 0.36;
          else if (boxD > 0.78) outLinear = mix(col * 0.55, steelAcc * 0.70, 0.45);
          else outLinear = col * 1.12;
        } else {
          discard;
        }
      } else if (isBrood > 0.5) {
        // BROODMOTHER: unmistakable pear-shaped body — compact front head/thorax + huge bulbous segmented egg-sac abdomen
        if (abs(dp.x) > 10.6 || abs(dp.y) > 10.6) discard;
        vec3 eggGlow = vec3(1.00, 0.64, 0.24);
        vec3 eggCore = vec3(1.00, 0.88, 0.52);
        float pulse = 0.5 + 0.5 * sin(uTime * 2.6 + ang);
        // Small head + narrow thorax in front
        float dHead = length(vec2((lp.x - 5.2) * 0.95, lp.y * 1.05));
        float dThorax = length(vec2((lp.x - 2.6) * 0.95, lp.y * 1.10));
        // Huge swollen egg-sac abdomen trailing behind
        float dSac = length(vec2((lp.x + 2.8) / 5.8, lp.y / 5.0));
        // Short antennae
        float dAnt = sdSeg(vec2(lp.x, ay), vec2(5.6, 0.8), vec2(7.6, 2.0));
        // 3 visible glowing egg pods inside the swollen sac
        float e1 = length(vec2(lp.x + 1.4, ay - 2.0));
        float e2 = length(vec2(lp.x + 4.4, ay - 1.6));
        float e3 = length(vec2(lp.x + 3.0, lp.y));
        float minEgg = min(e1, min(e2, e3));
        if (dSac <= 1.0) {
          // Curved dark chitin segment ribs across the swollen abdomen
          bool isRib = (abs(lp.x + 0.8) < 0.55 || abs(lp.x + 3.6) < 0.55 || abs(lp.x + 6.2) < 0.50);
          if (minEgg <= 1.45 && !isRib) {
            outLinear = mix(eggGlow, eggCore, (1.0 - minEgg / 1.45) * (0.65 + 0.35 * pulse));
          } else if (isRib) {
            outLinear = col * 0.32;
          } else if (dSac > 0.78) {
            outLinear = mix(col * 0.65, eggGlow * 0.65, 0.35);
          } else {
            outLinear = mix(col * 0.92, eggGlow, 0.42 + 0.18 * pulse);
          }
        } else if (dHead <= 2.3 || dThorax <= 2.1) {
          outLinear = (dHead <= 1.5 || dThorax <= 1.4) ? (col * 1.10) : (col * 0.56);
        } else if (dAnt <= 0.62) {
          outLinear = col * 0.55;
        } else {
          discard;
        }
      } else if (isHatchery > 0.5) {
        // HATCHERY (brood_nursery): stationary radially-symmetric rooted bio-pod with 6 anchor roots + pulsing birth aperture
        if (abs(dp.x) > 11.6 || abs(dp.y) > 11.6) discard;
        vec3 podCoral = vec3(1.00, 0.46, 0.20);
        vec3 podCream = vec3(1.00, 0.86, 0.54);
        float dist = length(dp);
        float aPod = atan(dp.y, dp.x) - ang;
        float pulse = 0.5 + 0.5 * sin(uTime * 3.0 + ang);
        // 6 radiating organic anchor roots extending outward from the pod
        float sector = mod(aPod + 3.14159265, 1.04719755) - 0.52359878;
        float rootWidth = mix(0.24, 0.08, clamp((dist - 5.5) / 5.5, 0.0, 1.0));
        bool inRoot = (dist >= 5.2 && dist <= 10.8 && abs(sector) <= rootWidth);
        // 3 orbiting glowing egg nodes in the nursery ring
        float orbA = aPod - uTime * 0.7;
        float orbSector = mod(orbA + 3.14159265, 2.0943951) - 1.04719755;
        vec2 orbLocal = vec2(dist * cos(orbSector) - 4.4, dist * sin(orbSector));
        bool inEggNode = (length(orbLocal) <= 1.55);
        if (dist <= 3.0) {
          // Open pulsing warm birth aperture in the center
          float innerCov = 1.0 - dist / 3.0;
          outLinear = mix(podCoral, podCream, innerCov * (0.55 + 0.45 * pulse));
        } else if (inEggNode) {
          outLinear = mix(podCoral, podCream, 0.70);
        } else if (dist <= 6.8) {
          // Ribbed circular nursery sac wall
          bool radialRib = (abs(sector) < 0.11);
          if (radialRib) outLinear = col * 0.36;
          else if (dist > 5.4) outLinear = mix(col * 0.58, podCoral * 0.65, 0.35);
          else outLinear = mix(col * 0.88, podCoral, 0.30);
        } else if (inRoot && (abs(sector) < rootWidth * 0.65 || t < 0.62)) {
          outLinear = col * 0.42 + vec3(0.04, 0.02, 0.01);
        } else {
          discard;
        }
      } else {
        // SABOTEUR: compact crouched armored chassis + serrated twin-prong siege breach-drill + flank demolition canisters
        if (abs(dp.x) > 9.6 || abs(dp.y) > 9.6) discard;
        vec3 hazRed = vec3(1.00, 0.22, 0.12);
        vec3 drillOrg = vec3(1.00, 0.62, 0.16);
        float pulse = 0.5 + 0.5 * sin(uTime * 9.5 + ang);
        // Forward serrated twin-prong breach drill / siege ram
        float tooth = 0.45 * sin(lp.x * 2.8 - uTime * 18.0);
        float drillHalfW = mix(2.6, 0.35, clamp((lp.x - 2.0) / 6.6, 0.0, 1.0)) + tooth;
        bool inDrill = (lp.x >= 2.0 && lp.x <= 8.6 && ay <= drillHalfW);
        bool drillSlot = (lp.x >= 2.6 && lp.x <= 6.4 && ay <= 0.55);
        // Twin glowing volatile demolition canisters strapped on flanks
        float dCan = length(vec2((lp.x + 1.3) * 0.82, (ay - 3.6) * 1.10));
        // Compact armored body
        float dBody = length(vec2((lp.x + 1.0) / 3.6, lp.y / 3.3));
        if (inDrill && !drillSlot) {
          outLinear = (lp.x > 6.0 || t < 0.45) ? drillOrg : vec3(0.32, 0.30, 0.34);
        } else if (dCan <= 1.85) {
          outLinear = mix(hazRed * 0.85, vec3(1.0, 0.82, 0.25), (dCan < 0.95 ? 0.65 : 0.15) * pulse);
        } else if (dBody <= 1.0) {
          // Diagonal hazard stripe across dark charcoal-colony armor
          float stripe = sin((lp.x + lp.y) * 1.65);
          if (stripe > 0.35 && dBody < 0.78) outLinear = mix(col * 0.45, hazRed, 0.60);
          else outLinear = mix(col * 0.55, col * 1.05, step(dBody, 0.72));
        } else {
          discard;
        }
      }
    } else if (isArcher > 0.5) {
      // ARCHER: slender segmented body + glowing rear acid sac + wide curved forward bow arc + neon chartreuse acid dart
      if (abs(dp.x) > 9.8 || abs(dp.y) > 9.8) discard;
      vec3 acidBright = vec3(0.78, 0.98, 0.14);
      vec3 acidDark   = vec3(0.46, 0.72, 0.08);
      // Slender head/thorax + swollen chartreuse rear acid-gaster
      float dFront = length(vec2((lp.x - 1.2) * 0.85, lp.y * 1.15));
      float dAcidSac = length(vec2((lp.x + 3.4) * 0.82, lp.y * 0.90));
      // Wide curved bow arc in front of body
      float bowDist = length(vec2(lp.x - 0.8, lp.y));
      bool inBow = (lp.x >= 1.5 && abs(bowDist - 4.9) <= 1.15 && ay <= 5.2);
      // Bowstring connecting bow tips
      bool inString = (abs(lp.x - 2.1) <= 0.55 && ay <= 4.6 && t < 0.65);
      // Sharp chartreuse acid dart extending forward
      float dartW = mix(1.4, 0.35, clamp((lp.x - 3.2) / 5.4, 0.0, 1.0));
      bool inAcidTip = (lp.x >= 3.2 && lp.x <= 8.6 && ay <= dartW);
      if (inAcidTip) {
        outLinear = (lp.x > 5.8) ? acidBright : mix(acidDark, acidBright, 0.65);
      } else if (inBow) {
        outLinear = mix(col * 0.35, acidDark, 0.45);
      } else if (dAcidSac <= 2.95) {
        float sacCov = 1.0 - dAcidSac / 2.95;
        outLinear = (sacCov > 0.38) ? mix(acidBright, col, 0.25) : mix(col * 0.62, acidDark, 0.55);
      } else if (dFront <= 2.8) {
        outLinear = (dFront <= 1.95) ? (col * 1.08) : (col * 0.56);
      } else if (inString) {
        outLinear = acidDark * 0.85;
      } else {
        discard;
      }
    } else if (isHealer > 0.5) {
      // HEALER: compact rounded medic body + unmistakable bright white-mint '+' cross + pulsing halo ring
      float r = 6.2;
      if (abs(dp.x) > r + 0.4 || abs(dp.y) > r + 0.4) discard;
      float dist = length(dp);
      if (dist > r) discard;
      float pulse01 = 0.5 + 0.5 * sin(uTime * 9.424778 + ang); // 1.5 Hz
      vec3 mintBright = vec3(0.68, 1.00, 0.86);
      vec3 mintSoft   = vec3(0.36, 0.90, 0.72);
      vec2 adp = abs(dp);
      bool inCross = (min(adp.x, adp.y) <= 1.10 && max(adp.x, adp.y) <= 3.05);
      if (inCross) {
        outLinear = mix(mintSoft, vec3(0.96, 1.0, 0.98), 0.55 + 0.35 * pulse01);
      } else if (dist <= 4.2) {
        float bCov = 1.0 - dist / 4.2;
        outLinear = mix(col, mintSoft, 0.28) * mix(0.62, 1.04, bCov * (0.65 + 0.35 * pulse01));
      } else if (abs(dist - mix(4.8, 5.6, pulse01)) <= 0.95 && t < mix(0.55, 0.85, pulse01)) {
        outLinear = mix(col * 0.45, mintBright, 0.58) * mix(0.55, 1.10, pulse01);
      } else {
        discard;
      }
    } else if (isSoldier > 0.5) {
      // SOLDIER: broad heavy armored carapace + segmented dorsal ridges + forked twin curved pincer mandibles
      // Sub-states: raider adds hot crimson-orange dorsal war-stripe + stretched stance; guard adds silver perimeter pips
      float rScale = mix(1.0, 1.08, carry);
      if (abs(dp.x) > 9.6 || abs(dp.y) > 9.6) discard;
      vec2 sp = lp / rScale;
      float say = abs(sp.y);
      // Heavy 3-part armored warrior body (broad head, wide shouldered thorax, armored abdomen)
      float dHead = length(vec2((sp.x - 2.6) * 0.90, sp.y * 0.85));
      float dThorax = length(vec2((sp.x + 0.2) * 0.82, sp.y * 0.72));
      float dAbd = length(vec2((sp.x + 3.4) * 0.78, sp.y * 0.88));
      float bodyD = min(dHead, min(dThorax, dAbd));
      // Forked twin curved pincer mandibles jutting forward with an unmistakable open V-gap!
      float jawOut = sdSeg(vec2(sp.x, say), vec2(3.2, 2.2), vec2(6.0, 2.9));
      float jawIn  = sdSeg(vec2(sp.x, say), vec2(6.0, 2.9), vec2(8.0, 1.0));
      bool inPincer = (min(jawOut, jawIn) <= 1.08);
      float dist = length(sp);
      if (inPincer) {
        // Darkened obsidian-tinted jaws so pincers pop against any colony color
        outLinear = (sp.x > 6.2) ? (col * 0.42 + vec3(0.08)) : (col * 0.20 + vec3(0.025));
      } else if (bodyD <= 2.95) {
        // Segmented dorsal armor ridges
        bool segLine = (abs(sp.x - 1.3) < 0.48 || abs(sp.x + 1.8) < 0.48);
        bool raiderStripe = (isRaider > 0.5 && say <= 1.05 && sp.x >= -4.2 && sp.x <= 3.0);
        if (raiderStripe) {
          outLinear = mix(col, vec3(1.0, 0.28, 0.08), 0.62);
        } else if (segLine) {
          outLinear = col * 0.32;
        } else if (bodyD <= 2.15 + (t - 0.5) * 0.35) {
          outLinear = col * mix(1.06, 1.35, carry);
        } else {
          outLinear = col * mix(0.58, 0.78, carry);
        }
      } else if (isGuard > 0.5 && dist >= 6.4 && dist <= 7.8 && (abs(sp.x) < 1.3 || say < 1.3) && t < 0.75) {
        // Guard sub-state: crisp silver-slate cardinal shield pips
        outLinear = mix(col * 0.75, vec3(0.78, 0.86, 0.96), 0.55);
      } else {
        discard;
      }
    } else {
      // WORKER: classic compact oriented 3-part ant (head + narrow waist + oval gaster + subtle antennae)
      float rBound = mix(6.2, 7.4, carry);
      if (abs(dp.x) > rBound || abs(dp.y) > rBound) discard;
      float dHead = length(vec2((lp.x - 2.3) * 1.05, lp.y * 1.05));
      float dMid  = length(vec2((lp.x - 0.1) * 1.15, lp.y * 1.25));
      float dRear = length(vec2((lp.x + 2.4) * 0.85, lp.y * 1.02));
      float bodyD = min(dHead, min(dMid, dRear));
      float dAnt = sdSeg(vec2(lp.x, ay), vec2(3.1, 0.7), vec2(4.9, 1.9));
      // Carried item held directly in front of head mandibles
      float dCarry = length(lp - vec2(4.4, 0.0));
      if (carryBlackSeed > 0.5 && dCarry <= 2.7) {
        outLinear = (dCarry <= 1.35) ? vec3(0.08, 0.02, 0.16) : vec3(0.78, 0.30, 1.0);
      } else if (carryNormSeed > 0.5 && dCarry <= 2.4) {
        outLinear = (dCarry <= 1.2) ? vec3(0.96, 0.88, 0.36) : vec3(0.68, 0.60, 0.20);
      } else if (carry > 0.5 && dCarry <= 2.2) {
        outLinear = vec3(0.38, 0.68, 0.26); // carried food morsel in mandibles
      } else if (bodyD <= 2.15) {
        bool waistNotch = (abs(lp.x - 1.1) < 0.36 || abs(lp.x + 1.0) < 0.36);
        if (waistNotch) outLinear = col * 0.46;
        else if (bodyD <= 1.45 + (t - 0.5) * 0.35) outLinear = col * mix(1.0, 1.32, carry);
        else outLinear = col * mix(0.56, 0.78, carry);
      } else if (dAnt <= 0.58 && t < 0.78) {
        outLinear = col * 0.58;
      } else {
        discard;
      }
    }
    // Ant unit opacity (CFG.sim.antOpacity via uAntOpacity): real alpha
    // compositing. The ant pass writes into overlayFbo with blending enabled, so
    // alpha < 1 blends the ant against whatever is already in the FBO (blocks,
    // food, smoke) — correct over any background, not just the dark scene bg.
    // The blit alpha-blends the FBO onto the opaque screen, so partial alpha
    // reads as translucency. Only fully-empty cells (alpha ~0) are dropped.
    if (uAntOpacity < 0.02) discard;
    outColor = vec4(toSrgb(outLinear), uAntOpacity);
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

    // 1. Block-grid structures ONLY: tendrils (0), walls (1), reinforced walls (4), gates (2),
    //    one-way gates (8), hub pads (3), traps (5).
    //    TASK 3: Non-wall buildings — turret (6), watchtower (7), decoy (9), and research lab —
    //    are NOT drawn as block-grid cells; they render as distinct entities in STRUCT_FS.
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
        if (kind == 1) {
          // Standard ant-built wall: mortared stone/chitin brick courses tinted toward owning colony
          float edge = min(min(localUv.x, 1.0 - localUv.x), min(localUv.y, 1.0 - localUv.y));
          bool hMortar = (abs(localUv.y - 0.5) < 0.08);
          float brickOff = (localUv.y > 0.5) ? 0.5 : 0.0;
          bool vMortar = (abs(fract(localUv.x + brickOff) - 0.5) < 0.08);
          vec3 baseWall = mix(vec3(0.11, 0.115, 0.125), vec3(0.20, 0.21, 0.23), step(0.5, t));
          if (hMortar || vMortar) baseWall *= 0.45;
          else if (localUv.y > 0.78 || localUv.x < 0.18) baseWall = vec3(0.29, 0.30, 0.32);
          else if (edge < 0.16) baseWall *= 0.65;
          float wlum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          vec3 wTint = mix(vec3(wlum), col, 0.80) * 0.48;
          outLinear = mix(baseWall, wTint, 0.38);
          alpha = 1.0;
        } else if (kind == 4) {
          // Reinforced wall (fort_reinforced): heavy iron-slate bastion with diagonal X-bracing & bright rivets
          vec2 cUv = abs(localUv - 0.5);
          float edge = min(0.5 - cUv.x, 0.5 - cUv.y);
          bool isRivet = (cUv.x > 0.27 && cUv.y > 0.27 && cUv.x < 0.42 && cUv.y < 0.42);
          bool isXBrace = (abs(cUv.x - cUv.y) < 0.11 && max(cUv.x, cUv.y) < 0.38);
          vec3 steelDark = vec3(0.10, 0.12, 0.16);
          vec3 steelMid  = vec3(0.26, 0.30, 0.38);
          vec3 steelHi   = vec3(0.58, 0.66, 0.78);
          if (isRivet) {
            outLinear = steelHi;
          } else if (edge < 0.14) {
            outLinear = mix(steelDark, col * 0.55, 0.30);
          } else if (isXBrace) {
            outLinear = mix(steelMid * 1.25, steelHi, step(0.55, t));
          } else {
            outLinear = mix(mix(steelDark, steelMid, step(0.5, t)), col * 0.58, 0.42);
          }
          alpha = 1.0;
        } else if (kind == 2) {
          // Colony-exclusive standard gate: bright twin arch pillars + recessed portal + soft energy threshold
          vec2 cUv = abs(localUv - 0.5);
          bool isPillar = (cUv.x >= 0.24 || cUv.y >= 0.34);
          bool isEnergySeam = (cUv.x < 0.08 && cUv.y < 0.34);
          if (isPillar) {
            outLinear = col * ((t < 0.58) ? 1.18 : 0.90);
          } else if (isEnergySeam) {
            float shimmer = 0.65 + 0.35 * sin(uTime * 5.0 + float(simCell.x + simCell.y));
            outLinear = mix(col * 0.95, vec3(1.0, 0.98, 0.92), 0.35) * shimmer;
          } else {
            outLinear = (t < 0.25) ? (col * 0.45) : (col * 0.14 + vec3(0.02));
          }
          alpha = 1.0;
        } else if (kind == 8) {
          // One-way gate (fort_oneway): dark armored valve frame + high-contrast cyan-amber directional chevron teeth
          vec2 cUv = abs(localUv - 0.5);
          float chevron = abs((localUv.x - 0.5) - (0.28 - cUv.y * 0.85));
          bool isFrame = (cUv.x >= 0.34 || cUv.y >= 0.34);
          bool isBarbs = (chevron < 0.13 && cUv.y < 0.34);
          if (isFrame) {
            outLinear = mix(vec3(0.14, 0.18, 0.24), col * 0.95, 0.55);
          } else if (isBarbs) {
            float pulse = 0.78 + 0.22 * sin(uTime * 6.0);
            outLinear = mix(vec3(0.20, 0.90, 0.98), vec3(1.0, 0.74, 0.18), step(0.5, t)) * pulse;
          } else {
            outLinear = vec3(0.06, 0.08, 0.12);
          }
          alpha = 1.0;
        } else if (kind == 3) {
          // Colony hub anchor pad (hub relay entity draws over this in section 1b)
          float r = length(localUv - 0.5);
          outLinear = (r < 0.30) ? (col * 1.15 + vec3(0.06)) : (col * 0.52);
          alpha = 1.0;
        } else if (kind == 12) {
          // Field hatchery (brood_nursery): chitin brood chamber — warm colony-tinted
          // walls around a pulsing egg-sac core with soft brood-glow ribs.
          vec2 cUv = abs(localUv - 0.5);
          float r = length(cUv);
          float pulse = 0.78 + 0.22 * sin(uTime * 3.2 + float(simCell.x + simCell.y));
          if (r < 0.20) {
            // Pulsing egg-sac core (warm colony-tinted glow)
            outLinear = mix(col * 1.05, vec3(0.95, 0.88, 0.62), 0.35) * pulse;
            alpha = 1.0;
          } else if (r < 0.34) {
            // Brood-glow rib ring
            outLinear = mix(col * 0.55, vec3(0.80, 0.72, 0.40), 0.25) * (0.6 + 0.4 * pulse);
            alpha = 1.0;
          } else {
            // Chitin chamber wall with vertical ribbing
            float rib = step(0.5, fract(localUv.x * 5.0));
            outLinear = mix(vec3(0.20, 0.16, 0.10), mix(vec3(0.34, 0.27, 0.16), col * 0.6, 0.4), rib * 0.5 + 0.25)
                      * (0.7 + 0.3 * t);
            alpha = 1.0;
          }
        } else if (kind == 5) {
          // Trap tile (fort_traps): sunken acid-spike hazard pit with 4 diagonal metallic caltrop barbs + venomous green pool
          vec2 cUv = abs(localUv - 0.5);
          float r = length(cUv);
          bool isSpike = (abs(cUv.x - cUv.y) < 0.095 && r > 0.14 && r < 0.46);
          bool isPitRim = (max(cUv.x, cUv.y) >= 0.40);
          float flick = 0.78 + 0.22 * sin(uTime * 7.5 + float(simCell.x * 3 + simCell.y * 5));
          if (r < 0.22) {
            outLinear = vec3(0.48, 0.94, 0.16) * flick; // venomous acid-green pit center
          } else if (isSpike) {
            outLinear = mix(vec3(0.62, 0.72, 0.64), vec3(0.85, 1.0, 0.32), step(0.55, t)); // sharp caltrop barbs
          } else if (isPitRim) {
            outLinear = mix(vec3(0.18, 0.24, 0.14), col * 0.45, 0.35);
          } else {
            outLinear = (t < 0.42) ? vec3(0.08, 0.14, 0.06) : vec3(0.13, 0.22, 0.09);
          }
          alpha = 1.0;
        } else if (kind == 0) {
          // Normal colony tendril: organic braided mycelium-vein corridor (clearly distinct from stone walls)
          vec2 cUv = abs(localUv - 0.5);
          float vein = abs(sin((simPos.x + simPos.y * 0.6) * 3.14159) * 0.22 + (localUv.x - 0.5));
          float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          vec3 dull = mix(vec3(lum), col, 0.76);
          bool onVein = (vein < 0.16 || length(cUv) < 0.20);
          bool onEdge = (max(cUv.x, cUv.y) > 0.38);
          if (onVein) outLinear = dull * ((t < 0.65) ? 0.74 : 0.56);
          else if (onEdge) outLinear = dull * ((t < 0.42) ? 0.42 : 0.30);
          else outLinear = dull * ((t < 0.50) ? 0.56 : 0.42);
          alpha = 1.0;
        }
        // Note: kind == 6 (turret), kind == 7 (watchtower), kind == 9 (decoy) intentionally
        // skipped here — rendered as distinct multi-cell entities in STRUCT_FS (Task 3).
      } else if (kind == 1 || kind == 2 || kind == 4 || kind == 8) {
        // Neutral/abandoned wall or gate (owner 0): weathered desaturated gray-brown (turrets/watchtowers/decoys drawn in STRUCT_FS)
        vec2 localUv = fract(simPos);
        if (kind == 1) {
          float edge = min(min(localUv.x, 1.0 - localUv.x), min(localUv.y, 1.0 - localUv.y));
          bool hMortar = (abs(localUv.y - 0.5) < 0.08);
          vec3 baseN = mix(vec3(0.18, 0.16, 0.135), vec3(0.28, 0.25, 0.21), step(0.5, t));
          if (hMortar) baseN *= 0.52;
          else if (edge < 0.20) baseN = vec3(0.35, 0.31, 0.26);
          outLinear = baseN;
          alpha = 1.0;
        } else if (kind == 4) {
          vec2 cUv = abs(localUv - 0.5);
          bool isXBrace = (abs(cUv.x - cUv.y) < 0.11 && max(cUv.x, cUv.y) < 0.38);
          outLinear = isXBrace ? vec3(0.42, 0.38, 0.33) : mix(vec3(0.16, 0.15, 0.14), vec3(0.26, 0.24, 0.21), step(0.5, t));
          alpha = 1.0;
        } else if (kind == 8) {
          vec2 cUv = abs(localUv - 0.5);
          bool isFrame = (cUv.x >= 0.34 || cUv.y >= 0.34);
          outLinear = isFrame ? vec3(0.32, 0.29, 0.25) : vec3(0.12, 0.11, 0.10);
          alpha = 1.0;
        } else {
          vec2 cUv = abs(localUv - 0.5);
          bool isPillar = (cUv.x >= 0.24 || cUv.y >= 0.34);
          outLinear = isPillar ? ((t < 0.55) ? vec3(0.36, 0.31, 0.25) : vec3(0.26, 0.22, 0.18)) : vec3(0.08, 0.07, 0.06);
          alpha = 1.0;
        }
      }
    }

    // 1b. Satellite / network hubs: distinct octagonal relay junction with 4 cardinal conduit spokes + bright core
    float hubR = max(11.5, uSimCellSize * 1.42);
    for (int i = 0; i < ${S.MAX_HUBS_UNIFORM}; i++) {
      if (i >= uHubCount) break;
      vec4 h = uHubs[i];
      vec2 dp = cellPos - h.xy;
      if (abs(dp.x) > hubR + 2.0 || abs(dp.y) > hubR + 2.0) continue;
      vec2 adp = abs(dp);
      // Octagonal distance metric (distinct from circular nest mound)
      float octD = max(max(adp.x, adp.y), (adp.x + adp.y) * 0.70710678);
      bool onSpoke = (min(adp.x, adp.y) <= 2.1 && max(adp.x, adp.y) <= hubR * 1.08);
      if (octD > hubR && !onSpoke) continue;
      vec3 col = uAntColors[clamp(int(h.z + 0.5), 0, ${S.MAX_COLONIES - 1})];
      float pulse = 0.85 + 0.15 * sin(uTime * 3.8 + h.x * 0.1);
      if (octD <= hubR * 0.34) {
        // Bright luminous relay core
        outLinear = mix(col * 1.25, vec3(1.0, 0.98, 0.92), 0.42) * pulse;
        alpha = 1.0;
      } else if (octD <= hubR * 0.56 && !onSpoke) {
        // Recessed dark inner conduit trench
        outLinear = col * 0.24 + vec3(0.02);
        alpha = 1.0;
      } else if (octD <= hubR * 0.92 || onSpoke) {
        // Crisp octagonal colony rim & 4 cardinal spokes
        outLinear = col * ((t < 0.65) ? 1.08 : 0.78);
        alpha = 1.0;
      } else if (t < 0.45) {
        outLinear = col * 0.48;
        alpha = 1.0;
      }
    }

    // 2. Nest mounds (tiered organic ant-hill citadel with central entrance crater) + aggression meter bar
    for (int i = 0; i < ${S.MAX_COLONIES}; i++) {
      if (i >= uNestCount) break;
      vec4 n = uNests[i];
      vec2 dp = cellPos - n.xy;
      float dist = length(dp);
      float r = mix(14.0, 26.5, clamp(n.w, 0.0, 1.0));   // mound grows with population
      vec3 col = uAntColors[clamp(int(n.z + 0.5), 0, ${S.MAX_COLONIES - 1})];
      // FEATURE 4b: nest pulse-rate modulation keyed to dominant tactic
      vec3 nmeta = uNestMeta[i];
      float tac = nmeta.z;
      float breathe = 0.5 + 0.5 * sin(uTime * 2.0 + n.z * 1.7);
      if (tac >= -0.5) {
        float tacIdx = clamp(tac, 0.0, 5.0);
        float pulseRate = 1.2 + tacIdx * 0.9;          // 1.2 .. 5.7 Hz
        breathe = 0.5 + 0.5 * sin(uTime * pulseRate + n.z * 1.7);
        col = mix(col, col * (1.05 + 0.18 * breathe), 0.55);
      }
      float angN = atan(dp.y, dp.x);
      float lobeR = r * (1.0 + 0.07 * sin(angN * 6.0 + n.z * 2.1));
      if (dist <= lobeR) {
        float cov = 1.0 - dist / lobeR;
        if (dist <= r * 0.25) {
          // Recessed dark volcanic nest entrance crater
          outLinear = col * mix(0.12, 0.26, breathe) + vec3(0.015);
          alpha = 1.0;
        } else if (dist <= r * 0.44) {
          // Bright inner crater lip / citadel crown
          outLinear = mix(col * 1.15, vec3(1.0, 0.96, 0.90), 0.18 * breathe);
          alpha = 1.0;
        } else if (cov > 0.34 + (t - 0.5) * 0.22) {
          // Mid terraced rampart with subtle concentric contour ring
          bool terraceSeam = (abs(dist - r * 0.62) < 1.2);
          outLinear = terraceSeam ? (col * 0.48) : (col * 0.84);
          alpha = 1.0;
        } else if (cov > t * 0.58) {
          outLinear = col * 0.38;          // dithered outer mound skirt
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

    if (alpha < 0.5) discard;
    outColor = vec4(toSrgb(outLinear), alpha);
  }`;
  S.NEST_FS = NEST_FS;

  // Pass 3b-1d: tech-hover highlight rings — split out of NEST_FS (128 cells
  // packed 2-per-vec4 into vec4[64]) so NEST_FS stays under the 224 vec4 GLES 3.0 floor.
  const HOVER_FS = `#version 300 es
  precision highp float;
  precision highp int;

  uniform vec2  uResolution;           // CSS pixels
  uniform float uCellDevice;
  uniform float uCellCss;
  uniform vec3  uCam;                  // (cam.x, cam.y, cam.zoom)
  uniform float uTime;
  uniform float uSimCellSize;          // world.cellSize in CSS px
  uniform int   uHoverTechCount;       // number of cells to pulse (0..128)
  uniform vec4  uHoverTechCells[64];   // packed 2 cells per vec4: xy = cell 2*i, zw = cell 2*i+1
  out vec4 outColor;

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
    vec2 simPosH = vec2(cellPos.x, uResolution.y - cellPos.y) / max(uSimCellSize, 1.0);

    float pulseH = 0.6 + 0.4 * sin(uTime * 7.0);
    float ringR = 1.10 + 0.12 * pulseH;
    float outer2 = ringR * ringR;
    float inner2 = (ringR - 0.24) * (ringR - 0.24);

    bool hit = false;
    for (int i = 0; i < 64; i++) {
      int baseIdx = i * 2;
      if (baseIdx >= uHoverTechCount) break;
      vec4 pair = uHoverTechCells[i];
      vec2 d0 = simPosH - pair.xy;
      float dd0 = dot(d0, d0);
      if (dd0 <= outer2 && dd0 >= inner2) { hit = true; break; }
      if (baseIdx + 1 < uHoverTechCount) {
        vec2 d1 = simPosH - pair.zw;
        float dd1 = dot(d1, d1);
        if (dd1 <= outer2 && dd1 >= inner2) { hit = true; break; }
      }
    }

    if (!hit) discard;
    vec3 outLinear = mix(vec3(0.15, 0.85, 0.95), vec3(0.85, 0.98, 1.0), pulseH);
    outColor = vec4(toSrgb(outLinear), 1.0);
  }`;
  S.HOVER_FS = HOVER_FS;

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
      // Bedrock: dark obsidian with diagonal basalt strata ridges
      float strata = fract((cell.x + cell.y * 0.5) * 0.25);
      core = (strata < 0.22)
        ? vec3(0.065, 0.068, 0.082)
        : mix(vec3(0.10, 0.105, 0.12), vec3(0.165, 0.17, 0.19), step(0.5, t));
      bevel = vec3(0.22, 0.23, 0.26);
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

  // Pass 3b-1b: DISTINCT BUILDING ENTITIES (Task 3) — Research Labs, Decoy Beacons,
  // Watchtowers, Turrets, and Acid Mortars. Drawn as procedural low-bit entities via
  // dedicated uniform arrays (not block-grid cells). Total uniform vectors <= 190 (< 224 GLES 3.0 min).
  const STRUCT_FS = `#version 300 es
  precision highp float;
  precision highp int;

  uniform vec2  uResolution;
  uniform float uCellDevice;
  uniform float uCellCss;
  uniform vec3  uCam;
  uniform float uTime;
  uniform vec3  uAntColors[${S.MAX_COLONIES}];
  uniform vec4  uTurrets[${S.MAX_TURRETS || 40}];       // xy=CSS px, z=colSlot(0..31|63) + aimBin*64 + hpFrac*0.99, w=seedInt + fireFlash*0.99
  uniform int   uTurretCount;
  uniform vec4  uWatchtowers[${S.MAX_WATCHTOWERS || 32}]; // xy=CSS px, z=colSlot(0..31|63) + alertBit*64 + hpFrac*0.99, w=seedPhase
  uniform int   uWatchtowerCount;
  uniform vec4  uDecoys[${S.MAX_DECOYS || 24}];         // xy=CSS px, z=colSlot(0..31|63) + hpFrac*0.99, w=pulseFrac (<0 neutral)
  uniform int   uDecoyCount;
  uniform vec4  uLabs[${S.MAX_LABS || 32}];             // xy=CSS px, z=colSlot(0..31) + flags*64 + hpFrac*0.99, w=seedPhase
  uniform int   uLabCount;
  uniform vec4  uMortars[${S.MAX_MORTARS || 16}];       // xy=CSS px, z=colSlot(0..31) + hpFrac*0.99, w=chargeFrac
  uniform int   uMortarCount;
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

  float sdSeg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);
    return length(pa - ba * h);
  }

  float sdHex(vec2 p, float r) {
    vec2 a = abs(p);
    return max(a.x * 0.8660254 + a.y * 0.5, a.y) - r;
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

    // 1. RESEARCH LABS — bioluminescent aqua-teal myco-dome laboratory (with vault/overclock/trap upgrades)
    for (int i = 0; i < ${S.MAX_LABS || 32}; i++) {
      if (i >= uLabCount) break;
      vec4 lb = uLabs[i];
      vec2 dp = cellPos - lb.xy;
      if (abs(dp.x) > 17.0 || abs(dp.y) > 17.0) continue;
      float zInt = floor(lb.z);
      float hpFrac = clamp(lb.z - zInt, 0.0, 1.0);
      int flags = int(floor(zInt / 64.0 + 0.001));
      int colSlot = clamp(int(zInt - float(flags) * 64.0 + 0.5), 0, ${S.MAX_COLONIES - 1});
      bool isVaulted     = ((flags & 1) != 0);
      bool isOverclocked = ((flags & 2) != 0);
      bool isTrapped     = ((flags & 4) != 0);
      bool isResearching = ((flags & 8) != 0);
      vec3 ownerCol = uAntColors[colSlot];
      float seed = lb.w;
      float dist = length(dp);
      float hexD = sdHex(dp, isVaulted ? 13.5 : 11.2);
      float pulse = 0.5 + 0.5 * sin(uTime * (isResearching ? 4.8 : 2.2) + seed);
      // Orbiting bioluminescent spore bubbles inside the culture vat
      float bAng = uTime * (isOverclocked ? 2.6 : 1.5) + seed;
      vec2 bub1 = vec2(cos(bAng), sin(bAng)) * 3.8;
      vec2 bub2 = vec2(cos(bAng + 2.4), sin(bAng + 2.4)) * 4.2;
      bool inBubble = (length(dp - bub1) <= 1.75 || length(dp - bub2) <= 1.45);
      // Overclocked twin side fermentation vials
      bool inVial = isOverclocked && (length(vec2((abs(dp.x) - 11.8) * 1.15, dp.y * 0.72)) <= 3.6);
      // Volatile spore nodules bristling around trapped lab
      float nodAng = atan(dp.y, dp.x) + seed;
      float nodSec = mod(nodAng + 3.14159265, 1.04719755) - 0.52359878;
      bool inSporeNod = isTrapped && (abs(dist - 14.0) <= 2.1 && abs(nodSec) <= 0.16);

      if (dist <= 6.6) {
        // Glowing emerald-aqua mycelium culture vat dome (distinct from colony-colored hubs)
        vec3 vatDeep = vec3(0.04, 0.36, 0.34);
        vec3 vatGlow = isOverclocked ? vec3(0.36, 1.00, 0.62) : vec3(0.12, 0.94, 0.72);
        vec3 vatHi   = vec3(0.86, 1.00, 0.94);
        if (inBubble) {
          outLinear = mix(vatGlow, vatHi, 0.78);
        } else if (dist <= 3.1) {
          outLinear = mix(vatGlow, vatHi, 0.38 + 0.25 * pulse);
        } else {
          outLinear = mix(vatDeep, vatGlow, (1.0 - dist / 6.6) * (0.68 + 0.32 * pulse));
        }
        outLinear *= (0.55 + 0.45 * hpFrac);
        alpha = 1.0;
      } else if (dist <= 8.3) {
        // Crisp bright silver-white laboratory dome collar bezel (high contrast even for cyan colonies)
        outLinear = ((t < 0.62) ? vec3(0.76, 0.84, 0.90) : vec3(0.46, 0.54, 0.62)) * (0.60 + 0.40 * hpFrac);
        alpha = 1.0;
      } else if (inVial) {
        // Myco Vat overclock side fermentation canisters
        float vDist = length(vec2(abs(dp.x) - 11.8, dp.y * 0.75));
        outLinear = (vDist <= 2.0) ? mix(vec3(0.32, 1.0, 0.72), vec3(1.0, 0.92, 0.38), pulse) : vec3(0.18, 0.24, 0.28);
        alpha = 1.0;
      } else if (inSporeNod) {
        // Volatile spores perimeter nodules
        outLinear = mix(vec3(0.76, 0.18, 0.92), vec3(0.92, 0.98, 0.22), pulse);
        alpha = 1.0;
      } else if (hexD <= 0.0) {
        // Dark lab-slate hexagonal housing with 3 bright colony-colored buttress fins (or thick steel vault shell)
        float angL = atan(dp.y, dp.x);
        bool onFin = (abs(sin(angL * 3.0)) < 0.20);
        if (isVaulted && hexD > -3.4) {
          bool isBolt = (abs(sin(angL * 3.0)) < 0.24 && hexD < -0.9 && hexD > -2.5);
          outLinear = isBolt ? vec3(0.88, 0.94, 1.0) : mix(vec3(0.24, 0.32, 0.44), vec3(0.46, 0.58, 0.74), step(0.5, t));
        } else if (onFin) {
          outLinear = mix(vec3(0.18, 0.22, 0.26), ownerCol, 0.78);
        } else {
          outLinear = mix(vec3(0.08, 0.11, 0.14), vec3(0.15, 0.19, 0.23), step(0.5, t)) * (0.58 + 0.42 * hpFrac);
        }
        alpha = 1.0;
      }
    }

    // 2. DECOY BEACONS — faceted electric magenta-violet pheromone crystal + expanding lure wave rings
    for (int i = 0; i < ${S.MAX_DECOYS || 24}; i++) {
      if (i >= uDecoyCount) break;
      vec4 dc = uDecoys[i];
      vec2 dp = cellPos - dc.xy;
      if (abs(dp.x) > 19.0 || abs(dp.y) > 19.0) continue;
      float zInt = floor(dc.z);
      float hpFrac = clamp(dc.z - zInt, 0.0, 1.0);
      int colSlot = int(zInt + 0.5);
      bool isNeutral = (colSlot >= 60);
      vec3 ownerCol = isNeutral ? vec3(0.28, 0.25, 0.22) : uAntColors[clamp(colSlot, 0, ${S.MAX_COLONIES - 1})];
      float dist = length(dp);
      vec2 adp = abs(dp);
      float diamond = adp.x + adp.y;
      float pulse = 0.5 + 0.5 * sin(uTime * 5.2 + dc.x * 0.1);
      // Expanding concentric lure wave rings (active colonies only)
      if (!isNeutral && dc.w >= 0.0) {
        float w1 = fract(dc.w);
        float w2 = fract(dc.w + 0.5);
        float r1 = mix(6.5, 18.0, w1);
        float r2 = mix(6.5, 18.0, w2);
        float dRing1 = abs(dist - r1);
        float dRing2 = abs(dist - r2);
        if (dRing1 <= 1.35 && (1.0 - w1) * 0.92 > t * 0.85) {
          outLinear = mix(vec3(0.88, 0.18, 0.86), vec3(1.0, 0.72, 1.0), 1.0 - w1);
          alpha = 1.0;
        } else if (dRing2 <= 1.25 && (1.0 - w2) * 0.85 > t * 0.88) {
          outLinear = vec3(0.76, 0.16, 0.80);
          alpha = 1.0;
        }
      }
      // 4 diagonal pedestal prongs anchoring the beacon
      bool onProng = (abs(adp.x - adp.y) <= 1.65 && dist >= 5.2 && dist <= 11.2);
      if (diamond <= 8.4) {
        // Faceted magenta-violet lure crystal core
        if (isNeutral) {
          outLinear = (diamond <= 4.0) ? vec3(0.32, 0.24, 0.34) : vec3(0.20, 0.17, 0.20);
        } else if (diamond <= 3.6) {
          outLinear = mix(vec3(1.0, 0.56, 0.98), vec3(1.0, 0.92, 1.0), pulse);
        } else {
          // Split crystal facet shading (left/top bright, right/bottom rich violet)
          bool litFacet = (dp.x + dp.y < 0.0);
          vec3 crys = litFacet ? vec3(0.96, 0.26, 0.92) : vec3(0.56, 0.10, 0.74);
          outLinear = crys * (0.62 + 0.38 * hpFrac) * (0.82 + 0.18 * pulse);
        }
        alpha = 1.0;
      } else if (onProng) {
        outLinear = mix(vec3(0.14, 0.12, 0.18), ownerCol, 0.65) * (0.58 + 0.42 * hpFrac);
        alpha = 1.0;
      }
    }

    // 3. WATCHTOWERS — tall tapered lookout spire with crowning sky-cyan/alert radar beacon
    for (int i = 0; i < ${S.MAX_WATCHTOWERS || 32}; i++) {
      if (i >= uWatchtowerCount) break;
      vec4 wt = uWatchtowers[i];
      vec2 dp = cellPos - wt.xy;
      if (abs(dp.x) > 16.0 || dp.y < -20.0 || dp.y > 14.0) continue;
      float zInt = floor(wt.z);
      float hpFrac = clamp(wt.z - zInt, 0.0, 1.0);
      float alertBit = floor(zInt / 64.0);
      int colSlot = int(zInt - alertBit * 64.0 + 0.5);
      bool isNeutral = (colSlot >= 60);
      vec3 ownerCol = isNeutral ? vec3(0.30, 0.27, 0.23) : uAntColors[clamp(colSlot, 0, ${S.MAX_COLONIES - 1})];
      bool isAlert = (!isNeutral && alertBit > 0.5);
      float seed = wt.w;

      // Rotating sweeping radar cone from crowning beacon at (0, -9.5)
      vec2 bp = dp - vec2(0.0, -9.5);
      float bDist = length(bp);
      if (!isNeutral && bDist > 3.6 && bDist <= 14.5) {
        float sweepAng = uTime * (isAlert ? 4.4 : 1.9) + seed;
        float fragAng = atan(bp.y, bp.x);
        float dAng = abs(atan(sin(fragAng - sweepAng), cos(fragAng - sweepAng)));
        if (dAng <= 0.44 && (1.0 - bDist / 14.5) * (1.0 - dAng / 0.44) > t * 0.72) {
          outLinear = isAlert ? vec3(1.0, 0.34, 0.10) : vec3(0.28, 0.88, 1.0);
          alpha = 1.0;
        }
        // Alert pulsing ring around lantern when enemies spotted
        if (isAlert && abs(bDist - (6.8 + 2.5 * fract(uTime * 1.8))) <= 1.3 && t < 0.68) {
          outLinear = vec3(1.0, 0.22, 0.08);
          alpha = 1.0;
        }
      }

      // Flared tripod stone base (y: +3 .. +9.5)
      float baseHalfW = mix(5.0, 9.8, clamp((dp.y - 2.5) / 7.0, 0.0, 1.0));
      bool inBase = (dp.y >= 2.5 && dp.y <= 9.5 && abs(dp.x) <= baseHalfW);
      // Tall tapered lookout spire shaft (y: -7.5 .. +3.0)
      float shaftHalfW = mix(2.6, 5.2, clamp((dp.y + 7.5) / 10.5, 0.0, 1.0));
      bool inShaft = (dp.y >= -7.5 && dp.y <= 3.0 && abs(dp.x) <= shaftHalfW);
      // Observatory platform collar (y: -8.5 .. -6.0)
      bool inDeck = (dp.y >= -8.8 && dp.y <= -6.2 && abs(dp.x) <= 5.4);
      // Crowning lookout eye/lantern dome at (0, -9.5)
      if (bDist <= 3.8) {
        float lPulse = 0.75 + 0.25 * sin(uTime * (isAlert ? 12.0 : 3.5) + seed);
        if (isNeutral) {
          outLinear = vec3(0.24, 0.22, 0.20);
        } else if (bDist <= 2.0) {
          outLinear = (isAlert ? vec3(1.0, 0.42, 0.14) : vec3(0.86, 0.98, 1.0)) * lPulse;
        } else {
          outLinear = (isAlert ? vec3(0.95, 0.16, 0.06) : vec3(0.26, 0.84, 1.0)) * lPulse;
        }
        alpha = 1.0;
      } else if (inDeck) {
        outLinear = mix(vec3(0.26, 0.29, 0.34), ownerCol, 0.58) * (0.58 + 0.42 * hpFrac);
        alpha = 1.0;
      } else if (inShaft) {
        // Cross-lattice rungs + colony banner stripe down center
        bool isRung = (mod(dp.y + 16.0, 3.6) < 1.15);
        bool isRim  = (abs(dp.x) > shaftHalfW - 1.3);
        if (isRim) outLinear = vec3(0.24, 0.26, 0.31) * (0.58 + 0.42 * hpFrac);
        else if (isRung) outLinear = mix(vec3(0.14, 0.15, 0.18), ownerCol, 0.65);
        else outLinear = mix(vec3(0.10, 0.11, 0.14), ownerCol * 0.72, 0.38);
        alpha = 1.0;
      } else if (inBase) {
        bool isFootNotch = (dp.y > 7.2 && abs(dp.x) < 2.4);
        if (!isFootNotch) {
          outLinear = mix(vec3(0.16, 0.17, 0.20), ownerCol * 0.62, 0.38) * ((t < 0.55) ? 1.0 : 0.78) * (0.58 + 0.42 * hpFrac);
          alpha = 1.0;
        }
      }
    }

    // 4. TURRETS — heavy octagonal gun bunker + rotating cupola + twin-rail acid cannon barrel
    for (int i = 0; i < ${S.MAX_TURRETS || 40}; i++) {
      if (i >= uTurretCount) break;
      vec4 tu = uTurrets[i];
      vec2 dp = cellPos - tu.xy;
      if (abs(dp.x) > 15.5 || abs(dp.y) > 15.5) continue;
      float zInt = floor(tu.z);
      float hpFrac = clamp(tu.z - zInt, 0.0, 1.0);
      float angleBin = floor(zInt / 64.0);
      int colSlot = int(zInt - angleBin * 64.0 + 0.5);
      bool isNeutral = (colSlot >= 60);
      vec3 ownerCol = isNeutral ? vec3(0.30, 0.27, 0.23) : uAntColors[clamp(colSlot, 0, ${S.MAX_COLONIES - 1})];
      float aimAng = angleBin * 0.0490873852;
      float fireFlash = fract(tu.w);

      vec2 fwd = vec2(cos(aimAng), sin(aimAng));
      vec2 rgt = vec2(-fwd.y, fwd.x);
      vec2 lp = vec2(dot(dp, fwd), dot(dp, rgt));
      vec2 adp = abs(dp);
      float dist = length(dp);
      float octD = max(max(adp.x, adp.y), (adp.x + adp.y) * 0.70710678);

      // Twin-rail acid cannon barrel pointing along aimAng
      bool inBarrel = (lp.x >= 1.5 && lp.x <= 13.8 && abs(lp.y) <= 2.75);
      bool inAcidCore = (lp.x >= 3.2 && lp.x <= 13.6 && abs(lp.y) <= 1.05);
      bool inMuzzleFlare = (!isNeutral && fireFlash > 0.08 && length(lp - vec2(13.8, 0.0)) <= 2.6 + 2.0 * fireFlash);
      // 4 diagonal armored stabilizer feet
      bool onFoot = (abs(adp.x - adp.y) <= 2.1 && dist >= 8.2 && dist <= 12.6);

      if (inMuzzleFlare) {
        outLinear = mix(vec3(0.78, 0.98, 0.14), vec3(0.98, 1.0, 0.72), fireFlash);
        alpha = 1.0;
      } else if (inBarrel) {
        if (inAcidCore) {
          if (isNeutral) outLinear = vec3(0.18, 0.20, 0.16);
          else outLinear = mix(vec3(0.56, 0.86, 0.10), vec3(0.92, 1.0, 0.36), clamp(fireFlash + (lp.x - 6.0) * 0.08, 0.0, 1.0));
        } else {
          // Dark gunmetal twin barrel rails
          outLinear = (abs(lp.y) > 2.0) ? vec3(0.10, 0.12, 0.15) : vec3(0.28, 0.32, 0.38);
        }
        alpha = 1.0;
      } else if (dist <= 6.4) {
        // Rotating colony-colored armored turret cupola
        if (dist <= 2.2) {
          outLinear = isNeutral ? vec3(0.22, 0.20, 0.18) : mix(ownerCol * 1.15, vec3(0.78, 0.98, 0.18), 0.35);
        } else if (dist >= 5.1) {
          outLinear = vec3(0.11, 0.13, 0.16); // turret ring groove
        } else {
          outLinear = ownerCol * ((t < 0.62) ? 1.06 : 0.78) * (0.55 + 0.45 * hpFrac);
        }
        alpha = 1.0;
      } else if (octD <= 9.6) {
        // Heavy octagonal gun bunker base
        bool isRim = (octD >= 7.6);
        outLinear = isRim
          ? mix(vec3(0.28, 0.31, 0.36), ownerCol * 0.75, 0.32)
          : mix(vec3(0.13, 0.15, 0.18), ownerCol * 0.45, 0.30) * ((t < 0.5) ? 1.0 : 0.82);
        outLinear *= (0.55 + 0.45 * hpFrac);
        alpha = 1.0;
      } else if (onFoot) {
        outLinear = vec3(0.18, 0.20, 0.24) * (0.58 + 0.42 * hpFrac);
        alpha = 1.0;
      }
    }

    // 5. ACID MORTARS — forward-deployed 3-legged siege mortar with wide bubbling acid-ordnance bore
    for (int i = 0; i < ${S.MAX_MORTARS || 16}; i++) {
      if (i >= uMortarCount) break;
      vec4 mt = uMortars[i];
      vec2 dp = cellPos - mt.xy;
      if (abs(dp.x) > 14.0 || abs(dp.y) > 14.0) continue;
      float zInt = floor(mt.z);
      float hpFrac = clamp(mt.z - zInt, 0.0, 1.0);
      int colSlot = clamp(int(zInt + 0.5), 0, ${S.MAX_COLONIES - 1});
      vec3 ownerCol = uAntColors[colSlot];
      float charge = clamp(mt.w, 0.0, 1.0);
      float dist = length(dp);
      // 3 angled tripod recoil legs at 120 deg intervals
      float leg1 = sdSeg(dp, vec2(0.0, 0.0), vec2(0.0, -12.2));
      float leg2 = sdSeg(dp, vec2(0.0, 0.0), vec2(10.6, 6.2));
      float leg3 = sdSeg(dp, vec2(0.0, 0.0), vec2(-10.6, 6.2));
      float minLeg = min(leg1, min(leg2, leg3));

      if (dist <= 7.8) {
        if (dist <= 5.0) {
          // Dark deep mortar bore with swelling glowing acid shell inside
          float shellR = mix(1.6, 4.4, charge);
          if (dist <= shellR) {
            outLinear = mix(vec3(0.56, 0.88, 0.08), vec3(0.88, 1.0, 0.26), charge);
          } else {
            outLinear = vec3(0.05, 0.07, 0.05);
          }
        } else {
          // Heavy circular steel mortar rim with colony trim
          outLinear = (dist >= 6.4)
            ? mix(vec3(0.28, 0.30, 0.34), ownerCol, 0.45)
            : vec3(0.16, 0.18, 0.20);
        }
        outLinear *= (0.55 + 0.45 * hpFrac);
        alpha = 1.0;
      } else if (minLeg <= 2.1) {
        outLinear = (dist > 9.8) ? mix(vec3(0.24, 0.26, 0.30), ownerCol, 0.55) : vec3(0.14, 0.15, 0.18);
        alpha = 1.0;
      }
    }

    if (alpha < 0.5) discard;
    outColor = vec4(toSrgb(outLinear), alpha);
  }`;
  S.STRUCT_FS = STRUCT_FS;

  // Pass 3b-1c: SPORE EMITTERS & SPORE CLOUDS (smoke_spore) — split out of
  // STRUCT_FS so STRUCT_FS stays <= 186 vec4s (< 224 GLES 3.0 mobile ceiling).
  const SPORE_FS = `#version 300 es
  precision highp float;
  precision highp int;

  uniform vec2  uResolution;
  uniform float uCellDevice;
  uniform float uCellCss;
  uniform vec3  uCam;
  uniform float uTime;
  uniform vec3  uAntColors[${S.MAX_COLONIES}];
  uniform vec4  uSporeEmitters[${S.MAX_SPORE_EMITTERS || 32}]; // xy=CSS px, z=colSlot(0..31|63) + hpFrac*0.99, w=emitFrac(0..1 charge progress)
  uniform int   uSporeEmitterCount;
  uniform vec4  uSporeClouds[${S.MAX_SPORE_CLOUDS || 24}];     // xy=CSS px, z=radiusCSS + lifeFrac*0.99, w=seedPhase
  uniform int   uSporeCloudCount;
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

    // 1. SPORE EMITTERS (smoke_spore) — squat pod with glowing spore-sac nozzle + charge pulse
    for (int i = 0; i < ${S.MAX_SPORE_EMITTERS || 32}; i++) {
      if (i >= uSporeEmitterCount) break;
      vec4 se = uSporeEmitters[i];
      vec2 dp = cellPos - se.xy;
      if (abs(dp.x) > 13.0 || abs(dp.y) > 13.0) continue;
      float zInt = floor(se.z);
      float hpFrac = clamp(se.z - zInt, 0.0, 1.0);
      int colSlot = clamp(int(zInt + 0.5), 0, ${S.MAX_COLONIES - 1});
      vec3 ownerCol = uAntColors[colSlot];
      float emitFrac = clamp(se.w, 0.0, 1.0);
      float pulse = 0.5 + 0.5 * sin(uTime * 3.0 + float(i) * 1.7);
      float dist = length(dp * vec2(1.0, 1.25));
      if (dist <= 7.2) {
        if (dist <= 3.4) {
          // Glowing spore sac core — brightens as the emission charge fills
          vec3 sacDeep = vec3(0.10, 0.30, 0.12);
          vec3 sacGlow = mix(vec3(0.42, 0.86, 0.22), vec3(0.72, 1.0, 0.36), emitFrac);
          outLinear = mix(sacDeep, sacGlow, 0.35 + 0.65 * emitFrac) * (0.72 + 0.28 * pulse);
        } else {
          // Dark chitin pod shell with colony trim
          outLinear = (dist >= 5.9)
            ? mix(vec3(0.24, 0.27, 0.22), ownerCol, 0.38)
            : mix(vec3(0.10, 0.12, 0.09), vec3(0.16, 0.19, 0.14), step(0.5, t));
        }
        outLinear *= (0.55 + 0.45 * hpFrac);
        alpha = 1.0;
      } else if (abs(dp.x) <= 1.6 && dp.y <= -5.0 && dp.y >= -9.5) {
        // Short upward spout
        outLinear = vec3(0.16, 0.19, 0.14) * (0.6 + 0.4 * hpFrac);
        alpha = 1.0;
      }
    }

    // 2. SPORE CLOUDS (smoke_spore) — soft translucent puff; fades with remaining life.
    // Packed z = radiusCSS + lifeFrac*0.99, w = seedPhase (see render.js packOverlayUniforms).
    for (int i = 0; i < ${S.MAX_SPORE_CLOUDS || 24}; i++) {
      if (i >= uSporeCloudCount) break;
      vec4 sc = uSporeClouds[i];
      vec2 dp = cellPos - sc.xy;
      // z = floor(radius) + lifeFrac (float remainder), matching render.js packing.
      float radius = max(floor(sc.z + 0.001), 1.0);
      float life = clamp(sc.z - radius, 0.0, 1.0);
      float dist = length(dp);
      if (dist > radius) continue;
      float edge = 1.0 - dist / radius;
      float wisp = 0.75 + 0.25 * sin(uTime * 2.2 + sc.w * 6.28318 + dist * 0.8);
      float a = edge * (0.10 + 0.16 * life) * wisp;
      if (a < 0.03) continue;
      vec3 puffCol = mix(vec3(0.62, 0.78, 0.42), vec3(0.86, 0.94, 0.66), edge);
      outLinear = (alpha > 0.0) ? mix(outLinear, puffCol, a) : puffCol;
      alpha = max(alpha, a);
    }

    if (alpha < 0.02) discard;
    outColor = vec4(toSrgb(outLinear), alpha);
  }`;
  S.SPORE_FS = SPORE_FS;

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
    // Drop only empty dither cells (cleared to alpha 0). Real content (ants at
    // partial opacity, veins, structures) alpha-blends onto the opaque screen.
    if (c.a < 0.02) discard;
    outColor = c;
  }`;
  S.BLIT_FS = BLIT_FS;
})();
