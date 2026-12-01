// @vitest-environment jsdom
//
// B630 (E19: B630 as its line says): a data format change copies and migrates the copy, never in
// place - the old version stays as it was for a rolled-back Mizar.
import { afterEach, describe, expect, it } from "vitest";
import { readVersioned, writeVersioned } from "@/lib/versioned-storage";
import { loadAttentionSettings, saveAttentionSettings } from "@/lib/attention";

afterEach(() => localStorage.clear());

describe("B630 copy-migrate", () => {
  it("the first read of a new version copies the newest older one and migrates the copy; the old key is untouched", () => {
    const v1 = JSON.stringify({ name: "alpha" });
    localStorage.setItem("lc-thing-v1", v1);
    const steps: number[] = [];
    const migrate = (from: number, value: unknown) => {
      steps.push(from);
      return { ...(value as object), [`v${from + 1}`]: true };
    };
    expect(readVersioned("lc-thing", 3, migrate)).toEqual({ name: "alpha", v2: true, v3: true });
    expect(steps).toEqual([1, 2]);
    expect(localStorage.getItem("lc-thing-v1")).toBe(v1);
    expect(JSON.parse(localStorage.getItem("lc-thing-v3")!)).toEqual({ name: "alpha", v2: true, v3: true });
    // the next read is the stored v3: no migration again
    expect(readVersioned("lc-thing", 3, migrate)).toEqual({ name: "alpha", v2: true, v3: true });
    expect(steps).toEqual([1, 2]);
  });

  it("it starts from the newest older version, skips an unreadable one, and writes only the current", () => {
    localStorage.setItem("lc-thing-v1", JSON.stringify({ from: 1 }));
    localStorage.setItem("lc-thing-v2", "{not json");
    expect(readVersioned("lc-thing", 3, (_f, v) => v)).toEqual({ from: 1 });
    writeVersioned("lc-thing", 3, { from: 3 });
    expect(JSON.parse(localStorage.getItem("lc-thing-v1")!)).toEqual({ from: 1 });
    expect(localStorage.getItem("lc-thing-v2")).toBe("{not json");
    expect(readVersioned("lc-nothing", 2, (_f, v) => v)).toBeNull();
  });

  it("the attention settings B629 extended: v1 is copied into v2, and a save never writes v1", () => {
    const v1 = JSON.stringify({ soundPolicy: "unattended", desktop: false, muted: true, toastWords: false });
    localStorage.setItem("cl-attention-v1", v1);
    const s = loadAttentionSettings();
    expect([s.soundPolicy, s.desktop, s.muted, s.toastWords, s.graceMs]).toEqual(["unattended", false, true, false, 5000]);
    saveAttentionSettings({ ...s, graceMs: 2000 });
    expect(localStorage.getItem("cl-attention-v1")).toBe(v1);
    expect(loadAttentionSettings().graceMs).toBe(2000);
  });
});
