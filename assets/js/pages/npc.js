/* ==========================================================================
   MawaeNet — pages/npc.js  (/npc-generator — Alyrian NPC Generator)
   Data: window.MawaeNpcData (extracted verbatim from INTENTS.md).
   Hall of Fame: POST/GET via the hof sidecar (server/hof-sidecar.js).
   Degrades gracefully when the sidecar is absent: HOF section shows
   "unavailable" and keeps a session-local list of saved entries.
   ========================================================================== */
(function () {
  'use strict';

  var D = window.MawaeNpcData;
  var HOF_URL = (window.MawaeHOF_URL || 'http://127.0.0.1:8731') + '/api/hof';

  /* Session state (survives re-renders within the page session). */
  var session = {
    lastNpc: null,        // {npc:{...}, name, noHof, hofAdded}
    hofLocal: [],         // session-local HOF list when sidecar unreachable
    hofEntries: null,     // null = not loaded yet; array when loaded
    hofAvailable: null    // null = unknown, true/false after probe
  };

  /* ---------- dice ---------- */
  function die(n) { return 1 + Math.floor(Math.random() * n); }
  function coin() { return die(2); } // legacy: random.randint(1,2)

  /* ---------- small profanity filter (build-free stand-in for profanityfilter) ----------
     Substring match, case-insensitive. Not exhaustive — this is a guard rail,
     not a content policy. */
  var PROFANITY = [
    'fuck', 'shit', 'cunt', 'nigger', 'faggot', 'retard', 'bitch', 'asshole',
    'dick', 'cock', 'pussy', 'bastard', 'whore', 'slut', 'twat', 'wanker',
    'bullshit', 'jackass', 'motherfucker', 'penis', 'vagina', 'semen'
  ];
  function isProfane(s) {
    var t = String(s || '').toLowerCase().replace(/[^a-z]/g, '');
    for (var i = 0; i < PROFANITY.length; i++) {
      if (t.indexOf(PROFANITY[i]) !== -1) return true;
    }
    return false;
  }
  function isCleanName(s) { return !!s && !isProfane(s); }

  /* ---------- generation ---------- */
  function rollLevel() {
    // PC class leveling: start at 1, each extra level is a coin flip (heads).
    var level = 1;
    while (level < 20 && coin() === 1) level++;
    return level;
  }

  function generate() {
    var opts = readOptions();
    var npc = {};
    var noHof = false;

    /* Classification */
    if (opts.classification) {
      npc.classification = opts.classification;
    } else {
      npc.classification = rollClassification(opts.accurate);
    }

    /* Ancestry */
    if (opts.ancestry) npc.ancestry = opts.ancestry;
    else npc.ancestry = D.ancestries[npc.classification][die(200) - 1];

    /* Class */
    var manualClass = !!opts.cls;
    if (manualClass) {
      npc.cls = opts.cls;
      noHof = true; // legacy: selecting a Class disqualifies from HOF
      if (opts.level !== null && opts.level !== undefined) {
        npc.level = Math.max(0, Math.min(20, opts.level));
      } else {
        npc.level = isPcClass(npc.cls) ? rollLevel() : 0;
      }
    } else {
      npc.cls = rollClass(opts.playerOnly);
      npc.level = isPcClass(npc.cls) ? rollLevel() : 0;
    }

    /* Gender / disposition / alignment */
    npc.gender = opts.gender || D.gender[die(10) - 1];
    npc.disposition = opts.disposition || D.disposition[die(6) - 1];
    npc.alignment = opts.alignment || D.alignment[die(9) - 1];

    /* Goaltivation */
    npc.goaltivation = opts.goaltivation || D.goaltivations[die(200) - 1];

    /* Unique Look: rolled only when the checkbox is on */
    if (opts.uniqueLook) npc.uniqueLook = opts.lookPick || D.uniqueLook[die(20) - 1];

    /* Name: custom clean name wins; else auto {ancestry} {class} ({level}) */
    var name;
    if (isCleanName(session.lastName)) {
      name = session.lastName;
    } else {
      name = npc.ancestry + ' ' + npc.cls + ' (' + npc.level + ')';
      if (session.lastName && isProfane(session.lastName)) noHof = true;
    }

    session.lastNpc = {
      npc: npc,
      name: name,
      noHof: noHof,
      hofAdded: false
    };
    return session.lastNpc;
  }

  function isPcClass(c) { return D.pcClasses.indexOf(c) !== -1; }

  function rollClassification(accurate) {
    if (accurate) {
      var r = die(12);
      if (r <= 6) return 'Naturalborn';
      if (r <= 10) return 'Oddity';
      return 'Outlander';
    }
    return D.classificationOdds.uniform[die(3) - 1];
  }

  function rollClass(playerOnly) {
    if (playerOnly) return D.pcClasses[die(13) - 1];
    return D.classesProfessions[die(200) - 1];
  }

  /* ---------- options (DOM-read) ---------- */
  function readOptions() {
    var root = document.getElementById('content');
    function q(sel) { return root.querySelector(sel); }
    function checked(id) { var el = q(id); return !!el && el.checked; }
    function val(id) { var el = q(id); return el ? el.value : ''; }
    var direct = checked('#opt-direct');
    var opts = {
      accurate: checked('#opt-accurate'),
      playerOnly: checked('#opt-player'),
      uniqueLook: checked('#opt-look')
    };
    if (!direct) return opts;
    opts.classification = val('#do-classification') || null;
    opts.ancestry = val('#do-ancestry') || null;
    opts.cls = val('#do-class') || null;
    var lvl = q('#do-level');
    opts.level = lvl && val('#do-class') ? parseInt(lvl.value, 10) : null;
    // parseInt('abc'/'') → NaN; a NaN level corrupts the stat sheet and the
    // Hall-of-Fame record ("Level: NaN"), so drop it and let generate() roll.
    if (opts.level !== null && !isFinite(opts.level)) opts.level = null;
    opts.gender = val('#do-gender') || null;
    opts.disposition = val('#do-disposition') || null;
    opts.alignment = val('#do-alignment') || null;
    opts.goaltivation = val('#do-goaltivation') || null;
    opts.lookPick = val('#do-look') || null;
    return opts;
  }

  /* ---------- HOF client ---------- */
  function hofProbe() {
    return fetch(HOF_URL, { method: 'GET' })
      .then(function (r) { if (!r.ok) throw new Error('bad status'); return r.json(); })
      .then(function (j) {
        session.hofAvailable = true;
        session.hofEntries = (j && j.entries) || [];
        return session.hofEntries;
      })
      .catch(function () {
        session.hofAvailable = false;
        session.hofEntries = null;
        return null;
      });
  }

  function hofRecord(rec) {
    // Single-line comma-separated record, custom name when clean.
    var n = rec.npc;
    var look = n.uniqueLook || 'None';
    return 'Name: ' + rec.name +
      ', Classification: ' + n.classification +
      ', Ancestry: ' + n.ancestry +
      ', Class: ' + n.cls +
      ', Level: ' + n.level +
      ', Gender: ' + n.gender +
      ', Disposition: ' + n.disposition +
      ', Alignment: ' + n.alignment +
      ', Goaltivation: ' + n.goaltivation +
      ', Unique Look: ' + look;
  }

  function hofAdd() {
    var rec = session.lastNpc;
    if (!rec || rec.hofAdded || rec.noHof) return;
    var line = hofRecord(rec);
    rec.hofAdded = true;
    fetch(HOF_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: line
    }).then(function (r) {
      if (!r.ok) throw new Error('bad status');
      if (session.hofEntries) session.hofEntries.push(line);
      renderHof();
    }).catch(function () {
      // sidecar unreachable: keep a session-local copy
      session.hofLocal.push(line);
      renderHof();
    });
    renderStatSheet(); // refresh HOF button state
  }

  /* ---------- render: page ---------- */
  // Shared implementation: assets/js/escape.js (window.MawaeEscape), loaded
  // before this file in index.html.
  function esc(s) { return window.MawaeEscape(s); }

  var CLASS_OPTIONS = ['Naturalborn', 'Oddity', 'Outlander'];
  var ALL_CLASSES = ['Commoner'].concat(
    D.classesProfessions.filter(function (c) { return c !== 'Commoner'; })
  );
  // De-duplicate while preserving order (Artificer appears twice in the d200 table)
  var CLASS_UNIQ = [];
  ALL_CLASSES.forEach(function (c) { if (CLASS_UNIQ.indexOf(c) === -1) CLASS_UNIQ.push(c); });

  function selectHtml(id, options, placeholder) {
    var h = '<select id="' + id + '">' +
      '<option value="">' + esc(placeholder || 'Random') + '</option>';
    options.forEach(function (o) { h += '<option value="' + esc(o) + '">' + esc(o) + '</option>'; });
    return h + '</select>';
  }

  function render() {
    var lookOptions = D.uniqueLook;
    return '<section class="route-enter tool-route">' +
      '<div class="tool-header">' +
        '<div class="eyebrow">MawaeNet <span class="slash">/</span> NPC Generator</div>' +
        '<h1>Alyrian NPC Generator</h1>' +
        '<p>Generate unique non-player characters (NPCs) with Alyrian Homebrew.</p>' +
      '</div>' +

      '<div class="panel">' +
        '<div class="section-title">Generation Options</div>' +
        '<div class="opt-grid">' +
          checkHtml('opt-direct', 'Directly Edit NPC?', 'Fill in any field; blank fields roll randomly.') +
          checkHtml('opt-accurate', 'Accurate Classification Distribution?', '50% Naturalborn / 33% Oddity / 17% Outlander.', true) +
          checkHtml('opt-player', 'Player Classes Only?', '13 PC classes, or the full 200-roll Commoner/profession spread.', true) +
          checkHtml('opt-look', 'Unique Look?', 'Roll one distinctive look from the d20 table.') +
        '</div>' +
        '<div id="direct-panel" class="direct-panel" hidden>' +
          '<div class="direct-head">' +
            '<span class="section-title small">Direct Options</span>' +
            '<button type="button" class="btn-ghost" id="do-reset">Reset Overrides</button>' +
          '</div>' +
          '<div class="direct-grid">' +
            '<div class="field"><label for="do-name">Name</label><input id="do-name" type="text" placeholder="Enter NPC Name" autocomplete="off"></div>' +
            '<div class="field"><label for="do-classification">Classification</label>' + selectHtml('do-classification', CLASS_OPTIONS, 'Random') + '</div>' +
            '<div class="field"><label for="do-ancestry">Ancestry</label><select id="do-ancestry" disabled><option value="">Pick Classification first</option></select></div>' +
            '<div class="field"><label for="do-class">Class</label>' + selectHtml('do-class', CLASS_UNIQ, 'Random') + '</div>' +
            '<div class="field" id="do-level-wrap" hidden><label for="do-level">Choose a Level.</label><input id="do-level" type="number" min="0" max="20" value="0">' +
              '<div class="helper warn">Manual class disables Hall of Fame</div></div>' +
            '<div class="field"><label for="do-gender">Gender</label>' + selectHtml('do-gender', D.gender.filter(function (v, i, a) { return a.indexOf(v) === i; }), 'Random') + '</div>' +
            '<div class="field"><label for="do-disposition">Disposition</label>' + selectHtml('do-disposition', D.disposition.filter(function (v, i, a) { return a.indexOf(v) === i; }), 'Random') + '</div>' +
            '<div class="field"><label for="do-alignment">Alignment</label>' + selectHtml('do-alignment', D.alignment, 'Random') + '</div>' +
            '<div class="field"><label for="do-goaltivation">Goaltivation</label>' + selectHtml('do-goaltivation', D.goaltivations, 'Random') + '</div>' +
            '<div class="field"><label for="do-look">Unique Look</label>' + selectHtml('do-look', lookOptions, 'Random') + '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<button type="button" class="btn-primary generate-btn" id="generate-btn">' +
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
          '<rect x="3" y="3" width="18" height="18" rx="2"/>' +
          '<circle cx="8.5" cy="8.5" r="1.2" fill="currentColor"/>' +
          '<circle cx="15.5" cy="15.5" r="1.2" fill="currentColor"/>' +
          '<circle cx="12" cy="12" r="1.2" fill="currentColor"/>' +
        '</svg>' +
        'Generate NPC</button>' +

      '<div id="stat-sheet"></div>' +
      '<div id="hof-callout"></div>' +

      '<div class="panel" id="hof-panel">' +
        '<div class="hof-head">' +
          '<span class="section-title">Hall of Fame</span>' +
          '<span class="badge" id="hof-count"></span>' +
        '</div>' +
        '<div id="hof-list" class="hof-list"><div class="placeholder">Loading…</div></div>' +
      '</div>' +
      '</section>';
  }

  function checkHtml(id, label, cap, checked) {
    return '<label class="check" for="' + id + '">' +
      '<input type="checkbox" id="' + id + '"' + (checked ? ' checked' : '') + '>' +
      '<span class="box" aria-hidden="true"></span>' +
      '<span class="txt"><span class="lbl">' + esc(label) + '</span>' +
      (cap ? '<span class="cap">' + esc(cap) + '</span>' : '') + '</span></label>';
  }

  /* ---------- render: stat sheet ---------- */
  function renderStatSheet() {
    var host = document.getElementById('stat-sheet');
    var callout = document.getElementById('hof-callout');
    if (!host) return;
    var rec = session.lastNpc;
    if (!rec) {
      host.innerHTML = '<div class="panel empty-state">Roll an Alyrian NPC above — leave Direct Options blank to randomize any trait.</div>';
      callout.innerHTML = '';
      return;
    }
    var n = rec.npc;
    var rows = [
      ['Classification', n.classification], ['Ancestry', n.ancestry],
      ['Class', n.cls], ['Level', n.level],
      ['Gender', n.gender], ['Disposition', n.disposition],
      ['Alignment', n.alignment]
    ];
    if (n.uniqueLook) rows.push(['Unique Look', n.uniqueLook]);
    var grid = rows.map(function (r) {
      return '<div class="kv"><span class="k">' + esc(r[0]) + '</span><span class="v">' + esc(r[1]) + '</span></div>';
    }).join('');

    host.innerHTML = '<div class="output-card stat-card">' +
      '<div class="output-head">' +
        '<span class="output-label">Generated NPC</span>' +
        '<span class="lvl-badge">Level ' + n.level + ' ' + esc(n.cls) + '</span>' +
        '<button type="button" class="btn-ghost copy-btn" id="copy-npc">Copy Text</button>' +
      '</div>' +
      '<div class="stat-body">' +
        '<div class="stat-name">' + esc(rec.name) + '</div>' +
        '<div class="stat-grid">' + grid + '</div>' +
        '<div class="stat-goal"><span class="k">Goaltivation</span><p>' + esc(n.goaltivation) + '</p></div>' +
      '</div></div>';

    document.getElementById('copy-npc').addEventListener('click', function () {
      var txt = 'Name: ' + rec.name +
        '\nClassification: ' + n.classification +
        '\nAncestry: ' + n.ancestry +
        '\nClass: ' + n.cls +
        '\nLevel: ' + n.level +
        '\nGender: ' + n.gender +
        '\nDisposition: ' + n.disposition +
        '\nAlignment: ' + n.alignment +
        (n.uniqueLook ? '\nUnique Look: ' + n.uniqueLook : '') +
        '\nGoaltivation: ' + n.goaltivation;
      var btn = document.getElementById('copy-npc');
      function done() { btn.textContent = 'Copied ✓'; btn.classList.add('copied'); setTimeout(function () { btn.textContent = 'Copy Text'; btn.classList.remove('copied'); }, 1600); }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, done);
      else done();
    });

    /* High-level callout */
    if (n.level >= 5 && !rec.noHof) {
      callout.innerHTML = '<div class="hof-callout">' +
        '<div><div class="callout-title">High-Level NPC Rolled (Level 5+)</div>' +
        '<div class="callout-sub">Consider adding them to the Hall of Fame below.</div></div>' +
        '<button type="button" class="btn-secondary" id="hof-add"' + (rec.hofAdded ? ' disabled' : '') + '>' +
        (rec.hofAdded ? 'Added to Hall of Fame ✓' : 'Add to Hall of Fame') + '</button></div>';
      var addBtn = document.getElementById('hof-add');
      if (addBtn && !rec.hofAdded) addBtn.addEventListener('click', hofAdd);
    } else {
      callout.innerHTML = '';
    }
  }

  /* ---------- render: HOF ---------- */
  function renderHof() {
    var list = document.getElementById('hof-list');
    var count = document.getElementById('hof-count');
    if (!list) return;
    var entries = session.hofAvailable ? (session.hofEntries || []) : session.hofLocal;
    if (session.hofAvailable === false) {
      count.textContent = session.hofLocal.length ? session.hofLocal.length + ' (session)' : '';
      list.innerHTML = '<div class="placeholder">Hall of Fame service unavailable — entries saved this session are kept locally.</div>' +
        session.hofLocal.map(function (l) {
          return '<div class="hof-entry">' + esc(l) + '</div>';
        }).join('');
      return;
    }
    count.textContent = entries.length ? String(entries.length) : '';
    if (!entries.length) {
      list.innerHTML = '<div class="placeholder">No NPCs in the Hall of Fame yet.</div>';
      return;
    }
    list.innerHTML = entries.map(function (l) {
      return '<div class="hof-entry">' + esc(l) + '</div>';
    }).join('');
  }

  /* ---------- mount ---------- */
  function mount(root) {
    /* checkbox wiring */
    var direct = root.querySelector('#opt-direct');
    var directPanel = root.querySelector('#direct-panel');
    direct.addEventListener('change', function () {
      directPanel.hidden = !direct.checked;
    });

    var clsSel = root.querySelector('#do-class');
    var levelWrap = root.querySelector('#do-level-wrap');
    clsSel.addEventListener('change', function () {
      levelWrap.hidden = !clsSel.value;
    });

    var classSel = root.querySelector('#do-classification');
    var ancSel = root.querySelector('#do-ancestry');
    classSel.addEventListener('change', function () {
      // rebuild ancestry options for the chosen classification
      ancSel.innerHTML = '';
      if (!classSel.value) {
        ancSel.disabled = true;
        ancSel.innerHTML = '<option value="">Pick Classification first</option>';
        return;
      }
      ancSel.disabled = false;
      ancSel.innerHTML = '<option value="">Random</option>' +
        D.ancestries[classSel.value].filter(function (v, i, a) { return a.indexOf(v) === i; })
          .map(function (o) { return '<option value="' + esc(o) + '">' + esc(o) + '</option>'; }).join('');
    });

    root.querySelector('#do-reset').addEventListener('click', function () {
      ['#do-name', '#do-classification', '#do-class', '#do-gender', '#do-disposition',
       '#do-alignment', '#do-goaltivation', '#do-look'].forEach(function (sel) {
        var el = root.querySelector(sel);
        if (el) el.value = '';
      });
      root.querySelector('#do-level').value = '0';
      levelWrap.hidden = true;
      ancSel.disabled = true;
      ancSel.innerHTML = '<option value="">Pick Classification first</option>';
    });

    root.querySelector('#generate-btn').addEventListener('click', function () {
      // capture the custom name into session state BEFORE generating
      var nameEl = root.querySelector('#do-name');
      session.lastName = root.querySelector('#opt-direct').checked && nameEl ? nameEl.value.trim() : '';
      generate();
      renderStatSheet();
      var sheet = document.getElementById('stat-sheet');
      if (sheet) sheet.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    renderStatSheet();
    renderHof();
    hofProbe().then(renderHof);
  }

  window.MawaeNpc = { render: render, mount: mount };
})();