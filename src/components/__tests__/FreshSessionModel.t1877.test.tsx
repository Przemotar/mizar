// @vitest-environment jsdom
//
// T1877 item 3 (owner s851: "I click New session, change model and effort, then send"), B542 (owner
// 2026-11-19: "why did the model change close the session instead of changing the model in it?"):
// a FRESH live session switches with `/model` like any other (B255 puts the global default Claude
// Code saves back); T1877's restart cost a --bg stop + start and left him seconds without the pane.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

const writeSession = vi.fn(async () => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (...a: unknown[]) => writeSession(...(a as [])),
  ccDefaultModel: vi.fn(async () => "opus"),
  guardCcGlobalDefault: vi.fn(async () => {}),
  cliScannedModels: vi.fn(async () => []),
}));

import { restartWith } from "@/lib/new-session-intent";
import { ModelPicker } from "../pane-input/ModelPicker";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { turnSignal } from "@/components/stream-view/pane-machine";

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/tmp", agent_id: "alpha" } as Tab["session"],
};

let closeTab: ReturnType<typeof vi.fn>;
let openTab: ReturnType<typeof vi.fn>;
beforeEach(() => {
  // B38: a pick is remembered per project - without this the next test's picker also names it.
  window.localStorage.clear();
  writeSession.mockClear();
  closeTab = vi.fn(async () => {});
  openTab = vi.fn(async () => {});
  useTabsStore.setState({ tabs: [TAB], activeTabId: TAB.tabId, closeTab, openTab } as never);
  usePaneActivityStore.setState({ byTab: {} });
});
afterEach(cleanup);

async function pick() {
  render(
    <ModelPicker tabId="tab-1" agentId="alpha" label="alpha" currentModel="opus-5" availableModels={["opus-5", "haiku-4-5"]} onClose={() => {}} />,
  );
  await act(async () => {
    fireEvent.click(screen.getAllByText(/Haiku/)[0]!);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("T1877 / B542 - a model pick on a live session", () => {
  it("B542: a fresh session switches live with /model - no restart", async () => {
    await pick();
    expect(writeSession).toHaveBeenCalledWith("s1", expect.stringMatching(/^\/model claude-haiku-5-5/));
    expect(closeTab).not.toHaveBeenCalled();
    expect(openTab).not.toHaveBeenCalled();
  });

  // B250 B16 (QA run C38): the model the pane already runs is not switched to again.
  it("picking the model the pane already runs does nothing", async () => {
    turnSignal("tab-1", { kind: "userInput", now: Date.now() });
    const notes: string[] = [];
    const on = (e: Event) => notes.push((e as CustomEvent<{ text: string }>).detail.text);
    window.addEventListener("lc-system-msg", on);
    try {
      render(
        <ModelPicker tabId="tab-1" agentId="alpha" label="alpha" currentModel="haiku-5-5" availableModels={["opus-5", "haiku-4-5"]} onClose={() => {}} />,
      );
      await act(async () => {
        fireEvent.click(screen.getAllByText(/Haiku 5\.5/)[0]!);
        await Promise.resolve();
      });
    } finally {
      window.removeEventListener("lc-system-msg", on);
    }
    expect(writeSession).not.toHaveBeenCalled();
    expect(openTab).not.toHaveBeenCalled();
    expect(notes).toEqual([]);
  });

  it("after the first message it switches live with /model (context kept)", async () => {
    turnSignal("tab-1", { kind: "userInput", now: Date.now() });
    await pick();
    expect(writeSession).toHaveBeenCalledWith("s1", expect.stringMatching(/^\/model /));
    expect(openTab).not.toHaveBeenCalled();
  });

  // qa-run C38: this row restarted the session, and the conversation left the pane
  it("Claude Code default switches the live session to the model the settings name", async () => {
    render(
      <ModelPicker tabId="tab-1" agentId="alpha" label="alpha" currentModel="haiku-5-5" availableModels={["opus-5", "haiku-4-5"]} onClose={() => {}} />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(screen.getByText("Claude Code default"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(writeSession).toHaveBeenCalledWith("s1", expect.stringMatching(/^\/model opus/));
    expect(openTab).not.toHaveBeenCalled();
  });

  it("a restart brings the same session back, with its conversation", async () => {
    await restartWith("tab-1", { model: "opus" });
    expect(openTab.mock.calls[0]![2]).toMatchObject({ resume_uuid: "s1", model: "opus" });
  });
});
