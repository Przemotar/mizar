// E11 / B640 part 3: a restored history mounts from a height per row - the one measured last time
// at this width (kept across a restart), else an estimate from its text - instead of a total guessed
// from its first row and corrected ~8 times while the panes restore and he types.
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { RenderUnit } from "@/lib/action-grouping";
import type { ListRow } from "@/lib/background-turns";

const text = (t: string) => ({ kind: "block", msgId: "m", block: { type: "text", text: t } }) as unknown as RenderUnit;
const tool = () => ({ kind: "block", msgId: "m", block: { type: "tool_use", toolUseId: "t", toolName: "Bash", input: {} } }) as unknown as RenderUnit;
const group = (n: number) => ({ kind: "group", id: "g", items: Array(n).fill({ kind: "tool" }) }) as unknown as RenderUnit;
const rowsOf = (units: RenderUnit[]): ListRow[] => units.map((_, i) => ({ kind: "unit", key: `k${i}`, unitIdx: i }));

/** A fresh copy of the module: what a restarted app has (only storage survives). */
const freshModule = async () => {
  vi.resetModules();
  return import("../row-heights");
};

describe("B640 part 3 - row heights before the list measures (E11)", () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
  });

  it("estimates a row from its kind and its wrapped text (calibrated: 34 / 57 / 79 px for 1-3 lines at 540 px)", async () => {
    const { rowHeightEstimates } = await freshModule();
    const units = [text("one short line"), text("x".repeat(110)), text("x".repeat(170)), tool(), group(1), group(3), text("a\n\nb")];
    const h = rowHeightEstimates(undefined, rowsOf(units), units, 540);
    expect(h[0]).toBeGreaterThanOrEqual(30);
    expect(h[0]).toBeLessThanOrEqual(38);
    expect(h[1]).toBeGreaterThanOrEqual(52);
    expect(h[1]).toBeLessThanOrEqual(62);
    expect(h[2]).toBeGreaterThanOrEqual(74);
    expect(h[2]).toBeLessThanOrEqual(84);
    expect(h.slice(3, 6)).toEqual([30, 34, 86]);
    expect(h[6]).toBe(h[2]); // two paragraphs and a blank line are three lines
  });

  it("a height measured at this width wins over the estimate, after a restart too", async () => {
    const before = await freshModule();
    const units = [text("one short line"), tool()];
    before.rememberRowHeight("s1", "k0", 412, 700);
    before.flushRowHeights();
    const after = await freshModule(); // the app restarted: only storage is left
    expect(after.rowHeightEstimates("s1", rowsOf(units), units, 700)).toEqual([412, 30]);
  });

  it("another width (the pane was resized) falls back to the estimates", async () => {
    const { rememberRowHeight, rowHeightEstimates } = await freshModule();
    const units = [text("one short line")];
    rememberRowHeight("s1", "k0", 412, 700);
    const [h] = rowHeightEstimates("s1", rowsOf(units), units, 500);
    expect(h).toBeLessThan(100);
  });

  it("keeps a bounded number of sessions in storage", async () => {
    const { rememberRowHeight, flushRowHeights } = await freshModule();
    for (let i = 0; i < 20; i++) rememberRowHeight(`s${i}`, "k0", 50, 700);
    flushRowHeights();
    const ls = globalThis.localStorage;
    const keys = Array.from({ length: ls.length }, (_, i) => ls.key(i) ?? "");
    const kept = keys.filter((k) => k.startsWith("lc-row-heights-v1:") && !k.endsWith("index"));
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThanOrEqual(16);
  });
});

describe("B640 part 3 (2) - the last screen drawn before the list (E11)", () => {
  it("takes rows from the end until the screen and a margin are filled", async () => {
    const { lastScreenStart } = await freshModule();
    const heights = Array(100).fill(100);
    // 1000 px screen + 240 margin: 13 rows of 100 px
    expect(lastScreenStart(heights, 1000)).toBe(100 - 13);
  });

  it("a short history is drawn whole", async () => {
    const { lastScreenStart } = await freshModule();
    expect(lastScreenStart([40, 40, 40], 1000)).toBe(0);
  });

  it("a pane not laid out yet counts as a 900 px screen; tiny rows stop at 60", async () => {
    const { lastScreenStart } = await freshModule();
    expect(lastScreenStart(Array(50).fill(100), 0)).toBe(50 - 12);
    expect(lastScreenStart(Array(500).fill(2), 1000)).toBe(500 - 60);
  });
});
