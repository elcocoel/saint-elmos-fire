/*
 * fire-splash — the ONE shared door-readiness probe.
 *
 * Every Fire shell (macOS / iOS / Android / Windows) reads THIS file verbatim and
 * evaluates it on the DOOR webview to decide when the door has actually PAINTED —
 * not merely finished loading. `didFinish` / `onPageFinished` fire while this
 * single-page app is still a blank white shell, so navigation completion is
 * useless here; we test for real, committed content instead.
 *
 * The file is a single self-evaluating expression returning a boolean, so the
 * shell can hand it straight to WKWebView.evaluateJavaScript /
 * WebView.evaluateJavascript / webContents.executeJavaScript with no wrapping.
 *
 * Do NOT fork this per shell — that is the exact "behavior in >=2 apps" bug the
 * shared-code law forbids. Improve the heuristic HERE and every door inherits it.
 * See README.md ("The dismiss contract").
 */
(function () {
  // The login receiver briefly holds the existing paint probe while the matching
  // illustration decodes. A failed image can never strand the native splash.
  if (window.__fireSplashBackdropPendingUntil > Date.now()) return false;
  // Preferred: the precise flag fire-web raises once its content has committed
  // (DoorReadySignal). Used the moment it is deployed.
  if (window.__fireDoorReady === true) return true;
  // Fallback heuristic — works TODAY against the live door with no web change:
  // real text + an interactive/structural element is on screen (the painted
  // sign-in or Switch Board), not the blank white shell.
  var b = document.body;
  if (!b) return false;
  var txt = (b.innerText || '').trim().length;
  var ui = document.querySelector('button, input, textarea, main, h1, [class*="switch" i], [data-fire-ready]');
  // A phone with no chat open says only "Select a chat."
  return txt > 8 && ui != null;
})();
