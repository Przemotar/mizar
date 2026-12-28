// @vitest-environment jsdom
// The helpers in the bottom panel: which of them works, what each says it does, for how long, and what a resume keeps.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { STALE_WINDOW_MS } from "@/lib/subagent-row";
import { useMessageStyleStore } from "@/stores/messageStyleStore";
import { usePtyAgentsStore } from "@/stores/ptyAgentsStore";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";
import { Dock } from "../Dock";
import { dispatch, ended, helperFile, helperRow, helpers, helperUsage, HOUR, MIN, NOW, sum, toolCall } from "./dock-fixtures";

const from = vi.hoisted(() => ({
  files: vi.fn(),
  usage: vi.fn(),
  definitions: vi.fn(),
  changed: (_: { sessions: string[]; subagents: string[] }) => {},
}));
vi.mock("@/lib/subagent-view", async (orig) => ({ ...(await orig<Record<string, unknown>>()), listSubagents: () => from.files() }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentUsage: (_session: string, id: string) => from.usage(id),
  ccAgentDefinitions: () => from.definitions(),
  listenEvent: (name: string, handler: typeof from.changed) => {
    if (name === "projects-changed") from.changed = handler;
    return Object.assign(() => {}, { ready: Promise.resolve(true) });
  },
}));

// The date stands still, so a busy machine cannot make "two seconds ago" a minute; the timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  from.files.mockReset().mockResolvedValue([]);
  from.usage.mockReset().mockResolvedValue(null);
  from.definitions.mockReset().mockResolvedValue([]);
  useMessageStyleStore.setState({ subagentsCollapsed: false });
  useSubagentPanelStore.setState({ collapsedBySession: { s1: false }, hiddenBySession: {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  usePtyAgentsStore.getState().clearAll();
});

describe("which helpers work", () => {
  // Four "stopped / unknown" rows once hid the one that worked: the ended ones stand behind one line, each with how it ended.
  it("one that writes or is quiet works; reported, stopped, failed and long silent ones are behind the done line", async () => {
    from.files.mockResolvedValue([
      helperFile("writing"),
      helperFile("quiet", { last_activity_ms: NOW - 5 * MIN }),
      helperFile("silent", { last_activity_ms: NOW - 4 * HOUR }),
      helperFile("reported"),
      helperFile("stopped"),
      helperFile("failed"),
    ]);
    render(<Dock sessionId="s1" messages={[ended("reported"), ended("stopped", "stopped"), ended("failed", "failed")]} />);
    await waitFor(() => expect(sum()).toBe("2 helpers work"));
    expect(helpers()).toHaveLength(2);
    expect([helperRow("task of writing").dot, helperRow("task of quiet").dot]).toEqual(["working", "idle"]);

    const line = screen.getByTestId("dock-done");
    expect(line.textContent).toContain("3 helpers done, 1 silent");
    expect(line.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(line);
    expect(helpers()).toHaveLength(6);
    expect(["reported", "stopped", "failed", "silent"].map((id) => [helperRow(`task of ${id}`).dot, helperRow(`task of ${id}`).doing])).toEqual([
      ["finished", "report"],
      ["stopped", "stopped"],
      ["failed", "failed"],
      ["stale", "silent for a while"],
    ]);
    // nothing says a silent one ended: its hint names the one fact there is, its last write
    expect(helperRow("task of silent").hint).toContain("no completion record - last write ");
  });

  // The folded line once said "4 running" for hours: its clock stood still when no dispatch was open.
  it("helpers that go quiet while the panel is folded stop counting as working, and open it says the same", async () => {
    vi.useFakeTimers({ now: NOW });
    useSubagentPanelStore.setState({ collapsedBySession: { s1: true } });
    from.files.mockResolvedValue([helperFile("a"), helperFile("b"), helperFile("c", { last_activity_ms: NOW - HOUR })]);
    render(<Dock sessionId="s1" messages={[]} />);
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(sum()).toBe("2 helpers work");
    await act(() => vi.advanceTimersByTimeAsync(STALE_WINDOW_MS + MIN));
    expect(sum()).toBe("3 helpers silent for a while");
    fireEvent.click(screen.getByTestId("dock-toggle"));
    expect(sum()).toBe("3 helpers silent for a while");
    expect(helpers()).toHaveLength(0);
  });

  // A helper the turn waited for files no notice: its call's own answer is its end.
  it("a helper whose call has its answer is done", async () => {
    from.files.mockResolvedValue([helperFile("sync")]);
    const call = (answer?: string) => toolCall("Agent", { description: "task of sync" }, answer, NOW - MIN, "toolu_sync");
    const { rerender } = render(<Dock sessionId="s1" messages={[call()]} />);
    await waitFor(() => expect(sum()).toBe("1 helper works"));
    rerender(<Dock sessionId="s1" messages={[call("All four files read.")]} />);
    expect(sum()).toBe("1 helper done");
  });

  // A dispatch and its file are one helper: two rows for it once took turns.
  it("a dispatch and its file are one row", async () => {
    from.files.mockResolvedValue([helperFile("a")]);
    render(<Dock sessionId="s1" messages={[dispatch("a")]} />);
    await waitFor(() => expect(helperRow("task of a").doing).toBe("Bash"));
    expect(helpers()).toHaveLength(1);
  });

  // Claude Code's screen lists its agents for a few seconds: it may only say that one is alive, never draw a row or a figure.
  it("Claude Code's own list says who is alive and draws nothing", async () => {
    usePtyAgentsStore.getState().setStrip("s1", {
      attachable: true,
      doneOnly: false,
      backgroundDialog: false,
      rows: [{ type: "general-purpose", activity: "Listing src/lib", elapsed: "47s", tokens: "25.5k", focused: true }],
    });
    render(<Dock sessionId="s1" messages={[dispatch("a")]} />);
    await act(async () => {});
    expect(helpers()).toHaveLength(1);
    expect(helperRow("task of a").dot).toBe("working");
    expect(screen.getByTestId("dock").textContent).not.toMatch(/Listing|47s|25\.5k/);
  });
});

describe("a helper woken by a message after its report", () => {
  const card = "NEXT CARD - the second task";
  const story = [dispatch("ui", NOW - 12 * MIN), ended("ui", "completed", NOW - 11 * MIN)];

  // Claude Code's footer showed it working for twelve minutes while the panel said "5 done".
  it("works again, under its new task, its clock from that message", async () => {
    from.files.mockResolvedValue([helperFile("ui")]);
    render(<Dock sessionId="s1" messages={[...story, toolCall("SendMessage", { to: "ui", message: `${card}\nbody` }, "ok", NOW - 10 * MIN)]} />);
    await waitFor(() => expect(helperRow(card).dot).toBe("working"));
    expect(sum()).toBe("1 helper works");
    expect(helperRow(card).time).toBe("10:00");
    expect(helperRow(card).hint).toContain("Woken by a message after its report");
  });

  it("with no such message it stays done", async () => {
    from.files.mockResolvedValue([helperFile("ui", { last_activity_ms: NOW - 11 * MIN - 5_000 })]);
    render(<Dock sessionId="s1" messages={story} />);
    await waitFor(() => expect(sum()).toBe("1 helper done"));
    expect(document.body.innerHTML).not.toContain("Woken by a message");
  });
});

describe("after a resume, where only the end of the conversation is drawn", () => {
  const restored = { agent_id: "ae7f", tool_use_id: "toolu_a", agent_type: "general-purpose", description: "task of a", model: "opus", latest_card: null };

  // A helper that had ended 94 minutes before stood there with its clock running.
  it("a dispatch the whole history knows as closed is gone; the new one stays", () => {
    const messages = [dispatch("old", NOW - 94 * MIN), dispatch("new")];
    const { rerender } = render(<Dock sessionId="s1" messages={messages} />);
    expect(sum()).toBe("2 helpers work");
    rerender(<Dock sessionId="s1" messages={messages} restoredClosedDispatches={new Set(["toolu_old"])} />);
    expect(helpers().map((h) => h.querySelector(".name")!.textContent)).toEqual(["task of new"]);
  });

  it("a report from before the drawn part ends its helper, unless its transcript grew after it", async () => {
    from.files.mockResolvedValue([helperFile("a", { last_activity_ms: NOW - 20 * MIN }), helperFile("b")]);
    const report = { status: "completed", outcome: "finished" as const, atMs: NOW - 20 * MIN };
    render(<Dock sessionId="s1" messages={[]} restoredReports={new Map([["a", report], ["b", report]])} />);
    await waitFor(() => expect(sum()).toBe("1 helper works"));
    expect(helperRow("task of b").doing).toBe("Bash · running (by transcript)");
  });

  it("the name is the last task it was given: from the drawn messages, else from the history, else its first", async () => {
    const dispatched = dispatch("a");
    const { rerender } = render(<Dock sessionId="s1" messages={[dispatched]} restoredAgents={[restored]} />);
    await act(async () => {});
    expect(helperRow("task of a")).toBeTruthy();
    rerender(<Dock sessionId="s1" messages={[dispatched]} restoredAgents={[{ ...restored, latest_card: "NEXT - before the resume" }]} />);
    expect(helperRow("NEXT - before the resume")).toBeTruthy();
    rerender(<Dock sessionId="s1" messages={[dispatched, toolCall("SendMessage", { to: "ae7f", message: "NEXT - after it\nbody" }, "ok")]} restoredAgents={[{ ...restored, latest_card: "NEXT - before the resume" }]} />);
    expect(helperRow("NEXT - after it")).toBeTruthy();
  });
});

describe("a helper's clock", () => {
  // A clock that runs on says the helper works.
  it("runs from its first write; ends at its report; a silent one's stops at its last write", async () => {
    from.files.mockResolvedValue([helperFile("works"), helperFile("done"), helperFile("silent", { first_activity_ms: NOW - 2 * HOUR, last_activity_ms: NOW - HOUR })]);
    render(<Dock sessionId="s1" messages={[ended("done", "completed", NOW - 54_000)]} />);
    await waitFor(() => expect(helperRow("task of works").time).toBe("12:34"));
    fireEvent.click(screen.getByTestId("dock-done"));
    expect(helperRow("task of done").time).toBe("11:40");
    expect(helperRow("task of silent").time).toBe("1:00:00");
  });
});

describe("what a helper does", () => {
  // Read from its own transcript only: never from git, a branch or a folder's name.
  it("its last call with its target; before any is read its last line; done, the size of its run", async () => {
    from.files.mockResolvedValue([helperFile("a"), helperFile("b"), helperFile("done")]);
    from.usage.mockImplementation(async (id: string) => (id === "toolu_b" ? null : helperUsage()));
    render(<Dock sessionId="s1" messages={[ended("done")]} />);
    await waitFor(() => expect(helperRow("task of a").doing).toBe("Edit parser.ts"));
    expect(helperRow("task of b").doing).toBe("Bash");
    fireEvent.click(screen.getByTestId("dock-done"));
    expect(helperRow("task of done").doing).toBe("report · 3 tools");
  });

  // A "?" read as broken and an empty place as idle.
  it("nothing known yet: \"working\", never a question mark", async () => {
    render(<Dock sessionId="s1" messages={[dispatch("a")]} />);
    await act(async () => {});
    expect(helperRow("task of a").doing).toBe("working");
    expect(helpers()[0]!.textContent).not.toContain("?");
  });
});

describe("a row's hint says what the row has no room for", () => {
  it("kind, model, effort, tokens, the model's full name, the start and the folder", async () => {
    from.files.mockResolvedValue([helperFile("a", { agent_type: "ui-worker" })]);
    from.usage.mockResolvedValue(helperUsage({ model: "claude-haiku-4-5-20250101", effort: "max" }));
    render(<Dock sessionId="s1" messages={[]} />);
    await waitFor(() => expect(helperRow("task of a").hint).toContain("ui-worker · Haiku 4.5 · max · 248.8k tokens"));
    for (const part of ["claude-haiku-4-5-20250101", "Reasoning effort max", "Started ", "/mock/alpha"]) expect(helperRow("task of a").hint).toContain(part);
    expect(helperRow("task of a").hint).not.toContain("inherited");
  });

  it("no figure read yet: no tokens, not a zero", async () => {
    from.files.mockResolvedValue([helperFile("a")]);
    from.usage.mockResolvedValue(helperUsage({ context_tokens: 0 }));
    render(<Dock sessionId="s1" messages={[]} />);
    await waitFor(() => expect(helperRow("task of a").hint).toContain("Opus 5.5 · med"));
    expect(helperRow("task of a").hint).not.toContain("tokens");
  });

  // A resumed pane once printed "? inh" here.
  it("the effort: the agent's definition before its first call, else the pane's with where that came from, else none", async () => {
    from.files.mockResolvedValue([helperFile("a", { agent_type: "ui-worker" })]);
    const { rerender } = render(<Dock sessionId="s1" messages={[]} />);
    await waitFor(() => expect(helperRow("task of a").hint).toContain("No source reported an effort"));
    expect(helperRow("task of a").hint).not.toContain("?");
    rerender(<Dock sessionId="s1" messages={[]} paneEffort="medium" paneEffortSource="resumed-transcript" />);
    expect(helperRow("task of a").hint).toContain("ui-worker · Opus · med");
    expect(helperRow("task of a").hint).toContain("resumed session's own transcript");
    cleanup();
    from.definitions.mockResolvedValue([{ file_name: "ui-worker.md", scope: "project", path: "/mock/alpha/.claude/agents/ui-worker.md", raw: "---\nname: ui-worker\neffort: high\n---\nbody" }]);
    render(<Dock sessionId="s1" messages={[]} workingDir="/mock/alpha" paneEffort="medium" />);
    await waitFor(() => expect(helperRow("task of a").hint).toContain("ui-worker · Opus · high"));
  });

  it("a dispatch that named no model has the session's", async () => {
    render(<Dock sessionId="s1" messages={[dispatch("a")]} paneModel="claude-opus-5-5" />);
    await act(async () => {});
    expect(helperRow("task of a").hint).toContain("general-purpose · Opus 5.5");
  });
});

// Each read opens a file: every row on every change was 1.2 reads a second in five panes.
it("a helper's transcript is read again only when that helper wrote", async () => {
  const file = helperFile("a");
  from.files.mockResolvedValue([file]);
  render(<Dock sessionId="s1" messages={[]} />);
  await waitFor(() => expect(from.usage).toHaveBeenCalledTimes(1));
  from.files.mockResolvedValue([{ ...file }, helperFile("b")]);
  act(() => from.changed({ sessions: ["s1"], subagents: ["s1"] }));
  await waitFor(() => expect(helpers()).toHaveLength(2));
  expect(from.usage.mock.calls).toEqual([["toolu_a"], ["toolu_b"]]);
  from.files.mockResolvedValue([{ ...file, last_activity_ms: NOW + 5_000 }, helperFile("b")]);
  await act(async () => {
    vi.setSystemTime(NOW + 6_000); // past the 3 s the reads of a session's folder keep between them
    await new Promise((r) => setTimeout(r, 3_100));
    from.changed({ sessions: ["s1"], subagents: ["s1"] });
  });
  await waitFor(() => expect(from.usage.mock.calls).toEqual([["toolu_a"], ["toolu_b"], ["toolu_a"]]), { timeout: 5_000 });
}, 15_000);
