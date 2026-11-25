// @vitest-environment jsdom
// L004 finding 9 (audit s853): a transcript read that answered null reached `t.messages`, threw, and
// the view printed the raw "TypeError: Cannot read properties of null". It is the not-written-yet
// state and says so.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentTranscript: () => Promise.resolve(null),
  subagentObservability: () => Promise.resolve({ events: [], context: null }),
}));

import { SubagentConversation, __resetSubagentCacheForTests } from "../claude/SubagentViewer";

afterEach(() => {
  cleanup();
  __resetSubagentCacheForTests();
});

describe("L004 a null transcript answer", () => {
  it("shows the waiting state, not a TypeError", async () => {
    render(<SubagentConversation target={{ parentSessionId: "s1", agentId: "none01", title: "worker" }} />);
    expect(await screen.findByTestId("subagent-pending")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.body.textContent).not.toMatch(/TypeError/);
  });
});
