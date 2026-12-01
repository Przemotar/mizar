// B443: the app's own "nobody can see me" state.
//
// A minimized WebView2 window never hides its page (MEASURED 2026-11-02 on the real window: no
// visibilitychange, frames keep running), so every working pane kept animating and re-rendering
// for nobody: the endless working animations alone ~180 ms/s of main thread with four working
// panes, plus a React commit per stream frame. Tauri does report it: a minimize is a resize (to
// 0x0 on Windows), and `isMinimized()` answers. While the window is minimized and the page itself
// still counts as visible, this module
//   - pauses every endless animation on the page (the working sweeps, pulses, shimmers, spinners)
//     through the Web Animations API, and one that starts meanwhile; a one-shot animation runs out
//     as before (its end may move state on). The first version paused them with a stylesheet rule
//     under the root attribute: removing the attribute restyled the whole document on restore
//     (MEASURED: the unhide frame 31 -> 254 ms); a play() per paused animation restyles nothing;
//   - sets `data-app-hidden` on the root element (a marker no rule matches: what is paused, for the
//     sweep wave and the gate);
//   - tells its subscribers (`subscribeAppHidden`): the stream batch coalesces records on a slow
//     timer instead of every frame, display-only tickers rest, the sweep wave stops being synced.
// Restore clears it in one pass: the animations resume where they were, every queued record is
// applied in one commit, the tickers read the time again.
//
// A page the browser hides itself (macOS: WKWebView hides a minimized window's page) already runs
// no frames and no CSS animations, and the code that cares reads `document.visibilityState` as
// before; there nothing is paused and the root attribute is never set, so nothing extra happens. `isAppHidden()` is true in
// both cases. What never rests: PTY reading and parsing, the records that end a turn or ask him
// something (applied at once, stream-record-batch.ts), notifications and attention marks, polls and
// timers that decide behaviour.

import { useSyncExternalStore } from "react";

export const APP_HIDDEN_ATTR = "data-app-hidden";
/** While minimized, how often a poll asks whether the window came back (a missed restore event). */
export const MINIMIZED_RECHECK_MS = 1500;

let minimized = false;
let hidden = false;
const listeners = new Set<(hidden: boolean) => void>();

const docHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

/** The window is minimized (Tauri says so), whatever the page's own visibility. */
export function isWindowMinimized(): boolean {
  return minimized;
}

/** Nobody can see the app: the window is minimized, or the browser hid the page. */
export function isAppHidden(): boolean {
  return minimized || docHidden();
}

const paused = new Set<Animation>();
let pausing = false;

const endless = (a: Animation) => (a.effect as KeyframeEffect | null)?.getTiming?.().iterations === Infinity;

function pauseEndless(list: Animation[]): void {
  for (const a of list) {
    if (a.playState !== "running" || !endless(a)) continue;
    a.pause();
    paused.add(a);
  }
}

/** An endless animation that starts while paused (a pane begins working) is paused too. */
const onAnimationStart = (e: Event) => {
  const t = e.target as Element | null;
  if (pausing && t && typeof t.getAnimations === "function") pauseEndless(t.getAnimations({ subtree: true }));
};

function setPaused(next: boolean): void {
  if (typeof document === "undefined" || next === pausing) return;
  pausing = next;
  document.documentElement.toggleAttribute(APP_HIDDEN_ATTR, next);
  if (next) {
    document.addEventListener("animationstart", onAnimationStart, true);
    if (typeof document.getAnimations === "function") pauseEndless(document.getAnimations());
    return;
  }
  document.removeEventListener("animationstart", onAnimationStart, true);
  // each where it stood; one whose element left the page meanwhile is left alone
  for (const a of paused) {
    const target = (a.effect as KeyframeEffect | null)?.target;
    if (a.playState === "paused" && (!target || target.isConnected)) a.play();
  }
  paused.clear();
}

function update(): void {
  // the pause is only for a page the browser still draws
  setPaused(minimized && !docHidden());
  const next = isAppHidden();
  if (next === hidden) return;
  hidden = next;
  for (const l of [...listeners]) {
    try {
      l(next);
    } catch (err) {
      console.error("[app-hidden] a listener failed", err);
    }
  }
}

/** What Tauri reported: the window is (no longer) minimized. */
export function setWindowMinimized(next: boolean): void {
  if (minimized === next) return;
  minimized = next;
  update();
}

/** Called with the new value each time `isAppHidden()` changes. Returns the unsubscribe. I0048: the
 *  page's own visibility is followed from the first subscriber on (a window without App's watch). */
export function subscribeAppHidden(l: (hidden: boolean) => void): () => void {
  if (listeners.size === 0 && typeof document !== "undefined") document.addEventListener("visibilitychange", update);
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** `isAppHidden()` as React state, as the subscribers were last told (display-only tickers rest on it). */
export function useAppHidden(): boolean {
  return useSyncExternalStore(subscribeAppHidden, () => hidden, () => false);
}

/** The part of Tauri's window this watch uses (a seam for the tests). */
export interface MinimizeSource {
  isMinimized: () => Promise<boolean>;
  onResized: (cb: () => void) => Promise<() => void>;
  onFocusChanged: (cb: () => void) => Promise<() => void>;
}

async function tauriWindow(): Promise<MinimizeSource | null> {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const w = getCurrentWindow();
    return {
      isMinimized: () => w.isMinimized(),
      onResized: (cb) => w.onResized(() => cb()),
      onFocusChanged: (cb) => w.onFocusChanged(() => cb()),
    };
  } catch {
    return null; // not inside Tauri (vitest, a browser)
  }
}

/**
 * Follow the window: a resize or a focus change asks `isMinimized()` (one question in flight, a
 * change meanwhile asks once more); while minimized a slow poll asks too, so a restore whose event
 * was missed cannot leave the app paused. The page's own visibilitychange is followed as well.
 * Returns the cleanup. Called once from App.
 */
export function startAppHiddenWatch(source: Promise<MinimizeSource | null> = tauriWindow()): () => void {
  let stopped = false;
  let asking = false;
  let again = false;
  let poll = 0;
  const offs: Array<() => void> = [];
  let win: MinimizeSource | null = null;

  const setPoll = () => {
    if (minimized && !poll) poll = window.setInterval(() => void ask(), MINIMIZED_RECHECK_MS);
    else if (!minimized && poll) {
      window.clearInterval(poll);
      poll = 0;
    }
  };
  const ask = async (): Promise<void> => {
    if (!win || stopped) return;
    if (asking) {
      again = true;
      return;
    }
    asking = true;
    try {
      do {
        again = false;
        const m = await win.isMinimized();
        if (stopped) return;
        setWindowMinimized(m);
        setPoll();
      } while (again);
    } catch {
      /* the window is going away */
    } finally {
      asking = false;
    }
  };
  const onVisibility = () => { update(); void ask(); }; // review: a page the browser itself shows again (WKWebView) re-asks Tauri at once
  document.addEventListener("visibilitychange", onVisibility);

  void source.then(async (w) => {
    if (!w || stopped) return;
    win = w;
    const subs = await Promise.allSettled([w.onResized(() => void ask()), w.onFocusChanged(() => void ask())]);
    for (const s of subs) {
      if (s.status !== "fulfilled") continue;
      if (stopped) s.value();
      else offs.push(s.value);
    }
    await ask();
  });

  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", onVisibility);
    for (const off of offs) off();
    if (poll) window.clearInterval(poll);
    poll = 0;
  };
}

/** Tests: back to a visible, unminimized window with no listeners. */
export function __resetAppHiddenForTests(): void {
  minimized = false;
  hidden = false;
  listeners.clear();
  setPaused(false);
}
