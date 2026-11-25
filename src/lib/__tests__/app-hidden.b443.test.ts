// @vitest-environment jsdom
//
// B443: a minimized window (WebView2 keeps its page visible and drawing) puts the app into its own
// hidden state: the endless animations paused, the root marker set, and the subscribers (the stream
// batch, the display tickers, the sweep wave) told; restore clears it in one pass.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  APP_HIDDEN_ATTR,
  MINIMIZED_RECHECK_MS,
  isAppHidden,
  isWindowMinimized,
  setWindowMinimized,
  startAppHiddenWatch,
  subscribeAppHidden,
  __resetAppHiddenForTests,
  type MinimizeSource,
} from "../app-hidden";
import { syncSweeps } from "../sweep-sync";

let visibility: "visible" | "hidden" = "visible";
beforeEach(() => {
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  __resetAppHiddenForTests();
});
afterEach(() => {
  vi.useRealTimers();
  __resetAppHiddenForTests();
});

const root = () => document.documentElement;

describe("B443 the app's hidden switch", () => {
  it("THE CASE: minimize pauses (root attribute, subscribers told), restore resumes", () => {
    const told: boolean[] = [];
    subscribeAppHidden((h) => told.push(h));
    setWindowMinimized(true);
    expect(isWindowMinimized()).toBe(true);
    expect(isAppHidden()).toBe(true);
    expect(root().hasAttribute(APP_HIDDEN_ATTR)).toBe(true);
    setWindowMinimized(true); // a second report of the same state is no news
    setWindowMinimized(false);
    expect(isAppHidden()).toBe(false);
    expect(root().hasAttribute(APP_HIDDEN_ATTR)).toBe(false);
    expect(told).toEqual([true, false]);
  });

  it("a page the browser already hides (macOS) gets no attribute: it draws nothing anyway", () => {
    visibility = "hidden";
    setWindowMinimized(true);
    expect(isAppHidden()).toBe(true);
    expect(root().hasAttribute(APP_HIDDEN_ATTR)).toBe(false);
  });

  it("the endless animations pause and resume where they stood; a one-shot one runs out", () => {
    const anim = (iterations: number) => {
      const a = {
        playState: "running" as AnimationPlayState,
        effect: { getTiming: () => ({ iterations }), target: document.body },
        pause: vi.fn(() => void (a.playState = "paused")),
        play: vi.fn(() => void (a.playState = "running")),
      };
      return a;
    };
    const sweep = anim(Infinity);
    const fade = anim(1);
    const gone = anim(Infinity);
    gone.effect.target = document.createElement("div"); // its element leaves the page while minimized
    (document as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [sweep, fade, gone];
    setWindowMinimized(true);
    expect(sweep.pause).toHaveBeenCalledTimes(1);
    expect(gone.pause).toHaveBeenCalledTimes(1);
    expect(fade.pause).not.toHaveBeenCalled();
    // a pane starts working while minimized: its band starts and is paused too
    const late = anim(Infinity);
    (document.body as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [late];
    document.body.dispatchEvent(new Event("animationstart", { bubbles: true }));
    expect(late.pause).toHaveBeenCalledTimes(1);
    setWindowMinimized(false);
    expect(sweep.play).toHaveBeenCalledTimes(1);
    expect(late.play).toHaveBeenCalledTimes(1);
    expect(gone.play).not.toHaveBeenCalled();
    expect(fade.play).not.toHaveBeenCalled();
    // shown: a band that starts now is left running
    const fresh = anim(Infinity);
    (document.body as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [fresh];
    document.body.dispatchEvent(new Event("animationstart", { bubbles: true }));
    expect(fresh.pause).not.toHaveBeenCalled();
  });

  it("the sweep wave is not synced while paused (a start time would restart a band for good)", () => {
    const anim = { animationName: "lc-b217-sweep", startTime: 999, effect: { target: null } };
    (document as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [anim];
    setWindowMinimized(true);
    expect(syncSweeps(document)).toBe(0);
    expect(anim.startTime).toBe(999);
  });
});

function fakeWindow(minimized = false) {
  const w = {
    minimized,
    resized: null as null | (() => void),
    focus: null as null | (() => void),
    asked: 0,
    offs: 0,
  };
  const source: MinimizeSource = {
    isMinimized: async () => {
      w.asked++;
      return w.minimized;
    },
    onResized: async (cb) => {
      w.resized = cb;
      return () => void w.offs++;
    },
    onFocusChanged: async (cb) => {
      w.focus = cb;
      return () => void w.offs++;
    },
  };
  return { w, source };
}
const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe("B443 following the Tauri window", () => {
  it("a resize asks isMinimized(): minimize and restore switch the state", async () => {
    const { w, source } = fakeWindow();
    const stop = startAppHiddenWatch(Promise.resolve(source));
    await settle();
    expect(isAppHidden()).toBe(false);
    w.minimized = true;
    w.resized!();
    await settle();
    expect(isWindowMinimized()).toBe(true);
    w.minimized = false;
    w.focus!();
    await settle();
    expect(isWindowMinimized()).toBe(false);
    stop();
    expect(w.offs).toBe(2);
  });

  it("a restore whose event never came is found by the poll while minimized", async () => {
    vi.useFakeTimers();
    const { w, source } = fakeWindow(true);
    const stop = startAppHiddenWatch(Promise.resolve(source));
    await settle();
    expect(isWindowMinimized()).toBe(true); // asked once at the start
    w.minimized = false; // restored, no event
    await vi.advanceTimersByTimeAsync(MINIMIZED_RECHECK_MS);
    expect(isWindowMinimized()).toBe(false);
    const asked = w.asked;
    await vi.advanceTimersByTimeAsync(MINIMIZED_RECHECK_MS * 3);
    expect(w.asked).toBe(asked); // shown again: the poll stopped
    stop();
  });

  it("the page's own visibilitychange is followed too", async () => {
    const told: boolean[] = [];
    subscribeAppHidden((h) => told.push(h));
    const stop = startAppHiddenWatch(Promise.resolve(null));
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(told).toEqual([true, false]);
    stop();
  });
});
