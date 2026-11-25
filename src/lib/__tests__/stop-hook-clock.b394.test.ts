// B394 (seen in the B390 gate shot, 2026-11-01): the pane header read "your turn" while Claude Code
// still ran the Stop hook. MEASURED on 2.1.316 (tui-fixtures b389 / b390): the hook phase comes
// BEFORE the clock - "(running Stop hook · 26s · ↓ 436 tokens)" - and the parser wanted the clock
// first, so the row lost its clock. Read now; and a spinner whose clock moves is never a B252
// leftover, even though it started before the transcript's last record (the hooks run after it).
// FAILS BEFORE: extractStatus returned null for the hook rows; createSpinnerClock did not exist.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractStatus, extractStatusFromLines, statusElapsedMs, type PtyStatus } from "@/lib/pty-activity";
import { createSpinnerClock, isStaleStatus, SPINNER_TICK_GRACE_MS } from "@/lib/stale-status";

const b390 = JSON.parse(readFileSync(join(__dirname, "..", "tui-fixtures", "b390-long-reply-2.1.316-100x30.json"), "utf8")) as { viewport: string[] };

describe("B394 - the hook phase before the clock", () => {
  it("the measured rows keep their clock, the phase after it", () => {
    expect(extractStatus("✽ Gusting… (running Stop hook · 10s · ↓ 1.1k tokens)")).toBe("10s · ↓ 1.1k tokens · running Stop hook");
    expect(extractStatus("✻ Pondering… (running UserPromptSubmit hook · 0s)")).toBe("0s · running UserPromptSubmit hook");
    expect(statusElapsedMs("26s · ↓ 436 tokens · running Stop hook")).toBe(26_000);
  });
  it("THE CAPTURE (b390): the screen's status has its verb and its clock", () => {
    const s = extractStatusFromLines(b390.viewport);
    expect(s?.verb).toBe("Gusting");
    expect(statusElapsedMs(s?.detail ?? "")).toBe(10_000);
  });
  it("prose in parentheses is still not a status", () => {
    expect(extractStatus("We are (running the tests · 3 of them) now")).toBeNull();
  });
});

describe("B394 - a ticking spinner is live", () => {
  const st = (s: number): PtyStatus => ({ verb: "Gusting", detail: `${s}s · ↓ 1.1k tokens · running Stop hook`, activity: null, activityDetail: null, tip: null });
  const END = 1_000_000;
  it("started before the turn's last record, but its clock moves: not stale", () => {
    const clock = createSpinnerClock();
    expect(clock.ticking(st(10), END + 1_000)).toBe(false);
    // B252 alone calls it stale: it started 10 s before a turn end 1 s ago
    expect(isStaleStatus(st(10), END + 1_000, END)).toBe(true);
    expect(clock.ticking(st(11), END + 2_000)).toBe(true);
  });
  it("a leftover row never moves: never ticking", () => {
    const clock = createSpinnerClock();
    for (let k = 0; k < 30; k++) expect(clock.ticking(st(469), END + k * 100)).toBe(false);
  });
  it("a clock that stops moving stops counting after the grace; no status resets; a jump back is not a tick", () => {
    const clock = createSpinnerClock();
    clock.ticking(st(10), 0);
    clock.ticking(st(11), 1_000);
    expect(clock.ticking(st(11), 1_000 + SPINNER_TICK_GRACE_MS)).toBe(true);
    expect(clock.ticking(st(11), 1_001 + SPINNER_TICK_GRACE_MS)).toBe(false);
    expect(clock.ticking(null, 5_000)).toBe(false);
    const c2 = createSpinnerClock();
    c2.ticking(st(40), 0);
    expect(c2.ticking(st(2), 500)).toBe(false);
  });
});
