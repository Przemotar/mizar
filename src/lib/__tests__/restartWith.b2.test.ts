// @vitest-environment jsdom
//
// B2 - a model or effort change that cannot apply live restarts the session with the flag
// (B542: only then), and the restart replaces the tab: new tab id, old tab's draft cleared. The composer
// opened empty and the unsent text (and any queued attachment) was gone. The restart must carry
// the composer over, and it must be in place before the new pane mounts - the composer reads its
// draft once, at mount, which is when the placeholder tab is inserted (before the spawn resolves).

import { describe, it, expect, beforeEach, vi } from "vitest";

const spawnSession = vi.fn();
const closeSession = vi.fn();
vi.mock("@/lib/tauri", () => ({
  spawnSession: (...args: unknown[]) => spawnSession(...args),
  closeSession: (...args: unknown[]) => closeSession(...args),
}));
vi.mock("@/lib/agent-extras", () => ({
  readAgentExtras: async () => [],
}));

import { useTabsStore } from "@/stores/tabsStore";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { readDraft, writeDraft, pushStash, stashCount } from "@/lib/draft-store";
import { restartWith } from "@/lib/new-session-intent";

const fakeSession = (id: string) => ({
  session_id: id,
  agent_id: "alpha",
  working_dir: "/repo",
  spawned_at: "2026-09-28T08:00:00Z",
});

beforeEach(() => {
  window.localStorage.clear();
  spawnSession.mockReset();
  closeSession.mockReset();
  closeSession.mockResolvedValue(undefined);
  useAttachmentsStore.setState({ byTab: {} });
  useTabsStore.setState({ tabs: [], activeTabId: null, tabsLimit: 6, soloTabId: null });
});

async function openFreshTab(): Promise<string> {
  spawnSession.mockResolvedValueOnce(fakeSession("s-old"));
  await useTabsStore.getState().openTab("alpha", "Pane");
  return useTabsStore.getState().tabs[0]!.tabId;
}

describe("B2 - a fresh-session restart keeps the composer", () => {
  it("carries the unsent draft, the stash and the attachments to the new tab", async () => {
    const oldId = await openFreshTab();
    writeDraft(oldId, "typed but not sent");
    pushStash(oldId, "put aside earlier");
    useAttachmentsStore.getState().addImage(oldId, "/tmp/clip-1.png");

    // Observe the new pane at the moment it mounts: the spawn is still pending then.
    let resolveSpawn!: (v: unknown) => void;
    spawnSession.mockImplementationOnce(() => new Promise((r) => (resolveSpawn = r)));
    let draftAtMount: string | null = null;
    const unsub = useTabsStore.subscribe((s) => {
      const placeholder = s.tabs.find((t) => t.tabId !== oldId && t.status === "spawning");
      if (placeholder && draftAtMount === null) draftAtMount = readDraft(placeholder.tabId);
    });

    const restarting = restartWith(oldId, { effort: "high" });
    await vi.waitFor(() => expect(spawnSession).toHaveBeenCalledTimes(2));
    resolveSpawn(fakeSession("s-new"));
    expect(await restarting).toBe(true);
    unsub();

    const tabs = useTabsStore.getState().tabs;
    expect(tabs).toHaveLength(1);
    const newId = tabs[0]!.tabId;
    expect(newId).not.toBe(oldId);
    expect(tabs[0]!.overrides.effort).toBe("high");

    expect(draftAtMount).toBe("typed but not sent");
    expect(readDraft(newId)).toBe("typed but not sent");
    expect(stashCount(newId)).toBe(1);
    const carried = useAttachmentsStore.getState().forTab(newId);
    expect(carried).toHaveLength(1);
    expect(carried[0]!.path).toBe("/tmp/clip-1.png");
    expect(carried[0]!.label).toBe("[Image #1]");
    // The closed tab keeps nothing (recurring class #5).
    expect(useAttachmentsStore.getState().byTab[oldId]).toBeUndefined();
  });

  it("an empty composer stays empty after the restart", async () => {
    const oldId = await openFreshTab();
    spawnSession.mockResolvedValueOnce(fakeSession("s-new"));
    expect(await restartWith(oldId, { model: "sonnet" })).toBe(true);
    const newId = useTabsStore.getState().tabs[0]!.tabId;
    expect(readDraft(newId)).toBe("");
    expect(stashCount(newId)).toBe(0);
    expect(useAttachmentsStore.getState().forTab(newId)).toHaveLength(0);
  });
});
