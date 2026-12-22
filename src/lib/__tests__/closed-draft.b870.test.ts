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

import { keepForSession, readDraft, stashCount, pushStash, takeClosedDraft, writeDraft } from "@/lib/draft-store";
import { reopenTab } from "@/lib/reopen-tab";
import "@/lib/mid-turn-queue"; // closeTab loads it on demand: loaded here, it does not outlive the test
import { noteConversationFollowed } from "@/lib/ai-title";
import { park, readWaitingRoom } from "@/lib/waiting-room";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { useQueueStore } from "@/stores/queueStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const session = (id: string) => ({ session_id: id, agent_id: "alpha", working_dir: "/repo", spawned_at: "2026-12-20T10:00:00Z" });
const tab = (id: string): Tab => ({ tabId: id, agentId: "alpha", label: id, session: session(`s-${id}`), status: "ready", overrides: {} }) as Tab;
const store = () => useTabsStore.getState();
const last = () => store().tabs.at(-1)!;
const holding = (id: string) => store().tabs.find((t) => t.session?.session_id === id)!.tabId;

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

  // B902: "Keep running in background" cleared the queue without a word, and the box's pictures
  it("what the queue held is parked with the session, and the box's files come back", async () => {
    useQueueStore.getState().push("a", "after this turn\n\n/mock/one.png", "s-a", undefined, ["/mock/one.png"]);
    useQueueStore.getState().push("a", "and then this", "s-a");
    useAttachmentsStore.getState().add("a", ["/mock/two.png"]);
    await store().closeTab("a", { keep: true });
    expect(useQueueStore.getState().get("a")).toEqual([]);
    expect(readWaitingRoom("s-a").map((m) => [m.text, m.attachments?.map((f) => f.path)])).toEqual([
      ["and then this", []],
      ["after this turn", ["/mock/one.png"]],
    ]);
    const id = store().adoptSession(session("s-a") as never, "a");
    expect(useAttachmentsStore.getState().forTab(id).map((f) => f.path)).toEqual(["/mock/two.png"]);
    expect(useQueueStore.getState().get(id)).toEqual([]); // nothing goes by itself
  });

  it("a restart carries the queue itself: nothing is parked", async () => {
    useQueueStore.getState().push("a", "after this turn", "s-a");
    await reopenTab(tab("a"), { resume_uuid: "s-a" });
    expect(readWaitingRoom("s-a")).toEqual([]);
    expect(useQueueStore.getState().get(holding("s-a")).map((q) => q.text)).toEqual(["after this turn"]);
  });

  it("after /clear the text comes back in the conversation it was typed in", async () => {
    noteConversationFollowed("s-a", "s-after-clear");
    writeDraft("a", "half a thought");
    await store().closeTab("a");
    await store().openTab("alpha", "n", { resume_uuid: "s-after-clear" });
    expect(readDraft(last().tabId)).toBe("half a thought");
    expect(takeClosedDraft("s-a")).toBeUndefined();
  });

  it("and so do the messages that waited, what was parked before stays", async () => {
    noteConversationFollowed("s-b", "s-b-after");
    park("s-b", "parked long ago", [], 1);
    useQueueStore.getState().push("b", "after this turn", "s-b");
    await store().closeTab("b");
    await store().openTab("alpha", "n", { resume_uuid: "s-b-after" });
    expect(readWaitingRoom("s-b-after").map((m) => m.text)).toEqual(["after this turn"]);
    expect(readWaitingRoom("s-b").map((m) => m.text)).toEqual(["parked long ago"]);
  });

  it("words typed after a send that takes the session back stay, the sent ones do not", async () => {
    writeDraft("a", "send this\nand more");
    await reopenTab(tab("a"), { resume_uuid: "s-a" }, { keep: true, send: { text: "send this", sessionId: null, box: "send this" } });
    expect(readDraft(holding("s-a"))).toBe("and more");
  });

  // B902: a parked message sent into a session another window holds emptied the box
  it("a reopen takes the box's words only when the message is made of them", async () => {
    writeDraft("a", "still typing");
    await reopenTab(tab("a"), { resume_uuid: "s-a" }, { keep: true, send: { text: "parked", sessionId: null } });
    expect(readDraft(holding("s-a"))).toBe("still typing");
    writeDraft("b", "send this");
    await reopenTab(tab("b"), { resume_uuid: "s-b" }, { keep: true, send: { text: "send this", sessionId: null, box: "send this" } });
    expect(readDraft(holding("s-b"))).toBe("");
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
    keepForSession("t", "s-x");
    writeDraft("t", "");
    keepForSession("t", "s-x");
    expect(takeClosedDraft("s-x")).toBeUndefined();
    vi.useFakeTimers();
    for (let i = 0; i < 31; i++) {
      vi.setSystemTime(1_000 + i);
      writeDraft("t", "text");
      keepForSession("t", `s-${i}`);
    }
    vi.useRealTimers();
    expect(takeClosedDraft("s-0")).toBeUndefined();
    expect(takeClosedDraft("s-30")?.draft).toBe("text");
  });
});
