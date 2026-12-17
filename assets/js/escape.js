/* ==========================================================================
   MawaeNet — escape.js (shared HTML-escape helper)
   Single definition of the HTML-escape used by every page script and the
   private dashboard bridge copy. Load order: escape.js must be included
   BEFORE any script that uses window.MawaeEscape (index.html, private/index.html).
   ========================================================================== */
(function () {
  'use strict';
  window.MawaeEscape = function (s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };
})();