// @vitest-environment jsdom
//
// s835 (owner: "opening the subagent viewer shows nothing for a moment"). Two halves:
//   Rust — the transcript is TAILED before it is parsed (measured: 45.5 ms whole vs 2.1 ms for the
//          last 200 lines of a 5 000-line file);
//   here — reopening paints the last state immediately and refreshes underneath, instead of
//          starting from `null` on every mount.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, act } from "@testing-library/react";

let resolveRead: ((v: unknown) => void) | null = null;
const reads = { n: 0 };

vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentTranscript: () => {
    reads.n += 1;
    return new Promise((resolve) => {
      resolveRead = resolve;
    });
  },
}));

import { SubagentConversation, __resetSubagentCacheForTests } from "../SubagentViewer";

const TARGET = { parentSessionId: "s1", agentId: "run01", title: "worker" };
const PAYLOAD = {
  messages: [{ role: "assistant", blocks: [{ kind: "text", text: "a worker turn" }], timestamp: null }],
  path: "/x/agent-run01.jsonl",
  model: "claude-opus-5",
  description: "Launcher fix batch s835 worker",
  agent_type: "general-purpose",
  last_activity_ms: 1,
};

beforeEach(() => {
  reads.n = 0;
  resolveRead = null;
  __resetSubagentCacheForTests();
  // Virtuoso (inside Messages) needs one; jsdom has none.
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});
afterEach(cleanup);

describe("the subagent viewer's open cost", () => {
  it("the FIRST open has nothing to show and says it is waiting, not empty", async () => {
    render(<SubagentConversation target={TARGET} />);
    expect(screen.getByTestId("subagent-pending")).toBeTruthy();
    expect(screen.queryByTestId("subagent-viewer-meta")).toBeNull();
  });

  it("REOPENING paints the previous content at once, marked as refreshing", async () => {
    const first = render(<SubagentConversation target={TARGET} />);
    await act(async () => {
      resolveRead?.(PAYLOAD);
    });
    await waitFor(() => expect(screen.getByTestId("subagent-viewer-meta")).toBeTruthy());
    first.unmount();

    // Second open: the content is there in the FIRST frame — before any read resolves.
    render(<SubagentConversation target={TARGET} />);
    expect(screen.getByTestId("subagent-viewer-meta")).toBeTruthy();
    expect(screen.queryByTestId("subagent-pending")).toBeNull();
    expect(screen.getByTestId("subagent-refreshing")).toBeTruthy();

    // …and the fresh read still lands, clearing the hint.
    await act(async () => {
      resolveRead?.(PAYLOAD);
    });
    await waitFor(() => expect(screen.queryByTestId("subagent-refreshing")).toBeNull());
  });

  it("a DIFFERENT agent does not inherit the first one's content", async () => {
    const first = render(<SubagentConversation target={TARGET} />);
    await act(async () => {
      resolveRead?.(PAYLOAD);
    });
    await waitFor(() => expect(screen.getByTestId("subagent-viewer-meta")).toBeTruthy());
    first.unmount();

    render(<SubagentConversation target={{ ...TARGET, agentId: "run02" }} />);
    expect(screen.getByTestId("subagent-pending")).toBeTruthy();
    expect(screen.queryByTestId("subagent-viewer-meta")).toBeNull();
  });
});
