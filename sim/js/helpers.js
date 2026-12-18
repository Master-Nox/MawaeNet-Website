/* ==========================================================================
   MawaeNet Sim — helpers.js
   Pure math/color/GL-compile helpers, live event log, __mawaeDiag setup, and CPU fBm smoke mirror.
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;

  // ---------------------------------------------------------------- helpers
  const clampNum = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));
  S.clampNum = clampNum;
  const smoothstep = (x) => x * x * (3 - 2 * x);
  S.smoothstep = smoothstep;

  const TWO_PI = Math.PI * 2;
  const INV_TWO_PI = 1 / TWO_PI;
  function wrapAngle(diff) {
    if (diff <= Math.PI && diff >= -Math.PI) return diff;
    return diff - Math.round(diff * INV_TWO_PI) * TWO_PI;
  }
  S.wrapAngle = wrapAngle;

  // L1-resident 4096-entry trig lookup tables (~0.0015 rad = 0.088 deg resolution)
  const LUT_SIZE = 4096;
  const LUT_MASK = LUT_SIZE - 1;
  const LUT_SCALE = LUT_SIZE / TWO_PI;
  const COS_LUT = new Float32Array(LUT_SIZE);
  const SIN_LUT = new Float32Array(LUT_SIZE);
  for (let i = 0; i < LUT_SIZE; i++) {
    const a = (i / LUT_SIZE) * TWO_PI;
    COS_LUT[i] = Math.cos(a);
    SIN_LUT[i] = Math.sin(a);
  }
  S.COS_LUT = COS_LUT;
  S.SIN_LUT = SIN_LUT;
  S.LUT_MASK = LUT_MASK;
  S.LUT_SCALE = LUT_SCALE;

  function compile(gl, type, src, progName = 'unknown') {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = String(gl.getShaderInfoLog(sh) || 'empty-shader-log').trim();
      const stage = (type === gl.VERTEX_SHADER) ? 'VS' : 'FS';
      console.error('shader compile failed [' + progName + ':' + stage + ']:', log);
      try {
        if (window.__mawaeDiag) {
          if (!window.__mawaeDiag.shaderErrors) window.__mawaeDiag.shaderErrors = [];
          window.__mawaeDiag.shaderErrors.push({ prog: progName, stage, log: log.slice(0, 400) });
          window.__mawaeDiag.errs.push('SHADER ' + progName + ':' + stage + ' ' + log.slice(0, 180));
        }
      } catch (_) {}
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function buildProgram(gl, fragSrc, vertSrc = S.VS, attribs = [[0, 'aPos']], progName = 'unknown') {
    const vs = compile(gl, gl.VERTEX_SHADER, vertSrc, progName);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fragSrc, progName);
    const prog = gl.createProgram();
    if (!vs || !fs || !prog) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      if (prog) gl.deleteProgram(prog);
      return null;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    for (const [loc, name] of attribs) gl.bindAttribLocation(prog, loc, name);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = String(gl.getProgramInfoLog(prog) || 'empty-program-log').trim();
      console.error('program link failed [' + progName + ']:', log);
      try {
        if (window.__mawaeDiag) {
          if (!window.__mawaeDiag.shaderErrors) window.__mawaeDiag.shaderErrors = [];
          window.__mawaeDiag.shaderErrors.push({ prog: progName, stage: 'LINK', log: log.slice(0, 400) });
          window.__mawaeDiag.errs.push('LINK ' + progName + ' ' + log.slice(0, 180));
        }
      } catch (_) {}
      gl.deleteProgram(prog);
      return null;
    }
    const uniforms = {};
    const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(prog, i);
      if (info) uniforms[info.name.replace('[0]', '')] = gl.getUniformLocation(prog, info.name);
    }
    return { program: prog, uniforms };
  }
  S.buildProgram = buildProgram;

  const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

  const _colorCache = new Map();
  const _probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  function parseColor(input) {
    if (Array.isArray(input)) return [0, 1, 2].map((i) => clampNum(Number(input[i]) || 0, 0, 1));
    const key = String(input);
    if (_colorCache.has(key)) return _colorCache.get(key);
    _probe.fillStyle = '#000';
    _probe.fillStyle = key;
    _probe.fillRect(0, 0, 1, 1);
    const [r, g, b] = _probe.getImageData(0, 0, 1, 1).data;
    const out = [r, g, b].map((v) => srgbToLinear(v / 255));
    _colorCache.set(key, out);
    return out;
  }
  S.parseColor = parseColor;

  // --- Curated RGB color-name lookup table (148 CSS extended colors + 36 perceptually distinct additions = 184 names)
  // Uses CIELAB Delta-E (CIE76) over D65 XYZ for perceptually uniform nearest-name matching.
  const COLOR_NAME_TABLE_RAW = [
    // CSS Extended Color Names (148)
    ['Alice Blue','#f0f8ff'],['Antique White','#faebd7'],['Aqua','#00ffff'],['Aquamarine','#7fffd4'],
    ['Azure','#f0ffff'],['Beige','#f5f5dc'],['Bisque','#ffe4c4'],['Black','#000000'],
    ['Blanched Almond','#ffebcd'],['Blue','#0000ff'],['Blue Violet','#8a2be2'],['Brown','#a52a2a'],
    ['Burlywood','#deb887'],['Cadet Blue','#5f9ea0'],['Chartreuse','#7fff00'],['Chocolate','#d2691e'],
    ['Coral','#ff7f50'],['Cornflower Blue','#6495ed'],['Cornsilk','#fff8dc'],['Crimson','#dc143c'],
    ['Cyan','#00ffff'],['Dark Blue','#00008b'],['Dark Cyan','#008b8b'],['Dark Goldenrod','#b8860b'],
    ['Dark Gray','#a9a9a9'],['Dark Green','#006400'],['Dark Khaki','#bdb76b'],['Dark Magenta','#8b008b'],
    ['Dark Olive Green','#556b2f'],['Dark Orange','#ff8c00'],['Dark Orchid','#9932cc'],['Dark Red','#8b0000'],
    ['Dark Salmon','#e9967a'],['Dark Sea Green','#8fbc8f'],['Dark Slate Blue','#483d8b'],['Dark Slate Gray','#2f4f4f'],
    ['Dark Turquoise','#00ced1'],['Dark Violet','#9400d3'],['Deep Pink','#ff1493'],['Deep Sky Blue','#00bfff'],
    ['Dim Gray','#696969'],['Dodger Blue','#1e90ff'],['Firebrick','#b22222'],['Floral White','#fffaf0'],
    ['Forest Green','#228b22'],['Fuchsia','#ff00ff'],['Gainsboro','#dcdcdc'],['Ghost White','#f8f8ff'],
    ['Gold','#ffd700'],['Goldenrod','#daa520'],['Gray','#808080'],['Green','#008000'],
    ['Green Yellow','#adff2f'],['Honeydew','#f0fff0'],['Hot Pink','#ff69b4'],['Indian Red','#cd5c5c'],
    ['Indigo','#4b0082'],['Ivory','#fffff0'],['Khaki','#f0e68c'],['Lavender','#e6e6fa'],
    ['Lavender Blush','#fff0f5'],['Lawn Green','#7cfc00'],['Lemon Chiffon','#fffacd'],['Light Blue','#add8e6'],
    ['Light Coral','#f08080'],['Light Cyan','#e0ffff'],['Light Goldenrod Yellow','#fafad2'],['Light Gray','#d3d3d3'],
    ['Light Green','#90ee90'],['Light Pink','#ffb6c1'],['Light Salmon','#ffa07a'],['Light Sea Green','#20b2aa'],
    ['Light Sky Blue','#87cefa'],['Light Slate Gray','#778899'],['Light Steel Blue','#b0c4de'],['Light Yellow','#ffffe0'],
    ['Lime','#00ff00'],['Lime Green','#32cd32'],['Linen','#faf0e6'],['Magenta','#ff00ff'],
    ['Maroon','#800000'],['Medium Aquamarine','#66cdaa'],['Medium Blue','#0000cd'],['Medium Orchid','#ba55d3'],
    ['Medium Purple','#9370db'],['Medium Sea Green','#3cb371'],['Medium Slate Blue','#7b68ee'],['Medium Spring Green','#00fa9a'],
    ['Medium Turquoise','#48d1cc'],['Medium Violet Red','#c71585'],['Midnight Blue','#191970'],['Mint Cream','#f5fffa'],
    ['Misty Rose','#ffe4e1'],['Moccasin','#ffe4b5'],['Navajo White','#ffdead'],['Navy','#000080'],
    ['Old Lace','#fdf5e6'],['Olive','#808000'],['Olive Drab','#6b8e23'],['Orange','#ffa500'],
    ['Orange Red','#ff4500'],['Orchid','#da70d6'],['Pale Goldenrod','#eee8aa'],['Pale Green','#98fb98'],
    ['Pale Turquoise','#afeeee'],['Pale Violet Red','#db7093'],['Papaya Whip','#ffefd5'],['Peach Puff','#ffdab9'],
    ['Peru','#cd853f'],['Pink','#ffc0cb'],['Plum','#dda0dd'],['Powder Blue','#b0e0e6'],
    ['Purple','#800080'],['Rebecca Purple','#663399'],['Red','#ff0000'],['Rosy Brown','#bc8f8f'],
    ['Royal Blue','#4169e1'],['Saddle Brown','#8b4513'],['Salmon','#fa8072'],['Sandy Brown','#f4a460'],
    ['Sea Green','#2e8b57'],['Seashell','#fff5ee'],['Sienna','#a0522d'],['Silver','#c0c0c0'],
    ['Sky Blue','#87ceeb'],['Slate Blue','#6a5acd'],['Slate Gray','#708090'],['Snow','#fffafa'],
    ['Spring Green','#00ff7f'],['Steel Blue','#4682b4'],['Tan','#d2b48c'],['Teal','#008080'],
    ['Thistle','#d8bfd8'],['Tomato','#ff6347'],['Turquoise','#40e0d0'],['Violet','#ee82ee'],
    ['Wheat','#f5deb3'],['White','#ffffff'],['White Smoke','#f5f5f5'],['Yellow','#ffff00'],
    ['Yellow Green','#9acd32'],
    // Perceptually distinct extensions (36)
    ['Amber','#ffbf00'],['Amethyst','#9966cc'],['Apricot','#fbceb1'],['Burgundy','#800020'],
    ['Cerulean','#007ba7'],['Charcoal','#36454f'],['Citrine','#e4d00a'],['Cobalt','#0047ab'],
    ['Copper','#b87333'],['Emerald','#50c878'],['Jade','#00a86b'],['Lilac','#c8a2c8'],
    ['Mauve','#e0b0ff'],['Mint','#3eb489'],['Mustard','#ffdb58'],['Ochre','#cc7722'],
    ['Periwinkle','#ccccff'],['Raspberry','#e30b5d'],['Razzmatazz','#e3256b'],['Rose','#ff007f'],
    ['Ruby','#e0115f'],['Saffron','#f4c430'],['Sapphire','#0f52ba'],['Scarlet','#ff2400'],
    ['Tangerine','#f28500'],['Terracotta','#e2725b'],['Topaz','#ffc87c'],['Ultramarine','#3f00ff'],
    ['Vermilion','#e34234'],['Viridian','#40826d'],['Wisteria','#c9a0dc'],['Sage','#bcb88a'],
    ['Marigold','#eaa221'],['Electric Cyan','#0ff0fc'],['Neon Green','#39ff14'],['Heliotrope','#df73ff']
  ];

  function rgb255ToLab(r255, g255, b255) {
    const r = srgbToLinear(r255 / 255);
    const g = srgbToLinear(g255 / 255);
    const b = srgbToLinear(b255 / 255);
    // sRGB D65 -> CIE XYZ
    const x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047;
    const y = (r * 0.2126729 + g * 0.7151522 + b * 0.0721750) / 1.00000;
    const z = (r * 0.0193339 + g * 0.1191920 + b * 0.9503041) / 1.08883;
    const f = (t) => (t > 0.008856451679 ? Math.cbrt(t) : (7.787037037 * t + 16 / 116));
    const fx = f(x), fy = f(y), fz = f(z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }

  function parseRgb255(input) {
    if (typeof input === 'string') {
      const s = input.trim();
      if (s.startsWith('#')) {
        const h = s.slice(1);
        if (h.length === 3) {
          const r = parseInt(h[0] + h[0], 16);
          const g = parseInt(h[1] + h[1], 16);
          const b = parseInt(h[2] + h[2], 16);
          if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b];
        } else if (h.length === 6) {
          const r = parseInt(h.slice(0, 2), 16);
          const g = parseInt(h.slice(2, 4), 16);
          const b = parseInt(h.slice(4, 6), 16);
          if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b];
        }
      }
    }
    _probe.fillStyle = '#000';
    _probe.fillStyle = String(input);
    _probe.fillRect(0, 0, 1, 1);
    const d = _probe.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2]];
  }

  const COLOR_NAME_TABLE = COLOR_NAME_TABLE_RAW.map(([name, hex]) => {
    const [r, g, b] = parseRgb255(hex);
    const [L, a, lb] = rgb255ToLab(r, g, b);
    return { name, hex, r, g, b, L, a, bLab: lb };
  });

  const _colorNameCache = new Map();
  function colorNameMatch(hex) {
    const key = String(hex || '#000000').trim().toLowerCase();
    if (_colorNameCache.has(key)) return _colorNameCache.get(key);
    const [r, g, b] = parseRgb255(key);
    const [L, a, bLab] = rgb255ToLab(r, g, b);
    let best = COLOR_NAME_TABLE[0];
    let bestD2 = Infinity;
    for (let i = 0; i < COLOR_NAME_TABLE.length; i++) {
      const e = COLOR_NAME_TABLE[i];
      const dL = L - e.L, da = a - e.a, db = bLab - e.bLab;
      const d2 = dL * dL + da * da + db * db;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = e;
      }
    }
    const res = { name: best.name, hex: best.hex, deltaE: Math.sqrt(bestD2) };
    _colorNameCache.set(key, res);
    return res;
  }

  function colorName(hex) {
    return colorNameMatch(hex).name;
  }
  S.colorName = colorName;

  // ============================================================ LIVE EVENTS ==
  // Kill-feed style notable-event bus. Pushed at death/kill/spawn/birth code
  // paths; polled by the leaderboard events panel (~1s) and exposed via
  // window.smokeWorld.events(). Capped at 50, newest last.
  // NB: timestamps are read lazily from windowSimTime() so this block can sit
  // above the `let worldSimTime` declaration without a TDZ ReferenceError.
  const liveEvents = [];
  S.liveEvents = liveEvents;
  S.liveEventSeq = 0;
  const LIVE_EVENT_CAP = 50;
  S.LIVE_EVENT_CAP = LIVE_EVENT_CAP;
  // DIAG: self-capture harness — records render-path state + errors so a black
  // canvas can be diagnosed from a screenshot of the events panel.
  window.__mawaeDiag = { errs: [], lost: 0, restored: 0, shaderFail: null, shaderErrors: [], failedProgs: [], glLimits: null };
  window.addEventListener('error', (e) => {
    try {
      window.__mawaeDiag.errs.push('ERR: ' + (e.message || '?') + ' @' + (e.filename || '?').split('/').pop() + ':' + (e.lineno || '?'));
      // Self-heal + report immediately: if the exception killed the rAF chain,
      // wake() restarts it; refreshEventsDom surfaces the error without waiting
      // for the next 4s diag tick. Both are TDZ-safe (caught).
      try { S.refreshEventsDom(true); } catch (_) {}
      try { S.wake(); } catch (_) {}
    } catch (_) {}
  });
  window.addEventListener('unhandledrejection', (e) => {
    try {
      window.__mawaeDiag.errs.push('REJ: ' + String((e.reason && e.reason.message) || e.reason).slice(0, 140));
      try { S.refreshEventsDom(true); } catch (_) {}
      try { S.wake(); } catch (_) {}
    } catch (_) {}
  });
  function windowSimTime() {
    try { return S.worldSimTime; } catch (e) { return 0; }
  }
  S.windowSimTime = windowSimTime;
  function pushLiveEvent(text, color, icon) {
    // Global rate limiter: minimum 5s wall-clock between any two events.
    // Uses performance.now() so it works even when sim-time is frozen at 0.
    const nowMs = performance.now();
    if (nowMs - (liveEvents._lastPushMs || -1e9) < 5000) return;
    liveEvents._lastPushMs = nowMs;
    liveEvents.push({ seq: ++S.liveEventSeq, t: +windowSimTime().toFixed(1), text: String(text), color: color || null, icon: icon || null });
    if (liveEvents.length > LIVE_EVENT_CAP) liveEvents.splice(0, liveEvents.length - LIVE_EVENT_CAP);
  }
  S.pushLiveEvent = pushLiveEvent;
  function colNameOf(col) { return col ? col.name : '???'; }
  S.colNameOf = colNameOf;
  function colColorOf(col) { return col ? col.spec.color : '#ffd9e5'; }
  S.colColorOf = colColorOf;

  // FEATURE 4c: colony-birth event — DISABLED (hatching is not notable enough to log)
  function noteColonyBirth(col) {
    // Intentionally no-op: ant hatching is too frequent and not worth announcing.
  }
  S.noteColonyBirth = noteColonyBirth;

  // FEATURE 4c: throttled raid-steal event (seed theft only; food raids are covered
  // by the one-time raid-start announcement, so repeated 'is raiding' is noise)
  function noteRaidSteal(col, tgt, kind) {
    if (!col || !tgt) return;
    if (kind !== 'seed') return; // food-loot spam removed; raid start is the only raid notice
    const key = '_lastStealEvent_' + kind;
    const now = windowSimTime();
    if (now - (col[key] || -999) < 30.0) return;
    col[key] = now;
    pushLiveEvent(col.name + ' looted a seed from ' + tgt.name, colColorOf(col), 'seed');
  }
  S.noteRaidSteal = noteRaidSteal;

  function toRomanNumeral(num) {
    const pairs = [[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']];
    let n = Math.max(1, num | 0);
    let out = '';
    for (let i = 0; i < pairs.length; i++) {
      while (n >= pairs[i][0]) { out += pairs[i][1]; n -= pairs[i][0]; }
    }
    return out;
  }
  S.toRomanNumeral = toRomanNumeral;

  // publish the pure math/color helpers for the canvas-2D fallback block below
  window.__fb = { CFG: S.CFG, parseColor, clampNum, smoothstep, patternCpu: null };

  // ------------------------------------------------ CPU mirror of smoke fBm
  // Exact port of FIELD_FS mod289/permute/cnoise/fbm/pattern with precomputed 289-entry tables.
  const INV_289 = 1.0 / 289.0;
  const INV_41 = 1.0 / 41.0;

  function mod289(x) { return x - Math.floor(x * INV_289) * 289.0; }
  function permute(x) { return mod289(((x * 34.0) + 1.0) * x); }
  function taylorInvSqrt(r) { return 1.79284291400159 - 0.85373472095314 * r; }
  function fadeCurve(t) { return t * t * t * (t * (t * 6.0 - 15.0) + 10.0); }
  function fract(x) { return x - Math.floor(x); }

  const _PERM289 = new Int16Array(578);
  const _GX289 = new Float32Array(578);
  const _GY289 = new Float32Array(578);
  for (let i = 0; i < 578; i++) {
    const p = permute(i) | 0;
    _PERM289[i] = p;
    let gx = fract(p * INV_41) * 2.0 - 1.0;
    const gy = Math.abs(gx) - 0.5;
    gx -= Math.floor(gx + 0.5);
    const norm = taylorInvSqrt(gx * gx + gy * gy);
    _GX289[i] = gx * norm;
    _GY289[i] = gy * norm;
  }

  function cnoiseCpu(Px, Py) {
    const flx = Math.floor(Px), fly = Math.floor(Py);
    const frx = Px - flx, fry = Py - fly;

    let ix0 = (flx - Math.floor(flx * INV_289) * 289.0) | 0;
    let iy0 = (fly - Math.floor(fly * INV_289) * 289.0) | 0;
    const ix1 = ix0 === 288 ? 0 : ix0 + 1;
    const iy1 = iy0 === 288 ? 0 : iy0 + 1;

    const fx1 = frx - 1.0, fy1 = fry - 1.0;

    const pix0 = _PERM289[ix0];
    const pix1 = _PERM289[ix1];
    const k00 = pix0 + iy0;
    const k10 = pix1 + iy0;
    const k01 = pix0 + iy1;
    const k11 = pix1 + iy1;

    const n00 = _GX289[k00] * frx + _GY289[k00] * fry;
    const n10 = _GX289[k10] * fx1 + _GY289[k10] * fry;
    const n01 = _GX289[k01] * frx + _GY289[k01] * fy1;
    const n11 = _GX289[k11] * fx1 + _GY289[k11] * fy1;

    const fadeX = frx * frx * frx * (frx * (frx * 6.0 - 15.0) + 10.0);
    const fadeY = fry * fry * fry * (fry * (fry * 6.0 - 15.0) + 10.0);

    const nx0 = n00 + (n10 - n00) * fadeX;
    const nx1 = n01 + (n11 - n01) * fadeX;
    return 2.3 * (nx0 + (nx1 - nx0) * fadeY);
  }

  function fbmCpu(px, py) {
    const freq = S.CFG.waveFrequency;
    const ampStep = S.CFG.waveAmplitude;
    let value = 0.0;
    let amp = 1.0;
    for (let i = 0; i < 4; i++) {
      value += amp * Math.abs(cnoiseCpu(px, py));
      px *= freq;
      py *= freq;
      amp *= ampStep;
    }
    return value;
  }

  const _perf = {
    frames: 0,
    frameMs: 0,
    stepSimMs: 0,
    updateSmokeCacheMs: 0,
    pherDiffuseMs: 0,
    pherUploadMs: 0,
    pherMapMs: 0,
    combatMs: 0,
    warHashMs: 0,
    warIntrusionMs: 0,
    warClusterMs: 0,
    warTargetMs: 0,
    spacingMs: 0,
    antMoveMs: 0,
    antLoopMs: 0,
    blockDamageMs: 0,
    advectInkMs: 0,
    regrowEraseMs: 0,
    inkOnlyMs: 0,
    wallsMs: 0,
    overlayPackMs: 0,
    gpuDrawMs: 0,
    drawMs: 0,
    uploadInkTexMs: 0,
    uploadInkTexCalls: 0,
    uploadPherAtlasCalls: 0,
    uploadBlockTexCalls: 0,
    uploadWallTexCalls: 0,
    rebuildWallFlowCalls: 0,
    patternCpuCalls: 0,
    smokeAtCalls: 0,
    smokeAtExactCalls: 0,
    connectivityCalls: 0,
    splitEvents: 0,
    antCount: 0,
    blockCount: 0,
    glDrawCalls: 0,
    reset() {
      this.frames = 0;
      this.frameMs = 0;
      this.stepSimMs = 0;
      this.updateSmokeCacheMs = 0;
      this.pherDiffuseMs = 0;
      this.pherUploadMs = 0;
      this.pherMapMs = 0;
      this.combatMs = 0;
      this.warHashMs = 0;
      this.warIntrusionMs = 0;
      this.warClusterMs = 0;
      this.warTargetMs = 0;
      this.spacingMs = 0;
      this.antMoveMs = 0;
      this.antLoopMs = 0;
      this.blockDamageMs = 0;
      this.advectInkMs = 0;
      this.regrowEraseMs = 0;
      this.inkOnlyMs = 0;
      this.wallsMs = 0;
      this.overlayPackMs = 0;
      this.gpuDrawMs = 0;
      this.drawMs = 0;
      this.uploadInkTexMs = 0;
      this.uploadInkTexCalls = 0;
      this.uploadPherAtlasCalls = 0;
      this.uploadBlockTexCalls = 0;
      this.uploadWallTexCalls = 0;
      this.rebuildWallFlowCalls = 0;
      this.patternCpuCalls = 0;
      this.smokeAtCalls = 0;
      this.smokeAtExactCalls = 0;
      this.connectivityCalls = 0;
      this.glDrawCalls = 0;
    }
  };
  S._perf = _perf;

  function patternCpu(px, py, time) {
    _perf.patternCpuCalls++;
    const qx = px - time * S.CFG.waveSpeed;
    const qy = py;
    const warp = fbmCpu(qx, qy);
    return fbmCpu(px + warp, py + warp);
  }
  S.patternCpu = patternCpu;
  window.__fb.patternCpu = patternCpu;
})();
