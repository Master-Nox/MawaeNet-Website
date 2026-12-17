/* ==========================================================================
   MawaeNet — app.js
   SPA shell: top nav, footer, mobile bottom tabs, routes, focus toggle.
   Depends on router.js (window.MawaeRouter) + sim-bridge.js (window.MawaeSimBridge).
   ========================================================================== */
(function () {
  'use strict';

  /* ---------- inline logo (trimmed viewBox per ADVICE §4.1) ---------- */
  var MARK_VIEWBOX = '72 22 368 468';
  var MARK_POLYGONS =
    '<polygon points="76,90 118.85,164.22 118.85,486 76,411.78"/>' +
    '<polygon points="76,26 125.48,26 237.52,220.06 212.78,262.91"/>' +
    '<polygon points="386.52,26 436,26 256,337.77 231.26,294.92"/>' +
    '<polygon points="436,90 393.15,164.22 393.15,486 436,411.78"/>';

  function markSvg(cls) {
    return '<svg class="' + (cls || '') + '" viewBox="' + MARK_VIEWBOX + '" fill="#e3256b" ' +
      'xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' + MARK_POLYGONS + '</svg>';
  }

  /* ---------- nav / tab data ---------- */
  var NAV = [
    { path: '/', label: 'Home', icon: 'home' },
    { path: '/cipher', label: 'Cipher', icon: 'key' },
    { path: '/npc-generator', label: 'NPC Generator', icon: 'users', short: 'NPCs' },
    { path: '/level-distribution', label: 'Level Distribution', icon: 'chart', short: 'Levels' }
  ];

  var ICONS = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/></svg>',
    key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.7-8.7"/><path d="m15 7 2.5 2.5"/><path d="m18 4 2 2"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5"/><circle cx="17.5" cy="9" r="2.5"/><path d="M16.5 14.6c2.3.4 4 2 4.5 4.4"/></svg>',
    chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V6"/><path d="M4 20h16"/><rect x="7" y="12" width="3" height="8"/><rect x="12" y="8" width="3" height="12"/><rect x="17" y="14" width="3" height="6"/></svg>',
    cipher: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10" width="16" height="10" rx="1"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15" r="1.6"/></svg>',
    npc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8z"/></svg>',
    levels: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19V9"/><path d="M10 19V5"/><path d="M16 19v-8"/><path d="M21 19H3"/></svg>',
    focus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M3 8V5a2 2 0 0 1 2-2h3"/><path d="M16 3h3a2 2 0 0 1 2 2v3"/><path d="M21 16v3a2 2 0 0 1-2 2h-3"/><path d="M8 21H5a2 2 0 0 1-2-2v-3"/></svg>'
  };

  /* ---------- top bar ---------- */
  // Outside-click-to-close handler for the quality popover. Bound ONCE at boot
  // (not per renderTopbar) — renderTopbar re-runs on every route change, and a
  // document-level listener added there would accumulate one per route.
  function onDocClick(e) {
    var qPop = document.getElementById('quality-pop');
    if (!qPop || qPop.hidden) return;
    if (!qPop.contains(e.target)) {
      qPop.hidden = true;
      var qBtn = document.getElementById('quality-btn');
      if (qBtn) qBtn.setAttribute('aria-expanded', 'false');
    }
  }

  function renderTopbar(activePath) {
    var el = document.getElementById('topbar');
    var links = NAV.map(function (n) {
      var active = n.path === activePath ? ' active' : '';
      var aria = n.path === activePath ? ' aria-current="page"' : '';
      return '<a class="nav-link' + active + '" data-link href="' + n.path + '"' + aria + '>' + n.label + '</a>';
    }).join('');

    el.innerHTML =
      '<a class="brand" data-link href="/">' + markSvg() + '<span>MawaeNet</span></a>' +
      '<nav class="nav-links" aria-label="Routes">' + links + '</nav>' +
      '<div class="nav-utils">' +
        '<div class="quality-wrap">' +
          '<button class="quality-btn" id="quality-btn" type="button" aria-haspopup="true" aria-expanded="false">' +
            'Quality: <span id="quality-value">Auto</span>' +
          '</button>' +
          '<div class="quality-pop" id="quality-pop" hidden>' +
            '<button class="q-opt" data-q="auto">Auto</button>' +
            '<button class="q-opt" data-q="low">Low</button>' +
            '<button class="q-opt" data-q="high">High</button>' +
            '<div class="q-sep" role="separator"></div>' +
            '<button class="q-opt" id="reduce-motion-opt" aria-pressed="false">Reduce motion: Off</button>' +
          '</div>' +
        '</div>' +
        '<button class="focus-toggle" id="focus-toggle" type="button" aria-pressed="false">' +
          '<span class="dot" aria-hidden="true"></span>' + ICONS.focus +
          '<span id="focus-label">Focus Sim</span>' +
        '</button>' +
      '</div>';

    var btn = document.getElementById('focus-toggle');
    btn.addEventListener('click', function () { window.MawaeSimBridge.toggleFocus(); });

    // Quality popover (DESIGN-SPEC §4.2): persists in localStorage; forwarded
    // to the sim bridge via MawaeSimBridge.setQuality.
    var qBtn = document.getElementById('quality-btn');
    var qPop = document.getElementById('quality-pop');
    var qValue = document.getElementById('quality-value');
    var savedQ = 'auto';
    try { savedQ = localStorage.getItem('mawae-quality') || 'auto'; } catch (e) { /* private mode */ }
    qValue.textContent = savedQ === 'low' ? 'Low' : savedQ === 'high' ? 'High' : 'Auto';
    qBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = qPop.hidden;
      qPop.hidden = !open;
      qBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    qPop.addEventListener('click', function (e) {
      var opt = e.target.closest('.q-opt');
      if (!opt || opt.id === 'reduce-motion-opt') return; // handled separately
      savedQ = opt.getAttribute('data-q');
      qValue.textContent = opt.textContent;
      try { localStorage.setItem('mawae-quality', savedQ); } catch (err) { /* noop */ }
      qPop.hidden = true;
      qBtn.setAttribute('aria-expanded', 'false');
      window.MawaeSimBridge.setQuality(savedQ);
    });

    // Reduce-motion opt-in (explicit user choice; NOT the OS media query —
    // some browsers report prefers-reduced-motion:reduce by default, which
    // would otherwise silently freeze the ambient sim).
    var rmOpt = document.getElementById('reduce-motion-opt');
    function syncRmLabel(on) {
      if (!rmOpt) return;
      rmOpt.textContent = 'Reduce motion: ' + (on ? 'On' : 'Off');
      rmOpt.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    syncRmLabel(window.MawaeSimBridge.isReducedMotionOptIn());
    if (rmOpt) rmOpt.addEventListener('click', function (e) {
      e.stopPropagation();
      syncRmLabel(window.MawaeSimBridge.toggleReducedMotion());
    });
    window.MawaeSimBridge.setQuality(savedQ); // forward persisted choice to sim
  }

  /* ---------- footer ---------- */
  function renderFooter() {
    var el = document.getElementById('footer');
    el.innerHTML =
      '<div class="footer-inner">' +
        '<span class="contact">Questions? Reach out on Discord ' +
          '<span class="handle" id="discord-handle" role="button" tabindex="0" title="Click to copy">@masternox</span>' +
        '</span>' +
        '<span class="links">' +
          '<a class="link-secondary" href="https://home.mawae.net" rel="noopener">Private Dashboard ↗</a>' +
          '<a class="link-ghost" href="https://account.mawae.net/reset-password/step1">Forgot Password?</a>' +
        '</span>' +
      '</div>';

    var handle = document.getElementById('discord-handle');
    function copyHandle() {
      var t = '@masternox';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(t).then(function () { flashCopied(handle); });
      }
    }
    handle.addEventListener('click', copyHandle);
    handle.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); copyHandle(); }
    });
  }

  function flashCopied(el) {
    var orig = el.textContent;
    el.textContent = 'Copied';
    el.style.color = 'var(--status-success)';
    setTimeout(function () { el.textContent = orig; el.style.color = ''; }, 1200);
  }

  /* ---------- bottom tabs ---------- */
  function renderTabs(activePath) {
    var el = document.getElementById('bottom-tabs');
    el.innerHTML = NAV.map(function (n) {
      var active = n.path === activePath ? ' active' : '';
      var aria = n.path === activePath ? ' aria-current="page"' : '';
      var label = n.short || n.label;
      return '<a class="tab' + active + '" data-link href="' + n.path + '"' + aria + '>' +
        ICONS[n.icon] + '<span>' + label + '</span></a>';
    }).join('');
  }

  /* ---------- routes ---------- */
  function landingHtml() {
    var cards = [
      { idx: '01', href: '/cipher', title: 'Alyrian Cipher', icon: 'cipher',
        desc: 'Encode and decode English text in the fictional Alyrian language.' },
      { idx: '02', href: '/npc-generator', title: 'NPC Generator', icon: 'npc',
        desc: 'Roll a ready-to-play Alyrian NPC with stats, backstory, and goaltivation.' },
      { idx: '03', href: '/level-distribution', title: 'Population Level Distribution', icon: 'levels',
        desc: 'Model how class levels spread across an Alyra settlement population.' }
    ];
    var grid = cards.map(function (c) {
      return '<a class="route-card" data-link href="' + c.href + '" data-sim-wall="static">' +
        '<span class="top-row"><span class="idx">' + c.idx + '</span><span class="icon">' + ICONS[c.icon] + '</span></span>' +
        '<h3>' + c.title + '</h3><p>' + c.desc + '</p>' +
        '<span class="open">Open tool <span class="arrow">→</span></span>' +
        '</a>';
    }).join('');

    return '<section class="route-enter">' +
      '<div class="hero">' +
        '<div class="hero-emblem">' + markSvg() + '</div>' +
        '<h1>MawaeNet</h1>' +
        '<p>Tools and features available on the public MawaeNet — Alyra tabletop utilities, built for DMs and players.</p>' +
      '</div>' +
      '<div class="card-grid">' + grid + '</div>' +
      '</section>';
  }

  function placeholderHtml(title, desc) {
    return '<section class="route-enter"><div class="panel">' +
      '<div class="eyebrow">MawaeNet / Tool</div>' +
      '<h1>' + title + '</h1>' +
      '<p>' + desc + '</p>' +
      '<span class="tag">Phase 2 — tool implementation pending</span>' +
      '</div></section>';
  }

  var ROUTES = [
    { path: '/', title: 'MawaeNet — Alyra tabletop utilities', render: landingHtml },
    { path: '/cipher', title: 'Alyrian Cipher — MawaeNet',
      render: function () { return window.MawaeCipher.render(); },
      mount: function (root) { window.MawaeCipher.mount(root); } },
    { path: '/npc-generator', title: 'NPC Generator — MawaeNet',
      render: function () { return window.MawaeNpc.render(); },
      mount: function (root) { window.MawaeNpc.mount(root); } },
    { path: '/level-distribution', title: 'Level Distribution — MawaeNet',
      render: function () { return window.MawaeLevels.render(); },
      mount: function (root) { window.MawaeLevels.mount(root); } }
  ];

  function notFoundHtml() {
    return '<section class="route-enter"><div class="panel">' +
      '<div class="eyebrow">MawaeNet / 404</div>' +
      '<h1>Page not found</h1>' +
      '<p>That route does not exist. Head back to the landing page.</p>' +
      '<a class="link-secondary" data-link href="/" style="margin-top:16px">← Home</a>' +
      '</div></section>';
  }

  /* ---------- render / navigate ---------- */
  var contentEl = document.getElementById('content');

  function onRoute(path, route) {
    document.title = route.notFound ? 'Not found — MawaeNet'
      : (route.title || 'MawaeNet');
    contentEl.innerHTML = route.notFound ? notFoundHtml() : route.render();
    if (!route.notFound && typeof route.mount === 'function') route.mount(contentEl);
    renderTopbar(path);
    renderTabs(path);
    // Route-aware wall projection: the bridge clears walls off-route and
    // re-projects on the landing route. Re-measure once after the card-entry
    // animation settles (rects shift briefly during entry).
    window.MawaeSimBridge.setRoute(path);
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { window.MawaeSimBridge.pushWalls(); });
    });
    window.scrollTo(0, 0);
  }

  /* ---------- focus toggle sync ---------- */
  document.addEventListener('mawae:focus-change', function (e) {
    var label = document.getElementById('focus-label');
    var btn = document.getElementById('focus-toggle');
    if (label) label.textContent = e.detail.focus ? 'Exit Focus' : 'Focus Sim';
    if (btn) btn.setAttribute('aria-pressed', e.detail.focus ? 'true' : 'false');
  });

  /* Esc exits focus mode (ADVICE pitfall #7) */
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && window.MawaeSimBridge.isFocus()) {
      window.MawaeSimBridge.setFocus(false);
    }
  });

  /* Quality popover outside-click close — bound once, survives route changes. */
  document.addEventListener('click', onDocClick);

  /* ---------- boot ---------- */
  renderFooter();
  document.getElementById('exit-focus').addEventListener('click', function () {
    window.MawaeSimBridge.setFocus(false);
  });
  window.MawaeRouter.start({
    routes: ROUTES,
    notFound: true,
    onChange: onRoute
  });
})();