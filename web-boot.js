// @ts-check
// Network+ Web bootstrap. Runs before panel.js.
//
// The panel reaches for the extension API by name. Outside an extension the
// name is missing in Firefox and Safari, and in Chrome and Edge it is an object
// without storage, runtime or devtools. An empty object is all the panel
// needs: every extension call is already guarded or falls back to
// localStorage, and with no DevTools network API it never starts a capture.
(function () {
  'use strict';
  window.chrome = window.chrome || {};

  // The panel's saved-capture mode is selected by this query parameter. Add it
  // without a reload so a link to the bare site address still opens that mode.
  const params = new URLSearchParams(window.location.search);
  if (params.get('view') !== 'offline') {
    params.set('view', 'offline');
    window.history.replaceState(null, '', '?' + params.toString() + window.location.hash);
  }
  document.documentElement.setAttribute('data-surface', 'web');
})();
