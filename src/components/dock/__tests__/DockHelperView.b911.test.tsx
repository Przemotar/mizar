// @vitest-environment jsdom
// A click on a helper shows its own conversation in the pane, and coming back costs nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { subagentViewTarget, useSubagentViewStore, __resetSubagentViewStoreForTests } from "@/stores/subagentViewStore";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";
import { Dock } from "../Dock";
import { dispatch, ended, helperFile, helperRow, helpers, NOW } from "./dock-fixtures";

const from = vi.hoisted(() => ({ files: vi.fn(), openWindow: vi.fn(async (..._: unknown[]) => "w") }));
vi.mock("@/components/claude/Messages", () => ({ Messages: () => <div /> }));
vi.mock("@/lib/subagent-window", () => ({ openSubagentWindow: (...a: unknown[]) => from.openWindow(...a) }));
vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: () => from.files(),
  subagentTranscript: async () => ({ agent_id: "a", path: "/x.jsonl", messages: [], agent_type: null, description: null, model: null, last_activity_ms: null }),
}));
vi.mock("@/lib/tauri", async (orig) => ({ ...(await orig<Record<string, unknown>>()), subagentUsage: async () => null }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  __resetSubagentViewStoreForTests();
  useSubagentPanelStore.setState({ collapsedBySession: { s1: false }, hiddenBySession: {} });
  from.files.mockReset().mockResolvedValue([helperFile("a")]);
  from.openWindow.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** What the pane asks before it lets the message box take a message. */
const boxIsLocked = (session: string) => subagentViewTarget(useSubagentViewStore.getState(), session) !== null;
const ready = () => waitFor(() => expect(helperRow("task of a").button.disabled).toBe(false));

describe("a helper's conversation", () => {
  // Only the row's first words took the click once: the clock is the farthest from them.
  it("a click anywhere on the row opens it, and only this pane's message box is locked", async () => {
    render(<Dock sessionId="s1" messages={[dispatch("a")]} />);
    await ready();
    expect(boxIsLocked("s1")).toBe(false);
    fireEvent.click(helpers()[0]!.querySelector(".time")!);
    expect((await screen.findByTestId("subagent-breadcrumb")).textContent).toContain("task of a");
    expect(subagentViewTarget(useSubagentViewStore.getState(), "s1")).toMatchObject({ agentId: "a", parentSessionId: "s1", workingDir: "/mock/alpha" });
    // a message typed while it shows would go to the main session
    expect([boxIsLocked("s1"), boxIsLocked("s2")]).toEqual([true, false]);
    fireEvent.click(screen.getByText("back to main session"));
    await waitFor(() => expect(screen.queryByTestId("subagent-viewer")).toBeNull());
    expect(boxIsLocked("s1")).toBe(false);
  });

  // It covers the pane and does not replace it: a rebuilt conversation would lose its place.
  it("the session's own nodes are the same ones after Esc", async () => {
    render(
      <div className="lc-pane-body">
        <p data-testid="turn">a settled turn</p>
        <Dock sessionId="s1" messages={[dispatch("a")]} />
      </div>,
    );
    await ready();
    const turn = screen.getByTestId("turn");
    await act(async () => void fireEvent.click(helperRow("task of a").button));
    expect(screen.getByTestId("subagent-viewer")).toBeTruthy();
    expect(screen.getByTestId("turn")).toBe(turn);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("subagent-viewer")).toBeNull();
    expect(screen.getByTestId("turn")).toBe(turn);
  });

  it("the window button opens a window that knows how the helper stands, and leaves the pane alone", async () => {
    from.files.mockResolvedValue([helperFile("a"), helperFile("b")]);
    render(<Dock sessionId="s1" messages={[dispatch("a"), ended("b", "failed")]} />);
    await ready();
    fireEvent.click(screen.getByTestId("dock-done"));
    for (const id of ["a", "b"]) fireEvent.click(within(helperRow(`task of ${id}`).li).getByLabelText("Open in its own window"));
    expect(from.openWindow.mock.calls).toEqual([
      ["s1", "a", "task of a", "running"],
      ["s1", "b", "task of b", "failed"],
    ]);
    expect(screen.queryByTestId("subagent-viewer")).toBeNull();
  });

  // Claude Code writes the file about a second after the dispatch: until then there is nothing to show.
  it("no transcript yet: the row opens nothing and says why", async () => {
    from.files.mockResolvedValue([]);
    render(<Dock sessionId="s1" messages={[dispatch("a")]} />);
    await act(async () => {});
    const row = helperRow("task of a");
    expect(row.button.disabled).toBe(true);
    expect(row.hint).toContain("nothing to open");
    expect(within(row.li).queryByLabelText("Open in its own window")).toBeNull();
    fireEvent.click(row.button);
    expect(screen.queryByTestId("subagent-viewer")).toBeNull();
  });
});
