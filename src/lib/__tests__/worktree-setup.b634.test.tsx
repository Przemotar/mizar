// @vitest-environment jsdom
// E19 / B634: a project's worktree setup command (kept on this machine, never in the repository),
// what a failed or unfinished setup says, the choice it waits for, and when a worktree is cleaned up.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

const cleanupWorktree = vi.fn();
const notifyPaneReady = vi.fn(async () => {});
const runWorktreeSetup = vi.fn();
let emitLine: ((p: { run_id: string; line: string }) => void) | null = null;
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name: string, cb: (e: { payload: { run_id: string; line: string } }) => void) => {
    emitLine = (payload) => cb({ payload });
    return () => {
      emitLine = null;
    };
  }),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  cleanupWorktree: (...a: unknown[]) => cleanupWorktree(...a),
  notifyPaneReady: (...a: unknown[]) => notifyPaneReady(...(a as [])),
  runWorktreeSetup: (...a: unknown[]) => runWorktreeSetup(...a),
}));

import { chooseSetup, cleanupAfterEnd, cleanupNote, runSetupForTab, useWorktreeSetupStore } from "@/lib/worktree-setup";
import { useTabsStore } from "@/stores/tabsStore";
import { useInAppNoticeStore } from "@/stores/inAppNoticeStore";
import { useWindowFocusStore } from "@/stores/windowFocusStore";
import { SpawningOverlay } from "@/components/pane/SpawningOverlay";
import { WorktreeSetupPanel } from "@/components/modals/WorktreeSetupPanel";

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

const setupOf = () => useTabsStore.getState().tabs[0]!.spawnSetup;

describe("E19 / B634: the worktree setup", () => {
  it("keeps the command and the cleanup per project in Mizar's own storage", () => {
    render(<WorktreeSetupPanel projectId="alpha" />);
    fireEvent.change(screen.getByTestId("worktree-setup-command"), { target: { value: "pnpm install" } });
    fireEvent.click(screen.getByTestId("worktree-setup-cleanup"));
    expect(useWorktreeSetupStore.getState().byProject.alpha).toEqual({ command: "pnpm install", cleanup: true });
    expect(JSON.parse(localStorage.getItem("lc-worktree-setup-v1")!)).toEqual({ alpha: { command: "pnpm install", cleanup: true } });
  });

  it("runs in the new worktree with its output in the pane; a finished setup goes straight on", async () => {
    runWorktreeSetup.mockImplementation(async (_dir: string, _cmd: string, runId: string) => {
      emitLine?.({ run_id: runId, line: "added 412 packages" });
      emitLine?.({ run_id: "another-run", line: "not this pane's" });
      expect(setupOf()?.lines).toEqual(["added 412 packages"]);
      return { outcome: { kind: "done" }, tail: ["added 412 packages"] };
    });
    await expect(runSetupForTab("tab-1", "/mock/alpha/.claude/worktrees/wt-1", "pnpm install")).resolves.toBe("start");
    expect(runWorktreeSetup).toHaveBeenCalledWith("/mock/alpha/.claude/worktrees/wt-1", "pnpm install", expect.stringContaining("tab-1"));
  });

  it("a failed or unfinished setup says why and waits for his choice", async () => {
    runWorktreeSetup.mockResolvedValueOnce({ outcome: { kind: "failed", code: 2 }, tail: ["npm ERR! code ERESOLVE"] });
    const failed = runSetupForTab("tab-1", "/mock/wt", "npm ci");
    await vi.waitFor(() => expect(setupOf()?.failure).toMatch(/exit status 2/));
    expect(setupOf()?.lines).toEqual(["npm ERR! code ERESOLVE"]);
    chooseSetup("tab-1", "remove");
    await expect(failed).resolves.toBe("remove");

    runWorktreeSetup.mockResolvedValueOnce({ outcome: { kind: "not_finished" }, tail: [] });
    const unfinished = runSetupForTab("tab-1", "/mock/wt", "exit 0");
    await vi.waitFor(() => expect(setupOf()?.failure).toMatch(/did not finish/));
    chooseSetup("tab-1", "start");
    await expect(unfinished).resolves.toBe("start");
  });

  it("the overlay shows the failure and offers the two choices; while it runs nothing asks him", () => {
    const onChoice = vi.fn();
    const { unmount } = render(<SpawningOverlay phase="setup" now={0} setup={{ lines: ["npm ERR! code ERESOLVE"], failure: "The setup command ended with exit status 1." }} onSetupChoice={onChoice} />);
    expect(screen.getByText("The setup command failed")).toBeTruthy();
    expect(screen.getByTestId("spawn-setup-lines").textContent).toContain("ERESOLVE");
    fireEvent.click(screen.getByTestId("spawn-setup-start"));
    expect(onChoice).toHaveBeenCalledWith("start");
    unmount();
    render(<SpawningOverlay phase="setup" now={0} setup={{ lines: ["added 120 packages"], failure: null }} />);
    expect(screen.getAllByText("Running the setup command").length).toBe(2); // the title and its step
    expect(screen.queryByTestId("spawn-setup-start")).toBeNull();
  });

  it("cleans up only a worktree Mizar made, only when its project asks, and says what stayed", async () => {
    const wt = "C:/mock/alpha/.claude/worktrees/worktree-alpha-1/projects/alpha";
    await cleanupAfterEnd("alpha", "alpha ⎇", wt);
    expect(cleanupWorktree).not.toHaveBeenCalled(); // not asked for
    useWorktreeSetupStore.getState().set("alpha", { cleanup: true });
    await cleanupAfterEnd("alpha", "alpha ⎇", "/mock/alpha"); // not a Mizar worktree
    expect(cleanupWorktree).not.toHaveBeenCalled();
    cleanupWorktree.mockResolvedValueOnce({ removed: false, branch_deleted: false, kept_because: "fatal: contains modified or untracked files" });
    await cleanupAfterEnd("alpha", "alpha ⎇", wt);
    expect(cleanupWorktree).toHaveBeenCalledWith(wt);
    // I0015: through the attention channel - Mizar in front, a notice in its corner, no toast
    expect(notifyPaneReady).not.toHaveBeenCalled();
    expect(useInAppNoticeStore.getState().notices.at(-1)).toMatchObject({ title: "alpha ⎇: worktree", body: expect.stringMatching(/stays: fatal: contains modified/) });
    useWindowFocusStore.setState({ focused: false });
    cleanupWorktree.mockResolvedValueOnce({ removed: false, branch_deleted: false, kept_because: "fatal: contains modified or untracked files" });
    await cleanupAfterEnd("alpha", "alpha ⎇", wt);
    expect(notifyPaneReady.mock.calls[0]?.slice(0, 2)).toEqual(["alpha ⎇: worktree", expect.stringMatching(/stays: fatal: contains modified/)]);
    notifyPaneReady.mockClear();
    cleanupWorktree.mockResolvedValueOnce({ removed: true, branch_deleted: true, kept_because: null });
    await cleanupAfterEnd("alpha", "alpha ⎇", wt);
    expect(notifyPaneReady).not.toHaveBeenCalled(); // all of it went: nothing to say
    expect(cleanupNote({ removed: true, branch_deleted: false, kept_because: "error: the branch 'wt' is not fully merged." })).toMatch(/branch stays/);
  });
});
