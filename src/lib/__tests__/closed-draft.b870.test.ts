// @vitest-environment jsdom
//
// B870 (3) (a tester 16.12): a session closed with unsent text opened again with an empty box - the
// draft was kept by the pane's id, and a reopened session is a new pane. FAILS BEFORE: the new pane's
// draft is "".
import { beforeEach, describe, expect, it, vi } from "vitest";

const spawnSession = vi.fn();
vi.mock("@/lib/tauri", () => ({
  spawnSession: (...args: unknown[]) => spawnSession(...args),
  closeSession: vi.fn(async () => undefined),
}));
vi.mock("@/lib/agent-extras", () => ({ readAgentExtras: async () => [] }));

import { clearDrafts, readDraft, stashCount, pushStash, takeClosedDraft, writeDraft } from "@/lib/draft-store";
import { reopenTab } from "@/lib/reopen-tab";
import "@/lib/mid-turn-queue"; // closeTab loads it on demand: loaded here, it does not outlive the test
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const session = (id: string) => ({ session_id: id, agent_id: "alpha", working_dir: "/repo", spawned_at: "2026-12-20T10:00:00Z" });
const tab = (id: string): Tab => ({ tabId: id, agentId: "alpha", label: id, session: session(`s-${id}`), status: "ready", overrides: {} }) as Tab;
const store = () => useTabsStore.getState();
const last = () => store().tabs.at(-1)!;

describe("B870: a closed pane's unsent text comes back with its session", () => {
  beforeEach(() => {
    window.localStorage.clear();
    spawnSession.mockReset();
    spawnSession.mockImplementation(async (_a: string, o: { resume_uuid?: string }) => session(o.resume_uuid ?? "s-new"));
    useTabsStore.setState({ tabs: [tab("a"), tab("b")], activeTabId: "a", tabsLimit: 16 } as never);
  });

  it("close, open again: the text and the stash are in the new pane, once", async () => {
    writeDraft("a", "half a thought");
    pushStash("a", "put aside");
    await store().closeTab("a");
    expect(readDraft("a")).toBe("");
    await store().openTab("alpha", "a", { resume_uuid: "s-a" });
    expect(readDraft(last().tabId)).toBe("half a thought");
    expect(stashCount(last().tabId)).toBe(1);
    expect(takeClosedDraft("s-a")).toBeUndefined();
  });

  it("another session, or a new one, opens empty", async () => {
    writeDraft("a", "half a thought");
    await store().closeTab("a");
    await store().openTab("alpha", "n");
    expect(readDraft(last().tabId)).toBe("");
    await store().openTab("alpha", "c", { resume_uuid: "s-c" });
    expect(readDraft(last().tabId)).toBe("");
  });

  it("a session kept running and adopted again has its text too", async () => {
    writeDraft("a", "half a thought");
    await store().closeTab("a", { keep: true });
    const id = store().adoptSession(session("s-a") as never, "a");
    expect(readDraft(id)).toBe("half a thought");
  });

  it("a reopen carries the text itself: nothing is left to come back a second time", async () => {
    writeDraft("a", "carried");
    await reopenTab(store().tabs[0]!, { resume_uuid: "s-a" }, { keep: true });
    const pane = store().tabs.find((t) => t.session?.session_id === "s-a")!;
    expect(readDraft(pane.tabId)).toBe("carried");
    expect(takeClosedDraft("s-a")).toBeUndefined();
  });

  it("a pane closed empty forgets the older text; thirty sessions are kept", () => {
    writeDraft("t", "old");
    clearDrafts("t", "s-x");
    writeDraft("t", "");
    clearDrafts("t", "s-x");
    expect(takeClosedDraft("s-x")).toBeUndefined();
    vi.useFakeTimers();
    for (let i = 0; i < 31; i++) {
      vi.setSystemTime(1_000 + i);
      writeDraft("t", "text");
      clearDrafts("t", `s-${i}`);
    }
    vi.useRealTimers();
    expect(takeClosedDraft("s-0")).toBeUndefined();
    expect(takeClosedDraft("s-30")?.draft).toBe("text");
  });
});
