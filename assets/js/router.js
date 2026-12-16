/* ==========================================================================
   MawaeNet — router.js
   Tiny History-API SPA router with file:// fallback (no server needed).
   Exposes window.MawaeRouter.
   ========================================================================== */
(function () {
  'use strict';

  var routes = [];           // [{ path, title, render }]
  var notFound = null;       // render fn
  var currentPath = null;
  var onChange = null;       // called after every navigation with (path, route)
  var useHash = false;

  function normalize(p) {
    if (!p) return '/';
    p = p.split('#')[0].split('?')[0];
    if (p.length > 1 && p.charAt(p.length - 1) === '/') p = p.slice(0, -1);
    return p === '' ? '/' : p;
  }

  function readPath() {
    if (useHash) {
      var h = window.location.hash || '';
      return normalize(h.replace(/^#/, '') || '/');
    }
    return normalize(window.location.pathname);
  }

  function writePath(p) {
    if (useHash) {
      window.location.hash = p === '/' ? '#/' : '#' + p;
    } else {
      window.history.pushState({ path: p }, '', p);
    }
  }

  function match(path) {
    for (var i = 0; i < routes.length; i++) {
      if (routes[i].path === path) return routes[i];
    }
    return null;
  }

  function navigate(p, opts) {
    opts = opts || {};
    var path = normalize(p);
    var route = match(path);
    if (!route) route = { path: path, notFound: true };
    currentPath = path;
    if (!opts.silent) writePath(path);
    if (typeof onChange === 'function') onChange(path, route);
    return route;
  }

  function start(cfg) {
    routes = cfg.routes || [];
    notFound = cfg.notFound || null;
    onChange = cfg.onChange || null;

    // file:// or non-root hosting → hash routing fallback.
    useHash = cfg.forceHash === true ||
      window.location.protocol === 'file:' ||
      window.location.origin === 'null';

    if (!useHash) {
      window.addEventListener('popstate', function () { navigate(readPath(), { silent: true }); });
    } else {
      window.addEventListener('hashchange', function () { navigate(readPath(), { silent: true }); });
    }

    // Initial render (do not rewrite the URL).
    navigate(readPath(), { silent: true });
  }

  // Delegated click capture for internal links.
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest('a[data-link]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (!href || href.charAt(0) !== '/' || href.indexOf('//') === 0) return; // external/protocol-relative: ignore
    e.preventDefault();
    navigate(href);
  });

  window.MawaeRouter = {
    start: start,
    navigate: navigate,
    get current() { return currentPath; },
    isHash: function () { return useHash; }
  };
})();