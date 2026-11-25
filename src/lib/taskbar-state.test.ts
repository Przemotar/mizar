// B217 stage 3 (SPEC § 7, § 8): (warm count, working count, platform) -> the taskbar / Dock state.
// FAILS BEFORE: `taskbar-state.ts` did not exist; the taskbar button said nothing but the title.

import { describe, it, expect } from "vitest";
import { overlayLabel, taskbarKey, taskbarState } from "./taskbar-state";

describe("taskbarState - Windows", () => {
  it("nothing runs or waits: no overlay, no progress bar", () => {
    expect(taskbarState(0, 0, "win")).toEqual({ overlay: 0, badge: 0, progress: { status: "none" } });
  });

  it("sessions work and none waits: indeterminate (green), no value (a value would switch it to normal)", () => {
    const s = taskbarState(0, 2, "win");
    expect(s.overlay).toBe(0);
    expect(s.progress).toEqual({ status: "indeterminate" });
  });

  it("one waits: the overlay number and a full paused (yellow) bar, whether or not others work", () => {
    expect(taskbarState(1, 0, "win")).toEqual({ overlay: 1, badge: 0, progress: { status: "paused", progress: 100 } });
    expect(taskbarState(3, 2, "win")).toEqual({ overlay: 3, badge: 0, progress: { status: "paused", progress: 100 } });
  });

  it("never sets the macOS badge", () => {
    expect(taskbarState(4, 1, "win").badge).toBe(0);
  });
});

describe("taskbarState - macOS", () => {
  it("nothing runs or waits: no badge, no Dock bar", () => {
    expect(taskbarState(0, 0, "mac")).toEqual({ overlay: 0, badge: 0, progress: { status: "none" } });
  });

  it("sessions work and none waits: the Dock bar shows (drawn full: macOS draws the value whatever the state)", () => {
    expect(taskbarState(0, 1, "mac")).toEqual({ overlay: 0, badge: 0, progress: { status: "indeterminate", progress: 100 } });
  });

  it("panes wait: the badge counts them and the bar goes, even while others work", () => {
    expect(taskbarState(2, 3, "mac")).toEqual({ overlay: 0, badge: 2, progress: { status: "none" } });
  });
});

describe("taskbarState - edges", () => {
  it("another platform shows nothing", () => {
    expect(taskbarState(3, 3, "other")).toEqual({ overlay: 0, badge: 0, progress: { status: "none" } });
  });

  it("negative, fractional or non-finite counts read as whole non-negative numbers", () => {
    expect(taskbarState(-1, -4, "win")).toEqual(taskbarState(0, 0, "win"));
    expect(taskbarState(2.7, 0, "mac").badge).toBe(2);
    expect(taskbarState(Number.NaN, Number.POSITIVE_INFINITY, "win")).toEqual(taskbarState(0, 0, "win"));
  });

  it("the overlay label caps at 9+", () => {
    expect(overlayLabel(1)).toBe("1");
    expect(overlayLabel(9)).toBe("9");
    expect(overlayLabel(10)).toBe("9+");
  });

  it("the key changes exactly when the state does", () => {
    expect(taskbarKey(taskbarState(1, 0, "win"))).toBe(taskbarKey(taskbarState(1, 5, "win")));
    expect(taskbarKey(taskbarState(1, 0, "win"))).not.toBe(taskbarKey(taskbarState(2, 0, "win")));
    expect(taskbarKey(taskbarState(0, 1, "win"))).not.toBe(taskbarKey(taskbarState(0, 0, "win")));
    expect(taskbarKey(taskbarState(0, 1, "mac"))).not.toBe(taskbarKey(taskbarState(1, 1, "mac")));
  });
});
