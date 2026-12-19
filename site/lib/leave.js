// Leaving a screen with unsaved work asks first: a reload or closing the tab
// (beforeunload), and going elsewhere in the site (the hash). app.js loads this before
// adding its router's hashchange listener, so this one runs first and can keep the
// screen: listeners on window run in the order they were added, and the screens
// themselves load later (on first use).

let guarded = null; // { stage, here, back, unsaved, message }: the screen on show

/** `stage` (the screen's element) asks `message` on leaving while `unsaved()`. */
export function guardLeaving(stage, unsaved, message) {
  guarded = { stage, here: location.hash, back: false, unsaved, message };
}

globalThis.window?.addEventListener?.("beforeunload", (e) => {
  if (guarded?.stage.isConnected && guarded.unsaved()) {
    e.preventDefault();
    e.returnValue = "";
  }
});

globalThis.window?.addEventListener?.("hashchange", (e) => {
  const g = guarded;
  if (!g?.stage.isConnected) return;
  if (g.back) {
    g.back = false;
    e.stopImmediatePropagation();
    return;
  }
  if (location.hash === g.here || !g.unsaved()) {
    g.here = location.hash;
    return;
  }
  if (!window.confirm(g.message)) {
    e.stopImmediatePropagation();
    g.back = true;
    location.hash = g.here;
  }
}, true);
