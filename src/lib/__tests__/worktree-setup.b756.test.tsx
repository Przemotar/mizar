// @vitest-environment jsdom
// B756 (the 0.2 code review): closing the pane while its worktree setup runs, or while a failed
// setup waits for the choice, ends the wait with "closed" - nothing starts a session no pane owns.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

const cleanupWorktree = vi.fn();
const notifyPaneReady = vi.fn(async () => {});
const runWorktreeSetup = vi.fn();
let _emitLine: ((p: { run_id: string; line: string }) => void) | null = null;
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name: string, cb: (e: { payload: { run_id: string; line: string } }) => void) => {
    _emitLine = (payload) => cb({ payload });
    return () => {
      _emitLine = null;
    };
  }),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  cleanupWorktree: (...a: unknown[]) => cleanupWorktree(...a),
  notifyPaneReady: (...a: unknown[]) => notifyPaneReady(...(a as [])),
  runWorktreeSetup: (...a: unknown[]) => runWorktreeSetup(...a),
}));

import { runSetupForTab, useWorktreeSetupStore } from "@/lib/worktree-setup";
import { useTabsStore } from "@/stores/tabsStore";
import { useWindowFocusStore } from "@/stores/windowFocusStore";

beforeEach(() => {
  cleanupWorktree.mockReset();
  notifyPaneReady.mockClear();
  runWorktreeSetup.mockReset();
  localStorage.clear();
  useWindowFocusStore.setState({ focused: true });
  useWorktreeSetupStore.setState({ byProject: {} });
  useTabsStore.setState({ tabs: [{ tabId: "tab-1", agentId: "alpha", label: "alpha ⎇", session: null, status: "spawning", overrides: {} }] as never });
});
afterEach(cleanup);

const closePane = () => useTabsStore.setState({ tabs: [] } as never);

describe("B756: a closed pane ends the setup's wait", () => {
  it("closed while the setup runs: the answer is closed, no choice is waited for", async () => {
    runWorktreeSetup.mockImplementation(async () => {
      closePane();
      return { outcome: { kind: "failed", code: 1 }, tail: ["boom"] };
    });
    await expect(runSetupForTab("tab-1", "/mock/wt", "pnpm install")).resolves.toBe("closed");
  });
  it("closed while a failed setup waits for the choice: the wait ends with closed", async () => {
    runWorktreeSetup.mockResolvedValue({ outcome: { kind: "failed", code: 1 }, tail: ["boom"] });
    const choice = runSetupForTab("tab-1", "/mock/wt", "pnpm install");
    await vi.waitFor(() => expect(useTabsStore.getState().tabs[0]?.spawnSetup?.failure).toBeTruthy());
    closePane();
    await expect(choice).resolves.toBe("closed");
  });
});
