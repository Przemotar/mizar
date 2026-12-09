// @vitest-environment jsdom
//
// B741 (report 2026-11-27-1335: "by default just always open them"): on start the last
// run's panes reopen without a click; off in Settings, the card asks first; and only once per start
// of the app (emptying the launcher later never brings closed panes back).

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";

const spawnSession = vi.fn(async (agentId: string) => ({ session_id: `s-${agentId}`, agent_id: agentId, working_dir: "/mock", spawned_at: "" }));
vi.mock("@/lib/tauri", () => ({
  spawnSession: (agentId: string) => spawnSession(agentId),
  closeSession: vi.fn(async () => undefined),
  ccRecentFolders: vi.fn(async () => []),
}));
// B825: the host's answer and the transcripts on disk, per test
const host = vi.hoisted(() => ({ detached: true, onDisk: {} as Record<string, Array<{ uuid: string }>> }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: { workingDir?: string }) =>
    cmd === "pty_host_status"
      ? { detached: host.detached }
      : cmd === "list_resumable_sessions"
        ? (host.onDisk[args?.workingDir ?? ""] ?? [])
        : null,
  ),
}));
vi.mock("@/lib/agent-extras", () => ({ readAgentExtras: () => Promise.resolve([]) }));

import { EmptyState, resetStartupRestoreForTests } from "@/components/app/EmptyState";
import { useTabsStore } from "@/stores/tabsStore";
import { useUiPrefsStore } from "@/stores/uiPrefsStore";
import { useAgentsStore } from "@/stores/agentsStore";

const saveSnapshot = () => {
  const snap = ["alpha", "beta"].map((agentId, i) => ({ agentId, label: agentId, overrides: {}, sessionUuid: `uuid-${i}`, workingDir: `/mock/${agentId}` }));
  window.localStorage.setItem("claude-launcher:last-tabs", JSON.stringify(snap));
};

beforeEach(() => {
  host.detached = true;
  host.onDisk = {};
  spawnSession.mockClear();
  useTabsStore.setState({ tabs: [], activeTabId: null, tabsLimit: 6 });
  resetStartupRestoreForTests();
});
afterEach(cleanup);

describe("B741: the last run's sessions on start", () => {
  it("the setting is on by default", () => {
    window.localStorage.removeItem("cl-restore-on-start-v1");
    expect(window.localStorage.getItem("cl-restore-on-start-v1") !== "false").toBe(true);
    expect(useUiPrefsStore.getState().restoreOnStart).toBe(true);
  });

  it("on: the panes reopen with their sessions, no click", async () => {
    useUiPrefsStore.setState({ restoreOnStart: true });
    saveSnapshot();
    render(<EmptyState agentsExt={[]} />);
    await waitFor(() => expect(useTabsStore.getState().tabs.map((t) => t.agentId)).toEqual(["alpha", "beta"]));
    expect(useTabsStore.getState().tabs.map((t) => t.overrides.resume_uuid)).toEqual(["uuid-0", "uuid-1"]);
    await waitFor(() => expect(spawnSession).toHaveBeenCalledTimes(2));
  });

  it("off: nothing opens; the card offers Restore", async () => {
    useUiPrefsStore.setState({ restoreOnStart: false });
    saveSnapshot();
    render(<EmptyState agentsExt={[]} />);
    expect(screen.getByRole("button", { name: "Restore" })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(useTabsStore.getState().tabs).toHaveLength(0);
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it("once per start: a later empty launcher does not reopen anything", async () => {
    useUiPrefsStore.setState({ restoreOnStart: true });
    render(<EmptyState agentsExt={[]} />); // the start: nothing saved
    cleanup();
    saveSnapshot();
    render(<EmptyState agentsExt={[]} />); // emptied later in the same run
    await new Promise((r) => setTimeout(r, 50));
    expect(useTabsStore.getState().tabs).toHaveLength(0);
    expect(spawnSession).not.toHaveBeenCalled();
  });

  // B825 (code review 7.12): the start's restore ran on mount, before the agent list loaded; a pane
  // saved without its own folder looked its project up in an empty list, found no transcript and
  // started a NEW session instead of resuming (B116 again)
  it("a pane saved without its folder waits for the agent list and resumes its conversation", async () => {
    useUiPrefsStore.setState({ restoreOnStart: true });
    useAgentsStore.setState({ agents: [], loaded: false });
    host.detached = false;
    host.onDisk = { "/mock/alpha": [{ uuid: "uuid-old" }] };
    window.localStorage.setItem(
      "claude-launcher:last-tabs",
      JSON.stringify([{ agentId: "alpha", label: "alpha", overrides: {}, sessionUuid: "uuid-old" }]),
    );
    render(<EmptyState agentsExt={[]} />);
    await new Promise((r) => setTimeout(r, 30));
    useAgentsStore.setState({ agents: [{ id: "alpha", label: "alpha", working_dir: "/mock/alpha", locked: false }], loaded: true });
    await waitFor(() => expect(useTabsStore.getState().tabs.map((t) => t.agentId)).toEqual(["alpha"]));
    expect(useTabsStore.getState().tabs[0].overrides.resume_uuid).toBe("uuid-old");
  });
});
