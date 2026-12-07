// Homepage: loads the 3D intro on demand. A module, so import() works. Moved out of index.html for the CSP.
  // ?v= makes browsers fetch the new file after an update instead of a cached copy
  window.diobaLoad3D = function () { return import('./intro3d.js?v=20261207reveal'); };
  window.dispatchEvent(new Event('dioba-3d-ready'));
