import { describe, it, expect } from "vitest";
import {
  FIVE_MIN_MS,
  cacheLeftShare,
  cacheLine,
  cacheTtlFromUsage,
  formatAge,
  formatClock,
  paneSignal,
  waitTone,
} from "@/lib/pane-signal";

const HOUR_MS = 60 * 60 * 1000;
import type { PaneActivity } from "@/stores/paneActivityStore";

// B88 (owner report 2026-10-09): how long a session has waited for him, red as it nears the 1 h
// prompt cache. B89: a working pane must read differently from a waiting one.
const MIN = 60 * 1000;

describe("B88 - the cache TTL comes from the usage record", () => {
  it("reads the 1 h write (his transcripts) and the 5 min one", () => {
    expect(cacheTtlFromUsage({ cache_creation: { ephemeral_1h_input_tokens: 4983, ephemeral_5m_input_tokens: 0 } })).toBe(HOUR_MS);
    expect(cacheTtlFromUsage({ cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 120 } })).toBe(FIVE_MIN_MS);
  });
  it("says nothing when the call wrote no cache", () => {
    expect(cacheTtlFromUsage({ cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 } })).toBeNull();
    expect(cacheTtlFromUsage({ input_tokens: 4 })).toBeNull();
    expect(cacheTtlFromUsage(undefined)).toBeNull();
  });
});

describe("B88 - the colour against the cache", () => {
  it("1 h cache: calm to 50 min, red from 50 min, expired at 60", () => {
    expect(waitTone(49 * MIN + 59_000, HOUR_MS)).toBe("calm");
    expect(waitTone(50 * MIN, HOUR_MS)).toBe("warn");
    expect(waitTone(59 * MIN, HOUR_MS)).toBe("warn");
    expect(waitTone(60 * MIN, HOUR_MS)).toBe("expired");
  });
  it("5 min cache: red in its last sixth", () => {
    expect(waitTone(4 * MIN, FIVE_MIN_MS)).toBe("calm");
    expect(waitTone(4 * MIN + 10_000, FIVE_MIN_MS)).toBe("warn");
    expect(waitTone(5 * MIN, FIVE_MIN_MS)).toBe("expired");
  });
  it("the tooltip says what is left, or how long ago it expired", () => {
    expect(cacheLine(12 * MIN, HOUR_MS)).toContain("48m left");
    expect(cacheLine(65 * MIN, HOUR_MS)).toContain("expired 5m ago");
  });
  it("the ring's share drains to zero", () => {
    expect(cacheLeftShare(0, HOUR_MS)).toBe(1);
    expect(cacheLeftShare(30 * MIN, HOUR_MS)).toBeCloseTo(0.5);
    expect(cacheLeftShare(90 * MIN, HOUR_MS)).toBe(0);
  });
  it("formats ages and clocks", () => {
    expect(formatAge(42_000)).toBe("42s");
    expect(formatAge(12 * MIN)).toBe("12m");
    expect(formatAge(65 * MIN)).toBe("1h 05m");
    expect(formatClock(125_000)).toBe("2:05");
    expect(formatClock(HOUR_MS + 125_000)).toBe("1:02:05");
  });
});

function act(p: Partial<PaneActivity>): PaneActivity {
  return { lastActivityTs: 0, lastEndTurnTs: 0, lastUserInputTs: 0, ...p } as PaneActivity;
}

describe("B89 - working, waiting and a decision are three different signals", () => {
  const now = 10 * HOUR_MS;

  it("a running turn is working, counted from his last input", () => {
    const s = paneSignal("ready", act({ lastUserInputTs: now - 3 * MIN, lastActivityTs: now - 100, lastEndTurnTs: now - 20 * MIN }), false, now);
    expect(s.kind).toBe("working");
    expect(s.ageMs).toBe(3 * MIN);
  });

  it("a turn with no message of his behind it (a wakeup) has no clock - never the heartbeat's age", () => {
    const s = paneSignal("ready", act({ lastUserInputTs: now - 30 * MIN, lastActivityTs: now - 100, lastEndTurnTs: now - 20 * MIN }), false, now);
    expect(s.kind).toBe("working");
    expect(s.ageMs).toBeNull();
  });

  it("a finished turn waits, counted from its end, coloured by the cache", () => {
    const end = now - 52 * MIN;
    const s = paneSignal("ready", act({ lastUserInputTs: end - 5 * MIN, lastActivityTs: end, lastEndTurnTs: end }), false, now, HOUR_MS);
    expect(s.kind).toBe("waiting");
    expect(s.ageMs).toBe(52 * MIN);
    expect(s.tone).toBe("warn");
  });

  it("an open question is a decision, counted from the call that drew it", () => {
    const s = paneSignal("ready", act({ lastUserInputTs: now - 30 * MIN, lastActivityTs: now - 8 * MIN, lastEndTurnTs: now - 40 * MIN }), true, now);
    expect(s.kind).toBe("decision");
    expect(s.ageMs).toBe(8 * MIN);
    expect(s.tone).toBe("calm");
  });

  it("an open menu is a decision even before any stream activity (the old ASKS YOU rule, gate 77)", () => {
    const s = paneSignal("ready", undefined, true, now);
    expect(s.kind).toBe("decision");
    expect(s.ageMs).toBeNull();
  });

  it("a pane he already answered, or one not running, has no signal", () => {
    const answered = paneSignal("ready", act({ lastUserInputTs: now - MIN, lastActivityTs: now - 2 * MIN, lastEndTurnTs: now - 2 * MIN }), false, now);
    expect(answered.kind).toBe("none");
    expect(paneSignal("ended", act({ lastEndTurnTs: now - MIN, lastActivityTs: now - MIN }), false, now).kind).toBe("none");
    expect(paneSignal("ready", undefined, false, now).kind).toBe("none");
  });

  it("no usage record yet: the 1 h cache is assumed", () => {
    const end = now - 55 * MIN;
    const s = paneSignal("ready", act({ lastActivityTs: end, lastEndTurnTs: end }), false, now);
    expect(s.ttlMs).toBe(HOUR_MS);
    expect(s.tone).toBe("warn");
  });
});

// B98 (owner 2026-10-09: "stand out, but balanced"): only a wait he has not seen yet pulls the eye.
describe("B98 - a NEW wait vs a SEEN one", () => {
  const now = 10 * HOUR_MS;
  it("a wait that began after he last looked is new; one he has looked at since is not", async () => {
    const { isUnseen } = await import("@/lib/pane-signal");
    const end = now - 5 * MIN;
    const s = paneSignal("ready", act({ lastActivityTs: end, lastEndTurnTs: end }), false, now);
    expect(s.sinceTs).toBe(end);
    expect(isUnseen(s, end - 1)).toBe(true);
    expect(isUnseen(s, end + 1)).toBe(false);
  });
  it("a working pane is never 'new'", async () => {
    const { isUnseen } = await import("@/lib/pane-signal");
    const s = paneSignal("ready", act({ lastUserInputTs: now - MIN, lastActivityTs: now - 100, lastEndTurnTs: now - 20 * MIN }), false, now);
    expect(s.kind).toBe("working");
    expect(isUnseen(s, 0)).toBe(false);
  });
});

// B102 (owner after B99 live: "any entry into the pane's focus should clear the frame"): a turn-end
// mark that moves after he has looked must not light the wait again - only a new reply does.
describe("B102 - new means Claude replied after he looked", () => {
  const now = 10 * HOUR_MS;
  it("a re-marked turn end after he looked keeps the wait seen; a new reply makes it new", async () => {
    const { isUnseen } = await import("@/lib/pane-signal");
    const reply = now - 10 * MIN;
    const looked = now - 8 * MIN;
    const remarked = now - 2 * MIN; // a repaint / watchdog set the end again
    const s = paneSignal("ready", act({ lastActivityTs: remarked, lastEndTurnTs: remarked }), false, now);
    expect(isUnseen(s, looked, reply)).toBe(false);
    expect(isUnseen(s, looked, now - MIN)).toBe(true);
  });
  it("with no live reply known (a resumed pane) the wait's own start decides", async () => {
    const { isUnseen } = await import("@/lib/pane-signal");
    const end = now - 5 * MIN;
    const s = paneSignal("ready", act({ lastActivityTs: end, lastEndTurnTs: end }), false, now);
    expect(isUnseen(s, end - 1, 0)).toBe(true);
    expect(isUnseen(s, end + 1, 0)).toBe(false);
  });
  it("a question is new by its own start (no reply exists while it waits)", async () => {
    const { isUnseen } = await import("@/lib/pane-signal");
    const s = paneSignal("ready", act({ lastActivityTs: now - 3 * MIN, lastEndTurnTs: now - 30 * MIN }), true, now);
    expect(isUnseen(s, now - 4 * MIN, now - 40 * MIN)).toBe(true);
    expect(isUnseen(s, now - 2 * MIN, now - 40 * MIN)).toBe(false);
  });
});
