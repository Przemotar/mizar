// B155 stage 2 (A4, owner 2026-10-13): the sidebar's pure rules - the auto-unpin below 1200 px,
// the stale usage reading that dims the meters, and the session row's state words.
// FAILS BEFORE: lib/sidebar-pin.ts and readingFreshness did not exist; a stale reading was a
// "rate-limited" badge in the top bar and the sidebar never unpinned itself.

import { describe, it, expect } from "vitest";
import { AUTO_UNPIN_PX, resizePin, sidebarPinned, togglePin } from "@/lib/sidebar-pin";
import { readingFreshness, resolveAppQuota, STALE_READING_S } from "@/lib/app-quota";
import { rowStateText, type SessionRow } from "@/components/sidebar/SidebarSessions";
import type { Tab } from "@/stores/tabsStore";

describe("auto-unpin below 1200 px", () => {
  const wide = 1512;
  const narrow = 1100;
  it("pinned when wide unless he hid it; unpinned when narrow", () => {
    expect(AUTO_UNPIN_PX).toBe(1200);
    expect(sidebarPinned({ userHidden: false, narrowPin: false }, wide)).toBe(true);
    expect(sidebarPinned({ userHidden: true, narrowPin: false }, wide)).toBe(false);
    expect(sidebarPinned({ userHidden: false, narrowPin: false }, narrow)).toBe(false);
    expect(sidebarPinned({ userHidden: false, narrowPin: false }, 1199)).toBe(false);
    expect(sidebarPinned({ userHidden: false, narrowPin: false }, 1200)).toBe(true);
  });
  it("pinning by hand while narrow is kept until the window grows past 1200 px", () => {
    let s = togglePin({ userHidden: false, narrowPin: false }, narrow);
    expect(sidebarPinned(s, narrow)).toBe(true);
    s = resizePin(s, 1150);
    expect(sidebarPinned(s, 1150)).toBe(true);
    s = resizePin(s, wide);
    expect(s.narrowPin).toBe(false);
    expect(sidebarPinned(s, wide)).toBe(true);
    // narrow again: it unpins itself again
    s = resizePin(s, narrow);
    expect(sidebarPinned(s, narrow)).toBe(false);
  });
  it("a by-hand pin while narrow clears a stored 'hidden'; unpinning by hand narrow keeps the stored choice", () => {
    const pinned = togglePin({ userHidden: true, narrowPin: false }, narrow);
    expect(pinned).toEqual({ userHidden: false, narrowPin: true });
    expect(togglePin(pinned, narrow)).toEqual({ userHidden: false, narrowPin: false });
  });
  it("wide, the toggle flips his stored choice", () => {
    expect(togglePin({ userHidden: false, narrowPin: false }, wide)).toEqual({ userHidden: true, narrowPin: false });
    expect(togglePin({ userHidden: true, narrowPin: false }, wide)).toEqual({ userHidden: false, narrowPin: false });
  });
});

describe("the stale usage rule (the meters dim)", () => {
  it("a failed refresh is stale, with its age and reason in the tooltip line", () => {
    const r = readingFreshness({ stale: true, age_seconds: 23 * 60, reason: "the last refresh failed (the usage endpoint answered 429)" }, "usage-api");
    expect(r.stale).toBe(true);
    expect(r.note).toBe("Read 23m ago - the last refresh failed (the usage endpoint answered 429). The figures may be out of date.");
  });
  it("an old reading is stale even before a refresh failed; a young one is not", () => {
    expect(readingFreshness({ stale: false, age_seconds: STALE_READING_S + 1, reason: null }, "usage-api").stale).toBe(true);
    expect(readingFreshness({ stale: false, age_seconds: 60, reason: null }, "usage-api")).toEqual({ stale: false, ageSeconds: 60, note: null });
  });
  it("Claude Code's live figures are never stale; its ended session's are", () => {
    expect(readingFreshness({ stale: false, age_seconds: null, reason: null }, "cc-rate-limits").stale).toBe(false);
    expect(readingFreshness({ stale: true, age_seconds: 900, reason: null }, "cc-rate-limits-stale").note).toMatch(/has ended/);
  });
  it("resolveAppQuota carries it", () => {
    const q = resolveAppQuota({
      usage: { available: true, reason: "x", five_hour_pct: 10, five_hour_resets_at: null, seven_day_pct: 50, seven_day_resets_at: null, age_seconds: 1400, stale: true },
      now: Date.parse("2026-10-13T12:00:00Z"),
    });
    expect(q.reading.stale).toBe(true);
    const fresh = resolveAppQuota({ usage: { available: true, reason: null, five_hour_pct: 10, five_hour_resets_at: null, seven_day_pct: 50, seven_day_resets_at: null, age_seconds: 10 } });
    expect(fresh.reading.stale).toBe(false);
  });
});

describe("the Open sessions row's state words", () => {
  const tab = { tabId: "t", agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} } as unknown as Tab;
  const row = (extra: Partial<SessionRow>): SessionRow => ({ tab, state: "ready", minimized: false, ...extra });
  it("ready is silent; minimized reads 'minimized ↥'; what waits wins over minimized", () => {
    expect(rowStateText(row({ attention: { kind: "quiet", ageMs: null, label: "", title: "" } }))).toBe("");
    expect(rowStateText(row({ minimized: true, attention: { kind: "quiet", ageMs: null, label: "", title: "" } }))).toBe("minimized ↥");
    expect(rowStateText(row({ minimized: true, attention: { kind: "needs-you", why: "decision", ageMs: 240000, label: "question · 4m", title: "" } }))).toBe("question · 4m");
    expect(rowStateText(row({ attention: { kind: "working", ageMs: 39000, label: "working 0:39", title: "" } }))).toBe("working 0:39"); // B217: the header's words, clock included
    // B217 (SPEC § 2): a subagent pane whose main turn ended unseen is his turn, minimized or not
    expect(rowStateText(row({ minimized: true, attention: { kind: "background", why: "your-turn", ageMs: 120000, label: "your turn · 2m", title: "" } }))).toBe("your turn · 2m");
  });
});
