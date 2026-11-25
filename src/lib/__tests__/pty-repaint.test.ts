import { describe, it, expect, vi } from "vitest";
import {
  nextRepaint,
  requestFullRepaint,
  REPAINT_COOLDOWN_MS,
  REPAINT_MAX_ATTEMPTS,
  REPAINT_INITIAL,
} from "@/lib/pty-repaint";

// T1755 — the nudge that heals a diverged parser buffer, and every reason it must NOT fire.
describe("repaint nudge gating", () => {
  it("does nothing while the screen is readable", () => {
    const r = nextRepaint(REPAINT_INITIAL, { shape: "menu", unreadable: false, now: 1_000 });
    expect(r.request).toBe(false);
    expect(r.state).toBe(REPAINT_INITIAL);
  });

  it("fires once for an unreadable menu and counts the attempt", () => {
    const r = nextRepaint(REPAINT_INITIAL, { shape: "menu-a", unreadable: true, now: 10_000 });
    expect(r.request).toBe(true);
    expect(r.state).toEqual({ shape: "menu-a", attempts: 1, lastRequestAt: 10_000 });
  });

  it("holds inside the cooldown, then fires again", () => {
    let s = nextRepaint(REPAINT_INITIAL, { shape: "menu-a", unreadable: true, now: 10_000 }).state;
    const soon = nextRepaint(s, { shape: "menu-a", unreadable: true, now: 10_000 + REPAINT_COOLDOWN_MS - 1 });
    expect(soon.request).toBe(false);
    expect(soon.state.attempts).toBe(1);
    s = soon.state;
    const later = nextRepaint(s, { shape: "menu-a", unreadable: true, now: 10_000 + REPAINT_COOLDOWN_MS });
    expect(later.request).toBe(true);
    expect(later.state.attempts).toBe(2);
  });

  it("gives up on the same shape after the attempt bound — never a resize loop", () => {
    let s = REPAINT_INITIAL;
    let fired = 0;
    for (let i = 0; i < 10; i++) {
      const r = nextRepaint(s, { shape: "menu-a", unreadable: true, now: 10_000 + i * REPAINT_COOLDOWN_MS });
      if (r.request) fired++;
      s = r.state;
    }
    expect(fired).toBe(REPAINT_MAX_ATTEMPTS);
  });

  it("a NEW unreadable shape gets its own attempts (the cooldown still applies)", () => {
    let s = REPAINT_INITIAL;
    for (let i = 0; i < REPAINT_MAX_ATTEMPTS; i++) {
      s = nextRepaint(s, { shape: "menu-a", unreadable: true, now: 10_000 + i * REPAINT_COOLDOWN_MS }).state;
    }
    const spent = 10_000 + (REPAINT_MAX_ATTEMPTS - 1) * REPAINT_COOLDOWN_MS;
    expect(nextRepaint(s, { shape: "menu-b", unreadable: true, now: spent + 1 }).request).toBe(false);
    const r = nextRepaint(s, { shape: "menu-b", unreadable: true, now: spent + REPAINT_COOLDOWN_MS });
    expect(r.request).toBe(true);
    expect(r.state.attempts).toBe(1);
  });
});

describe("the nudge itself", () => {
  it("is two separate resizes, one row off and back, rows only", async () => {
    const calls: [string, number, number][] = [];
    const resize = vi.fn(async (sid: string, cols: number, rows: number) => {
      calls.push([sid, cols, rows]);
    });
    await requestFullRepaint("sess-1", 200, 50, resize, 0);
    expect(calls).toEqual([
      ["sess-1", 200, 49],
      ["sess-1", 200, 50],
    ]);
  });

  it("never asks for a grid the backend would clamp away", async () => {
    const calls: number[] = [];
    await requestFullRepaint("s", 80, 10, async (_s, _c, rows) => void calls.push(rows), 0);
    expect(Math.min(...calls)).toBeGreaterThanOrEqual(10);
  });
});
