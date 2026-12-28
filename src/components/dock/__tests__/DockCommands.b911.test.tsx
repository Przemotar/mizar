// @vitest-environment jsdom
// The commands in the background: which still run, what each prints, and the last line of a turn that opens them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { OPEN_BACKGROUND_EVENT } from "@/lib/background-redirect";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";
import { BG_RUNNING_ATTR, Dock } from "../Dock";
import { TAIL_POLL_MS } from "../use-commands";
import { ended, HOUR, NOW, shell, sum, text, toolCall } from "./dock-fixtures";

const file = vi.hoisted(() => ({ reads: [] as string[], read: vi.fn() }));
vi.mock("@/lib/home-dir", () => ({ homeDirOnce: async () => "C:/home" }));
vi.mock("@/lib/subagent-view", async (orig) => ({ ...(await orig<Record<string, unknown>>()), listSubagents: async () => [] }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFileTail: (path: string) => {
    file.reads.push(path);
    return file.read();
  },
}));

const SESSION = "1a2b3c4d-0000-0000-0000-000000000000";
const monitor = (id: string, timeoutMs: number) =>
  toolCall("Monitor", { command: "node /mock/tick.js", description: "Ticks", timeout_ms: timeoutMs }, `Monitor started (task ${id}, expires in ${timeoutMs / 1000}s).`, NOW, undefined, { taskId: id, timeoutMs, persistent: false });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  useSubagentPanelStore.setState({ collapsedBySession: {}, hiddenBySession: {} });
  file.reads.length = 0;
  file.read.mockReset().mockImplementation(async () => ({ text: `line ${file.reads.length}\n`, size: 7, truncated: false }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const commands = () => screen.queryAllByTestId("dock-command");
const there = () => !screen.getByTestId("dock").hidden;
const output = () => screen.queryByTestId("dock-command-output");
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const click = (i = 0) => act(async () => void fireEvent.click(commands()[i]!.querySelector("button")!));

describe("which commands run", () => {
  it("each is a row with its command, what it is for and its time, until its end comes", async () => {
    const messages = [shell("b1", NOW - 75_000), shell("b2", NOW - 5_000)];
    const { rerender } = render(<Dock sessionId="s1" messages={messages} />);
    await wait(0);
    expect(sum()).toBe("2 commands in the background");
    expect(commands().map((c) => [".name", ".doing", ".time"].map((s) => c.querySelector(s)!.textContent))).toEqual([
      ["run b1", "Start b1", "1:15"],
      ["run b2", "Start b2", "0:05"],
    ]);
    rerender(<Dock sessionId="s1" messages={[...messages, ended("b1")]} />);
    expect(commands()).toHaveLength(1);
    rerender(<Dock sessionId="s1" messages={[...messages, ended("b1"), ended("b2")]} />);
    expect(there()).toBe(false);
  });

  // The pane drops its oldest messages and a notice can leave the list again: the row blinked for an hour.
  it("one stays while its end was not seen, though its start left the list; an end seen once is final", async () => {
    const [a, b] = [shell("b1"), shell("b2")];
    const { rerender } = render(<Dock sessionId="s1" messages={[a, b]} />);
    await wait(0);
    rerender(<Dock sessionId="s1" messages={[b, ended("b1")]} />);
    expect(sum()).toBe("1 command in the background");
    rerender(<Dock sessionId="s1" messages={[a, text("working")]} />);
    expect(commands().map((c) => c.querySelector(".name")!.textContent)).toEqual(["run b2"]);
  });

  // A resume reads starts of a process that is gone; one that joins a running process keeps its commands.
  it.each([
    ["the process began after them", new Date(NOW + HOUR).toISOString(), 0],
    ["the process began before them", new Date(NOW - HOUR).toISOString(), 2],
    ["nobody knows when it began", null, 2],
  ])("after a resume: %s", async (_, processStartedAt, running) => {
    render(<Dock sessionId="s1" messages={[shell("b1"), shell("b2")]} processStartedAt={processStartedAt} />);
    await wait(0);
    expect(commands()).toHaveLength(running);
    expect(there()).toBe(running > 0);
  });

  it("a monitor says it is one, and goes at its time limit though no notice comes", async () => {
    render(<Dock sessionId="s1" messages={[monitor("m1", 1_000)]} />);
    await wait(0);
    expect(commands()[0]!.querySelector(".doing")!.textContent).toBe("monitor");
    await click();
    expect(commands()[0]!.textContent).toContain("arrives in the conversation as an event");
    expect(file.reads).toEqual([]);
    await wait(1_200);
    expect(there()).toBe(false);
  });
});

describe("what a command prints", () => {
  it("is read only while its row is open, again every two seconds", async () => {
    render(<Dock sessionId="s1" messages={[shell("b1")]} />);
    await wait(TAIL_POLL_MS * 2);
    expect(file.reads).toEqual([]);
    await click();
    expect(file.reads).toEqual(["/tmp/tasks/b1.output"]);
    expect(output()!.textContent).toBe("line 1");
    await wait(TAIL_POLL_MS);
    expect(output()!.textContent).toBe("line 2");
    await click();
    expect(output()).toBeNull();
    await wait(TAIL_POLL_MS * 5);
    expect(file.reads).toHaveLength(2);
  });

  it("a folded panel reads nothing", async () => {
    render(<Dock sessionId="s1" messages={[shell("b1")]} />);
    await click();
    fireEvent.click(screen.getByTestId("dock-toggle"));
    await wait(TAIL_POLL_MS * 5);
    expect(file.reads).toHaveLength(1);
  });

  it("a read that ends after the pane is gone sets nothing and starts no other", async () => {
    let answer = (_: { text: string; size: number; truncated: boolean }) => {};
    file.read.mockImplementation(() => new Promise((r) => (answer = r)));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { unmount } = render(<Dock sessionId="s1" messages={[shell("b1")]} />);
    await click();
    unmount();
    answer({ text: "late\n", size: 5, truncated: false });
    await wait(TAIL_POLL_MS * 5);
    expect(file.reads).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("a file that cannot be read says so", async () => {
    file.read.mockRejectedValue("gone");
    render(<Dock sessionId="s1" messages={[shell("b1")]} />);
    await click();
    expect(output()!.textContent).toBe("Cannot read the output file: gone");
  });

  // Output sent to a file of its own leaves Claude Code's file empty: an hour of nothing to see.
  it("a command that writes to its own file shows that file, and says where", async () => {
    render(<Dock sessionId={SESSION} cwd="C:/mock/alpha" messages={[shell("b1", NOW, { command: 'npm test > "$CLAUDE_JOB_DIR/tmp/t.log"' }), shell("b2", NOW, { command: "npm test > out.log" }), shell("b3", NOW, { command: "npm test > $ELSEWHERE/t.log" })]} />);
    await click(0);
    expect(file.reads.at(-1)).toBe("C:/home/.claude/jobs/1a2b3c4d/tmp/t.log");
    expect(screen.getByTestId("dock-command-redirect").textContent).toBe("Output goes to $CLAUDE_JOB_DIR/tmp/t.log");
    await click(1);
    expect(file.reads.at(-1)).toBe("C:/mock/alpha/out.log");
    await click(2);
    expect(screen.getByTestId("dock-command-redirect").textContent).toContain("(not reachable from here)");
    expect(file.reads.at(-1)).toBe("/tmp/tasks/b3.output");
  });
});

// The view was there and nobody found it: the words "1 shell still running" lead to it while they are true.
it("the last line of a turn opens the first command, also from a folded panel; with nothing running it is no link", async () => {
  useSubagentPanelStore.setState({ collapsedBySession: { s1: true } });
  const pane = (messages: Parameters<typeof Dock>[0]["messages"]) => (
    <div className="lc-pane" data-testid="pane">
      <button>1 shell still running</button>
      <Dock sessionId="s1" messages={messages} />
    </div>
  );
  const start = shell("b1");
  const { rerender } = render(pane([start]));
  await wait(0);
  expect(screen.getByTestId("pane").hasAttribute(BG_RUNNING_ATTR)).toBe(true);
  expect(commands()).toHaveLength(0);
  await act(async () => void screen.getByText("1 shell still running").dispatchEvent(new CustomEvent(OPEN_BACKGROUND_EVENT, { bubbles: true })));
  expect(output()!.textContent).toBe("line 1");
  // for now, not as the user's choice: it folds again once nothing runs
  expect(useSubagentPanelStore.getState().collapsedBySession).toEqual({ s1: true });
  rerender(pane([start, ended("b1")]));
  expect(screen.getByTestId("dock").dataset.folded).toBe("1");
  expect(screen.getByTestId("pane").hasAttribute(BG_RUNNING_ATTR)).toBe(false);
});
