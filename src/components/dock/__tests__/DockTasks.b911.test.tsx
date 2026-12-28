// @vitest-environment jsdom
// Claude Code's task list as a row of the bottom panel: the present task and how far; a click opens the whole list.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LIVE_MS } from "@/lib/use-live-change";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";
import { Dock } from "../Dock";
import { sum, toolCall } from "./dock-fixtures";

vi.mock("@/lib/subagent-view", async (orig) => ({ ...(await orig<Record<string, unknown>>()), listSubagents: async () => [] }));

const status = (taskId: number, to: string) => toolCall("TaskUpdate", { taskId, status: to }, `Updated task #${taskId} status`);
const first = toolCall("TaskCreate", { subject: "Write the parser", activeForm: "Writing the parser" }, "Task #1 created successfully");
const created = [first, toolCall("TaskCreate", { subject: "Run the suite" }, "Task #2 created successfully"), status(1, "in_progress")];
const ticked = [...created, status(1, "completed")];

beforeEach(() => useSubagentPanelStore.setState({ collapsedBySession: { s1: false }, hiddenBySession: {} }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.documentElement.removeAttribute("data-motion");
});

const dock = (messages: Parameters<typeof Dock>[0]["messages"], older?: typeof messages) => <Dock sessionId="s1" messages={messages} older={older} />;
const row = () => screen.getByTestId("dock-tasks").querySelector("button")!;
const list = () => [...screen.getByTestId("dock-task-list").querySelectorAll("li")];
const live = () => document.querySelectorAll(".lc-b183-check, [data-ticked], .lc-b183-fade").length;

describe("the row", () => {
  it("names the present task, else the next one, and counts the done", async () => {
    const { rerender } = render(dock(created));
    await act(async () => {});
    expect(row().querySelector(".name")!.textContent).toBe("Writing the parser");
    expect(screen.getByTestId("dock-tasks-count").textContent).toBe("0 of 2 tasks");
    rerender(dock(ticked));
    expect(row().querySelector(".name")!.textContent).toBe("Run the suite");
    expect(screen.getByTestId("dock-tasks-count").textContent).toBe("1 of 2 tasks");
    rerender(dock([...ticked, status(2, "completed")]));
    expect(row().querySelector(".name")!.textContent).toBe("All tasks done");
  });

  it("a click opens the list, each task with its state", async () => {
    render(dock(ticked));
    await act(async () => {});
    expect(screen.queryByTestId("dock-task-list")).toBeNull();
    fireEvent.click(row());
    expect(list().map((li) => [li.textContent, li.dataset.status])).toEqual([["Write the parser", "completed"], ["Run the suite", "pending"]]);
    fireEvent.click(row());
    expect(screen.queryByTestId("dock-task-list")).toBeNull();
  });

  it("folded, the panel's line still says how far", async () => {
    useSubagentPanelStore.setState({ collapsedBySession: {} });
    render(dock(ticked));
    await act(async () => {});
    expect(sum()).toBe("1 of 2 tasks");
  });

  // A long conversation draws only its end: "3 of 8" fell when the first tasks left it.
  it("a task made in the part that is not drawn is still on the list", async () => {
    render(dock(created.slice(1), [first]));
    await act(async () => {});
    expect(row().querySelector(".name")!.textContent).toBe("Writing the parser");
    expect(screen.getByTestId("dock-tasks-count").textContent).toBe("0 of 2 tasks");
  });
});

describe("a task ticked while the list shows", () => {
  it("pops its own check for a moment, and the count changes with it", async () => {
    vi.useFakeTimers();
    const { rerender } = render(dock(created));
    fireEvent.click(row());
    expect(live()).toBe(0);
    rerender(dock(ticked));
    expect(list().map((li) => li.hasAttribute("data-ticked"))).toEqual([true, false]);
    expect(list()[0]!.querySelector(".lc-b183-check")).not.toBeNull();
    expect(screen.getByTestId("dock-tasks-count").querySelector(".lc-b183-fade")?.textContent).toBe("1");
    await act(() => vi.advanceTimersByTimeAsync(LIVE_MS + 10));
    expect(live()).toBe(0);
  });

  it("one done before the list was drawn, or with motion off, stands still", async () => {
    render(dock(ticked));
    await act(async () => {});
    fireEvent.click(row());
    expect(live()).toBe(0);
    cleanup();
    document.documentElement.setAttribute("data-motion", "off");
    const { rerender } = render(dock(created));
    await act(async () => {});
    fireEvent.click(row());
    rerender(dock(ticked));
    expect(list()[0]!.dataset.status).toBe("completed");
    expect(live()).toBe(0);
  });
});
