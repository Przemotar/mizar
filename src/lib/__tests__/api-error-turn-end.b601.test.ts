// B601 (report 2026-11-23-1049): "API Error: 529 Overloaded" ended Claude Code's turn (its line read
// "Resend your message to try again"), but no turn_duration record followed, and the pane spun on
// ("Wrangling... 6m 42s") under the long-turn notice. The record's shape is his, words kept, ids
// neutral. A record of a request Claude Code gave up on now ends the turn; `invalid_request` does not
// (MEASURED: 5 of 54 were followed by more of the same turn).
//
// FAILS BEFORE: the turn state was never set to idle.
import { describe, it, expect } from "vitest";
import { handleStreamEvent } from "@/components/stream-view/handle-stream-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";
import { withTurnOwner } from "@/__tests__/helpers/turn-owner";

const record = (error: string) => ({
  type: "assistant",
  isApiErrorMessage: true,
  error,
  timestamp: "2026-11-23T09:43:54.000Z",
  message: {
    id: `msg-b601-${error}`,
    role: "assistant",
    content: [
      {
        type: "text",
        text: "API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment. If it persists, check https://status.claude.com.",
      },
    ],
  },
});

function run(error: string) {
  let turn = { inProgress: true, startedAt: 1 as number | null, lastUsage: null };
  const turnInProgressRef = { current: true };
  let messages: unknown[] = [];
  const ref = <T,>(current: T) => ({ current });
  const ctx = {
    tab: { tabId: "tab-b601" },
    sessionId: "sid-b601",
    setMessages: (f: (prev: unknown[]) => unknown[]) => {
      messages = f(messages);
    },
    setSpinnerPhase: () => {},
    setTurnState: (f: (prev: typeof turn) => typeof turn) => {
      turn = f(turn);
    },
    setPtyActivity: () => {},
    setStuckTurn: () => {},
    dispatchAuq: () => {},
    appendSystemMsg: () => {},
    turnInProgressRef,
    partialBuffer: ref(new Map()),
    pendingSkillBodyRef: ref(null),
    compactCardIdRef: ref(null),
    turnStartedAtRef: ref(null),
    interruptPendingRef: ref(false),
  } as unknown as StreamEventContext;
  handleStreamEvent(withTurnOwner(ctx), record(error) as never);
  return { inProgress: turn.inProgress, ref: turnInProgressRef.current };
}

describe("B601 - an API error Claude Code gave up on ends the turn", () => {
  it("529 Overloaded (server_error): the turn is over", () => {
    expect(run("server_error")).toEqual({ inProgress: false, ref: false });
  });

  it("invalid_request: the turn may go on, so it is left running", () => {
    expect(run("invalid_request")).toEqual({ inProgress: true, ref: true });
  });
});
