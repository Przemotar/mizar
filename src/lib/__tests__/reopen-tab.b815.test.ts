// @vitest-environment jsdom
//
// B815 (report 2026-12-03-1634): a send that took back a pane another window held (B610 part 2) moved
// it from its slot to the grid's end - the take-back reopens the pane (close + open) and the open
// appended. FAILS BEFORE: the new pane was last, and for the whole close the grid had one pane fewer.
import { describe, it, expect, beforeEach, vi } from "vitest";

const spawnSession = vi.fn();
const closeSession = vi.fn();
vi.mock("@/lib/tauri", () => ({
  spawnSession: (...args: unknown[]) => spawnSession(...args),
  closeSession: (...args: unknown[]) => closeSession(...args),
}));
vi.mock("@/lib/agent-extras", () => ({ readAgentExtras: async () => [] }));

import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { reopenTab } from "@/lib/reopen-tab";
import { useQueueStore } from "@/stores/queueStore";

const session = (id: string) => ({ session_id: id, agent_id: id, working_dir: "/repo", spawned_at: "2026-12-03T15:00:00Z" });
const tab = (id: string): Tab =>
  ({ tabId: id, agentId: id, label: id, session: session(`s-${id}`), status: "ready", overrides: {} }) as Tab;
const ids = () => useTabsStore.getState().tabs.map((t) => t.agentId);

describe("B815 - a reopened pane keeps its slot", () => {
  beforeEach(() => {
    spawnSession.mockReset();
    closeSession.mockReset();
    useTabsStore.setState({ tabs: [tab("a"), tab("b"), tab("c"), tab("d")], activeTabId: "b", tabsLimit: 16 } as never);
  });

  it("the new pane stands in the old slot at once, and spawns only after the old process let go", async () => {
    let release!: () => void;
    closeSession.mockReturnValue(new Promise<void>((r) => { release = r; }));
    spawnSession.mockResolvedValue(session("s-b"));
    const old = useTabsStore.getState().tabs[1]!;
    const done = reopenTab(old, { resume_uuid: "s-b" }, { keep: true });

    // while the old process closes: four panes, the new one in slot 2 - no reflow to three and back
    await Promise.resolve();
    const mid = useTabsStore.getState().tabs;
    expect(ids()).toEqual(["a", "b", "c", "d"]);
    expect(mid[1]!.tabId).not.toBe("b");
    expect(mid[1]!.status).toBe("spawning");
    expect(spawnSession).not.toHaveBeenCalled();
    expect(closeSession).toHaveBeenCalledWith("s-b", true);

    release();
    await done;
    expect(spawnSession).toHaveBeenCalledTimes(1);
    const after = useTabsStore.getState().tabs;
    expect(ids()).toEqual(["a", "b", "c", "d"]);
    expect(after[1]!.session?.session_id).toBe("s-b");
    expect(useTabsStore.getState().activeTabId).toBe(after[1]!.tabId);
  });

  it("B837: the messages held in its tray come along, a held one sent by the take back first", async () => {
    closeSession.mockResolvedValue(undefined);
    spawnSession.mockResolvedValue(session("s-b"));
    useQueueStore.getState().push("b", "second", "s-b");
    useQueueStore.getState().push("b", "third", "s-b", undefined, ["/mock/a.png"]);
    await reopenTab(useTabsStore.getState().tabs[1]!, { resume_uuid: "s-b" }, { keep: true, send: { text: "first", sessionId: null, first: true } });
    const now = useTabsStore.getState().tabs[1]!.tabId;
    expect(useQueueStore.getState().get(now).map((q) => [q.text, q.attachmentPaths?.[0]])).toEqual([["first", undefined], ["second", undefined], ["third", "/mock/a.png"]]);
    expect(useQueueStore.getState().get("b")).toEqual([]);
  });

  // B862 (code review 14.12): every carried message was marked as a start-up one that may go once the
  // pane holds the session, so one held for after the turn went INTO the running turn
  it("B862: a message held for after the turn still waits for it; only the take back's own send goes at once", async () => {
    closeSession.mockResolvedValue(undefined);
    spawnSession.mockResolvedValue(session("s-b"));
    useQueueStore.getState().push("b", "after this turn", "s-b");
    useQueueStore.getState().push("b", "typed at the start", "s-b", undefined, undefined, true);
    await reopenTab(useTabsStore.getState().tabs[1]!, { resume_uuid: "s-b" }, { keep: true, send: { text: "now", sessionId: null } });
    const now = useTabsStore.getState().tabs[1]!.tabId;
    expect(useQueueStore.getState().get(now).map((q) => [q.text, !!q.waitsForStart, !!q.afterAttach])).toEqual([
      ["after this turn", false, false],
      ["typed at the start", true, false],
      ["now", true, true],
    ]);
  });

  it("a new session (no slot given) still takes the last slot (B133)", async () => {
    spawnSession.mockResolvedValue(session("s-e"));
    await useTabsStore.getState().openTab("e", "e");
    expect(ids()).toEqual(["a", "b", "c", "d", "e"]);
  });
});
