/* ==========================================================================
   MawaeNet — pages/levels.js  (/level-distribution)
   Alyra population level distribution.

   Fixes over the legacy tool:
   - percentages are normalized so the three base buckets sum to 100%;
   - all-zero counts (pop=1 or 0% sliders) show a clean empty state instead
     of crashing on max();
   - hand-rolled SVG bar chart (build-free, no chart library), linear/log
     toggle, hover tooltips.
   ========================================================================== */
(function () {
  'use strict';

  var PRESETS = [
    { name: 'Village', pop: 300, short: '300' },
    { name: 'Town', pop: 3000, short: '3k' },
    { name: 'Small City', pop: 10000, short: '10k' },
    { name: 'Large City', pop: 50000, short: '50k' },
    { name: 'Capital City', pop: 300000, short: '300k' },
    { name: 'Kingdom', pop: 1000000, short: '1M' }
  ];

  var state = {
    pop: 300000,
    commonerPct: 80,
    professionPct: 10,
    level1Pct: 10,
    divisor: 2.0,
    logScale: false
  };

  // Shared implementation: assets/js/escape.js (window.MawaeEscape), loaded
  // before this file in index.html.
  function esc(s) { return window.MawaeEscape(s); }

  function fmt(n) { return n.toLocaleString('en-US'); }

  /* ---------- computation ---------- */
  function compute() {
    /* Normalize base percentages to 100% (legacy summed to ~110%). */
    var raw = state.commonerPct + state.professionPct + state.level1Pct;
    var norm = raw > 0 ? 100 / raw : 0;
    var commoner = state.commonerPct * norm / 100;
    var profession = state.professionPct * norm / 100;
    var level1 = state.level1Pct * norm / 100;

    var rows = [];
    rows.push({ label: 'Commoner (0)', pct: commoner / 100, count: Math.floor(state.pop * commoner / 100) });
    rows.push({ label: 'Profession (0)', pct: profession / 100, count: Math.floor(state.pop * profession / 100) });
    rows.push({ label: '1', pct: level1 / 100, count: Math.floor(state.pop * level1 / 100) });
    for (var k = 2; k <= 20; k++) {
      var pct = (level1 / 100) / Math.pow(state.divisor, k - 1);
      rows.push({ label: String(k), pct: pct, count: Math.floor(state.pop * pct) });
    }

    /* Guard the legacy all-zero crash: find the max only when something > 0. */
    var classed = rows.slice(2);
    var highest = -1;
    var totalClassed = 0;
    for (var i = 0; i < classed.length; i++) {
      totalClassed += classed[i].count;
      if (classed[i].count > 0) highest = i + 1; // levels are 1-indexed
    }
    return {
      rows: rows,
      rawSum: raw,
      highestLevel: highest, // -1 = none
      totalClassed: totalClassed,
      classedShare: state.pop > 0 ? totalClassed / state.pop * 100 : 0
    };
  }

  /* ---------- render ---------- */
  function render() {
    var presetBtns = PRESETS.map(function (p, i) {
      var active = state.pop === p.pop;
      return '<button type="button" class="preset' + (active ? ' active' : '') + '" data-pop="' + p.pop + '">' +
        '<span class="p-name">' + esc(p.name) + '</span>' +
        '<span class="p-pop">' + esc(p.short) + '</span></button>';
    }).join('');

    return '<section class="route-enter tool-route">' +
      '<div class="tool-header">' +
        '<div class="eyebrow">MawaeNet <span class="slash">/</span> Level Distribution</div>' +
        '<h1>Alyra Population Level Distribution</h1>' +
        '<p>This tool uses the Alyra level rarity rule: <strong>each level past 1st is half as common as the level before it.</strong></p>' +
      '</div>' +

      '<div class="panel lv-controls">' +
        '<div class="lv-top">' +
          '<div class="field pop-field">' +
            '<label for="lv-pop">Total Population</label>' +
            '<input id="lv-pop" type="number" min="1" step="1000" value="' + state.pop + '">' +
            '<div class="helper" id="pop-helper">' + fmt(state.pop) + ' people</div>' +
          '</div>' +
          '<div class="preset-wrap">' +
            '<div class="preset-label">Presets:</div>' +
            '<div class="preset-grid">' + presetBtns + '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="panel rarity-drawer">' +
        '<button type="button" class="drawer-head" id="rarity-head" aria-expanded="false">' +
          '<span class="drawer-title">⚙️ Rarity Configuration</span>' +
          '<span class="drawer-summary" id="rarity-summary"></span>' +
          '<span class="chevron" aria-hidden="true">▾</span>' +
        '</button>' +
        '<div class="drawer-body" id="rarity-body" hidden>' +
          sliderRow('sl-commoner', 'Commoner %', 0, 100, 1, state.commonerPct, '%') +
          sliderRow('sl-profession', 'Profession NPC %', 0, 100, 1, state.professionPct, '%') +
          sliderRow('sl-level1', 'Level 1 %', 0, 100, 1, state.level1Pct, '%') +
          sliderRow('sl-divisor', 'Rarity Divisor (how much each level reduces)', 1.5, 4, 0.1, state.divisor, '×') +
          '<div class="sum-row" id="sum-row"></div>' +
        '</div>' +
      '</div>' +

      '<div class="lv-split">' +
        '<div class="panel table-panel">' +
          '<div class="section-title">Level Distribution Table</div>' +
          '<div class="table-scroll"><table class="lv-table" id="lv-table"></table></div>' +
        '</div>' +
        '<div class="lv-right">' +
          '<div class="kpi-strip" id="kpi-strip"></div>' +
          '<div class="panel chart-panel">' +
            '<div class="chart-head">' +
              '<span class="section-title">Class Level Chart</span>' +
              '<label class="log-toggle"><input type="checkbox" id="lv-log"><span>Use Log Scale</span></label>' +
            '</div>' +
            '<div id="lv-chart"></div>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="panel summary-panel" id="summary-panel"></div>' +
      '</section>';
  }

  function sliderRow(id, label, min, max, step, value, unit) {
    return '<div class="slider-block">' +
      '<div class="slider-row">' +
        '<label for="' + id + '">' + esc(label) + '</label>' +
        '<span class="readout" id="' + id + '-readout"></span>' +
      '</div>' +
      '<input type="range" id="' + id + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + value + '">' +
      '</div>';
  }

  /* ---------- chart (hand-rolled SVG) ---------- */
  function renderChart(counts) {
    var host = document.getElementById('lv-chart');
    if (!host) return;
    var nonZero = counts.some(function (c) { return c > 0; });
    if (!nonZero) {
      host.innerHTML = '<div class="empty-state">No classed individuals at this population</div>';
      return;
    }
    var log = state.logScale;
    var W = 640, H = 300, padL = 44, padB = 28, padT = 14, padR = 8;
    var innerW = W - padL - padR, innerH = H - padT - padB;
    var maxV = Math.max.apply(null, counts);
    if (maxV <= 0) maxV = 1;
    var barW = innerW / counts.length;

    function yFor(v) {
      if (v <= 0) return padT + innerH;
      if (log) {
        var lv = Math.log10(v), lmax = Math.log10(maxV);
        if (lmax <= 0) return padT + innerH;
        return padT + innerH * (1 - lv / lmax);
      }
      return padT + innerH * (1 - v / maxV);
    }

    var bars = '', labels = '', grid = '';
    for (var i = 0; i < counts.length; i++) {
      var c = counts[i];
      var y = yFor(c);
      var h = Math.max(0, padT + innerH - y);
      var x = padL + i * barW + 1;
      var w = Math.max(1, barW - 2);
      bars += '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="1" class="bar"' +
        ' data-level="' + (i + 1) + '" data-count="' + c + '"><title>Level ' + (i + 1) + ': ' + fmt(c) + '</title></rect>';
      if ((i + 1) % 2 === 1 || counts.length <= 10) {
        labels += '<text x="' + (padL + (i + 0.5) * barW).toFixed(1) + '" y="' + (H - 8) + '" class="axis-label">' + (i + 1) + '</text>';
      }
    }
    /* gridlines */
    for (var g = 0; g <= 4; g++) {
      var gv = maxV * g / 4;
      var gy = yFor(log ? Math.max(1, Math.pow(10, Math.log10(maxV) * g / 4)) : gv);
      grid += '<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + gy.toFixed(1) + '" class="grid"/>' +
        '<text x="' + (padL - 6) + '" y="' + (gy + 3).toFixed(1) + '" class="axis-label" text-anchor="end">' + fmt(Math.round(gv)) + '</text>';
    }

    host.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" class="lv-svg" role="img" aria-label="Class level distribution bar chart">' +
      grid + bars + labels + '</svg>';
  }

  /* ---------- table / KPI / summary ---------- */
  function renderTable(res) {
    var t = document.getElementById('lv-table');
    if (!t) return;
    var html = '<thead><tr><th>Level</th><th>Percent</th><th class="num">Estimated Count</th></tr></thead><tbody>';
    for (var i = 0; i < res.rows.length; i++) {
      var r = res.rows[i];
      // Build the class list: 'zero' when count is 0, 'sep-top' on the Level 1
      // row (index 2) to divide non-classed rows from leveled classes.
      var classes = [];
      if (r.count === 0) classes.push('zero');
      if (i === 2) classes.push('sep-top');
      var cls = classes.length ? ' class="' + classes.join(' ') + '"' : '';
      html += '<tr' + cls + '><td>' + esc(r.label) + '</td>' +
        '<td class="num mono">' + (r.pct * 100).toFixed(4) + '%</td>' +
        '<td class="num mono strong">' + fmt(r.count) + '</td></tr>';
    }
    t.innerHTML = html + '</tbody>';
  }

  function renderKpis(res) {
    var strip = document.getElementById('kpi-strip');
    if (!strip) return;
    var hl = res.highestLevel;
    var hlText = hl > 0 ? String(hl) : 'None';
    var hlCls = hl >= 5 ? ' accent' : '';
    strip.innerHTML =
      tile('Highest Level', hlText, hlCls) +
      tile('Total Classed', fmt(res.totalClassed)) +
      tile('Classed Share', res.classedShare.toFixed(1) + '%');
  }
  function tile(label, value, cls) {
    return '<div class="kpi"><span class="kpi-label">' + esc(label) + '</span>' +
      '<span class="kpi-value' + (cls || '') + '">' + esc(value) + '</span></div>';
  }

  function renderSummary(res) {
    var el = document.getElementById('summary-panel');
    if (!el) return;
    var hl = res.highestLevel > 0 ? String(res.highestLevel) : 'None';
    el.innerHTML = '<div class="section-title">Summary</div>' +
      '<p><strong>Highest Level:</strong> ' + esc(hl) + ' &nbsp;·&nbsp; ' +
      '<strong>Total # of classed individuals:</strong> ' + fmt(res.totalClassed) + '</p>';
  }

  function renderDrawerSummary() {
    var el = document.getElementById('rarity-summary');
    if (!el) return;
    el.textContent = state.commonerPct + '% / ' + state.professionPct + '% / ' + state.level1Pct + '% · ÷' + state.divisor.toFixed(1);
  }

  function renderSumRow() {
    var el = document.getElementById('sum-row');
    if (!el) return;
    var sum = state.commonerPct + state.professionPct + state.level1Pct;
    if (Math.abs(sum - 100) < 0.001) {
      el.innerHTML = '<span class="chip ok">Total Base %: 100%</span>';
    } else {
      el.innerHTML = '<span class="chip warn">Total Base %: ' + sum.toFixed(0) + '%</span>' +
        '<button type="button" class="btn-secondary sum-btn" id="normalize-btn">Normalize to 100%</button>' +
        '<button type="button" class="btn-secondary sum-btn" id="reset-defaults">Reset Defaults</button>';
      var nb = document.getElementById('normalize-btn');
      if (nb) nb.addEventListener('click', function () {
        if (sum <= 0) return;
        var k = 100 / sum;
        state.commonerPct = Math.round(state.commonerPct * k);
        state.professionPct = Math.round(state.professionPct * k);
        state.level1Pct = 100 - state.commonerPct - state.professionPct;
        syncSliders();
        refresh();
      });
      var rb = document.getElementById('reset-defaults');
      if (rb) rb.addEventListener('click', function () {
        state.commonerPct = 80; state.professionPct = 10; state.level1Pct = 10;
        syncSliders();
        refresh();
      });
    }
  }

  function syncSliders() {
    var root = document.getElementById('content');
    var map = { 'sl-commoner': state.commonerPct, 'sl-profession': state.professionPct,
      'sl-level1': state.level1Pct, 'sl-divisor': state.divisor };
    Object.keys(map).forEach(function (id) {
      var el = root.querySelector('#' + id);
      if (el) {
        el.value = map[id];
        el.style.setProperty('--pct', ((map[id] - el.min) / (el.max - el.min) * 100) + '%');
      }
    });
    updateReadouts();
  }

  function updateReadouts() {
    var root = document.getElementById('content');
    var sets = [
      ['sl-commoner', state.commonerPct + '%'],
      ['sl-profession', state.professionPct + '%'],
      ['sl-level1', state.level1Pct + '%'],
      ['sl-divisor', '÷' + state.divisor.toFixed(1)]
    ];
    sets.forEach(function (s) {
      var el = root.querySelector('#' + s[0] + '-readout');
      if (el) el.textContent = s[1];
    });
  }

  /* ---------- refresh pipeline ---------- */
  function refresh() {
    var res = compute();
    renderDrawerSummary();
    renderSumRow();
    renderTable(res);
    renderKpis(res);
    renderSummary(res);
    renderChart(res.rows.slice(2).map(function (r) { return r.count; }));
    var helper = document.getElementById('pop-helper');
    if (helper) helper.textContent = fmt(state.pop) + ' people';
    /* preset highlight */
    var root = document.getElementById('content');
    root.querySelectorAll('.preset').forEach(function (b) {
      b.classList.toggle('active', parseInt(b.getAttribute('data-pop'), 10) === state.pop);
    });
  }

  /* ---------- mount ---------- */
  function mount(root) {
    var popInput = root.querySelector('#lv-pop');
    popInput.addEventListener('input', function () {
      var v = parseInt(popInput.value, 10);
      if (!isNaN(v) && v >= 1) state.pop = v;
      refresh();
    });

    root.querySelectorAll('.preset').forEach(function (b) {
      b.addEventListener('click', function () {
        state.pop = parseInt(b.getAttribute('data-pop'), 10);
        popInput.value = state.pop;
        refresh();
      });
    });

    var head = root.querySelector('#rarity-head');
    var body = root.querySelector('#rarity-body');
    head.addEventListener('click', function () {
      var open = body.hidden;
      body.hidden = !open;
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
      head.classList.toggle('open', open);
    });

    function bindSlider(id, key, isFloat) {
      var el = root.querySelector('#' + id);
      el.addEventListener('input', function () {
        var v = parseFloat(el.value);
        state[key] = isFloat ? v : Math.round(v);
        el.style.setProperty('--pct', ((v - el.min) / (el.max - el.min) * 100) + '%');
        updateReadouts();
        refresh();
      });
      el.style.setProperty('--pct', ((parseFloat(el.value) - el.min) / (el.max - el.min) * 100) + '%');
    }
    bindSlider('sl-commoner', 'commonerPct', false);
    bindSlider('sl-profession', 'professionPct', false);
    bindSlider('sl-level1', 'level1Pct', false);
    bindSlider('sl-divisor', 'divisor', true);

    root.querySelector('#lv-log').addEventListener('change', function (e) {
      state.logScale = e.target.checked;
      refresh();
    });

    updateReadouts();
    refresh();
  }

  window.MawaeLevels = { render: render, mount: mount, compute: compute };
})();