// @vitest-environment jsdom
//
// Coverage for tabsStore — the launcher's session/pane registry (the daily-driver core state):
// open/close lifecycle + status transitions, the override precedence chain (persisted < global
// launch-options < caller), localStorage recovery snapshot, and the pure reducer actions
// (swap / side-panels / rename / activeTab reassignment). Tauri spawn/close + sound are mocked so
// the store logic is exercised in isolation; localStorage is the faithful in-memory polyfill from
// test-setup.ts.

import { describe, it, expect, beforeEach, vi } from "vitest";

const spawnSession = vi.fn();
const closeSession = vi.fn();
vi.mock("@/lib/tauri", () => ({
  spawnSession: (...args: unknown[]) => spawnSession(...args),
  closeSession: (...args: unknown[]) => closeSession(...args),
}));
// T1419 #26 (s701): openTab now reads agents.toml for per-agent spawn defaults (they used to be
// parsed and consumed by nobody). Mocked here — the real one goes through Tauri IPC.
const readAgentExtrasMock = vi.fn(async () => [] as unknown[]);
vi.mock("@/lib/agent-extras", () => ({
  readAgentExtras: () => readAgentExtrasMock(),
}));

import { restoreOverrides, useTabsStore } from "@/stores/tabsStore";
import "@/lib/mid-turn-queue"; // closeTab loads it on demand: loaded here, it does not outlive the test
import { useQueueStore } from "@/stores/queueStore";
import { useObservabilityStore } from "@/stores/observabilityStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { turnSignal } from "@/components/stream-view/pane-machine";

const fakeSession = (id: string) => ({
  session_id: id,
  agent_id: "alpha",
  working_dir: "/repo",
  spawned_at: "2026-06-13T20:00:00Z",
});

function resetStore() {
  useTabsStore.setState({
    tabs: [],
    activeTabId: null,
    tabsLimit: 6,
  });
}

beforeEach(() => {
  window.localStorage.clear();
  spawnSession.mockReset();
  closeSession.mockReset();
  spawnSession.mockResolvedValue(fakeSession("s1"));
  closeSession.mockResolvedValue(undefined);
  readAgentExtrasMock.mockReset();
  readAgentExtrasMock.mockResolvedValue([]);
  resetStore();
});

describe("tabsStore — open/close lifecycle", () => {
  it("openTab adds a tab, spawns, and marks it ready + active on success", async () => {
    await useTabsStore.getState().openTab("alpha", "Alpha");
    const { tabs, activeTabId } = useTabsStore.getState();
    expect(tabs).toHaveLength(1);
    expect(tabs[0]!.status).toBe("ready");
    expect(tabs[0]!.session?.session_id).toBe("s1");
    expect(activeTabId).toBe(tabs[0]!.tabId);
    expect(spawnSession).toHaveBeenCalledTimes(1);
  });

  it("openTab marks the tab errored (not ready) when spawn rejects", async () => {
    spawnSession.mockRejectedValueOnce(new Error("spawn boom"));
    await useTabsStore.getState().openTab("alpha", "Alpha");
    const t = useTabsStore.getState().tabs[0]!;
    expect(t.status).toBe("error");
    expect(t.errorMessage).toBe("spawn boom");
    expect(t.session).toBeNull();
  });

  it("openTab throws when the tabs limit is reached", async () => {
    useTabsStore.setState({ tabsLimit: 1 });
    await useTabsStore.getState().openTab("alpha", "First");
    await expect(useTabsStore.getState().openTab("alpha", "Second")).rejects.toThrow(/limit/i);
    expect(useTabsStore.getState().tabs).toHaveLength(1);
  });

  it("closeTab removes the tab, closes its session, and clears its queued prompts", async () => {
    await useTabsStore.getState().openTab("alpha", "Alpha");
    const tabId = useTabsStore.getState().tabs[0]!.tabId;
    const clearSpy = vi.spyOn(useQueueStore.getState(), "clearTab");
    await useTabsStore.getState().closeTab(tabId);
    expect(useTabsStore.getState().tabs).toHaveLength(0);
    expect(closeSession).toHaveBeenCalledWith("s1");
    expect(clearSpy).toHaveBeenCalledWith(tabId);
  });

  it("B539: closeTab removes the pane at once; ending the process follows, and the promise waits for it", async () => {
    await useTabsStore.getState().openTab("alpha", "Alpha");
    const tabId = useTabsStore.getState().tabs[0]!.tabId;
    let finish!: () => void;
    closeSession.mockReturnValueOnce(new Promise<void>((r) => (finish = r)));
    let done = false;
    const closing = useTabsStore.getState().closeTab(tabId).then(() => (done = true));
    expect(useTabsStore.getState().tabs, "the pane is gone before claude stop answers").toHaveLength(0);
    expect(closeSession).toHaveBeenCalledWith("s1");
    await Promise.resolve();
    expect(done, "a restart chained on closeTab still waits for the process").toBe(false);
    finish();
    await closing;
    expect(done).toBe(true);
  });

  it("closeTab releases the session's observability/paneActivity caches (s545 leak fix)", async () => {
    await useTabsStore.getState().openTab("alpha", "Alpha");
    const tabId = useTabsStore.getState().tabs[0]!.tabId;
    // Seed both per-tab / per-session caches.
    useObservabilityStore.getState().appendEvent({ session_id: "s1", timestamp: 1 } as never);
    turnSignal(tabId, { kind: "heartbeat", now: Date.now() });
    expect(useObservabilityStore.getState().eventsBySession["s1"]).toBeDefined();
    expect(usePaneActivityStore.getState().byTab[tabId]).toBeDefined();

    await useTabsStore.getState().closeTab(tabId);

    expect(useObservabilityStore.getState().eventsBySession["s1"]).toBeUndefined();
    expect(usePaneActivityStore.getState().byTab[tabId]).toBeUndefined();
  });

  it("closeTab on a session-less (spawning/errored) tab does not call closeSession", async () => {
    useTabsStore.setState({
      tabs: [
        { tabId: "tab-x", agentId: "alpha", label: "x", session: null, status: "spawning", overrides: {} },
      ],
      activeTabId: "tab-x",
    });
    await useTabsStore.getState().closeTab("tab-x");
    expect(closeSession).not.toHaveBeenCalled();
    expect(useTabsStore.getState().tabs).toHaveLength(0);
  });
});

describe("tabsStore — activeTabId reassignment on close", () => {
  beforeEach(() => {
    useTabsStore.setState({
      tabs: [
        { tabId: "a", agentId: "x", label: "a", session: null, status: "ready", overrides: {} },
        { tabId: "b", agentId: "x", label: "b", session: null, status: "ready", overrides: {} },
        { tabId: "c", agentId: "x", label: "c", session: null, status: "ready", overrides: {} },
      ],
      activeTabId: "b",
    });
  });

  it("closing the active tab moves active to the last remaining tab", async () => {
    await useTabsStore.getState().closeTab("b");
    expect(useTabsStore.getState().activeTabId).toBe("c");
  });

  it("closing a non-active tab leaves active unchanged", async () => {
    await useTabsStore.getState().closeTab("a");
    expect(useTabsStore.getState().activeTabId).toBe("b");
  });

  it("closing the final tab sets active to null", async () => {
    useTabsStore.setState({
      tabs: [{ tabId: "only", agentId: "x", label: "o", session: null, status: "ready", overrides: {} }],
      activeTabId: "only",
    });
    await useTabsStore.getState().closeTab("only");
    expect(useTabsStore.getState().activeTabId).toBeNull();
  });
});

describe("tabsStore — override precedence (persisted < launch-options < caller)", () => {
  it("caller-supplied override wins over the persisted default", async () => {
    window.localStorage.setItem("lc-default-effort", "low");
    await useTabsStore.getState().openTab("alpha", "Alpha", { effort: "xhigh" });
    expect(spawnSession.mock.calls[0]![1]).toMatchObject({ effort: "xhigh" });
  });

  // T1877 (owner s851): model and effort are not global defaults any more - a stored old value is
  // never applied; the project's own default (backend) decides.
  it("a stored global model / effort is NOT applied to a new session", async () => {
    window.localStorage.setItem("lc-default-model", "claude-opus-4-8");
    window.localStorage.setItem("lc-default-effort", "low");
    await useTabsStore.getState().openTab("alpha", "Alpha");
    const o = spawnSession.mock.calls[0]![1] as Record<string, unknown>;
    expect(o.model).toBeUndefined();
    expect(o.effort).toBeUndefined();
  });

  // Owner principle 2026-09-28: the launcher is a wrapper over Claude Code's settings. A project's
  // `defaults` (legacy registry) and a stored global permission are never turned into flags; only
  // a choice made for this launch (a caller override, the skip chip) is.
  it("a project's legacy defaults never reach the spawn", async () => {
    readAgentExtrasMock.mockResolvedValue([
      { id: "tutor", path: "/t", defaults: { model: "opus", effort: "high", permission_mode: "plan" } },
    ]);
    await useTabsStore.getState().openTab("tutor", "Tutor");
    const o = spawnSession.mock.calls[0]![1] as Record<string, unknown>;
    expect(o.model).toBeUndefined();
    expect(o.effort).toBeUndefined();
    expect(o.permission).toBeUndefined();
  });

  it("a stored global permission is not applied to a new session", async () => {
    window.localStorage.setItem("lc-default-permission", "acceptEdits");
    await useTabsStore.getState().openTab("alpha", "Alpha");
    expect((spawnSession.mock.calls[0]![1] as Record<string, unknown>).permission).toBeUndefined();
  });

  it("a choice made for this launch is passed", async () => {
    await useTabsStore.getState().openTab("tutor", "Tutor", { model: "claude-fable-5", effort: "high" });
    expect(spawnSession.mock.calls[0]![1]).toMatchObject({ model: "claude-fable-5", effort: "high" });
  });

  // s825-fix2 C1 — the ModelPicker cost hole. The parity sweep measured two spawns
  // (14:40:39, 14:42:57) with NO `--model` line while the sidebar chip still said "haiku":
  // a pane-scoped model change had rewritten `lc-default-model`, and an explicitly-undefined
  // caller override erased the resolved default on the way to the spawn.
  it("updateOverrides changes the pane only, not a launch default", () => {
    window.localStorage.setItem("lc-default-model", "haiku");
    useTabsStore.setState({
      tabs: [{ tabId: "t", agentId: "x", label: "t", session: null, status: "ready", overrides: {} }],
      activeTabId: "t",
    });
    useTabsStore.getState().updateOverrides("t", { model: "auto" });
    expect(useTabsStore.getState().tabs[0]!.overrides.model).toBe("auto");
    expect(window.localStorage.getItem("lc-default-model")).toBe("haiku");
  });

  it("an explicitly-undefined caller model passes no model at all", async () => {
    await useTabsStore.getState().openTab("tutor", "Tutor", { model: undefined });
    expect((spawnSession.mock.calls[0]![1] as Record<string, unknown>).model).toBeUndefined();
  });

  it("updateOverrides merges the patch and keeps model/effort on the pane (T1877)", () => {
    useTabsStore.setState({
      tabs: [{ tabId: "t", agentId: "x", label: "t", session: null, status: "ready", overrides: { effort: "high" } }],
      activeTabId: "t",
    });
    useTabsStore.getState().updateOverrides("t", { model: "claude-opus-4-8", permission: "plan" });
    const t = useTabsStore.getState().tabs[0]!;
    expect(t.overrides).toMatchObject({ effort: "high", model: "claude-opus-4-8", permission: "plan" });
    expect(window.localStorage.getItem("lc-default-model")).toBeNull();
    // 2026-09-28: a pane's permission change stays on the pane too.
    expect(window.localStorage.getItem("lc-default-permission")).toBeNull();
  });
});

describe("tabsStore — pure reducer actions", () => {
  beforeEach(() => {
    useTabsStore.setState({
      tabs: [
        { tabId: "a", agentId: "x", label: "a", session: null, status: "ready", overrides: {} },
        { tabId: "b", agentId: "x", label: "b", session: null, status: "ready", overrides: {} },
      ],
      activeTabId: "a",
    });
  });

  it("swapTabs reorders two tabs", () => {
    useTabsStore.getState().swapTabs("a", "b");
    expect(useTabsStore.getState().tabs.map((t) => t.tabId)).toEqual(["b", "a"]);
  });

  it("swapTabs is a no-op for the same id or a missing id", () => {
    useTabsStore.getState().swapTabs("a", "a");
    expect(useTabsStore.getState().tabs.map((t) => t.tabId)).toEqual(["a", "b"]);
    useTabsStore.getState().swapTabs("a", "ghost");
    expect(useTabsStore.getState().tabs.map((t) => t.tabId)).toEqual(["a", "b"]);
  });

  describe("moveTab (B224: a drop in the gap between panes)", () => {
    const tab = (id: string, minimized = false) => ({ tabId: id, agentId: "x", label: id, session: null, status: "ready" as const, overrides: {}, ...(minimized ? { minimized: true } : {}) });
    const ids = () => useTabsStore.getState().tabs.map((t) => t.tabId);

    it("puts the sixth pane at place 2; the others shift by one", () => {
      useTabsStore.setState({ tabs: ["1", "2", "3", "4", "5", "6"].map((id) => tab(id)) });
      useTabsStore.getState().moveTab("6", 1);
      expect(ids()).toEqual(["1", "6", "2", "3", "4", "5"]);
      useTabsStore.getState().moveTab("1", 5);
      expect(ids()).toEqual(["6", "2", "3", "4", "5", "1"]);
    });

    it("counts only visible panes; a minimized tab keeps its place in the array", () => {
      useTabsStore.setState({ tabs: [tab("a"), tab("m", true), tab("b"), tab("c")] });
      useTabsStore.getState().moveTab("c", 0);
      expect(ids()).toEqual(["c", "m", "a", "b"]);
      expect(useTabsStore.getState().tabs.filter((t) => !t.minimized).map((t) => t.tabId)).toEqual(["c", "a", "b"]);
    });

    it("is a no-op for its own place, a missing or minimized tab; an index past the end means the end", () => {
      useTabsStore.setState({ tabs: [tab("a"), tab("m", true), tab("b")] });
      const before = useTabsStore.getState().tabs;
      useTabsStore.getState().moveTab("a", 0);
      useTabsStore.getState().moveTab("ghost", 1);
      useTabsStore.getState().moveTab("m", 0);
      expect(useTabsStore.getState().tabs).toBe(before);
      useTabsStore.getState().moveTab("a", 99);
      expect(ids()).toEqual(["b", "m", "a"]);
    });
  });

  it("addSidePanel adds once and is idempotent per kind", () => {
    const panel = { kind: "files" as const, order: 0 };
    useTabsStore.getState().addSidePanel("a", panel);
    useTabsStore.getState().addSidePanel("a", { kind: "files", order: 1 });
    const t = useTabsStore.getState().tabs.find((x) => x.tabId === "a")!;
    expect(t.sidePanels).toHaveLength(1);
  });

  it("removeSidePanel drops the matching kind", () => {
    useTabsStore.getState().addSidePanel("a", { kind: "files", order: 0 });
    useTabsStore.getState().addSidePanel("a", { kind: "repo", order: 1 });
    useTabsStore.getState().removeSidePanel("a", "files");
    const t = useTabsStore.getState().tabs.find((x) => x.tabId === "a")!;
    expect(t.sidePanels?.map((p) => p.kind)).toEqual(["repo"]);
  });

  it("markStatus updates status and message", () => {
    useTabsStore.getState().markStatus("a", "error", "kaboom");
    const t = useTabsStore.getState().tabs.find((x) => x.tabId === "a")!;
    expect(t.status).toBe("error");
    expect(t.errorMessage).toBe("kaboom");
  });

  it("renameTab sets sessionTitle without touching the original label", () => {
    useTabsStore.getState().renameTab("a", "My run");
    const t = useTabsStore.getState().tabs.find((x) => x.tabId === "a")!;
    expect(t.sessionTitle).toBe("My run");
    expect(t.label).toBe("a");
  });

  // s825 N5-a: the sidebar's Resume list already labels sessions with CC's own `ai-title`
  // ("PONG-s825"), while the open pane's header kept repeating the agent id. The title now
  // arrives on the transcript-tail path — but a pane the operator named himself is his.
  it("applyAiTitle names an unnamed pane", () => {
    useTabsStore.getState().applyAiTitle("a", "PONG-s825");
    const t = useTabsStore.getState().tabs.find((x) => x.tabId === "a")!;
    expect(t.sessionTitle).toBe("PONG-s825");
    expect(t.label).toBe("a"); // the agent crumb is untouched
  });

  it("applyAiTitle never overwrites a user rename", () => {
    useTabsStore.getState().renameTab("a", "My run");
    useTabsStore.getState().applyAiTitle("a", "PONG-s825");
    const t = useTabsStore.getState().tabs.find((x) => x.tabId === "a")!;
    expect(t.sessionTitle).toBe("My run");
  });

  it("applyAiTitle ignores a blank title and an unknown tab", () => {
    useTabsStore.getState().applyAiTitle("a", "   ");
    expect(useTabsStore.getState().tabs.find((x) => x.tabId === "a")!.sessionTitle).toBeUndefined();
    expect(() => useTabsStore.getState().applyAiTitle("nope", "x")).not.toThrow();
  });

  it("applyAiTitle with the same title is a no-op (no re-render churn)", () => {
    useTabsStore.getState().applyAiTitle("a", "PONG-s825");
    const before = useTabsStore.getState().tabs;
    useTabsStore.getState().applyAiTitle("a", "PONG-s825");
    expect(useTabsStore.getState().tabs).toBe(before);
  });
});

describe("tabsStore — recovery snapshot persistence", () => {
  it("persists agentId/label/overrides and round-trips via readRecoverySnapshot", async () => {
    await useTabsStore.getState().openTab("alpha", "Alpha", { effort: "high" });
    const snap = useTabsStore.getState().readRecoverySnapshot();
    expect(snap).toHaveLength(1);
    expect(snap[0]).toMatchObject({ agentId: "alpha", label: "Alpha" });
    // Runtime-only fields are deliberately excluded from the snapshot.
    expect(snap[0]).not.toHaveProperty("session");
    expect(snap[0]).not.toHaveProperty("status");
    // B724: the tab id is kept on purpose - a restore carries the pane's unsent draft by it.
    expect(snap[0].tabId).toBe(useTabsStore.getState().tabs[0].tabId);
  });

  // s829 (backlog #4, batch-1 observation): a user rename did NOT survive a recovery restore, and
  // `ai-title` was then free to overwrite it — the rename was the one thing the operator had set
  // by hand.
  it("a USER rename is persisted with the pane; an ai-title is not", async () => {
    await useTabsStore.getState().openTab("alpha", "Alpha");
    const tabId = useTabsStore.getState().tabs[0]!.tabId;

    useTabsStore.getState().applyAiTitle(tabId, "whatever CC called it");
    let snap = useTabsStore.getState().readRecoverySnapshot();
    expect(snap[0]).not.toHaveProperty("sessionTitle");
    expect(snap[0]).not.toHaveProperty("titleIsUserSet");

    useTabsStore.getState().renameTab(tabId, "the rename I typed");
    snap = useTabsStore.getState().readRecoverySnapshot();
    expect(snap[0]).toMatchObject({
      agentId: "alpha",
      sessionTitle: "the rename I typed",
      titleIsUserSet: true,
    });
  });

  it("clearRecoverySnapshot empties the persisted snapshot", async () => {
    await useTabsStore.getState().openTab("alpha", "Alpha");
    expect(useTabsStore.getState().readRecoverySnapshot().length).toBeGreaterThan(0);
    useTabsStore.getState().clearRecoverySnapshot();
    expect(useTabsStore.getState().readRecoverySnapshot()).toHaveLength(0);
  });

  // T1819 H5 (s849, measured on the audit instance under `pty_host: host`): the window closed, the
  // session kept running in its host, and Restore started a SECOND claude because the snapshot did
  // not name the first one.
  it("the snapshot names the tab's session, and a surviving host restores THAT session", async () => {
    spawnSession.mockResolvedValue(fakeSession("1c411ebe-live"));
    await useTabsStore.getState().openTab("alpha", "Alpha", { effort: "high" });
    const [snap] = useTabsStore.getState().readRecoverySnapshot();
    expect(snap!.sessionUuid).toBe("1c411ebe-live");

    expect(restoreOverrides(snap!, true)).toMatchObject({ effort: "high", resume_uuid: "1c411ebe-live" });
    // The direct host: the session died with the launcher. B116: its conversation is resumed when
    // the transcript is on disk; with none (never got a message) the restore stays a fresh spawn.
    expect(restoreOverrides(snap!, false)).not.toHaveProperty("resume_uuid");
    expect(restoreOverrides(snap!, false, true)).toMatchObject({ effort: "high", resume_uuid: "1c411ebe-live" });
    // B793: a surviving session with no transcript (it never got a message) is asked for back, and its
    // pane loads no history - there is none, and the miss is not a lost file to warn about
    expect(restoreOverrides(snap!, true, false)).toMatchObject({ resume_uuid: "1c411ebe-live", no_history: true });
    expect(restoreOverrides(snap!, true, true)).not.toHaveProperty("no_history");
    // a stored `no_history` (the pane was once restored before its first message) is not this restore's
    const once = { ...snap!, overrides: restoreOverrides(snap!, true, false) };
    expect(restoreOverrides(once, true, true)).not.toHaveProperty("no_history");
    expect(restoreOverrides(once, false, true)).not.toHaveProperty("no_history");
    expect(restoreOverrides(once, false, false)).not.toHaveProperty("no_history");
    expect(snap!.workingDir).toBe("/repo");
    // A snapshot written before this field existed restores as it always did.
    expect(restoreOverrides({ agentId: "alpha", label: "A", overrides: {} }, true)).toEqual({});
  });

  it("readRecoverySnapshot ignores malformed persisted JSON (shape guard)", () => {
    window.localStorage.setItem("claude-launcher:last-tabs", JSON.stringify([{ nope: 1 }, "junk", null]));
    expect(useTabsStore.getState().readRecoverySnapshot()).toHaveLength(0);
  });

  it("emptying all tabs removes the snapshot key entirely", async () => {
    await useTabsStore.getState().openTab("alpha", "Alpha");
    const tabId = useTabsStore.getState().tabs[0]!.tabId;
    await useTabsStore.getState().closeTab(tabId);
    expect(window.localStorage.getItem("claude-launcher:last-tabs")).toBeNull();
  });
});

// T1371 dock-to-grid: adopt a live session (no spawn) — relay-hop successor flow.
describe("adoptSession", () => {
  it("adds a ready tab bound to the existing session and focuses it", () => {
    const info = { session_id: "sess-adopt-1", agent_id: "alpha", working_dir: "C:/x", spawned_at: "t" };
    const tabId = useTabsStore.getState().adoptSession(info, "alpha");
    const s = useTabsStore.getState();
    const tab = s.tabs.find((t) => t.tabId === tabId)!;
    expect(tab.session?.session_id).toBe("sess-adopt-1");
    expect(tab.status).toBe("ready");
    expect(tab.overrides.resume_uuid).toBe("sess-adopt-1");
    expect(s.activeTabId).toBe(tabId);
  });

  it("duplicate session_id focuses the existing tab instead of adding", () => {
    const info = { session_id: "sess-adopt-2", agent_id: "alpha", working_dir: "C:/x", spawned_at: "t" };
    const first = useTabsStore.getState().adoptSession(info, "alpha");
    const before = useTabsStore.getState().tabs.length;
    const second = useTabsStore.getState().adoptSession(info, "alpha");
    expect(second).toBe(first);
    expect(useTabsStore.getState().tabs.length).toBe(before);
  });
});

// T1411 (s702) — the live-session guard's one-shot ticket.
//
// The backend refuses a spawn into a checkout that still has a live session. The operator can
// override, but the override must EXPIRE: tabs are persisted and replayed, so a sticky
// `allow_occupied` would silently disarm the guard on a spawn made days later — against a
// completely different occupant. The flag therefore reaches the SPAWN CALL but never the stored
// tab. This is the regression that would be invisible (everything still "works" — it just stops
// protecting), so it is pinned here.
describe("tabsStore — T1411 occupancy override is one-shot", () => {
  it("passes allow_occupied to the spawn call", async () => {
    await useTabsStore.getState().openTab("alpha", "Alpha", { allow_occupied: true });
    const overridesSent = spawnSession.mock.calls[0][1];
    expect(overridesSent.allow_occupied).toBe(true);
  });

  it("does NOT keep allow_occupied in the tab's stored overrides (guard re-arms)", async () => {
    await useTabsStore.getState().openTab("alpha", "Alpha", { allow_occupied: true, model: "claude-fable-5" });
    const tab = useTabsStore.getState().tabs[0];
    expect(tab.overrides.allow_occupied).toBeUndefined();
    // the rest of the override chain must survive the strip
    expect(tab.overrides.model).toBe("claude-fable-5");
  });

  it("a normal spawn carries no override flag at all (absent = guarded)", async () => {
    await useTabsStore.getState().openTab("alpha", "Alpha");
    const overridesSent = spawnSession.mock.calls[0][1];
    expect(overridesSent.allow_occupied).toBeUndefined();
  });
});
