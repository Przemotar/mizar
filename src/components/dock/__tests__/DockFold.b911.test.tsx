// @vitest-environment jsdom
// The bottom panel as a whole: when it is there, what its head says, how it folds, closes and steps aside for a question.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ContentWidthBlock, ContentWidthColumn } from "@/components/pane/ContentWidthColumn";
import { useMessageStyleStore } from "@/stores/messageStyleStore";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";
import { Dock } from "../Dock";
import { dispatch, ended, helperFile, helpers, HOUR, NOW, shell, sum, toolCall } from "./dock-fixtures";

const from = vi.hoisted(() => ({ files: vi.fn(), changed: (_: { sessions: string[]; subagents: string[] }) => {} }));
vi.mock("@/lib/subagent-view", async (orig) => ({ ...(await orig<Record<string, unknown>>()), listSubagents: () => from.files() }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentUsage: async () => null,
  listenEvent: (name: string, handler: typeof from.changed) => {
    if (name === "projects-changed") from.changed = handler;
    return Object.assign(() => {}, { ready: Promise.resolve(true) });
  },
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  window.localStorage.clear();
  useMessageStyleStore.setState({ subagentsCollapsed: false });
  useSubagentPanelStore.setState({ collapsedBySession: {}, hiddenBySession: {} });
  from.files.mockReset().mockResolvedValue([helperFile("live"), helperFile("old", { last_activity_ms: NOW - HOUR })]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const dock = () => screen.getByTestId("dock");
const folded = () => screen.getByTestId("dock-toggle").getAttribute("aria-expanded") === "false";
const toggle = () => fireEvent.click(screen.getByTestId("dock-toggle"));
/** Let the first read of the helpers' folder answer. */
const settled = () => act(async () => {});
const waiting = <p data-testid="waiting">later, please</p>;
const task = (n: number) => toolCall("TaskCreate", { subject: `Task ${n}` }, `Task #${n} created successfully`);

describe("when there is a panel, and what its head says", () => {
  // An empty "0 running, 0 done" bar stood in three of four panes.
  it.each([true, false])("a session that started nothing has none (folded at first: %s)", async (foldedAtFirst) => {
    useMessageStyleStore.setState({ subagentsCollapsed: foldedAtFirst });
    from.files.mockResolvedValue([]);
    render(<Dock sessionId="s1" messages={[]} />);
    await settled();
    expect(from.files).toHaveBeenCalled();
    expect(dock().hidden).toBe(true);
  });

  it("the head counts what runs and what waits, and names no zero", async () => {
    const { rerender } = render(<Dock sessionId="s1" messages={[shell("b1"), shell("b2")]} waiting={waiting} waits={1} />);
    await settled();
    expect(sum()).toBe("1 helper works · 2 commands in the background · 1 message waits");
    rerender(<Dock sessionId="s1" messages={[shell("b1"), shell("b2"), ended("b1"), ended("b2"), ended("live")]} />);
    expect(sum()).toBe("1 helper done, 1 silent");
  });

  it("it tells the pane how many helpers and commands run, so a finished turn is not read as the user's", async () => {
    const [onHelpersRunning, onCommandsRunning] = [vi.fn(), vi.fn()];
    const props = { sessionId: "s1", onHelpersRunning, onCommandsRunning };
    const { rerender } = render(<Dock {...props} messages={[shell("b1")]} />);
    await settled();
    expect([onHelpersRunning.mock.lastCall, onCommandsRunning.mock.lastCall]).toEqual([[1], [1]]);
    rerender(<Dock {...props} messages={[shell("b1"), ended("b1"), ended("live")]} />);
    expect([onHelpersRunning.mock.lastCall, onCommandsRunning.mock.lastCall]).toEqual([[0], [0]]);
  });
});

describe("folding", () => {
  it("a click folds it to its one line with the count, a second opens it", async () => {
    render(<Dock sessionId="s1" messages={[]} />);
    await waitFor(() => expect(helpers()).toHaveLength(1));
    toggle();
    expect(folded()).toBe(true);
    expect(helpers()).toHaveLength(0);
    expect(sum()).toBe("1 helper works");
    toggle();
    expect(helpers()).toHaveLength(1);
  });

  it("the fold is kept for its session, over a restart too, and no other pane has it", async () => {
    render(<Dock sessionId="s1" messages={[]} />);
    await settled();
    toggle();
    expect(JSON.parse(window.localStorage.getItem("claude-launcher:subagents-collapsed-by-session")!)).toEqual({ s1: true });
    cleanup();
    render(<Dock sessionId="s2" messages={[]} />);
    await settled();
    expect(folded()).toBe(false);
    cleanup();
    render(<Dock sessionId="s1" messages={[]} />);
    await settled();
    expect(folded()).toBe(true);
  });

  it("folded at first by the setting, it opens from the same line", async () => {
    useMessageStyleStore.setState({ subagentsCollapsed: true });
    render(<Dock sessionId="s1" messages={[]} />);
    await settled();
    expect(folded()).toBe(true);
    toggle();
    expect(helpers()).toHaveLength(1);
  });

  // What ended took too much of a pane's height.
  it("untouched, it folds by itself when nothing runs any more, and opens when something new runs", async () => {
    const { rerender } = render(<Dock sessionId="s1" messages={[]} />);
    await waitFor(() => expect(folded()).toBe(false));
    rerender(<Dock sessionId="s1" messages={[ended("live")]} />);
    expect(folded()).toBe(true);
    rerender(<Dock sessionId="s1" messages={[ended("live"), dispatch("next")]} />);
    expect(folded()).toBe(false);
  });

  it("opened by hand with nothing running, it stays open", async () => {
    render(<Dock sessionId="s1" messages={[ended("live")]} />);
    await settled();
    expect(folded()).toBe(true);
    toggle();
    expect(screen.getByTestId("dock-done").textContent).toContain("1 helper done, 1 silent");
  });

  // The message box draws its parked messages into the waiting ones' place: gone, they would have none.
  it("folded, the waiting messages are out of sight but still there", async () => {
    render(<Dock sessionId="s1" messages={[]} waiting={waiting} waits={1} />);
    await settled();
    toggle();
    expect(screen.getByTestId("waiting").closest("[hidden]")).not.toBeNull();
    expect(dock().hidden).toBe(false);
  });
});

describe("closing it with its X", () => {
  it("nothing runs: it goes and stays away until a new helper comes", async () => {
    from.files.mockResolvedValue([helperFile("old", { last_activity_ms: NOW - HOUR })]);
    render(<Dock sessionId="s1" messages={[]} />);
    const close = await screen.findByTestId("dock-close");
    expect([close.tagName, close.getAttribute("aria-label")]).toEqual(["BUTTON", "Close"]);
    fireEvent.click(close);
    expect(dock().hidden).toBe(true);
    from.files.mockResolvedValue([helperFile("old", { last_activity_ms: NOW - HOUR }), helperFile("new")]);
    act(() => from.changed({ sessions: ["s1"], subagents: ["s1"] }));
    await waitFor(() => expect(dock().hidden).toBe(false), { timeout: 5_000 });
    expect(sum()).toBe("1 helper works");
  });

  it("the task list alone closes too, and a new task brings it back", async () => {
    from.files.mockResolvedValue([]);
    const { rerender } = render(<Dock sessionId="s1" messages={[task(1)]} />);
    await settled();
    fireEvent.click(screen.getByTestId("dock-close"));
    expect(dock().hidden).toBe(true);
    rerender(<Dock sessionId="s1" messages={[task(1), task(2)]} />);
    expect(dock().hidden).toBe(false);
  });

  it("there is no X while a helper or a command runs or a message waits", async () => {
    render(<Dock sessionId="s1" messages={[]} />);
    await waitFor(() => expect(helpers()).toHaveLength(1));
    expect(screen.queryByTestId("dock-close")).toBeNull();
    cleanup();
    from.files.mockResolvedValue([]);
    const { rerender } = render(<Dock sessionId="s1" messages={[shell("b1")]} />);
    await settled();
    expect(screen.queryByTestId("dock-close")).toBeNull();
    rerender(<Dock sessionId="s1" messages={[shell("b1"), ended("b1")]} waiting={waiting} waits={1} />);
    expect(screen.queryByTestId("dock-close")).toBeNull();
  });
});

describe("while a question waits", () => {
  // The question needs the room; what the user wrote for later stays in sight.
  it("only the waiting messages stay, also when it was folded; after the answer all is as it was", async () => {
    useSubagentPanelStore.setState({ collapsedBySession: { s1: true } });
    const props = { sessionId: "s1", messages: [shell("b1"), task(1)], waiting, waits: 1 };
    const { rerender } = render(<Dock {...props} asking />);
    await settled();
    expect(sum()).toBe("1 message waits");
    expect(screen.queryByTestId("dock-rows")).toBeNull();
    expect(screen.getByTestId("waiting").closest("[hidden]")).toBeNull();
    toggle();
    expect(useSubagentPanelStore.getState().collapsedBySession).toEqual({ s1: true });
    rerender(<Dock {...props} />);
    expect(folded()).toBe(true);
    toggle();
    expect(screen.getByTestId("dock-rows")).toBeTruthy();
  });

  it("no message waits: the panel is out of the way", async () => {
    render(<Dock sessionId="s1" messages={[shell("b1")]} asking />);
    await settled();
    expect(dock().hidden).toBe(true);
  });

  it("the conversation calls it a question only when a card asks, not on a plugin's or a usage screen", () => {
    const src = readFileSync(join(process.cwd(), "src/components/stream-view/StreamView.tsx"), "utf8");
    expect(src).toContain("asking={Boolean(ptyMenu) && !pluginTui && !usageTui}");
  });
});

// The panel once ran the whole pane's width under a narrower conversation.
it("it is as wide as the conversation and the message box", () => {
  const src = readFileSync(join(process.cwd(), "src/components/stream-view/StreamView.tsx"), "utf8");
  expect(src).toMatch(/<ContentWidthBlock testId="dock-width-block">\s*<Dock\b/);
  render(<><ContentWidthBlock>{null}</ContentWidthBlock><ContentWidthColumn>{null}</ContentWidthColumn></>);
  const [block, column] = [screen.getByTestId("content-width-block"), screen.getByTestId("content-width-column")];
  // the column carries its side insets as padding, so the two inner boxes are equal
  expect(column.style.maxWidth).toBe(`calc(${block.style.maxWidth} + var(--lc-col-pad-l) + var(--lc-col-pad-r))`);
  expect(block.style.margin).toBe(column.style.margin);
});
