// B374 (owner report 2026-10-26 18:58): the chip read "18:39 missed" at 18:59 while he kept talking
// to the session. Measured in its transcript: the wakeup's time fell inside one long turn, and his
// messages went into that turn, so no turn started after 18:39. Claude Code runs a wakeup once the
// session is idle: during a turn it is due, and the grace for "missed" runs from the turn's end.

import { describe, it, expect } from "vitest";
import { wakeupView, MISSED_GRACE_MS, type WakeupFacts } from "@/lib/wakeup";

const FIRE = new Date(2026, 9, 26, 18, 39, 0).getTime();
const facts: WakeupFacts = {
  tool_use_id: "toolu_b374",
  state: "pending",
  scheduled_at_ms: FIRE - 20 * 60_000,
  fire_at_ms: FIRE,
  reason: "check the run",
  prompt: "Check the run.",
  last_model_call_ms: FIRE - 60_000,
};

describe("B374: a wakeup due during a turn is not missed", () => {
  it("20 min past its time, a turn still running: due", () => {
    const v = wakeupView(facts, FIRE + 20 * 60_000, { open: true, lastEndMs: FIRE - 30 * 60_000 });
    expect(v?.status).toBe("due");
    expect(v?.countdown).toBe("due");
  });

  it("the turn just ended: still pending inside the grace, Claude Code fires it now", () => {
    const now = FIRE + 20 * 60_000;
    expect(wakeupView(facts, now, { open: false, lastEndMs: now - 10_000 })?.status).toBe("pending");
  });

  it("the turn ended longer than the grace ago and nothing fired: missed", () => {
    const now = FIRE + 20 * 60_000;
    expect(wakeupView(facts, now, { open: false, lastEndMs: now - MISSED_GRACE_MS - 5_000 })?.status).toBe("missed");
  });

  it("no pane facts (the old call): missed after the grace, as before", () => {
    expect(wakeupView(facts, FIRE + 10 * 60_000)?.status).toBe("missed");
    expect(wakeupView(facts, FIRE - 10 * 60_000, { open: true, lastEndMs: 0 })?.status).toBe("pending");
  });
});
