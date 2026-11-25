// B377 (his voice notes 2026-10-24; delegated pick 2026-10-27, docs/redesign/b377/SPEC.md): each
// session says when its last message was and whether its prompt cache is still warm.
import { describe, it, expect } from "vitest";
import { cacheLabel, cacheTitle, sessionCache, CACHE_ENDING_MS } from "../session-cache";
import { rowStateText, type SessionRow } from "@/components/sidebar/SidebarSessions";
import { clockLabel } from "../limits-pace";

const NOW = Date.parse("2026-10-27T10:00:00Z");
const MIN = 60_000;
const cc = (warm: boolean | null, expiresInMin: number | null, observed = true) => ({
  prompt_cache: { warm, caching_observed: observed, expires_at: expiresInMin === null ? null : new Date(NOW + expiresInMin * MIN).toISOString(), hit_ratio: null },
});

describe("B377: the session's cache", () => {
  it("Claude Code's report wins: warm until its expiry, the last quarter-hour is 'ending'", () => {
    expect(sessionCache({ reading: cc(true, 42), lastEndTurnTs: NOW - 18 * MIN, now: NOW })).toMatchObject({ kind: "warm", source: "cc", untilMs: NOW + 42 * MIN });
    expect(sessionCache({ reading: cc(true, 8), lastEndTurnTs: NOW - 52 * MIN, now: NOW })?.kind).toBe("ending");
    expect(sessionCache({ reading: cc(true, -3), lastEndTurnTs: NOW - 63 * MIN, now: NOW })?.kind).toBe("cold");
    expect(sessionCache({ reading: cc(false, null), lastEndTurnTs: NOW - 5 * MIN, now: NOW })).toMatchObject({ kind: "cold", untilMs: null });
    expect(CACHE_ENDING_MS).toBe(15 * MIN);
  });
  it("without a report, the clock: the last turn's end plus the TTL (5 min caches too)", () => {
    expect(sessionCache({ lastEndTurnTs: NOW - 20 * MIN, now: NOW })).toMatchObject({ kind: "warm", source: "clock", untilMs: NOW + 40 * MIN });
    expect(sessionCache({ lastEndTurnTs: NOW - 4 * MIN, ttlMs: 5 * MIN, now: NOW })?.kind).toBe("ending");
    expect(sessionCache({ lastEndTurnTs: NOW - 3 * 60 * MIN, now: NOW })?.kind).toBe("cold");
    expect(sessionCache({ now: NOW })).toBeNull();
  });
  it("a report from before the last turn ended gives way to the clock (review 2026-10-27)", () => {
    const old = { ...cc(false, null), at: new Date(NOW - 30 * MIN).toISOString() };
    expect(sessionCache({ reading: old, lastEndTurnTs: NOW - 2 * MIN, now: NOW })).toMatchObject({ kind: "warm", source: "clock" });
    const current = { ...cc(false, null), at: new Date(NOW - MIN).toISOString() };
    expect(sessionCache({ reading: current, lastEndTurnTs: NOW - 2 * MIN, now: NOW })?.kind).toBe("cold");
  });
  it("the words and the tooltip", () => {
    const warm = sessionCache({ reading: cc(true, 42), lastEndTurnTs: NOW - 18 * MIN, now: NOW })!;
    expect(cacheLabel(warm, NOW)).toBe("18m · warm");
    expect(cacheTitle(warm, NOW)).toBe(`Last message 18m ago. Prompt cache warm until ${clockLabel(NOW + 42 * MIN)} (Claude Code's report) - a message before then reuses it.`);
    const cold = sessionCache({ lastEndTurnTs: NOW - 185 * MIN, now: NOW })!;
    expect(cacheLabel(cold, NOW)).toBe("3h 05m · cold");
    expect(cacheTitle(cold, NOW)).toMatch(/^Last message 3h 05m ago\. Prompt cache cold since \S+ - the next message re-reads the whole context\.$/);
  });
});

describe("B377: the sidebar row's words", () => {
  const row = (over: Partial<SessionRow>): SessionRow =>
    ({ tab: { tabId: "t" } as never, state: "ready" as never, minimized: false, attention: { kind: "quiet", ageMs: null, label: "idle", title: "" }, now: NOW, ...over }) as SessionRow;
  const warm = sessionCache({ lastEndTurnTs: NOW - 18 * MIN, now: NOW });
  it("THE REQUEST: a quiet row says the last message's age and the cache; minimized keeps its arrow", () => {
    expect(rowStateText(row({ cache: warm }))).toBe("18m · warm");
    expect(rowStateText(row({ cache: warm, minimized: true }))).toBe("18m · warm ↥");
  });
  it("what waits for him still wins, and a row with nothing known stays as it was", () => {
    expect(rowStateText(row({ cache: warm, attention: { kind: "needs-you", why: "your-turn", ageMs: 1, label: "your turn · 14m", title: "" } }))).toBe("your turn · 14m");
    expect(rowStateText(row({ cache: null }))).toBe("idle");
    expect(rowStateText(row({ cache: null, minimized: true }))).toBe("minimized ↥");
  });
});
