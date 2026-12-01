// @vitest-environment jsdom
//
// T1873 (owner s851 09:45, screenshot s852 13:36 "subagent-strip-empty.png"): a pane whose session
// started no subagent shows no strip at all - not an empty "0 running · 0 done" bar; once nothing
// runs, the strip has a × that hides it for that pane; a NEW subagent brings it back; while one
// runs there is no ×. Item 5: the effort next to the model as a short word (low · med · high ·
// xhigh · max), from the subagent's own transcript first.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, act } from "@testing-library/react";
import type { SubagentEntry } from "@/lib/subagent-view";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";

const entries = vi.fn(async (): Promise<SubagentEntry[]> => []);
const usage = vi.fn(async () => null as unknown);
const definitions = vi.fn(async () => [] as unknown[]);
// the Rust watcher's `projects-changed` event, as the app's one listener receives it
const rust = vi.hoisted(() => ({ emit: (_payload: { sessions: string[]; subagents: string[] }) => {} }));

vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: () => entries(),
}));
vi.mock("@/lib/subagent-window", () => ({ openSubagentWindow: async () => "w" }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentUsage: () => usage(),
  ccAgentDefinitions: () => definitions(),
  listenEvent: (name: string, handler: (p: { sessions: string[]; subagents: string[] }) => void) => {
    if (name === "projects-changed") rust.emit = handler;
    return Object.assign(() => {}, { ready: Promise.resolve(true) });
  },
}));

import { SubagentStrip } from "@/components/claude/SubagentStrip";

const HOUR = 60 * 60_000;

function entry(id: string, lastActivityAgoMs: number, agentType = "general-purpose"): SubagentEntry {
  return {
    agent_id: id,
    tool_use_id: `toolu_${id}`,
    agent_type: agentType,
    description: `worker ${id}`,
    model: "opus",
    spawn_depth: 1,
    last_activity_ms: Date.now() - lastActivityAgoMs,
    first_activity_ms: Date.now() - lastActivityAgoMs - 60_000,
    has_transcript: true,
    last_line: "Bash",
    stopped_by_user: false,
    working_dir: "/tmp/p",
  };
}

beforeEach(() => {
  vi.useRealTimers();
  entries.mockResolvedValue([]);
  usage.mockResolvedValue(null);
  definitions.mockResolvedValue([]);
  useSubagentPanelStore.setState({ hiddenBySession: {}, collapsedBySession: {} });
});
afterEach(cleanup);

describe("T1873 item 1: no subagent started -> no strip", () => {
  it("renders no strip, no fold and no counts when the session has started zero subagents", async () => {
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    // Let the first poll answer (an empty list is a real answer).
    await waitFor(() => expect(entries).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId("subagent-strip-collapsed")).toBeNull();
    expect(screen.queryByTestId("subagents-fold")).toBeNull();
    expect(screen.queryByTestId("subagents-count-running")).toBeNull();
  });
});

describe("T1873 items 2-4: the close button", () => {
  it("shows a keyboard-reachable × titled Hide when nothing is running, and hides the strip", async () => {
    entries.mockResolvedValue([entry("done1", 2 * HOUR)]);
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    const close = await screen.findByTestId("subagents-close");
    expect(close.tagName).toBe("BUTTON");
    expect(close.getAttribute("title")).toBe("Hide");
    expect(close.getAttribute("aria-label")).toBe("Hide");
    fireEvent.click(close);
    await waitFor(() => expect(screen.queryByTestId("subagents-fold")).toBeNull());
    expect(screen.queryByTestId("subagents-close")).toBeNull();
  });

  it("a NEW subagent brings a hidden strip back", async () => {
    entries.mockResolvedValue([entry("done1", 2 * HOUR)]);
    const { rerender } = render(<SubagentStrip messages={[]} sessionId="s1" />);
    fireEvent.click(await screen.findByTestId("subagents-close"));
    await waitFor(() => expect(screen.queryByTestId("subagents-fold")).toBeNull());
    // Perf A: a subagent's files change (a second one was dispatched), the list is read again and
    // the strip returns.
    entries.mockResolvedValue([entry("done1", 2 * HOUR), entry("new2", 1_000)]);
    act(() => rust.emit({ sessions: ["s1"], subagents: ["s1"] }));
    rerender(<SubagentStrip messages={[]} sessionId="s1" />);
    await waitFor(() => expect(screen.getByTestId("subagents-fold")).toBeTruthy(), { timeout: 5_000 });
  });

  it("no × while a subagent is running", async () => {
    entries.mockResolvedValue([entry("live1", 1_000)]);
    usage.mockResolvedValue({
      child_session_id: "c",
      input_tokens: 1,
      output_tokens: 1,
      cache_read_tokens: 0,
      cache_creation_tokens: 0,
      context_tokens: 10,
      model: "claude-opus-5-5",
      effort: "medium",
      last_activity_ms: Date.now(),
      agent_type: "general-purpose",
      spawn_depth: 1,
      child_count: 0,
      last_action: "Bash pnpm test",
      tool_calls: 1,
    });
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await screen.findByTestId("subagents-fold");
    await waitFor(() => expect(screen.getByTestId("subagents-count-running").textContent).toContain("1 running"));
    expect(screen.queryByTestId("subagents-close")).toBeNull();
  });
});

describe("T1873 item 5: effort as a short word next to the model", () => {
  it("prints 'Opus 5.5 · med' from the subagent's own transcript", async () => {
    entries.mockResolvedValue([entry("live1", 1_000)]);
    usage.mockResolvedValue({
      child_session_id: "c",
      input_tokens: 1,
      output_tokens: 1,
      cache_read_tokens: 0,
      cache_creation_tokens: 0,
      context_tokens: 10,
      model: "claude-opus-5-5",
      effort: "medium",
      last_activity_ms: Date.now(),
      agent_type: "general-purpose",
      spawn_depth: 1,
      child_count: 0,
      last_action: "Bash pnpm test",
      tool_calls: 1,
    });
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await waitFor(() => expect(screen.getByTestId("panel-agent-model").textContent).toBe("Opus 5.5 · med"));
    expect(screen.getByTestId("panel-agent-effort").getAttribute("data-source")).toBe("own");
  });

  it("before the first call: the agent definition's effort, plain (B100: no ~)", async () => {
    entries.mockResolvedValue([entry("fresh1", 1_000, "ui-worker")]);
    definitions.mockResolvedValue([
      { file_name: "ui-worker.md", scope: "project", path: "/tmp/p/.claude/agents/ui-worker.md", raw: "---\nname: ui-worker\neffort: high\n---\nbody" },
    ]);
    render(<SubagentStrip messages={[]} sessionId="s1" workingDir="/tmp/p" />);
    await waitFor(() => expect(screen.getByTestId("panel-agent-effort").textContent).toMatch(/(^|\s)high$/));
    const mark = screen.getByTestId("panel-agent-effort");
    expect(mark.getAttribute("data-source")).toBe("definition");
    // B100 (owner): the effort reads the same whatever its source - no dimming, no "~".
    expect(mark.className).not.toContain("is-dim");
  });

  it("unknown effort prints nothing, never a guess", async () => {
    entries.mockResolvedValue([entry("fresh1", 1_000)]);
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await screen.findAllByTestId("panel-agent-row");
    expect(screen.queryByTestId("panel-agent-effort")).toBeNull();
  });
});

describe("E13 Perf A: a row's usage is read again only when its subagent wrote", () => {
  it("a change that leaves the row's last write as it was reads no usage; a new write reads it", async () => {
    const done = entry("live1", 1_000); // a running row: the panel shows it, with its usage
    entries.mockResolvedValue([done]);
    entries.mockClear();
    usage.mockClear();
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await waitFor(() => expect(usage).toHaveBeenCalledTimes(1));
    // another subagent file of the session changed; this row did not write
    entries.mockResolvedValue([{ ...done }]);
    act(() => rust.emit({ sessions: ["s1"], subagents: ["s1"] }));
    await waitFor(() => expect(entries).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(usage).toHaveBeenCalledTimes(1);
    // it wrote: its last write moved
    entries.mockResolvedValue([{ ...done, last_activity_ms: done.last_activity_ms! + 5_000 }]);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 3100)); // the subagent readers' 3 s gap
      rust.emit({ sessions: ["s1"], subagents: ["s1"] });
    });
    await waitFor(() => expect(usage).toHaveBeenCalledTimes(2), { timeout: 5_000 });
  }, 15_000);
});
