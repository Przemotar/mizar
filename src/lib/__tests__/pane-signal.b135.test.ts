// B135 (owner 2026-10-12: "the session shows 'waiting for you' while a subagent runs - but it waits
// for the subagent, not for my decision; that should be a different state"). A finished turn with a
// subagent or background command still running is "in background", never his turn; with nothing
// left running it is his turn again.
//
// FAILS BEFORE: the same activity read "waiting" (and isAwaitingUser true).
import { describe, it, expect } from "vitest";
import { paneSignal } from "../pane-signal";
import { isAwaitingUser } from "../attention";

const now = 1_000_000;
const ended = { lastActivityTs: now - 60_000, lastEndTurnTs: now - 60_000, lastUserInputTs: now - 120_000 };

describe("B135 - waiting on its own background job is not his turn", () => {
  it("a finished turn with a subagent running reads 'background', not 'waiting'", () => {
    const a = { ...ended, backgroundRunning: 1 };
    expect(paneSignal("ready", a, false, now).kind).toBe("background");
    expect(isAwaitingUser("ready", a)).toBe(false);
  });

  it("when the job is done (nothing running) it is his turn again", () => {
    const a = { ...ended, backgroundRunning: 0 };
    expect(paneSignal("ready", a, false, now).kind).toBe("waiting");
    expect(isAwaitingUser("ready", a)).toBe(true);
  });

  it("a question on screen is still his decision, whatever runs in the background", () => {
    expect(paneSignal("ready", { ...ended, backgroundRunning: 2 }, true, now).kind).toBe("decision");
  });
});
