// @vitest-environment jsdom
//
// B878 B884 (code review 2026-12-21). B878: the unsent text of a closed session went into the pane that
// reopened it; when that start was refused the pane had no session to give it back to, and "open
// anyway" opened empty. B884: a session closed by typing /exit kept "/exit" as its unsent text.
import { beforeEach, describe, expect, it, vi } from "vitest";

const spawnSession = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  spawnSession: (...args: unknown[]) => spawnSession(...args),
  closeSession: vi.fn(async () => undefined),
}));
vi.mock("@/lib/agent-extras", () => ({ readAgentExtras: async () => [] }));

import { handleLocalSlashCommand } from "@/components/pane-input/local-slash-command";
import { pushStash, readDraft, stashCount, writeDraft } from "@/lib/draft-store";
import { reopenTab } from "@/lib/reopen-tab";
import "@/lib/mid-turn-queue"; // closeTab loads it on demand: loaded here, it does not outlive the test
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const session = (id: string) => ({ session_id: id, agent_id: "alpha", working_dir: "/repo", spawned_at: "2026-12-21T10:00:00Z" });
const tab = (id: string): Tab => ({ tabId: id, agentId: "alpha", label: id, session: session(`s-${id}`), status: "ready", overrides: {} }) as Tab;
const store = () => useTabsStore.getState();
const last = () => store().tabs.at(-1)!;

beforeEach(() => {
  window.localStorage.clear();
  spawnSession.mockReset();
  spawnSession.mockImplementation(async (_a: string, o: { resume_uuid?: string }) => session(o.resume_uuid ?? "s-new"));
  useTabsStore.setState({ tabs: [tab("a"), tab("b")], activeTabId: "a", tabsLimit: 16 } as never);
});

describe("B878: a refused start keeps the text", () => {
  const refusedReopen = async () => {
    writeDraft("a", "half a thought");
    await store().closeTab("a");
    spawnSession.mockRejectedValueOnce(new Error("OCCUPIED: alpha runs here"));
    await store().openTab("alpha", "a", { resume_uuid: "s-a" });
    expect(last().status).toBe("error");
    return last();
  };

  it("closed after the refusal, then opened again: the text is in the box", async () => {
    await store().closeTab((await refusedReopen()).tabId);
    await store().openTab("alpha", "a", { resume_uuid: "s-a" });
    expect(last().status).toBe("ready");
    expect(readDraft(last().tabId)).toBe("half a thought");
  });

  it("open anyway carries it, in the pane's own slot", async () => {
    const refused = await refusedReopen();
    await reopenTab(refused, { ...refused.overrides, allow_occupied: true } as never);
    expect(last().status).toBe("ready");
    expect(readDraft(last().tabId)).toBe("half a thought");
  });
});

describe("B884: /exit", () => {
  it("is no unsent text of the session it closed; what he put aside stays", async () => {
    writeDraft("a", "/exit"); // it stood 400 ms before Enter
    pushStash("a", "put aside");
    const exit = [{ name: "exit", kind: "builtin", description: "" }];
    expect(await handleLocalSlashCommand("exit", "/exit", store().tabs[0]!, exit as never)).toBe(true);
    await store().openTab("alpha", "a", { resume_uuid: "s-a" });
    expect(readDraft(last().tabId)).toBe("");
    expect(stashCount(last().tabId)).toBe(1);
  });
});
