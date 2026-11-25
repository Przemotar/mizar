// B217 stage 3 (SPEC § 7): the taskbar / Dock state reaches the window API only when it changes, in
// order, per platform, and a missing API or a denied permission never throws.
// FAILS BEFORE: `taskbar-apply.ts` did not exist.

import { describe, it, expect, vi } from "vitest";
import { createTaskbarApplier, OVERLAY_SIZE, type TaskbarWindow } from "./taskbar-apply";
import { taskbarState } from "./taskbar-state";

function fakeWindow() {
  return {
    setProgressBar: vi.fn(async () => {}),
    setOverlayIcon: vi.fn(async () => {}),
    setBadgeCount: vi.fn(async () => {}),
  };
}

const PIXELS = new Uint8Array(OVERLAY_SIZE * OVERLAY_SIZE * 4);

describe("createTaskbarApplier - Windows", () => {
  it("draws the overlay for the number, sets a paused full bar, and removes both when it clears", async () => {
    const w = fakeWindow();
    const close = vi.fn(async () => {});
    const makeImage = vi.fn(async (_rgba: Uint8Array, size: number) => ({ size, close }));
    const draw = vi.fn(() => PIXELS);
    const a = createTaskbarApplier(() => w, "win", makeImage, draw);

    await a.apply(taskbarState(2, 1, "win"));
    expect(draw).toHaveBeenCalledWith(2);
    expect(makeImage).toHaveBeenCalledWith(PIXELS, OVERLAY_SIZE);
    expect(w.setOverlayIcon).toHaveBeenCalledWith({ size: OVERLAY_SIZE, close });
    expect(close).toHaveBeenCalledTimes(1);
    expect(w.setProgressBar).toHaveBeenLastCalledWith({ status: "paused", progress: 100 });
    expect(w.setBadgeCount).not.toHaveBeenCalled();

    await a.apply(taskbarState(0, 1, "win"));
    expect(w.setOverlayIcon).toHaveBeenLastCalledWith();
    expect(w.setProgressBar).toHaveBeenLastCalledWith({ status: "indeterminate" });

    await a.apply(taskbarState(0, 0, "win"));
    expect(w.setProgressBar).toHaveBeenLastCalledWith({ status: "none" });
  });

  it("sends only what changed", async () => {
    const w = fakeWindow();
    const a = createTaskbarApplier(() => w, "win", async () => ({}), () => PIXELS);
    await a.apply(taskbarState(1, 0, "win"));
    await a.apply(taskbarState(1, 3, "win")); // same overlay, same paused bar
    expect(w.setOverlayIcon).toHaveBeenCalledTimes(1);
    expect(w.setProgressBar).toHaveBeenCalledTimes(1);
    await a.apply(taskbarState(2, 3, "win")); // the number changed, the bar did not
    expect(w.setOverlayIcon).toHaveBeenCalledTimes(2);
    expect(w.setProgressBar).toHaveBeenCalledTimes(1);
  });

  it("the first state is sent in full, so a reload clears what the last page left", async () => {
    const w = fakeWindow();
    const a = createTaskbarApplier(() => w, "win", async () => ({}), () => PIXELS);
    await a.apply(taskbarState(0, 0, "win"));
    expect(w.setOverlayIcon).toHaveBeenCalledWith();
    expect(w.setProgressBar).toHaveBeenCalledWith({ status: "none" });
  });

  it("applies queued states in order, even when drawing an overlay is slow", async () => {
    const w = fakeWindow();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const makeImage = vi.fn(async (rgba: Uint8Array) => {
      if (rgba[0] === 3) await gate;
      return { n: rgba[0] };
    });
    const draw = (n: number) => new Uint8Array([n]);
    const a = createTaskbarApplier(() => w, "win", makeImage, draw);
    const first = a.apply(taskbarState(3, 0, "win"));
    const second = a.apply(taskbarState(4, 0, "win"));
    release();
    await Promise.all([first, second]);
    expect(w.setOverlayIcon.mock.calls.map((c) => (c as unknown[])[0])).toEqual([{ n: 3 }, { n: 4 }]);
  });

  it("no canvas: no overlay, the bar still goes out", async () => {
    const w = fakeWindow();
    const a = createTaskbarApplier(() => w, "win", async () => ({}), () => null);
    await a.apply(taskbarState(1, 0, "win"));
    expect(w.setOverlayIcon).not.toHaveBeenCalled();
    expect(w.setProgressBar).toHaveBeenCalledWith({ status: "paused", progress: 100 });
  });
});

describe("createTaskbarApplier - macOS", () => {
  it("sets the badge and the Dock bar, never the overlay", async () => {
    const w = fakeWindow();
    const a = createTaskbarApplier(() => w, "mac", async () => ({}), () => PIXELS);
    await a.apply(taskbarState(0, 2, "mac"));
    expect(w.setBadgeCount).toHaveBeenLastCalledWith(undefined);
    expect(w.setProgressBar).toHaveBeenLastCalledWith({ status: "indeterminate", progress: 100 });
    await a.apply(taskbarState(3, 2, "mac"));
    expect(w.setBadgeCount).toHaveBeenLastCalledWith(3);
    expect(w.setProgressBar).toHaveBeenLastCalledWith({ status: "none" });
    await a.apply(taskbarState(0, 0, "mac"));
    expect(w.setBadgeCount).toHaveBeenLastCalledWith(undefined);
    expect(w.setOverlayIcon).not.toHaveBeenCalled();
  });
});

describe("createTaskbarApplier - never throws", () => {
  it("rejected calls (a denied permission) are swallowed and later states still go out", async () => {
    const w = {
      setProgressBar: vi.fn(async () => {
        throw new Error("window.set_progress_bar not allowed");
      }),
      setOverlayIcon: vi.fn(() => {
        throw new Error("sync throw");
      }),
    } as unknown as TaskbarWindow;
    const a = createTaskbarApplier(() => w, "win", async () => ({}), () => PIXELS);
    await expect(a.apply(taskbarState(1, 0, "win"))).resolves.toBeUndefined();
    await expect(a.apply(taskbarState(0, 1, "win"))).resolves.toBeUndefined();
    expect(w.setProgressBar).toHaveBeenCalledTimes(2);
  });

  it("missing methods, a failing image, no window, a throwing window getter", async () => {
    await expect(createTaskbarApplier(() => ({}), "mac").apply(taskbarState(2, 0, "mac"))).resolves.toBeUndefined();
    const w = fakeWindow();
    const failing = createTaskbarApplier(() => w, "win", async () => Promise.reject(new Error("image")), () => PIXELS);
    await expect(failing.apply(taskbarState(1, 0, "win"))).resolves.toBeUndefined();
    expect(w.setOverlayIcon).not.toHaveBeenCalled();
    await expect(createTaskbarApplier(() => null, "win").apply(taskbarState(1, 1, "win"))).resolves.toBeUndefined();
    const throwing = createTaskbarApplier(() => {
      throw new Error("no Tauri");
    }, "win");
    await expect(throwing.apply(taskbarState(1, 1, "win"))).resolves.toBeUndefined();
  });
});
