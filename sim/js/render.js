/* ==========================================================================
   MawaeNet Sim — render.js
   Camera transforms, WebGL uniform packing & multi-pass draw(), perf tracker, and main rAF frame/resize loop.
   ========================================================================== */
(() => {
  'use strict';
  const S = window.SIM;
  if (!S || !S.glOk) return;
  let antInstVboBytes = 0;
  let trails = [];
  let raidRingCount = 0;
  let antData = new Float32Array(S.antDataCap * 4);
  let _pxChecked = false;

  // ================================================================ CAMERA ==
  const CAM_MIN_ZOOM = 0.5;
  S.CAM_MIN_ZOOM = CAM_MIN_ZOOM;
  const CAM_MAX_ZOOM = 8.0;
  S.CAM_MAX_ZOOM = CAM_MAX_ZOOM;
  const cam = { x: 0, y: 0, zoom: 1.0, initialized: false };
  S.cam = cam;

  function screenToWorldPx(sx, sy) {
    return [
      (sx - S.size.w * 0.5) / cam.zoom + cam.x,
      (sy - S.size.h * 0.5) / cam.zoom + cam.y
    ];
  }
  S.screenToWorldPx = screenToWorldPx;
  function worldPxToScreen(wx, wy) {
    return [
      (wx - cam.x) * cam.zoom + S.size.w * 0.5,
      (wy - cam.y) * cam.zoom + S.size.h * 0.5
    ];
  }
  S.worldPxToScreen = worldPxToScreen;
  function simToScreen(simX, simY) {
    return worldPxToScreen(simX * S.world.cellSize, S.size.h - simY * S.world.cellSize);
  }
  S.simToScreen = simToScreen;
  function screenToSim(sx, sy) {
    const [wx, wy] = screenToWorldPx(sx, sy);
    return [wx / S.world.cellSize, (S.size.h - wy) / S.world.cellSize];
  }
  S.screenToSim = screenToSim;
  function updateCamReadout() {
    const el = document.getElementById('insp-cam-readout');
    if (el) el.textContent = `Zoom ${cam.zoom.toFixed(2)}x`;
    const rbtn = document.getElementById('btn-reset-view');
    if (rbtn) {
      const moved = Math.abs(cam.zoom - 1.0) > 1e-3
        || Math.abs(cam.x - S.size.w * 0.5) > 2
        || Math.abs(cam.y - S.size.h * 0.5) > 2;
      rbtn.classList.toggle('cam-moved', moved);
    }
  }
  S.updateCamReadout = updateCamReadout;
  function setCamera(x, y, zoom) {
    if (Number.isFinite(x)) cam.x = x;
    if (Number.isFinite(y)) cam.y = y;
    if (Number.isFinite(zoom)) cam.zoom = S.clampNum(zoom, CAM_MIN_ZOOM, CAM_MAX_ZOOM);
    cam.initialized = true;
    updateCamReadout();
    wake();
    return { x: cam.x, y: cam.y, zoom: cam.zoom };
  }
  S.setCamera = setCamera;
  function resetCamera() {
    cam.x = S.size.w * 0.5;
    cam.y = S.size.h * 0.5;
    cam.zoom = 1.0;
    cam.initialized = true;
    S.inspector.following = false;
    updateCamReadout();
    S.refreshInspectorDom(true);
    wake();
    return { x: cam.x, y: cam.y, zoom: cam.zoom };
  }
  S.resetCamera = resetCamera;
  function zoomAtScreenPx(sx, sy, factor) {
    const oldZoom = cam.zoom;
    const newZoom = S.clampNum(oldZoom * factor, CAM_MIN_ZOOM, CAM_MAX_ZOOM);
    if (Math.abs(newZoom - oldZoom) < 1e-6) return cam.zoom;
    const wx = (sx - S.size.w * 0.5) / oldZoom + cam.x;
    const wy = (sy - S.size.h * 0.5) / oldZoom + cam.y;
    cam.zoom = newZoom;
    cam.x = wx - (sx - S.size.w * 0.5) / newZoom;
    cam.y = wy - (sy - S.size.h * 0.5) / newZoom;
    cam.initialized = true;
    updateCamReadout();
    wake();
    return cam.zoom;
  }
  S.zoomAtScreenPx = zoomAtScreenPx;

  // ================================================================ RENDER =
  function resizeFieldTexture() {
    S.size.cell = Math.max(1, Math.round(S.CFG.pixelSize * S.size.ratio));
    S.size.cellCss = S.size.cell / S.size.ratio;
    S.size.cols = Math.max(4, Math.ceil(S.canvas.width / S.size.cell));
    S.size.rows = Math.max(4, Math.ceil(S.canvas.height / S.size.cell));
    S.allocField(S.size.cols, S.size.rows);
  }
  S.resizeFieldTexture = resizeFieldTexture;

  function toUv(px, py) {
    const [wx, wy] = screenToWorldPx(px, py);
    const aspect = S.size.w / S.size.h;
    return [(wx / S.size.w - 0.5) * aspect, -(wy / S.size.h - 0.5)];
  }
  S.toUv = toUv;

  function packOverlayUniforms() {
    const cellSize = S.world.cellSize;
    const viewH = S.size.h;

    let totalAnts = 0;
    for (let ci = 0; ci < S.colonies.length; ci++) {
      totalAnts += S.colonies[ci].ants.length;
    }
    if (totalAnts > S.antDataCap) {
      while (S.antDataCap < totalAnts) S.antDataCap *= 2;
      antData = new Float32Array(S.antDataCap * 4);
    }

    let antCount = 0;
    const maxHpNow = Math.max(1, S.CFG.sim.antMaxHp);
    const INV_TWO_PI_128 = 128.0 / (Math.PI * 2);
    const perColonySync = S._lastRenderSync.perColony;
    const nCols = S.colonies.length;
    for (let ci = 0; ci < nCols; ci++) {
      const col = S.colonies[ci];
      const colorSlot = ci % S.MAX_COLONIES;
      if (ci < S.MAX_COLONIES) S.antColorData.set(S.getColonyLinearRgb(col), colorSlot * 3);
      const startAnt = antCount;
      const ants = col.ants;
      const nA = ants.length;
      const blightCutoff = S.worldSimTime - (S.CFG.sim.smokeBlightPulseHold || 0.9);
      for (let i = 0; i < nA; i++) {
        const a = ants[i];
        const o = antCount << 2;
        let dmg = 0;
        const aMaxHp = a._maxHp || maxHpNow;
        if (a.hp < aMaxHp) {
          dmg = 1.0 - a.hp / aMaxHp;
          if (dmg > 1) dmg = 1;
        }
        const role = a.role;
        const carrying = a.carrying;
        let w = carrying ? 2.0 : 0.0;
        if (a.carrySeed !== null) {
          if (a.carrySeed === 'black') w += 256.0;
          else if (a.carrySeed === 'normal') w += 128.0;
        }
        let angleBin;
        if (role === 'worker') {
          angleBin = (Math.round(-a.a * INV_TWO_PI_128) & 127);
        } else if (role === 'soldier') {
          w += 8.0;
          if (!a.building && !carrying) {
            if (a.raiding) w += 32.0;
            else if (a.guardRole) w += 16.0;
          }
          angleBin = (Math.round(-a.a * INV_TWO_PI_128) & 127);
        } else if (role === 'healer') {
          w += 4.0;
          angleBin = (a.id * 17) & 127;
        } else if (role === 'archer') {
          w += 64.0;
          angleBin = (Math.round(-a.a * INV_TWO_PI_128) & 127);
        } else {
          // Tech units (rare)
          if (role === 'scout') w += 32768.0 + 512.0;
          else if (role === 'leader') w += 32768.0 + 1024.0;
          else if (role === 'shieldguard') w += 32768.0 + 2048.0;
          else if (role === 'broodmother') w += 32768.0 + 4096.0;
          else if (role === 'hatchery') w += 32768.0 + 8192.0;
          else if (role === 'saboteur') w += 32768.0 + 16384.0 + 8.0;
          angleBin = (Math.round(-a.a * INV_TWO_PI_128) & 127);
        }
        if (a._smokeBlightT > blightCutoff) w += 65536.0;
        antData[o]     = a.x * cellSize;
        antData[o + 1] = viewH - a.y * cellSize;
        antData[o + 2] = colorSlot + angleBin * 64.0;
        antData[o + 3] = w + dmg * 0.99;
        antCount++;
      }
      let syncEntry = perColonySync[ci];
      if (!syncEntry) {
        syncEntry = { index: ci, id: col.id, simAnts: nA, renderedAnts: antCount - startAnt };
        perColonySync[ci] = syncEntry;
      } else {
        syncEntry.index = ci;
        syncEntry.id = col.id;
        syncEntry.simAnts = nA;
        syncEntry.renderedAnts = antCount - startAnt;
      }
    }
    perColonySync.length = nCols;
    S._lastRenderSync.simTotal = totalAnts;
    S._lastRenderSync.renderedTotal = antCount;

    let foodCount = 0;
    const bakedSmRender = typeof S.ensureBakedSmoke === 'function' ? S.ensureBakedSmoke() : null;
    const rCols = S.world.cols, rRows = S.world.rows;
    for (let i = 0; i < S.world.foods.length && foodCount < S.MAX_FOODS; i++) {
      const fd = S.world.foods[i];
      if (fd.amount <= 0) continue;
      // Food renders under smoke: dense ambient smoke or painted ink occludes food
      const fxi = fd.x | 0, fyi = fd.y | 0;
      const cover = (bakedSmRender && fxi >= 0 && fyi >= 0 && fxi < rCols && fyi < rRows)
        ? bakedSmRender[fyi * rCols + fxi]
        : S.smokeAt(fd.x, fd.y);
      const tCov = S.clampNum((cover - 0.52) / (0.85 - 0.52), 0, 1);
      const vis = 1.0 - S.smoothstep(tCov);
      if (vis <= 0.01) continue;
      const wf = fd.withering
        ? S.clampNum(1.0 - (fd.witherLeft || 0) / Math.max(0.5, S.CFG.sim.naturalFoodWitherFade), 0, 1)
        : 0.0;
      const frac = S.clampNum(fd.amount / Math.max(1, fd.maxAmount), 0, 1);
      const witherScale = wf > 0 ? S.clampNum(1.0 - wf, 0.05, 1.0) : 1.0;
      const baseR = (7.0 + (22.0 - 7.0) * Math.sqrt(frac)) * witherScale;
      const effVis = vis * (wf > 0 ? S.clampNum(1.0 - wf * 0.85, 0, 1) : 1.0);
      if (effVis <= 0.01) continue;
      const o = foodCount << 2;
      S.foodData[o]     = fd.x * cellSize;
      S.foodData[o + 1] = viewH - fd.y * cellSize;
      // Pack baseR (1/64 px resolution in integer part) + effVis (0..0.998 in fractional part)
      S.foodData[o + 2] = Math.round(S.clampNum(baseR, 0.05, 63.0) * 64.0) + S.clampNum(effVis, 0.0, 0.998);
      S.foodData[o + 3] = fd.seed;
      foodCount++;
    }

    let healBeamCount = 0;
    for (let ci = 0; ci < S.colonies.length && healBeamCount < S.MAX_HEAL_BEAMS; ci++) {
      const beams = S.colonies[ci]._healBeams;
      if (!beams || beams.length === 0) continue;
      for (let bi = 0; bi < beams.length && healBeamCount < S.MAX_HEAL_BEAMS; bi++) {
        const bm = beams[bi];
        const bo = healBeamCount << 2;
        S.healBeamData[bo]     = bm.x0 * cellSize;
        S.healBeamData[bo + 1] = viewH - bm.y0 * cellSize;
        S.healBeamData[bo + 2] = bm.x1 * cellSize;
        S.healBeamData[bo + 3] = viewH - bm.y1 * cellSize;
        healBeamCount++;
      }
    }

    let acidProjCount = 0;
    for (let pi = 0; pi < S.acidProjectiles.length && acidProjCount < S.MAX_ACID_PROJS; pi++) {
      const p = S.acidProjectiles[pi];
      const po = acidProjCount << 2;
      S.acidProjData[po]     = p.x * cellSize;
      S.acidProjData[po + 1] = viewH - p.y * cellSize;
      S.acidProjData[po + 2] = 4.2;
      S.acidProjData[po + 3] = 0.0;
      acidProjCount++;
    }
    for (let si = 0; si < S.acidSplats.length && acidProjCount < S.MAX_ACID_PROJS; si++) {
      const s = S.acidSplats[si];
      const po = acidProjCount << 2;
      S.acidProjData[po]     = s.x * cellSize;
      S.acidProjData[po + 1] = viewH - s.y * cellSize;
      S.acidProjData[po + 2] = 7.5;
      S.acidProjData[po + 3] = S.clampNum(s.age / Math.max(0.05, s.maxAge), 0.02, 1.0);
      acidProjCount++;
    }

    let spawnerCount = 0;
    for (let i = 0; i < S.world.spawners.length && spawnerCount < S.MAX_SPAWNERS; i++) {
      const sp = S.world.spawners[i];
      const so = spawnerCount << 2;
      S.spawnerData[so]     = sp.x * cellSize;
      S.spawnerData[so + 1] = viewH - sp.y * cellSize;
      S.spawnerData[so + 2] = (sp.foodRef && sp.foodRef.amount > 0) ? 1.0 : 0.0;
      S.spawnerData[so + 3] = sp.seed;
      spawnerCount++;
    }

    let farmCount = 0;
    for (let i = 0; i < S.world.farms.length && farmCount < S.MAX_FARMS; i++) {
      const fm = S.world.farms[i];
      if (fm.hp <= 0) continue;
      const fo = farmCount << 2;
      const fColIdx = (fm.ownerColIdx >= 0 ? fm.ownerColIdx : 0) % S.MAX_COLONIES;
      const poolFrac = S.clampNum(fm.pool / Math.max(1, fm.poolMax), 0, 0.998);
      S.farmData[fo]     = fm.x * cellSize;
      S.farmData[fo + 1] = viewH - fm.y * cellSize;
      S.farmData[fo + 2] = (fm.w || 3) * cellSize;
      S.farmData[fo + 3] = (fm.h || 3) * cellSize;
      // Type band in the high bits: 0 = normal, 1 = vat farm (myco_overclock),
      // 2 = black farm. Shader decodes colIdx = mod(x, 32).
      S.farmMetaData[fo]     = (fm.isBlack ? 64.0 : (fm.isVat ? 32.0 : 0.0)) + fColIdx + poolFrac;
      S.farmMetaData[fo + 1] = S.clampNum(fm.hp / Math.max(1, fm.maxHp), 0, 1);
      S.farmMetaData[fo + 2] = S.clampNum(fm.productivity, 0, 1);
      S.farmMetaData[fo + 3] = fm.seed;
      farmCount++;
    }

    // Farm-network veins (myco_farmnet): dull green connection segments between
    // linked farms of the same colony (nearest-partner links, mirroring
    // structures.js stepFarmNetwork). Visual only; capped uniform array.
    let farmLinkCount = 0;
    if (S.farmLinkData && S.isTechUnlocked && S.CFG.sim.structs) {
      const linkR2 = S.CFG.sim.structs.farmnetLinkRadius * S.CFG.sim.structs.farmnetLinkRadius;
      const farms = S.world.farms;
      const linkSeen = new Set();
      for (let i = 0; i < farms.length && farmLinkCount < S.MAX_FARM_LINKS; i++) {
        const f = farms[i];
        if (f.hp <= 0) continue;
        if (!S.isTechUnlocked(S.findLivingColonyById(f.ownerColId), 'myco_farmnet')) continue;
        let bestPartner = null, bestD2 = Infinity;
        for (let j = 0; j < farms.length; j++) {
          if (i === j) continue;
          const g = farms[j];
          if (g.hp <= 0 || g.ownerColId !== f.ownerColId) continue;
          const dx = f.x - g.x, dy = f.y - g.y;
          const d2 = dx * dx + dy * dy;
          if (d2 <= linkR2 && d2 < bestD2) { bestD2 = d2; bestPartner = g; }
        }
        if (!bestPartner) continue;
        const a = f.id < bestPartner.id ? f : bestPartner;
        const b = f.id < bestPartner.id ? bestPartner : f;
        const key = a.id * 100000 + b.id;
        if (linkSeen.has(key)) continue;
        linkSeen.add(key);
        const lo = farmLinkCount << 2;
        S.farmLinkData[lo]     = a.x * cellSize;
        S.farmLinkData[lo + 1] = viewH - a.y * cellSize;
        S.farmLinkData[lo + 2] = b.x * cellSize;
        S.farmLinkData[lo + 3] = viewH - b.y * cellSize;
        farmLinkCount++;
      }
    }

    let seedCount = 0;
    for (let i = 0; i < S.world.seeds.length && seedCount < S.MAX_SEEDS; i++) {
      const sd = S.world.seeds[i];
      const so = seedCount << 2;
      S.seedData[so]     = sd.x * cellSize;
      S.seedData[so + 1] = viewH - sd.y * cellSize;
      S.seedData[so + 2] = sd.isBlack ? 1.0 : 0.0;
      S.seedData[so + 3] = sd.seed;
      seedCount++;
    }

    // --- Task 3: Pack distinct non-wall building entities (turrets, watchtowers, decoys, labs, mortars) ---
    let turretCount = 0;
    let watchtowerCount = 0;
    let decoyCount = 0;
    let labCount = 0;
    let mortarCount = 0;
    let sporeEmitterCount = 0;
    let sporeCloudCount = 0;
    const stCfg = S.CFG.sim.structs || {};
    const maxTurretHp = Math.max(1, stCfg.turretHp || 120);
    const maxWatchHp = Math.max(1, stCfg.watchtowerHp || 90);
    const maxDecoyHp = Math.max(1, stCfg.decoyHp || 70);
    const maxLabHp = Math.max(1, S.CFG.sim.blockHp || 40);
    const maxSporeEmitterHp = Math.max(1, stCfg.sporeEmitterHp || 75);
    const turretCdMax = Math.max(0.1, stCfg.turretCooldown || 0.9);
    const decoyInt = Math.max(0.1, stCfg.decoyDepositInterval || 1.5);
    const mortarCdMax = Math.max(0.1, stCfg.mortarCooldown || 2.6);
    const sporeEmitInt = Math.max(0.1, stCfg.sporeEmitterEmitInterval || 2.0);
    const neutralSlot = (S.ART && S.ART.NEUTRAL_COL_SLOT !== undefined) ? S.ART.NEUTRAL_COL_SLOT : 63;
    const bkArr = S.world.blockKind;
    const hpArr = S.world.blockHp;
    const wCols = S.world.cols || 1;
    const simNow = S.worldSimTime || 0;

    for (let ci = 0; ci < nCols; ci++) {
      const col = S.colonies[ci];
      const colSlot = ci % S.MAX_COLONIES;
      const ts = col._tech;
      if (ts) {
        // Turrets
        if (S.turretData && ts.turrets) {
          for (let ti = 0; ti < ts.turrets.length && turretCount < S.MAX_TURRETS; ti++) {
            const t = ts.turrets[ti];
            if (bkArr && bkArr[t.idx] !== 6) continue;
            const o = turretCount << 2;
            const aimAng = (t.aimAngle !== undefined) ? t.aimAngle : Math.atan2(t.y - col.home.y, t.x - col.home.x);
            const aimBin = (Math.round(-aimAng * INV_TWO_PI_128) & 127);
            const hpFrac = S.clampNum((hpArr ? hpArr[t.idx] : maxTurretHp) / maxTurretHp, 0, 0.99);
            const fireFlash = S.clampNum(((t.cd || 0) - turretCdMax * 0.55) / Math.max(0.05, turretCdMax * 0.45), 0, 0.99);
            S.turretData[o]     = t.x * cellSize;
            S.turretData[o + 1] = viewH - t.y * cellSize;
            S.turretData[o + 2] = colSlot + aimBin * 64.0 + hpFrac;
            S.turretData[o + 3] = (t.idx & 255) + fireFlash;
            turretCount++;
          }
        }
        // Watchtowers
        if (S.watchtowerData && ts.watchtowers) {
          for (let wi = 0; wi < ts.watchtowers.length && watchtowerCount < S.MAX_WATCHTOWERS; wi++) {
            const w = ts.watchtowers[wi];
            if (bkArr && bkArr[w.idx] !== 7) continue;
            const o = watchtowerCount << 2;
            const alertBit = (w.alertUntil && simNow < w.alertUntil) ? 1.0 : 0.0;
            const hpFrac = S.clampNum((hpArr ? hpArr[w.idx] : maxWatchHp) / maxWatchHp, 0, 0.99);
            S.watchtowerData[o]     = w.x * cellSize;
            S.watchtowerData[o + 1] = viewH - w.y * cellSize;
            S.watchtowerData[o + 2] = colSlot + alertBit * 64.0 + hpFrac;
            S.watchtowerData[o + 3] = (w.idx * 0.6180339) % 6.283185;
            watchtowerCount++;
          }
        }
        // Decoys
        if (S.decoyData && ts.decoys) {
          for (let di = 0; di < ts.decoys.length && decoyCount < S.MAX_DECOYS; di++) {
            const d = ts.decoys[di];
            if (bkArr && bkArr[d.idx] !== 9) continue;
            const o = decoyCount << 2;
            const hpFrac = S.clampNum((hpArr ? hpArr[d.idx] : maxDecoyHp) / maxDecoyHp, 0, 0.99);
            const pulseFrac = S.clampNum(1.0 - (d.pulseT || 0) / decoyInt, 0, 0.999);
            S.decoyData[o]     = d.x * cellSize;
            S.decoyData[o + 1] = viewH - d.y * cellSize;
            S.decoyData[o + 2] = colSlot + hpFrac;
            S.decoyData[o + 3] = pulseFrac;
            decoyCount++;
          }
        }
        // Spore emitters (smoke_spore)
        if (S.sporeEmitterData && ts.sporeEmitters) {
          for (let si = 0; si < ts.sporeEmitters.length && sporeEmitterCount < S.MAX_SPORE_EMITTERS; si++) {
            const se = ts.sporeEmitters[si];
            if (bkArr && bkArr[se.idx] !== 11) continue;
            const o = sporeEmitterCount << 2;
            const hpFrac = S.clampNum((hpArr ? hpArr[se.idx] : maxSporeEmitterHp) / maxSporeEmitterHp, 0, 0.99);
            const emitFrac = S.clampNum(1.0 - (se.emitT || 0) / sporeEmitInt, 0, 0.999);
            S.sporeEmitterData[o]     = se.x * cellSize;
            S.sporeEmitterData[o + 1] = viewH - se.y * cellSize;
            S.sporeEmitterData[o + 2] = colSlot + hpFrac;
            S.sporeEmitterData[o + 3] = emitFrac;
            sporeEmitterCount++;
          }
        }
      }
      // Research Labs (from ts.labs when synced, or immediate fallback to col.tech.labCell on frame 0)
      if (S.labData && labCount < S.MAX_LABS) {
        const researching = !!(col.tech && col.tech.researching);
        const labsList = (ts && ts.labs && ts.labs.length > 0) ? ts.labs : null;
        if (labsList) {
          for (let li = 0; li < labsList.length && labCount < S.MAX_LABS; li++) {
            const lb = labsList[li];
            const o = labCount << 2;
            const flags = (lb.vaulted ? 1 : 0) + (lb.overclocked ? 2 : 0) + (lb.trapped ? 4 : 0) + (researching ? 8 : 0);
            const hpFrac = S.clampNum((hpArr ? hpArr[lb.idx] : maxLabHp) / maxLabHp, 0, 0.99);
            S.labData[o]     = lb.x * cellSize;
            S.labData[o + 1] = viewH - lb.y * cellSize;
            S.labData[o + 2] = colSlot + flags * 64.0 + hpFrac;
            S.labData[o + 3] = (lb.idx * 0.37) % 6.283185;
            labCount++;
          }
        } else if (col.tech && col.tech.labCell !== null && col.tech.labCell !== undefined && col.blockCells && col.blockCells.has(col.tech.labCell)) {
          const idx = col.tech.labCell;
          const lx = (idx % wCols) + 0.5, ly = ((idx / wCols) | 0) + 0.5;
          const vaulted = !!(S.isTechUnlocked && S.isTechUnlocked(col, 'myco_vault'));
          const overclocked = !!(S.isTechUnlocked && S.isTechUnlocked(col, 'myco_overclock'));
          const trapped = !!(S.isTechUnlocked && S.isTechUnlocked(col, 'myco_traplab'));
          const flags = (vaulted ? 1 : 0) + (overclocked ? 2 : 0) + (trapped ? 4 : 0) + (researching ? 8 : 0);
          const hpFrac = S.clampNum((hpArr ? hpArr[idx] : maxLabHp) / maxLabHp, 0, 0.99);
          const o = labCount << 2;
          S.labData[o]     = lx * cellSize;
          S.labData[o + 1] = viewH - ly * cellSize;
          S.labData[o + 2] = colSlot + flags * 64.0 + hpFrac;
          S.labData[o + 3] = (idx * 0.37) % 6.283185;
          labCount++;
        }
      }
    }

    // Neutral/abandoned turrets, watchtowers, and decoys still render as weathered ruined entities
    if (S.world.neutralCells && S.world.neutralCells.size > 0 && bkArr) {
      for (const idx of S.world.neutralCells) {
        const k = bkArr[idx];
        if (k === 6 && S.turretData && turretCount < S.MAX_TURRETS) {
          const nx = (idx % wCols) + 0.5, ny = ((idx / wCols) | 0) + 0.5;
          const hpFrac = S.clampNum((hpArr ? hpArr[idx] : maxTurretHp) / maxTurretHp, 0, 0.99);
          const o = turretCount << 2;
          S.turretData[o]     = nx * cellSize;
          S.turretData[o + 1] = viewH - ny * cellSize;
          S.turretData[o + 2] = neutralSlot + ((idx * 13) & 127) * 64.0 + hpFrac;
          S.turretData[o + 3] = (idx & 255);
          turretCount++;
        } else if (k === 7 && S.watchtowerData && watchtowerCount < S.MAX_WATCHTOWERS) {
          const nx = (idx % wCols) + 0.5, ny = ((idx / wCols) | 0) + 0.5;
          const hpFrac = S.clampNum((hpArr ? hpArr[idx] : maxWatchHp) / maxWatchHp, 0, 0.99);
          const o = watchtowerCount << 2;
          S.watchtowerData[o]     = nx * cellSize;
          S.watchtowerData[o + 1] = viewH - ny * cellSize;
          S.watchtowerData[o + 2] = neutralSlot + hpFrac;
          S.watchtowerData[o + 3] = (idx * 0.6180339) % 6.283185;
          watchtowerCount++;
        } else if (k === 9 && S.decoyData && decoyCount < S.MAX_DECOYS) {
          const nx = (idx % wCols) + 0.5, ny = ((idx / wCols) | 0) + 0.5;
          const hpFrac = S.clampNum((hpArr ? hpArr[idx] : maxDecoyHp) / maxDecoyHp, 0, 0.99);
          const o = decoyCount << 2;
          S.decoyData[o]     = nx * cellSize;
          S.decoyData[o + 1] = viewH - ny * cellSize;
          S.decoyData[o + 2] = neutralSlot + hpFrac;
          S.decoyData[o + 3] = -1.0;
          decoyCount++;
        } else if (k === 11 && S.sporeEmitterData && sporeEmitterCount < S.MAX_SPORE_EMITTERS) {
          const nx = (idx % wCols) + 0.5, ny = ((idx / wCols) | 0) + 0.5;
          const hpFrac = S.clampNum((hpArr ? hpArr[idx] : maxSporeEmitterHp) / maxSporeEmitterHp, 0, 0.99);
          const o = sporeEmitterCount << 2;
          S.sporeEmitterData[o]     = nx * cellSize;
          S.sporeEmitterData[o + 1] = viewH - ny * cellSize;
          S.sporeEmitterData[o + 2] = neutralSlot + hpFrac;
          S.sporeEmitterData[o + 3] = -1.0;
          sporeEmitterCount++;
        }
      }
    }

    // Forward-deployed field structures (acid mortars)
    if (S.mortarData && S.world.fieldMortars && S.world.fieldMortars.length > 0) {
      const fs = S.world.fieldMortars;
      for (let i = 0; i < fs.length && mortarCount < S.MAX_MORTARS; i++) {
        const m = fs[i];
        if (m.kind !== 'mortar' || m.hp <= 0) continue;
        const o = mortarCount << 2;
        const colSlot = (m.ownerColIdx >= 0 ? m.ownerColIdx : 0) % S.MAX_COLONIES;
        const hpFrac = S.clampNum(m.hp / Math.max(1, m.maxHp), 0, 0.99);
        const chargeFrac = S.clampNum(1.0 - (m.cd || 0) / mortarCdMax, 0, 1.0);
        S.mortarData[o]     = m.x * cellSize;
        S.mortarData[o + 1] = viewH - m.y * cellSize;
        S.mortarData[o + 2] = colSlot + hpFrac;
        S.mortarData[o + 3] = chargeFrac;
        mortarCount++;
      }
    }

    // Spore clouds (smoke_spore): soft world-space puffs (local circles, not ink).
    if (S.sporeCloudData && S.world.sporeClouds && S.world.sporeClouds.length > 0) {
      const cls = S.world.sporeClouds;
      const cloudLifeMax = Math.max(0.1, stCfg.cloudLifeSec || 8.0);
      for (let i = 0; i < cls.length && sporeCloudCount < S.MAX_SPORE_CLOUDS; i++) {
        const c = cls[i];
        const lifeFrac = S.clampNum(c.life / cloudLifeMax, 0, 0.99);
        const o = sporeCloudCount << 2;
        S.sporeCloudData[o]     = c.x * cellSize;
        S.sporeCloudData[o + 1] = viewH - c.y * cellSize;
        S.sporeCloudData[o + 2] = Math.max(1, c.r * cellSize) + lifeFrac;
        S.sporeCloudData[o + 3] = c.seed || 0;
        sporeCloudCount++;
      }
    }

    return {
      antCount, foodCount, spawnerCount, farmCount, seedCount, healBeamCount, acidProjCount,
      turretCount, watchtowerCount, decoyCount, labCount, mortarCount, sporeEmitterCount, sporeCloudCount,
      farmLinkCount
    };
  }

  function draw() {
    const _tDraw0 = performance.now();
    const _wallsStart = S._perf.wallsMs;
    const _ovStart = S._perf.overlayPackMs;
    if (Math.max(1, Math.round(S.CFG.pixelSize * S.size.ratio)) !== S.size.cell) resizeFieldTexture();

    let trailCount = 0;
    for (const t of trails) {
      if (trailCount >= S.MAX_TRAILS || t.weight <= 0.01) continue;
      const o = trailCount * 3;
      S.trailData[o] = t.x;
      S.trailData[o + 1] = t.y;
      S.trailData[o + 2] = t.weight;
      trailCount++;
    }
    let rippleCount = 0;
    for (let i = S.ripples.length - 1; i >= 0 && rippleCount < S.MAX_RIPPLES; i--) {
      const rp = S.ripples[i];
      const o = rippleCount << 2;
      S.rippleData[o] = rp.x;
      S.rippleData[o + 1] = rp.y;
      S.rippleData[o + 2] = rp.age;
      S.rippleData[o + 3] = rp.strength;
      rippleCount++;
    }

    // FEATURE 4a: pack raid pulse rings for the field shader (uRaidRing).
    // One expanding ring in the raid target's color from each raider's nest.
    raidRingCount = 0;
    for (let ci = 0; ci < S.colonies.length; ci++) {
      const col = S.colonies[ci];
      const rs = col.raidState;
      if (!rs) continue;
      const tgt = S.findLivingColonyById(rs.targetId);
      if (!tgt) continue;
      const o = raidRingCount << 2;
      const [nux, nuy] = toUv(col.home.x * S.world.cellSize, S.size.h - col.home.y * S.world.cellSize);
      S.raidRingData[o] = nux;
      S.raidRingData[o + 1] = nuy;
      S.raidRingData[o + 2] = tgt.index;
      const period = Math.max(1.5, S.CFG.sim.raidRingPeriod || 3.2);
      S.raidRingData[o + 3] = ((S.anim.time % period) / period);
      raidRingCount++;
      if (raidRingCount >= S.MAX_COLONIES) break;
    }

    const introT = S.CFG.intro ? S.smoothstep(S.anim.reveal) : 1;

    // Upload dirty walls & rebuild deflection/wake field before Pass 1 uses it.
    // User-drawn walls rebuild immediately; rapid ant-wall churn throttles purely-visual smoke deflection texture to every 3 frames.
    const hadUserWallDirty = S.wallDirty;
    if (hadUserWallDirty) S.uploadWallTex();
    if (S.wallFlowDirty && (hadUserWallDirty || (S.frameCount - (S._lastWallFlowFrame || -999)) >= 3)) {
      S._lastWallFlowFrame = S.frameCount;
      S.rebuildWallFlow();
    }

    // Pass 1: field -> low-res RGBA8 texture
    S.gl.disable(S.gl.BLEND);
    S.gl.bindVertexArray(S.vao);
    S.gl.bindFramebuffer(S.gl.FRAMEBUFFER, S.fbo);
    S.gl.viewport(0, 0, S.size.cols, S.size.rows);
    S.gl.useProgram(S.fieldProg.program);
    const fu = S.fieldProg.uniforms;
    S.gl.uniform2f(fu.uResolution, S.size.w, S.size.h);
    S.gl.uniform1f(fu.uCell, S.size.cellCss);
    S.gl.uniform3f(fu.uCam, cam.x, cam.y, cam.zoom);
    S.gl.uniform1f(fu.uTime, S.anim.time);
    S.gl.uniform1f(fu.uWaveSpeed, S.CFG.waveSpeed);
    S.gl.uniform1f(fu.uWaveFrequency, S.CFG.waveFrequency);
    S.gl.uniform1f(fu.uWaveAmplitude, S.CFG.waveAmplitude);
    S.gl.uniform1f(fu.uScale, S.CFG.scale);
    S.gl.uniform1f(fu.uContrast, S.CFG.contrast);
    S.gl.uniform1f(fu.uBrightness, S.CFG.brightness);
    S.gl.uniform1i(fu.uEffect, S.EFFECTS[S.CFG.mouseEffect] ?? 3);
    S.gl.uniform1f(fu.uRadius, S.CFG.mouseRadius);
    S.gl.uniform1f(fu.uStrength, S.CFG.mouseStrength);
    S.gl.uniform1i(fu.uTrailCount, trailCount);
    if (trailCount > 0) S.gl.uniform3fv(fu.uTrail, S.trailData.subarray(0, trailCount * 3));
    S.gl.uniform1i(fu.uRippleCount, rippleCount);
    if (rippleCount > 0) S.gl.uniform4fv(fu.uRipples, S.rippleData.subarray(0, rippleCount * 4));
    // FEATURE 4a: raid pulse rings (raider nest xy, target colony idx, phase)
    S.gl.uniform1i(fu.uRaidRingCount, raidRingCount);
    if (raidRingCount > 0) S.gl.uniform4fv(fu.uRaidRing, S.raidRingData.subarray(0, raidRingCount * 4));
    S.gl.uniform1f(fu.uIntro, introT);
    S.gl.uniform1f(fu.uReach, 0.5 * Math.hypot(S.size.w / S.size.h, 1) + 0.45);
    S.gl.activeTexture(S.gl.TEXTURE2);
    S.gl.bindTexture(S.gl.TEXTURE_2D, S.inkTex);
    S.gl.uniform1i(fu.uInk, 2);
    S.gl.uniform1f(fu.uInkGain, S.CFG.drawSmokeGain);
    S.gl.activeTexture(S.gl.TEXTURE4);
    S.gl.bindTexture(S.gl.TEXTURE_2D, S.wallFlowTex);
    S.gl.uniform1i(fu.uWallFlowTex, 4);
    S.gl.uniform1f(fu.uWallFlow, S.CFG.sim.wallFlow);
    S.gl.uniform1f(fu.uWallFadeFloor, S.CFG.sim.wallFadeFloor);
    S.gl.uniform1i(fu.uHasWalls, (S.hasWalls || S.antWallCount > 0) ? 1 : 0);
    // FEATURE 4a: raid ring tint source (colony colors, packed by packOverlayUniforms)
    S.gl.uniform3fv(fu.uAntColors, S.antColorData);
    S.gl.drawArrays(S.gl.TRIANGLES, 0, 3);
    S._perf.glDrawCalls++;

    // Pass 2: Bayer-dithered smoke to screen
    S.gl.bindFramebuffer(S.gl.FRAMEBUFFER, null);
    S.gl.viewport(0, 0, S.canvas.width, S.canvas.height);
    S.gl.useProgram(S.ditherProg.program);
    const du = S.ditherProg.uniforms;
    S.gl.activeTexture(S.gl.TEXTURE0);
    S.gl.bindTexture(S.gl.TEXTURE_2D, S.fieldTex);
    S.gl.uniform1i(du.uField, 0);
    S.gl.uniform2i(du.uFieldSize, S.size.cols, S.size.rows);
    S.gl.uniform1f(du.uCellDevice, S.size.cell);
    S.gl.uniform1f(du.uColorNum, S.CFG.colorNum);
    S.gl.uniform3fv(du.uWave, S.parseColor(S.CFG.waveColor));
    S.gl.uniform3fv(du.uBackground, S.parseColor(S.CFG.backgroundColor));
    const palArr = Array.isArray(S.CFG.palette) ? S.CFG.palette : null;
    const palLen = palArr ? Math.min(8, palArr.length) : 0;
    for (let i = 0; i < palLen; i++) S.paletteData.set(S.parseColor(palArr[i]), i * 3);
    S.gl.uniform3fv(du.uPalette, S.paletteData);
    S.gl.uniform1i(du.uPaletteCount, palLen > 1 ? palLen : 1);
    S.gl.drawArrays(S.gl.TRIANGLES, 0, 3);
    S._perf.glDrawCalls++;

    // Pass 2b: solid user-drawn walls (never drift)
    if (S.hasWalls) {
      S.gl.enable(S.gl.BLEND);
      S.gl.blendFunc(S.gl.SRC_ALPHA, S.gl.ONE_MINUS_SRC_ALPHA);
      S.gl.useProgram(S.wallProg.program);
      const wu = S.wallProg.uniforms;
      S.gl.uniform2f(wu.uResolution, S.size.w, S.size.h);
      S.gl.uniform1f(wu.uCellDevice, S.size.cell);
      S.gl.uniform1f(wu.uCellCss, S.size.cellCss);
      S.gl.uniform3f(wu.uCam, cam.x, cam.y, cam.zoom);
      S.gl.activeTexture(S.gl.TEXTURE3);
      S.gl.bindTexture(S.gl.TEXTURE_2D, S.wallTex);
      S.gl.uniform1i(wu.uWall, 3);
      S.gl.uniform3fv(wu.uWallTints, S.antColorData);
      S.gl.drawArrays(S.gl.TRIANGLES, 0, 3);
      S._perf.glDrawCalls++;
    }

    // Pack ants/food & colony colors before nest pass so newly placed colonies render immediately
    const _tOv0 = performance.now();
    const {
      antCount, foodCount, spawnerCount, farmCount, seedCount, healBeamCount, acidProjCount,
      turretCount, watchtowerCount, decoyCount, labCount, mortarCount, sporeEmitterCount, sporeCloudCount,
      farmLinkCount
    } = packOverlayUniforms();
    S._perf.overlayPackMs += performance.now() - _tOv0;

    // Pass 3a+3b: render colony blocks, nest mounds, food, and ants into low-res dither-cell FBO
    // (size.cols x size.rows — 36x to 144x fewer fragments than full-res screen, pixel-identical
    // because NEST_FS and OVERLAY_FS quantize every fragment to the dither cell grid).
    if (S.blockTexDirty) S.uploadBlockTex();
    let nestCount = 0;
    let hubCount = 0;
    const bkRender = S.world.blockKind;
    for (let ci = 0; ci < S.colonies.length && ci < S.MAX_COLONIES; ci++) {
      const col = S.colonies[ci];
      const o = nestCount << 2;
      S.nestData[o]     = col.home.x * S.world.cellSize;
      S.nestData[o + 1] = S.size.h - col.home.y * S.world.cellSize;
      S.nestData[o + 2] = ci;
      const nestRefPop = (S.CFG.sim.maxAntsPerColony > 0 && Number.isFinite(S.CFG.sim.maxAntsPerColony)) ? S.CFG.sim.maxAntsPerColony : 320;
      S.nestData[o + 3] = S.clampNum(col.ants.length / nestRefPop, 0, 1);
      const nmo = nestCount * 3;
      S.nestMetaData[nmo]     = S.clampNum(col.aggression || 0, 0, 1);
      S.nestMetaData[nmo + 1] = col._alliedWithBoss ? 1.0 : 0.0;
      S.nestMetaData[nmo + 2] = S.dominantTacticIdx(col);
      nestCount++;
      if (bkRender) {
        if (col._renderHubVer !== S._blockGridVer || col._renderHubCols !== S.world.cols) {
          let rPts = null;
          const wCols = S.world.cols;
          for (const idx of col.blockCells) {
            if (bkRender[idx] === 3) {
              if (!rPts) rPts = [];
              rPts.push({ x: (idx % wCols) + 0.5, y: ((idx / wCols) | 0) + 0.5 });
            }
          }
          col._renderHubPts = rPts;
          col._renderHubVer = S._blockGridVer;
          col._renderHubCols = wCols;
        }
        const rHubs = col._renderHubPts;
        if (rHubs) {
          for (let hi = 0; hi < rHubs.length && hubCount < S.MAX_HUBS_UNIFORM; hi++) {
            const hPt = rHubs[hi];
            const ho = hubCount << 2;
            S.hubData[ho]     = hPt.x * S.world.cellSize;
            S.hubData[ho + 1] = S.size.h - hPt.y * S.world.cellSize;
            S.hubData[ho + 2] = ci;
            S.hubData[ho + 3] = 1.0;
            hubCount++;
          }
        }
      }
    }
    S.gl.bindFramebuffer(S.gl.FRAMEBUFFER, S.overlayFbo);
    S.gl.viewport(0, 0, S.size.cols, S.size.rows);
    S.gl.clearColor(0, 0, 0, 0);
    S.gl.clear(S.gl.COLOR_BUFFER_BIT);
    S.gl.enable(S.gl.BLEND);
    S.gl.blendFunc(S.gl.SRC_ALPHA, S.gl.ONE_MINUS_SRC_ALPHA);

    S.gl.useProgram(S.nestProg.program);
    const nu = S.nestProg.uniforms;
    S.gl.uniform2f(nu.uResolution, S.size.w, S.size.h);
    S.gl.uniform1f(nu.uCellDevice, 1.0);
    S.gl.uniform1f(nu.uCellCss, S.size.cellCss);
    S.gl.uniform3f(nu.uCam, cam.x, cam.y, cam.zoom);
    const selAntObj = S.getSelectedAntRef();
    if (selAntObj && !selAntObj.ant._dead) {
      S.gl.uniform3f(nu.uSelAnt, selAntObj.ant.x * S.world.cellSize, S.size.h - selAntObj.ant.y * S.world.cellSize, 1.0);
    } else {
      S.gl.uniform3f(nu.uSelAnt, 0.0, 0.0, 0.0);
    }
    S.gl.uniform1i(nu.uNestCount, nestCount);
    if (nestCount > 0) {
      S.gl.uniform4fv(nu.uNests, S.nestData.subarray(0, nestCount * 4));
      S.gl.uniform3fv(nu.uNestMeta, S.nestMetaData.subarray(0, nestCount * 3));
    }
    S.gl.uniform1i(nu.uHoverColony, S.getHoveredColonyIndex());
    S.gl.uniform1i(nu.uHubCount, hubCount);
    if (hubCount > 0) S.gl.uniform4fv(nu.uHubs, S.hubData.subarray(0, hubCount * 4));
    S.gl.uniform3fv(nu.uAntColors, S.antColorData);
    S.gl.activeTexture(S.gl.TEXTURE5);
    S.gl.bindTexture(S.gl.TEXTURE_2D, S.blockTex);
    S.gl.uniform1i(nu.uBlockTex, 5);
    S.gl.activeTexture(S.gl.TEXTURE6);
    S.gl.bindTexture(S.gl.TEXTURE_2D, S.pherMapTex);
    S.gl.uniform1i(nu.uPherVis, 6);
    S.gl.uniform2f(nu.uWorldSpan, S.world.cols * S.world.cellSize, S.world.rows * S.world.cellSize);
    S.gl.uniform1f(nu.uTime, S.anim.time);
    S.gl.uniform2i(nu.uWorldGrid, S.world.cols, S.world.rows);
    S.gl.uniform1f(nu.uSimCellSize, S.world.cellSize);
    S.gl.drawArrays(S.gl.TRIANGLES, 0, 3);
    S._perf.glDrawCalls++;

    // Pass 3b-0: farm-network veins (myco_farmnet), split out of OVERLAY_FS for mobile uniform budget
    if (S.farmLinkProg && farmLinkCount > 0) {
      S.gl.useProgram(S.farmLinkProg.program);
      const flu = S.farmLinkProg.uniforms;
      S.gl.uniform2f(flu.uResolution, S.size.w, S.size.h);
      S.gl.uniform1f(flu.uCellDevice, 1.0);
      S.gl.uniform1f(flu.uCellCss, S.size.cellCss);
      S.gl.uniform3f(flu.uCam, cam.x, cam.y, cam.zoom);
      S.gl.uniform1i(flu.uFarmLinkCount, farmLinkCount);
      S.gl.uniform4fv(flu.uFarmLinks, S.farmLinkData.subarray(0, farmLinkCount * 4));
      S.gl.uniform1f(flu.uTime, S.anim.time);
      S.gl.drawArrays(S.gl.TRIANGLES, 0, 3);
      S._perf.glDrawCalls++;
    }

    // Pass 3b-1: spawners + farms + food overlay (quantized to dither grid) into overlayFbo
    if (foodCount > 0 || spawnerCount > 0 || farmCount > 0) {
      S.gl.useProgram(S.overlayProg.program);
      const ou = S.overlayProg.uniforms;
      S.gl.uniform2f(ou.uResolution, S.size.w, S.size.h);
      S.gl.uniform1f(ou.uCellDevice, 1.0);
      S.gl.uniform1f(ou.uCellCss, S.size.cellCss);
      S.gl.uniform3f(ou.uCam, cam.x, cam.y, cam.zoom);
      S.gl.uniform1i(ou.uFoodCount, foodCount);
      if (foodCount > 0) S.gl.uniform4fv(ou.uFoods, S.foodData.subarray(0, foodCount * 4));
      S.gl.uniform3fv(ou.uFoodColor, S.parseColor(S.CFG.sim.foodColor));
      S.gl.uniform1i(ou.uSpawnerCount, spawnerCount);
      if (spawnerCount > 0) S.gl.uniform4fv(ou.uSpawners, S.spawnerData.subarray(0, spawnerCount * 4));
      S.gl.uniform1i(ou.uFarmCount, farmCount);
      if (farmCount > 0) {
        S.gl.uniform4fv(ou.uFarms, S.farmData.subarray(0, farmCount * 4));
        S.gl.uniform4fv(ou.uFarmMeta, S.farmMetaData.subarray(0, farmCount * 4));
      }
      S.gl.uniform3fv(ou.uAntColors, S.antColorData);
      S.gl.uniform1f(ou.uTime, S.anim.time);
      S.gl.drawArrays(S.gl.TRIANGLES, 0, 3);
      S._perf.glDrawCalls++;
    }

    // Pass 3b-1b: distinct non-wall building entities (turrets, watchtowers, decoys, research labs, acid mortars)
    if (S.structProg && (turretCount > 0 || watchtowerCount > 0 || decoyCount > 0 || labCount > 0 || mortarCount > 0)) {
      S.gl.useProgram(S.structProg.program);
      const stu = S.structProg.uniforms;
      S.gl.uniform2f(stu.uResolution, S.size.w, S.size.h);
      S.gl.uniform1f(stu.uCellDevice, 1.0);
      S.gl.uniform1f(stu.uCellCss, S.size.cellCss);
      S.gl.uniform3f(stu.uCam, cam.x, cam.y, cam.zoom);
      S.gl.uniform1f(stu.uTime, S.anim.time);
      S.gl.uniform3fv(stu.uAntColors, S.antColorData);
      S.gl.uniform1i(stu.uTurretCount, turretCount);
      if (turretCount > 0) S.gl.uniform4fv(stu.uTurrets, S.turretData.subarray(0, turretCount * 4));
      S.gl.uniform1i(stu.uWatchtowerCount, watchtowerCount);
      if (watchtowerCount > 0) S.gl.uniform4fv(stu.uWatchtowers, S.watchtowerData.subarray(0, watchtowerCount * 4));
      S.gl.uniform1i(stu.uDecoyCount, decoyCount);
      if (decoyCount > 0) S.gl.uniform4fv(stu.uDecoys, S.decoyData.subarray(0, decoyCount * 4));
      S.gl.uniform1i(stu.uLabCount, labCount);
      if (labCount > 0) S.gl.uniform4fv(stu.uLabs, S.labData.subarray(0, labCount * 4));
      S.gl.uniform1i(stu.uMortarCount, mortarCount);
      if (mortarCount > 0) S.gl.uniform4fv(stu.uMortars, S.mortarData.subarray(0, mortarCount * 4));
      S.gl.drawArrays(S.gl.TRIANGLES, 0, 3);
      S._perf.glDrawCalls++;
    }

    // Pass 3b-1c: spore emitters + spore clouds (smoke_spore), split out of STRUCT_FS for mobile uniform budget
    if (S.sporeProg && (sporeEmitterCount > 0 || sporeCloudCount > 0)) {
      S.gl.useProgram(S.sporeProg.program);
      const spu = S.sporeProg.uniforms;
      S.gl.uniform2f(spu.uResolution, S.size.w, S.size.h);
      S.gl.uniform1f(spu.uCellDevice, 1.0);
      S.gl.uniform1f(spu.uCellCss, S.size.cellCss);
      S.gl.uniform3f(spu.uCam, cam.x, cam.y, cam.zoom);
      S.gl.uniform1f(spu.uTime, S.anim.time);
      S.gl.uniform3fv(spu.uAntColors, S.antColorData);
      S.gl.uniform1i(spu.uSporeEmitterCount, sporeEmitterCount);
      if (sporeEmitterCount > 0) S.gl.uniform4fv(spu.uSporeEmitters, S.sporeEmitterData.subarray(0, sporeEmitterCount * 4));
      S.gl.uniform1i(spu.uSporeCloudCount, sporeCloudCount);
      if (sporeCloudCount > 0) S.gl.uniform4fv(spu.uSporeClouds, S.sporeCloudData.subarray(0, sporeCloudCount * 4));
      S.gl.drawArrays(S.gl.TRIANGLES, 0, 3);
      S._perf.glDrawCalls++;
    }

    // Pass 3b-1d: tech-hover highlight rings (drawn on top of structures; split out of NEST_FS for mobile uniform budget)
    {
      const ht = S._hoverTechCells;
      const n = ht ? Math.min(ht.length, 128) : 0;
      if (S.hoverProg && n > 0) {
        const wCols = S.world.cols;
        for (let i = 0; i < n; i++) {
          const idx = ht[i];
          S._hoverTechData[i * 2] = (idx % wCols) + 0.5;
          S._hoverTechData[i * 2 + 1] = ((idx / wCols) | 0) + 0.5;
        }
        if ((n & 1) === 1) {
          S._hoverTechData[n * 2] = 0;
          S._hoverTechData[n * 2 + 1] = 0;
        }
        const vec4Count = (n + 1) >> 1;
        S.gl.useProgram(S.hoverProg.program);
        const hu = S.hoverProg.uniforms;
        S.gl.uniform2f(hu.uResolution, S.size.w, S.size.h);
        S.gl.uniform1f(hu.uCellDevice, 1.0);
        S.gl.uniform1f(hu.uCellCss, S.size.cellCss);
        S.gl.uniform3f(hu.uCam, cam.x, cam.y, cam.zoom);
        S.gl.uniform1f(hu.uTime, S.anim.time);
        S.gl.uniform1f(hu.uSimCellSize, S.world.cellSize);
        S.gl.uniform1i(hu.uHoverTechCount, n);
        S.gl.uniform4fv(hu.uHoverTechCells, S._hoverTechData.subarray(0, vec4Count * 4));
        S.gl.drawArrays(S.gl.TRIANGLES, 0, 3);
        S._perf.glDrawCalls++;
      }
    }

    // Pass 3b-2: loose seeds + healer beams + acid projectiles/splats into overlayFbo
    if (seedCount > 0 || healBeamCount > 0 || acidProjCount > 0) {
      S.gl.useProgram(S.vfxProg.program);
      const vu = S.vfxProg.uniforms;
      S.gl.uniform2f(vu.uResolution, S.size.w, S.size.h);
      S.gl.uniform1f(vu.uCellDevice, 1.0);
      S.gl.uniform1f(vu.uCellCss, S.size.cellCss);
      S.gl.uniform3f(vu.uCam, cam.x, cam.y, cam.zoom);
      S.gl.uniform1i(vu.uSeedCount, seedCount);
      if (seedCount > 0) S.gl.uniform4fv(vu.uSeeds, S.seedData.subarray(0, seedCount * 4));
      S.gl.uniform1i(vu.uHealBeamCount, healBeamCount);
      if (healBeamCount > 0) S.gl.uniform4fv(vu.uHealBeams, S.healBeamData.subarray(0, healBeamCount * 4));
      S.gl.uniform1i(vu.uAcidProjCount, acidProjCount);
      if (acidProjCount > 0) S.gl.uniform4fv(vu.uAcidProjs, S.acidProjData.subarray(0, acidProjCount * 4));
      S.gl.uniform1f(vu.uTime, S.anim.time);
      S.gl.drawArrays(S.gl.TRIANGLES, 0, 3);
      S._perf.glDrawCalls++;
    }

    // Pass 3b2: instanced ant overlay into overlayFbo (uncapped; every sim-active ant renders)
    if (antCount > 0) {
      S.gl.useProgram(S.antProg.program);
      const au = S.antProg.uniforms;
      S.gl.uniform2f(au.uResolution, S.size.w, S.size.h);
      S.gl.uniform2i(au.uFieldSize, S.size.cols, S.size.rows);
      S.gl.uniform1f(au.uCellDevice, 1.0);
      S.gl.uniform1f(au.uCellCss, S.size.cellCss);
      S.gl.uniform3f(au.uCam, cam.x, cam.y, cam.zoom);
      S.gl.uniform1f(au.uTime, S.anim.time);
      S.gl.uniform1f(au.uAntOpacity, S.clampNum(S.CFG.sim.antOpacity, 0, 1));
      S.gl.uniform3fv(au.uAntColors, S.antColorData);
      S.gl.bindVertexArray(S.antVao);
      S.gl.bindBuffer(S.gl.ARRAY_BUFFER, S.antInstVbo);
      const uploadBytes = antCount * 16;
      if (uploadBytes > antInstVboBytes) {
        antInstVboBytes = antData.byteLength;
        S.gl.bufferData(S.gl.ARRAY_BUFFER, antInstVboBytes, S.gl.STREAM_DRAW);
      }
      S.gl.bufferSubData(S.gl.ARRAY_BUFFER, 0, antData.subarray(0, antCount * 4));
      S.gl.drawArraysInstanced(S.gl.TRIANGLE_STRIP, 0, 4, antCount);
      S.gl.bindVertexArray(S.vao);
      S._perf.glDrawCalls++;
    }

    // Pass 3b3: giant black glitch-effect boss spider + mini-bosses (only runs when active)
    if (S.bossState.boss || S.bossState.minis.length > 0) {
      const b = S.bossState.boss;
      const cellSize = S.world.cellSize;
      S.gl.useProgram(S.spiderProg.program);
      const su = S.spiderProg.uniforms;
      S.gl.uniform2f(su.uResolution, S.size.w, S.size.h);
      S.gl.uniform1f(su.uCellDevice, 1.0);
      S.gl.uniform1f(su.uCellCss, S.size.cellCss);
      S.gl.uniform3f(su.uCam, cam.x, cam.y, cam.zoom);
      S.gl.uniform1f(su.uTime, S.anim.time);
      if (b && b.hp > 0) {
        S.gl.uniform4f(su.uBossPos, b.x * cellSize, S.size.h - b.y * cellSize, -b.a, 1.0);
        S.gl.uniform4f(su.uBossState, S.clampNum(b.hp / Math.max(1, b.maxHp), 0, 1), b.walkPhase, b.provoked ? 1.0 : 0.0, b.glitchBoost || 0.0);
        const stompFrac = b.stompFxTimer > 0 ? S.clampNum(1.0 - b.stompFxTimer / 0.65, 0.02, 1.0) : 0.0;
        const bStateNum = b.biteState === 'windup' ? 1.0 : (b.biteState === 'strike' ? 2.0 : 0.0);
        const biteFrac = b.biteFxTimer > 0 ? S.clampNum(1.0 - b.biteFxTimer / 0.45, 0.02, 1.0) : 0.0;
        const bs = S.bossStats(b);
        if (su.uBossScale !== undefined && su.uBossScale !== null) S.gl.uniform1f(su.uBossScale, bs.scale || b.scale || 1.0);
        S.gl.uniform4f(su.uBossStomp, stompFrac, bs.stompR * cellSize, bStateNum, biteFrac);
        S.gl.uniform4f(su.uBossBite, -b.biteAngle, bs.biteR * cellSize, 0.0, 0.0);
      } else {
        if (su.uBossScale !== undefined && su.uBossScale !== null) S.gl.uniform1f(su.uBossScale, 0.0);
        S.gl.uniform4f(su.uBossPos, 0, 0, 0, 0);
        S.gl.uniform4f(su.uBossState, 0, 0, 0, 0);
        S.gl.uniform4f(su.uBossStomp, 0, 0, 0, 0);
        S.gl.uniform4f(su.uBossBite, 0, 0, 0, 0);
      }
      let mCount = 0;
      for (let mi = 0; mi < S.bossState.minis.length && mCount < S.MAX_MINI_BOSSES; mi++) {
        const mb = S.bossState.minis[mi];
        if (mb.hp <= 0) continue;
        const mo = mCount << 2;
        S.miniBossData[mo]     = mb.x * cellSize;
        S.miniBossData[mo + 1] = S.size.h - mb.y * cellSize;
        S.miniBossData[mo + 2] = -mb.a;
        S.miniBossData[mo + 3] = S.clampNum(mb.hp / Math.max(1, mb.maxHp), 0, 1);
        mCount++;
      }
      S.gl.uniform4fv(su.uMinis, S.miniBossData);
      S.gl.uniform1i(su.uMiniCount, mCount);
      S.gl.drawArrays(S.gl.TRIANGLES, 0, 3);
      S._perf.glDrawCalls++;
    }

    // Pass 3c: composite low-res overlayFbo to full-res screen via single texelFetch
    S.gl.bindFramebuffer(S.gl.FRAMEBUFFER, null);
    S.gl.viewport(0, 0, S.canvas.width, S.canvas.height);
    S.gl.useProgram(S.blitProg.program);
    const bu = S.blitProg.uniforms;
    S.gl.activeTexture(S.gl.TEXTURE6);
    S.gl.bindTexture(S.gl.TEXTURE_2D, S.overlayTex);
    S.gl.uniform1i(bu.uOverlay, 6);
    S.gl.uniform2i(bu.uFieldSize, S.size.cols, S.size.rows);
    S.gl.uniform1f(bu.uCellDevice, S.size.cell);
    // Alpha-blend the overlay onto the opaque screen so partial-alpha content
    // (ants at reduced opacity, veins) composites correctly instead of being
    // discarded. Empty cells (alpha ~0) are dropped by the blit shader.
    S.gl.enable(S.gl.BLEND);
    S.gl.blendFunc(S.gl.SRC_ALPHA, S.gl.ONE_MINUS_SRC_ALPHA);
    S.gl.drawArrays(S.gl.TRIANGLES, 0, 3);
    S._perf.glDrawCalls++;
    S.gl.disable(S.gl.BLEND);
    const _drawDt = performance.now() - _tDraw0;
    S._perf.drawMs += _drawDt;
    const _gpuDt = _drawDt - (S._perf.wallsMs - _wallsStart) - (S._perf.overlayPackMs - _ovStart);
    if (_gpuDt > 0) S._perf.gpuDrawMs += _gpuDt;
  }
  S.draw = draw;

  S.painting = false;
  S.inkDirty = false;

  // --------------------------------------------------- bottom-left perf tracker
  const PERF_STORAGE_KEY = 'antsWorld.perfTrackerOpen';
  const perfTrackerEl = document.getElementById('perf-tracker');
  const perfToggleBtn = document.getElementById('perf-toggle');
  const perfStatusBadgeEl = document.getElementById('perf-status-badge');
  const perfSpeedValEl = document.getElementById('perf-speed-val');
  const perfSpeedFillEl = document.getElementById('perf-speed-fill');
  const perfFrameMetaEl = document.getElementById('perf-frame-meta');
  const perfCapMetaEl = document.getElementById('perf-cap-meta');
  const perfTotalMsEl = document.getElementById('perf-total-ms');
  const perfRowsEl = document.getElementById('perf-rows');

  const PERF_SUBSYSTEM_COLORS = {
    antMove: '#e3256b',
    warCluster: '#ff7a2e',
    warTarget: '#ff5577',
    warSetup: '#f5c542',
    pheromones: '#b96bff',
    advectInk: '#42d4f5',
    draw: '#52e07c',
    wallsBlocks: '#8aa4bf',
    other: '#a87d99'
  };

  function readPerfTrackerPref() {
    try {
      return window.localStorage.getItem(PERF_STORAGE_KEY) === '1';
    } catch (_) {
      return false;
    }
  }
  S.readPerfTrackerPref = readPerfTrackerPref;
  function writePerfTrackerPref(open) {
    try {
      window.localStorage.setItem(PERF_STORAGE_KEY, open ? '1' : '0');
    } catch (_) { /* ignore storage errors */ }
  }

  const perfUi = {
    open: false
  };
  S.perfUi = perfUi;
  const ptWin = {
    active: false,
    startWall: 0,
    startSim: 0,
    lastTargetSpeed: S.CFG.sim.simSpeed,
    frames: 0,
    frameMs: 0,
    antMoveMs: 0,
    combatMs: 0,
    warClusterMs: 0,
    warTargetMs: 0,
    pherDiffuseMs: 0,
    pherMapMs: 0,
    pherUploadMs: 0,
    inkOnlyMs: 0,
    overlayPackMs: 0,
    gpuDrawMs: 0,
    wallsMs: 0,
    blockDamageMs: 0,
    updateSmokeCacheMs: 0
  };
  S.ptWin = ptWin;
  const perfSnap = {
    hasData: false,
    targetSimSpeed: S.CFG.sim.simSpeed,
    achievedSimSpeed: 0,
    speedRatio: 1,
    speedPct: 0,
    capped: false,
    fps: 0,
    frameMs: 0,
    windowFrames: 0,
    windowWallSec: 0,
    windowSimSec: 0,
    antCount: 0,
    subsystems: [],
    top: []
  };
  S.perfSnap = perfSnap;

  function resetPtWin(nowPerf, simNow, targetSpd) {
    ptWin.active = true;
    ptWin.startWall = nowPerf;
    ptWin.startSim = simNow;
    ptWin.lastTargetSpeed = targetSpd;
    ptWin.frames = 0;
    ptWin.frameMs = 0;
    ptWin.antMoveMs = 0;
    ptWin.combatMs = 0;
    ptWin.warClusterMs = 0;
    ptWin.warTargetMs = 0;
    ptWin.pherDiffuseMs = 0;
    ptWin.pherMapMs = 0;
    ptWin.pherUploadMs = 0;
    ptWin.inkOnlyMs = 0;
    ptWin.overlayPackMs = 0;
    ptWin.gpuDrawMs = 0;
    ptWin.wallsMs = 0;
    ptWin.blockDamageMs = 0;
    ptWin.updateSmokeCacheMs = 0;
  }

  function flushPerfTrackerWindow(nowPerf) {
    const f = ptWin.frames;
    if (f <= 0 || !ptWin.active) return false;
    const wallSec = Math.max(1e-6, (nowPerf - ptWin.startWall) / 1000);
    const simSec = Math.max(0, S.worldSimTime - ptWin.startSim);
    const target = Math.max(0, S.CFG.sim.simSpeed);
    const achieved = simSec / wallSec;
    const ratio = target > 1e-6 ? (achieved / target) : 1;
    const speedPct = target > 1e-6 ? (ratio * 100) : 100;
    const capped = (target > 1e-6 && ratio < 0.92);
    const invF = 1 / f;
    const totalMs = ptWin.frameMs * invF;
    const antMove = ptWin.antMoveMs * invF;
    const warCluster = ptWin.warClusterMs * invF;
    const warTarget = ptWin.warTargetMs * invF;
    const warSetup = Math.max(0, ptWin.combatMs - ptWin.warClusterMs - ptWin.warTargetMs) * invF;
    const pheromones = (ptWin.pherDiffuseMs + ptWin.pherMapMs + ptWin.pherUploadMs) * invF;
    const advectInk = ptWin.inkOnlyMs * invF;
    const draw = (ptWin.overlayPackMs + ptWin.gpuDrawMs) * invF;
    const wallsBlocks = (ptWin.wallsMs + ptWin.blockDamageMs + ptWin.updateSmokeCacheMs) * invF;
    const knownSum = antMove + warCluster + warTarget + warSetup + pheromones + advectInk + draw + wallsBlocks;
    const other = Math.max(0, totalMs - knownSum);
    const denom = totalMs > 1e-6 ? totalMs : Math.max(1e-6, knownSum);
    const subs = [
      { id: 'antMove', label: 'Ant move', ms: antMove, pct: (antMove / denom) * 100 },
      { id: 'warCluster', label: 'Combat melee', ms: warCluster, pct: (warCluster / denom) * 100 },
      { id: 'warTarget', label: 'War target', ms: warTarget, pct: (warTarget / denom) * 100 },
      { id: 'warSetup', label: 'War hash/space', ms: warSetup, pct: (warSetup / denom) * 100 },
      { id: 'pheromones', label: 'Pheromones', ms: pheromones, pct: (pheromones / denom) * 100 },
      { id: 'advectInk', label: 'Smoke / ink', ms: advectInk, pct: (advectInk / denom) * 100 },
      { id: 'draw', label: 'Overlay / draw', ms: draw, pct: (draw / denom) * 100 },
      { id: 'wallsBlocks', label: 'Walls / cache', ms: wallsBlocks, pct: (wallsBlocks / denom) * 100 },
      { id: 'other', label: 'Other JS', ms: other, pct: (other / denom) * 100 }
    ];
    subs.sort((a, b) => b.ms - a.ms);

    perfSnap.hasData = true;
    perfSnap.targetSimSpeed = target;
    perfSnap.achievedSimSpeed = achieved;
    perfSnap.speedRatio = ratio;
    perfSnap.speedPct = speedPct;
    perfSnap.capped = capped;
    perfSnap.fps = f / wallSec;
    perfSnap.frameMs = totalMs;
    perfSnap.windowFrames = f;
    perfSnap.windowWallSec = wallSec;
    perfSnap.windowSimSec = simSec;
    perfSnap.antCount = S._perf.antCount;
    perfSnap.subsystems = subs;
    perfSnap.top = subs.slice(0, 6);

    resetPtWin(nowPerf, S.worldSimTime, S.CFG.sim.simSpeed);
    return true;
  }
  S.flushPerfTrackerWindow = flushPerfTrackerWindow;

  function formatSimSpeedNum(v) {
    if (v >= 10) return v.toFixed(1);
    return v.toFixed(2);
  }

  function renderPerfTrackerDom() {
    if (!perfUi.open || !perfTrackerEl) return;
    const paused = S.simPaused;
    if (perfStatusBadgeEl) {
      if (paused) {
        perfStatusBadgeEl.textContent = 'PAUSED';
        perfStatusBadgeEl.className = 'perf-badge paused';
      } else if (!perfSnap.hasData) {
        perfStatusBadgeEl.textContent = 'SAMPLING';
        perfStatusBadgeEl.className = 'perf-badge';
      } else if (perfSnap.capped) {
        perfStatusBadgeEl.textContent = 'CAPPED';
        perfStatusBadgeEl.className = 'perf-badge capped';
      } else {
        perfStatusBadgeEl.textContent = `${Math.round(perfSnap.fps)} FPS`;
        perfStatusBadgeEl.className = 'perf-badge';
      }
    }
    if (!perfSnap.hasData) {
      if (perfSpeedValEl) perfSpeedValEl.textContent = `-- / ${formatSimSpeedNum(S.CFG.sim.simSpeed)}x`;
      if (perfSpeedFillEl) {
        perfSpeedFillEl.style.width = '0%';
        perfSpeedFillEl.className = paused ? 'perf-bar-fill paused' : 'perf-bar-fill';
      }
      if (perfFrameMetaEl) perfFrameMetaEl.textContent = paused ? 'Paused (no samples)' : 'Sampling...';
      if (perfCapMetaEl) perfCapMetaEl.textContent = '';
      if (perfTotalMsEl) perfTotalMsEl.textContent = '-- ms';
      if (perfRowsEl) perfRowsEl.innerHTML = '';
      return;
    }
    const target = perfSnap.targetSimSpeed;
    const achieved = perfSnap.achievedSimSpeed;
    const fillPct = target > 1e-6 ? S.clampNum((achieved / target) * 100, 0, 100) : 100;
    const pctDisp = target > 1e-6 ? Math.round(S.clampNum(perfSnap.speedPct, 0, 999)) : 100;
    if (perfSpeedValEl) {
      perfSpeedValEl.textContent = `${formatSimSpeedNum(achieved)} / ${formatSimSpeedNum(target)}x (${pctDisp}%)`;
    }
    if (perfSpeedFillEl) {
      perfSpeedFillEl.style.width = `${fillPct.toFixed(1)}%`;
      perfSpeedFillEl.className = paused
        ? 'perf-bar-fill paused'
        : (perfSnap.capped ? (perfSnap.speedRatio < 0.72 ? 'perf-bar-fill capped' : 'perf-bar-fill warn') : 'perf-bar-fill');
    }
    if (perfFrameMetaEl) {
      perfFrameMetaEl.textContent = `${perfSnap.frameMs.toFixed(1)} ms · ${perfSnap.antCount} ants`;
    }
    if (perfCapMetaEl) {
      perfCapMetaEl.textContent = paused
        ? 'FROZEN'
        : (perfSnap.capped ? `Cap ${pctDisp}%` : `${Math.round(perfSnap.fps)} fps`);
    }
    if (perfTotalMsEl) {
      perfTotalMsEl.textContent = `${perfSnap.frameMs.toFixed(2)} ms`;
    }
    if (perfRowsEl) {
      const denom = Math.max(0.01, perfSnap.frameMs);
      let html = '';
      const rows = perfSnap.top;
      for (let i = 0; i < rows.length; i++) {
        const s = rows[i];
        const barW = S.clampNum((s.ms / denom) * 100, 0, 100).toFixed(1);
        const color = PERF_SUBSYSTEM_COLORS[s.id] || '#e3256b';
        html += `<div class="perf-row" data-perf-sub="${S.escapeHtml(s.id)}">` +
          `<div class="perf-row-top">` +
            `<span class="perf-row-name">${S.escapeHtml(s.label)}</span>` +
            `<span class="perf-row-ms">${s.ms.toFixed(2)} ms</span>` +
            `<span class="perf-row-pct">${s.pct.toFixed(0)}%</span>` +
          `</div>` +
          `<div class="perf-row-bar"><div class="perf-row-fill" style="width:${barW}%;background:${color}"></div></div>` +
        `</div>`;
      }
      perfRowsEl.innerHTML = html;
    }
  }
  S.renderPerfTrackerDom = renderPerfTrackerDom;

  function setPerfTrackerOpen(open, persist = true) {
    perfUi.open = !!open;
    if (perfTrackerEl) perfTrackerEl.classList.toggle('collapsed', !perfUi.open);
    if (perfToggleBtn) perfToggleBtn.setAttribute('aria-expanded', String(perfUi.open));
    if (persist) writePerfTrackerPref(perfUi.open);
    if (perfUi.open) {
      if (!perfSnap.hasData && ptWin.active && ptWin.frames >= 2) {
        flushPerfTrackerWindow(performance.now());
      }
      renderPerfTrackerDom();
    }
    return perfUi.open;
  }
  S.setPerfTrackerOpen = setPerfTrackerOpen;

  function getPerfTrackerSnapshot() {
    return {
      open: perfUi.open,
      paused: S.simPaused,
      hasData: perfSnap.hasData,
      targetSimSpeed: +perfSnap.targetSimSpeed.toFixed(3),
      achievedSimSpeed: +perfSnap.achievedSimSpeed.toFixed(3),
      speedRatio: +perfSnap.speedRatio.toFixed(3),
      speedPct: +perfSnap.speedPct.toFixed(1),
      capped: !!perfSnap.capped,
      fps: +perfSnap.fps.toFixed(1),
      frameMs: +perfSnap.frameMs.toFixed(3),
      windowFrames: perfSnap.windowFrames,
      windowWallSec: +perfSnap.windowWallSec.toFixed(3),
      windowSimSec: +perfSnap.windowSimSec.toFixed(3),
      antCount: perfSnap.antCount,
      subsystems: perfSnap.subsystems.map((s) => ({
        id: s.id,
        label: s.label,
        ms: +s.ms.toFixed(3),
        pct: +s.pct.toFixed(1)
      })),
      top: perfSnap.top.map((s) => ({
        id: s.id,
        label: s.label,
        ms: +s.ms.toFixed(3),
        pct: +s.pct.toFixed(1)
      }))
    };
  }
  S.getPerfTrackerSnapshot = getPerfTrackerSnapshot;

  if (perfToggleBtn) {
    perfToggleBtn.addEventListener('click', () => setPerfTrackerOpen(!perfUi.open, true));
  }

  function frame(nowMs) {
    const _tFrame0 = performance.now();
    S.raf = 0;
    try { if (window.__mawaeDiag) window.__mawaeDiag._fbBeat = nowMs; } catch (_) {}
    if (!S.visible || document.hidden) return;
    S.inFrame = true;
    // Snapshot _perf counters before this frame so rolling tracker deltas are immune to external _perf.reset()
    const _ptAntMove0 = S._perf.antMoveMs;
    const _ptCombat0 = S._perf.combatMs;
    const _ptWarCluster0 = S._perf.warClusterMs;
    const _ptWarTarget0 = S._perf.warTargetMs;
    const _ptPherDiff0 = S._perf.pherDiffuseMs;
    const _ptPherMap0 = S._perf.pherMapMs;
    const _ptPherUp0 = S._perf.pherUploadMs;
    const _ptInk0 = S._perf.inkOnlyMs;
    const _ptOv0 = S._perf.overlayPackMs;
    const _ptGpu0 = S._perf.gpuDrawMs;
    const _ptWalls0 = S._perf.wallsMs;
    const _ptBlk0 = S._perf.blockDamageMs;
    const _ptSmokeC0 = S._perf.updateSmokeCacheMs;
    if (!S.simPaused && ptWin.active && ptWin.lastTargetSpeed !== S.CFG.sim.simSpeed) {
      ptWin.active = false;
    }
    try {
    S._perf.frames++;
    const dt = S.lastMs ? S.clampNum((nowMs - S.lastMs) / 1000, 0.0005, 0.05) : 1 / 60;
    S.lastMs = nowMs;
    if (!S.simPaused) S.anim.time += dt;
    S.frameCount++;

    if (!S.simPaused && S.simActive()) S.stepSim(dt);

    // Upload dirty ink/erase edits even while paused; skip drift/diffusion/regrowth while paused
    if (S.inkDirty) {
      const _tIu0 = performance.now();
      S.uploadInkTex();
      S._perf.inkOnlyMs += performance.now() - _tIu0;
      S.inkDirty = false;
    } else if (!S.simPaused) {
      const _tReg0 = performance.now();
      const regrew = S.regrowErase(dt);
      const _regDt = performance.now() - _tReg0;
      S._perf.regrowEraseMs += _regDt;
      S._perf.inkOnlyMs += _regDt;
      const _wPreAdv = S._perf.wallsMs;
      const _tAdv0 = performance.now();
      const advected = S.advectInk(dt);
      const _advDt = performance.now() - _tAdv0;
      S._perf.advectInkMs += _advDt;
      const _advPure = _advDt - (S._perf.wallsMs - _wPreAdv);
      if (_advPure > 0) S._perf.inkOnlyMs += _advPure;
      if (regrew && !advected) {
        const _tIu1 = performance.now();
        S.uploadInkTex();
        S._perf.inkOnlyMs += performance.now() - _tIu1;
      }
    }

    const wants = S.pointer.inside && S.CFG.mouseEffect !== 'none';
    S.anim.presence += (+wants - S.anim.presence) * (1 - Math.exp(-dt / (wants ? 0.12 : 0.35)));

    if (S.pointer.seen) {
      const [ux, uy] = toUv(S.pointer.x, S.pointer.y);
      const ease = 1 - Math.exp(-dt / 0.06);
      const moved = Math.hypot(ux - S.anim.hx, uy - S.anim.hy);
      S.anim.hx += (ux - S.anim.hx) * ease;
      S.anim.hy += (uy - S.anim.hy) * ease;
      const decay = Math.exp(-dt / (0.08 + S.CFG.trail * 0.7));
      trails.forEach((t) => { t.weight *= decay; });
      const head = trails[0];
      if (!head || Math.hypot(head.x - S.anim.hx, head.y - S.anim.hy) > 0.012 || moved > 0.012) {
        trails.unshift({ x: S.anim.hx, y: S.anim.hy, weight: S.anim.presence });
      } else {
        head.x = S.anim.hx; head.y = S.anim.hy; head.weight = S.anim.presence;
      }
      if (S.CFG.trail <= 0.001) trails.length = Math.min(trails.length, 1);
      while (trails.length > S.MAX_TRAILS ||
             (trails.length > 1 && trails[trails.length - 1].weight < 0.01)) trails.pop();
    }

    for (let i = S.ripples.length - 1; i >= 0; i--) {
      S.ripples[i].age += dt;
      if (S.ripples[i].age >= S.RIPPLE_LIFE) S.ripples.splice(i, 1);
    }

    if (!S.simPaused && S.CFG.intro && S.anim.reveal < 1) S.anim.reveal = Math.min(1, S.anim.reveal + dt / S.INTRO_SECS);

    // Smooth camera follow for selected ant (lerp toward ant world CSS position)
    let camFollowMoving = false;
    if (S.inspector.following && S.inspector.antId !== null) {
      const ref = S.getSelectedAntRef();
      if (ref && !ref.ant._dead) {
        const tx = ref.ant.x * S.world.cellSize;
        const ty = S.size.h - ref.ant.y * S.world.cellSize;
        const alpha = 1 - Math.exp(-dt * 8.0);
        cam.x += (tx - cam.x) * alpha;
        cam.y += (ty - cam.y) * alpha;
        if (Math.hypot(tx - cam.x, ty - cam.y) > 0.25) camFollowMoving = true;
      } else {
        S.inspector.following = false;
      }
    }

    // Sim-time driven live updates for Colony Leaderboard / Inspector pane (freezes when paused)
    if (!S.simPaused && S.inspector.open) {
      const wallElapsed = nowMs - S.inspector.lastUiWallMs;
      const simMoved = S.worldSimTime > S.inspector.lastUiSim;
      if (S.inspector.view === 'leaderboard') {
        if (simMoved && (wallElapsed >= 450 || (S.worldSimTime - S.inspector.lastLbUiSim >= 0.50 && wallElapsed >= 200))) {
          S.inspector.lastLbUiSim = S.worldSimTime;
          S.inspector.lastUiSim = S.worldSimTime;
          S.inspector.lastUiWallMs = nowMs;
          S.refreshInspectorDom(false);
        }
      } else {
        const needAnt = S.inspector.view === 'ant' && S.inspector.antId !== null && (S.worldSimTime - S.inspector.lastAntUiSim >= 0.25) && wallElapsed >= 120;
        const needCol = S.inspector.colonyId !== null && (S.worldSimTime - S.inspector.lastColUiSim >= 0.50) && wallElapsed >= 250;
        // Structure view: live HP/owner updates while the structure still exists.
        const needStruct = S.inspector.view === 'structure' && S.inspector.structSel !== null && (S.worldSimTime - S.inspector.lastUiSim >= 0.50) && wallElapsed >= 250;
        if (needAnt || needCol || needStruct) {
          if (needAnt) S.inspector.lastAntUiSim = S.worldSimTime;
          if (needCol) S.inspector.lastColUiSim = S.worldSimTime;
          S.inspector.lastUiSim = S.worldSimTime;
          S.inspector.lastUiWallMs = nowMs;
          S.refreshInspectorDom(false);
        }
      }
    }
    // Live events feed refresh (independent of inspector open state)
    if (S.events.open && !S.simPaused) {
      const evWallElapsed = nowMs - (S.events._lastUiWallMs || 0);
      if (evWallElapsed >= 450) {
        S.events._lastUiWallMs = nowMs;
        S.refreshEventsDom(false);
      }
    }

    // DIAG: surface render-path state in the events panel so a black canvas can
    // be diagnosed from a screenshot (no devtools needed).
    if (window.__mawaeDiag && nowMs - (window.__mawaeDiag._lastReport || 0) >= 4000) {
      window.__mawaeDiag._lastReport = nowMs;
      const d = window.__mawaeDiag;
      let glOk = false;
      try { glOk = !!(S.canvas.getContext('webgl2') && !S.canvas.getContext('webgl2').isContextLost()); } catch (_) {}
      const line = 'DIAG gl:' + (glOk ? 'ok' : 'DEAD') +
        ' lost:' + d.lost + ' restored:' + d.restored +
        (d.shaderFail ? ' shaderFail' : '') +
        ' paused:' + S.simPaused;
      if (d._line !== line) {
        d._line = line;
        S.liveEvents.push({ seq: ++S.liveEventSeq, t: +S.windowSimTime().toFixed(1), text: line + ' frames:' + S._perf.frames, color: '#42d4f5', icon: 'diag' });
        if (S.liveEvents.length > S.LIVE_EVENT_CAP) S.liveEvents.splice(0, S.liveEvents.length - S.LIVE_EVENT_CAP);
      }
      if (d.errs.length) {
        const es = d.errs.splice(0, 3);
        for (const e of es) S.liveEvents.push({ seq: ++S.liveEventSeq, t: +S.windowSimTime().toFixed(1), text: 'DIAG ' + e, color: '#ff5470', icon: 'diag' });
      }
    }

    draw();

    // DIAG: pixel self-check — sample the framebuffer after draw() to detect
    // "context alive but output is black" (Firefox shader-precision / driver issue).
    try {
      if (window.__mawaeDiag && !_pxChecked) {
        _pxChecked = true;
        const px = new Uint8Array(4);
        S.gl.readPixels(Math.floor(S.canvas.width / 2), Math.floor(S.canvas.height / 2), 1, 1, S.gl.RGBA, S.gl.UNSIGNED_BYTE, px);
        const midR = px[0], midG = px[1], midB = px[2];
        S.gl.readPixels(10, 10, 1, 1, S.gl.RGBA, S.gl.UNSIGNED_BYTE, px);
        const cornerR = px[0], cornerG = px[1], cornerB = px[2];
        window.__mawaeDiag.pxMid = [midR, midG, midB];
        window.__mawaeDiag.pxCorner = [cornerR, cornerG, cornerB];
        const allBlack = (midR + midG + midB + cornerR + cornerG + cornerB) === 0;
        if (allBlack) {
          const err = S.gl.getError();
          const errNames = {0x0500:'INVALID_ENUM',0x0501:'INVALID_VALUE',0x0502:'INVALID_OPERATION',0x0505:'OUT_OF_MEMORY',0x0506:'INVALID_FRAMEBUFFER_OPERATION',0x0507:'CONTEXT_LOST_WEBGL'};
          S.liveEvents.push({ seq: ++S.liveEventSeq, t: +S.windowSimTime().toFixed(1),
            text: 'DIAG BLACK-PIXELS glErr:' + (errNames[err] || ('0x' + err.toString(16))) + ' mid:' + [midR,midG,midB] + ' corner:' + [cornerR,cornerG,cornerB],
            color: '#ff5470', icon: 'diag' });
        }
      }
    } catch (_) {}

    const settled = (!S.CFG.intro || S.anim.reveal >= 1) && S.ripples.length === 0 &&
                    !camFollowMoving &&
                    S.anim.presence <= 0.002 && !trails.some((t) => t.weight > 0.01);
    const idle = (!S.simActive() || S.simPaused) && S.CFG.waveSpeed === 0 && settled;
    if (!idle && !S.raf) S.raf = requestAnimationFrame(frame);
    else if (idle) S.lastMs = 0;
    } finally {
      S.inFrame = false;
    }
    const _tFrameEnd = performance.now();
    const _frameDt = _tFrameEnd - _tFrame0;
    S._perf.frameMs += _frameDt;
    if (!S.simPaused) {
      if (!ptWin.active) {
        resetPtWin(_tFrameEnd, S.worldSimTime, S.CFG.sim.simSpeed);
      } else {
        ptWin.frames++;
        ptWin.frameMs += _frameDt;
        ptWin.antMoveMs += Math.max(0, S._perf.antMoveMs - _ptAntMove0);
        ptWin.combatMs += Math.max(0, S._perf.combatMs - _ptCombat0);
        ptWin.warClusterMs += Math.max(0, S._perf.warClusterMs - _ptWarCluster0);
        ptWin.warTargetMs += Math.max(0, S._perf.warTargetMs - _ptWarTarget0);
        ptWin.pherDiffuseMs += Math.max(0, S._perf.pherDiffuseMs - _ptPherDiff0);
        ptWin.pherMapMs += Math.max(0, S._perf.pherMapMs - _ptPherMap0);
        ptWin.pherUploadMs += Math.max(0, S._perf.pherUploadMs - _ptPherUp0);
        ptWin.inkOnlyMs += Math.max(0, S._perf.inkOnlyMs - _ptInk0);
        ptWin.overlayPackMs += Math.max(0, S._perf.overlayPackMs - _ptOv0);
        ptWin.gpuDrawMs += Math.max(0, S._perf.gpuDrawMs - _ptGpu0);
        ptWin.wallsMs += Math.max(0, S._perf.wallsMs - _ptWalls0);
        ptWin.blockDamageMs += Math.max(0, S._perf.blockDamageMs - _ptBlk0);
        ptWin.updateSmokeCacheMs += Math.max(0, S._perf.updateSmokeCacheMs - _ptSmokeC0);
        const winElapsed = _tFrameEnd - ptWin.startWall;
        const needFlush = perfSnap.hasData
          ? (winElapsed >= 450)
          : (ptWin.frames >= 4 && winElapsed >= 120);
        if (needFlush) {
          flushPerfTrackerWindow(_tFrameEnd);
          if (perfUi.open) renderPerfTrackerDom();
        }
      }
    }
  }

  function wake() {
    if (!S.inFrame && !S.raf && S.visible && !document.hidden) S.raf = requestAnimationFrame(frame);
  }
  S.wake = wake;
  function resize() {
    const prevW = S.size.w, prevH = S.size.h;
    S.size.w = Math.max(1, S.host.clientWidth);
    S.size.h = Math.max(1, S.host.clientHeight);
    if (!cam.initialized) {
      cam.x = S.size.w * 0.5;
      cam.y = S.size.h * 0.5;
      cam.zoom = 1.0;
      cam.initialized = true;
    } else if (Math.abs(cam.zoom - 1.0) < 1e-4 && Math.abs(cam.x - prevW * 0.5) < 1 && Math.abs(cam.y - prevH * 0.5) < 1) {
      cam.x = S.size.w * 0.5;
      cam.y = S.size.h * 0.5;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, S.CFG.maxDpr);
    S.canvas.width = Math.max(1, Math.round(S.size.w * dpr));
    S.canvas.height = Math.max(1, Math.round(S.size.h * dpr));
    S.size.ratio = S.canvas.width / S.size.w;
    resizeFieldTexture();
    S.resizeWorld(S.size.w, S.size.h);
    if (S.hasWalls || S.antWallCount > 0) S.rebuildWallFlow();
    updateCamReadout();
    draw();
    wake();
  }
  S.resize = resize;
})();
