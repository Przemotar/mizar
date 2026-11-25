// @vitest-environment jsdom
//
// T1888 (s852, owner 14:58): the subagent view gets the session pane's Debug usage view and a live
// Context panel. The context payload below is what `subagent_observability` returns for the
// trimmed real worker transcript in `src-tauri/tests/fixtures/subagent-real/` (the Rust test
// `subagent_context_fixture.rs` pins the same numbers against that file).

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, act } from "@testing-library/react";
import type { SubagentContextBreakdown } from "@/lib/subagent-view";

const FIXTURE_CONTEXT: SubagentContextBreakdown = {
  api_calls: 11,
  current: 57_462,
  peak: 57_462,
  start: 23_772,
  cache_writes: 52_537,
  output_tokens: 4_196,
  text_chars: 68,
  thinking_chars: 1_052,
  tool_input_chars: 4_106,
  tool_results: [
    { tool: "Bash", chars: 3_178, count: 6 },
    { tool: "Read", chars: 900, count: 3 },
    { tool: "Grep", chars: 600, count: 2 },
  ],
  tool_result_chars: 4_678,
  images: 2,
  image_tokens_est: 748,
  images_unsized: 0,
  brief_chars: 300,
  growth: [23_772, 30_100, 41_000, 57_462].map((context, i) => ({ ts_ms: 1_000 * i, context })),
};

const state: { context: SubagentContextBreakdown; obsCalls: number } = { context: FIXTURE_CONTEXT, obsCalls: 0 };

// Virtuoso draws no rows in jsdom under a custom scroll parent; the stub draws them all.
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ data, itemContent, context }: { data?: unknown[]; itemContent?: (i: number, d: unknown, ctx: unknown) => unknown; context?: unknown }) => (
    <div data-testid="virtuoso-stub">
      {(data ?? []).map((d, i) => (
        <div key={i}>{itemContent?.(i, d, context) as React.ReactNode}</div>
      ))}
    </div>
  ),
}));

vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentTranscript: () =>
    Promise.resolve({
      messages: [
        { role: "user", blocks: [{ kind: "text", text: "the brief" }], timestamp: "2026-09-24T10:00:00Z" },
        {
          role: "assistant",
          blocks: [{ kind: "tool_use", tool_name: "Bash", tool_use_id: "toolu_1", tool_input: { command: "ls", description: "List" } }],
          timestamp: "2026-09-24T10:00:01Z",
        },
      ],
      path: "/x/agent-run01.jsonl",
      model: "claude-opus-5-5",
      description: "worker",
      agent_type: "run-worker",
      last_activity_ms: 1,
    }),
  subagentObservability: () => {
    state.obsCalls += 1;
    return Promise.resolve({
      session_key: "subagent:run01",
      events: [
        { kind: "tool", session_id: "subagent:run01", tool_use_id: "toolu_1", tool_name: "Bash", summary: "ls", turn: 1, timestamp: 1 },
      ],
      context: state.context,
    });
  },
}));

import { SubagentConversation, SubagentViewerHeader, __resetSubagentCacheForTests, splitSubagentBrief } from "../claude/SubagentViewer";
import { useSubagentViewStore } from "@/stores/subagentViewStore";
import { useObservabilityStore } from "@/stores/observabilityStore";

const TARGET = { parentSessionId: "s1", agentId: "run01", title: "worker" };

function View() {
  return (
    <div>
      <SubagentViewerHeader target={TARGET} />
      <SubagentConversation target={TARGET} />
    </div>
  );
}

beforeEach(() => {
  state.context = FIXTURE_CONTEXT;
  state.obsCalls = 0;
  __resetSubagentCacheForTests();
  useSubagentViewStore.setState({ contextOpen: {} });
  useObservabilityStore.setState({ eventsBySession: {} });
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});
afterEach(cleanup);

// B264 (owner 2026-10-21): the detached window's own Normal / Debug usage switch went with the mode
// (the U1 leak: it never checked the flag that hid the mode everywhere else). The Context toggle stays.
describe("B264 no mode switch in the subagent viewer", () => {
  it("neither the in-pane nor the detached viewer bar draws a mode switch; both keep the Context toggle", () => {
    render(<SubagentViewerHeader target={TARGET} onOpenWindow={() => {}} />);
    expect(screen.queryByTestId("subagent-mode-normal")).toBeNull();
    expect(screen.getByTestId("subagent-context-toggle")).toBeTruthy();
    cleanup();
    render(<SubagentViewerHeader target={TARGET} />);
    expect(screen.queryByTestId("subagent-mode-normal")).toBeNull();
    expect(screen.queryByTestId("subagent-mode-debug")).toBeNull();
    expect(screen.getByTestId("subagent-context-toggle")).toBeTruthy();
  });
});

describe("L004 the brief from the main session", () => {
  it("is a 'Task from the main session' card, not the operator's bubble", async () => {
    render(<View />);
    const card = await screen.findByTestId("subagent-brief");
    expect(card.textContent).toContain("Task from the main session");
    expect(card.textContent).toContain("the brief");
    // drawn once: not also as a user message below it
    expect(screen.getAllByText("the brief")).toHaveLength(1);
  });

  it("leaves a first turn that is not plain text, or has no text, where it is", () => {
    const img = { id: "u", role: "user", contentBlocks: [{ type: "image", dataUrl: null, path: "/x.png", caption: "" }], timestamp: 0, finalized: true };
    expect(splitSubagentBrief([img] as never).brief).toBeNull();
    const nul = { id: "u", role: "user", contentBlocks: [{ type: "text", text: null }], timestamp: 0, finalized: true };
    expect(splitSubagentBrief([nul] as never).brief).toBeNull();
    expect(splitSubagentBrief([]).brief).toBeNull();
  });
});

describe("T1888 subagent Context panel", () => {
  it("closed: no usage read, no panel", async () => {
    render(<View />);
    await waitFor(() => expect(screen.getByTestId("subagent-viewer-meta")).toBeTruthy());
    expect(screen.queryByTestId("subagent-context-panel")).toBeNull();
    expect(state.obsCalls).toBe(0);
  });

  it("the Context panel reads the subagent's transcript into the store under the viewer's key", async () => {
    render(<View />);
    fireEvent.click(screen.getByTestId("subagent-context-toggle"));
    await waitFor(() => expect(useObservabilityStore.getState().eventsBySession["subagent:run01"]?.length).toBe(1));
    expect(screen.queryAllByTestId("nc-usage-column")).toHaveLength(0);
  });

  it("the Context panel shows now / peak / calls, growth per call and what fills it", async () => {
    render(<View />);
    fireEvent.click(screen.getByTestId("subagent-context-toggle"));
    await waitFor(() => expect(screen.getByTestId("sa-ctx-now").textContent).toBe("57.5k"));
    expect(screen.getByTestId("sa-ctx-peak").textContent).toBe("57.5k");
    expect(screen.getByTestId("sa-ctx-calls").textContent).toBe("11");
    expect(screen.getByTestId("sa-ctx-growth").children.length).toBe(4);
    expect(screen.getByTestId("sa-fill-start").textContent).toContain("23.8k");
    expect(screen.getByTestId("sa-fill-results").textContent).toContain("4.7k ch");
    const tools = screen.getAllByTestId("sa-fill-tool").map((r) => r.textContent);
    expect(tools[0]).toContain("Bash");
    expect(tools[0]).toContain("3.2k ch");
    expect(screen.getByTestId("sa-fill-images").textContent).toContain("x2");
    expect(screen.getByTestId("sa-fill-images").textContent).toContain("≈748");
    expect(screen.getByTestId("sa-fill-thinking").textContent).toContain("1.1k ch");
  });

  it("a figure the transcript does not carry reads unknown, never 0", async () => {
    state.context = {
      ...FIXTURE_CONTEXT,
      api_calls: 0,
      current: null,
      peak: null,
      start: null,
      thinking_chars: null,
      image_tokens_est: null,
      images: 1,
      images_unsized: 1,
      growth: [],
    };
    render(<View />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("subagent-context-toggle"));
    });
    await waitFor(() => expect(screen.getByTestId("sa-ctx-now").textContent).toBe("unknown"));
    expect(screen.getByTestId("sa-ctx-peak").textContent).toBe("unknown");
    expect(screen.getByTestId("sa-fill-start").textContent).toContain("unknown");
    expect(screen.getByTestId("sa-fill-thinking").textContent).toContain("unknown");
    expect(screen.getByTestId("sa-fill-own").textContent).toContain("unknown");
    expect(screen.getByTestId("sa-fill-images").textContent).toContain("unknown");
    expect(screen.getByTestId("sa-fill-images").textContent).not.toMatch(/≈0\b/);
  });
});
