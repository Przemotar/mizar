// @vitest-environment jsdom
//
// E11 / B640: the empty screen's Restore places every saved pane at once (the grid takes its final
// shape in one step, so a pane mounting later resizes no other) and still spawns the sessions one
// after another (portable-pty must not race).

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const pending: Array<(v: unknown) => void> = [];
const spawnSession = vi.fn(
  (agentId: string) =>
    new Promise((res) => pending.push(() => res({ session_id: `s-${agentId}`, agent_id: agentId, working_dir: "/mock", spawned_at: "" }))),
);
vi.mock("@/lib/tauri", () => ({
  spawnSession: (agentId: string) => spawnSession(agentId),
  closeSession: vi.fn(async () => undefined),
  ccRecentFolders: vi.fn(async () => []),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === "pty_host_status" ? { detached: true } : null)),
}));
vi.mock("@/lib/agent-extras", () => ({ readAgentExtras: () => Promise.resolve([]) }));

import { EmptyState, resetStartupRestoreForTests } from "@/components/app/EmptyState";
import { useUiPrefsStore } from "@/stores/uiPrefsStore";
import { useTabsStore } from "@/stores/tabsStore";

afterEach(cleanup);

describe("E11 B640: Restore places every pane, then spawns them in turn", () => {
  it("all three panes are in the grid before the first spawn ends; each spawn waits for the one before", async () => {
    const snap = ["alpha", "beta", "gamma"].map((agentId, i) => ({
      agentId,
      label: agentId,
      overrides: {},
      sessionUuid: `uuid-${i}`,
      workingDir: `/mock/${agentId}`,
      ...(i === 1 ? { sessionTitle: "Renamed", titleIsUserSet: true } : {}),
    }));
    // (an empty grid clears the saved snapshot, so the store is reset first)
    useTabsStore.setState({ tabs: [], activeTabId: null, tabsLimit: 6 });
    // B741: this test is about the card's button, so the start-up restore is off
    useUiPrefsStore.setState({ restoreOnStart: false });
    resetStartupRestoreForTests();
    window.localStorage.setItem("claude-launcher:last-tabs", JSON.stringify(snap));
    render(<EmptyState agentsExt={[]} />);
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));

    await waitFor(() => expect(useTabsStore.getState().tabs).toHaveLength(3));
    const tabs = () => useTabsStore.getState().tabs;
    expect(tabs().map((t) => t.agentId)).toEqual(["alpha", "beta", "gamma"]);
    expect(tabs().every((t) => t.status === "spawning")).toBe(true);
    // the user rename is carried onto its own pane
    expect(tabs()[1]!.sessionTitle).toBe("Renamed");
    // a restore resumes each pane's own session
    expect(tabs().map((t) => t.overrides.resume_uuid)).toEqual(["uuid-0", "uuid-1", "uuid-2"]);
    await waitFor(() => expect(spawnSession).toHaveBeenCalledTimes(1));
    expect(spawnSession).toHaveBeenLastCalledWith("alpha");

    pending.shift()!(undefined);
    await waitFor(() => expect(spawnSession).toHaveBeenCalledTimes(2));
    expect(spawnSession).toHaveBeenLastCalledWith("beta");
    expect(tabs()[0]!.status).toBe("ready");
    expect(tabs()[2]!.status).toBe("spawning");

    pending.shift()!(undefined);
    await waitFor(() => expect(spawnSession).toHaveBeenCalledTimes(3));
    expect(spawnSession).toHaveBeenLastCalledWith("gamma");
    pending.shift()!(undefined);
    await waitFor(() => expect(tabs().every((t) => t.status === "ready")).toBe(true));
  });
});
