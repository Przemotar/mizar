// T1776 (owner s847 08:37, ruling 08:59) — Queue next to Park.
//
// THE CASE, measured in his own s847 conversation: every message he typed while a turn was
// running reached the model ALONGSIDE the next tool result — mid-turn. His rule: while a turn
// runs the agent default decides and a per-agent setting flips it.
// T1875 (owner ruling s851 09:58-10:01): the override moved from Shift+Enter to ALT+Enter, and
// Shift+Enter is a newline in every state.

import { describe, it, expect, beforeEach } from "vitest";
import {
  QUEUED_BADGE,
  SEND_OVERRIDE_KEY,
  readSendDefault,
  resolveSendMode,
  writeSendDefault,
  type SendMode,
} from "@/lib/send-mode";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, v),
  } as Storage;
}

let store: Storage;
beforeEach(() => {
  store = memoryStorage();
});

describe("T1776 / T1875 — what Enter means while a turn is running", () => {
  it("with a turn running and the default set to queue, plain Enter holds it for the next turn", () => {
    expect(resolveSendMode({ turnRunning: true, agentDefault: "queue", altHeld: false })).toBe("queue");
  });

  it("Alt+Enter is the explicit override, in whichever direction the default is not", () => {
    expect(resolveSendMode({ turnRunning: true, agentDefault: "queue", altHeld: true })).toBe("send-now");
    expect(resolveSendMode({ turnRunning: true, agentDefault: "send-now", altHeld: true })).toBe("queue");
    expect(SEND_OVERRIDE_KEY).toBe("Alt+Enter");
  });

  it("with NO turn running nothing is held back, whatever the modifier says", () => {
    for (const agentDefault of ["queue", "send-now"] as SendMode[]) {
      for (const altHeld of [true, false]) {
        expect(resolveSendMode({ turnRunning: false, agentDefault, altHeld })).toBe("send-now");
      }
    }
  });

  it("the per-agent default is SEND-NOW until he says otherwise (s850 reversal), and it is per AGENT", () => {
    expect(readSendDefault("run-worker", store)).toBe("send-now");
    writeSendDefault("run-worker", "queue", store);
    expect(readSendDefault("run-worker", store)).toBe("queue");
    expect(readSendDefault("ui-worker", store)).toBe("send-now");
    writeSendDefault("run-worker", "send-now", store);
    expect(readSendDefault("run-worker", store)).toBe("send-now");
  });

  it("with the default untouched, plain Enter mid-turn goes to Claude Code and Alt+Enter holds it", () => {
    const agentDefault = readSendDefault("any-agent", store);
    expect(resolveSendMode({ turnRunning: true, agentDefault, altHeld: false })).toBe("send-now");
    expect(resolveSendMode({ turnRunning: true, agentDefault, altHeld: true })).toBe("queue");
  });

  it("the held item's label says what the hold means (T1875 tray wording)", () => {
    expect(QUEUED_BADGE).toBe("Held by Mizar · sends as a new message after this turn");
  });
});
