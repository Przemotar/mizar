import { describe, it, expect, vi, beforeEach } from "vitest";
import { closeGuardVerdict, closeTabWithConfirm } from "../close-guard";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { useQueueStore } from "@/stores/queueStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useConfirmStore } from "@/stores/confirmStore";

// T1368 F5: confirm ONLY when closing would lose something (busy turn / queued prompts).

describe("closeGuardVerdict", () => {
  it("idle ready pane closes without confirm", () => {
    expect(closeGuardVerdict("ready", "ready", 0, "x").needsConfirm).toBe(false);
    expect(closeGuardVerdict("ready", "idle", 0, "x").needsConfirm).toBe(false);
  });

  it("busy pane requires confirm and says the turn is in progress", () => {
    const v = closeGuardVerdict("ready", "busy", 0, "alpha · praca");
    expect(v.needsConfirm).toBe(true);
    expect(v.message).toContain("WORKING");
    expect(v.message).toContain("alpha · praca");
  });

  it("non-empty queue requires confirm with the count", () => {
    const v = closeGuardVerdict("ready", "ready", 2, "x");
    expect(v.needsConfirm).toBe(true);
    expect(v.message).toContain("2 queued messages");
  });

  it("busy + queue mentions both", () => {
    const v = closeGuardVerdict("ready", "busy", 1, "x");
    expect(v.needsConfirm).toBe(true);
    expect(v.message).toContain("WORKING");
    expect(v.message).toContain("1 queued message");
  });

  // s829 (backlog #4): the batch-1 observation "close during `spawning` without confirm".
  it("a pane still SPAWNING requires confirm — a worktree spawn can be mid-copy", () => {
    const v = closeGuardVerdict("spawning", "spawning", 0, "alpha (creating…)");
    expect(v.needsConfirm).toBe(true);
    expect(v.message).toContain("STARTING");
    expect(v.message).toContain("alpha (creating…)");
    // Nothing is queued yet, so the message must not claim a queue would be discarded.
    expect(v.message).not.toContain("discards the queue");
  });

  it("ended/error pane closes silently when queue is empty", () => {
    expect(closeGuardVerdict("ended", "ended", 0, "x").needsConfirm).toBe(false);
    expect(closeGuardVerdict("error", "error", 0, "x").needsConfirm).toBe(false);
  });

  it("ended pane with queued prompts still warns (queue would be lost)", () => {
    const v = closeGuardVerdict("ended", "ended", 1, "x");
    expect(v.needsConfirm).toBe(true);
    expect(v.message).toContain("discard");
  });

  // s825 F7: a pane blocked on an AUQ / permission menu is NOT `busy` — the turn paused on the
  // question — so the ✕ used to kill the child without a word (audit shot 24).
  // s825-fix2 C7: the sweep closed a session holding `STASH-s825-draft-persist` in the composer.
  // Nothing asked, and the text was gone — the reopened pane's field was `""`.
  it("B870: unsent text of a session is said to come back; an ended one's needs no question", () => {
    expect(closeGuardVerdict("ready", "idle", 0, "alpha", false, 5, true).message).toContain("kept for when you open this session again");
    expect(closeGuardVerdict("ended", "ended", 0, "alpha", false, 5, true).needsConfirm).toBe(false);
    expect(closeGuardVerdict("ended", "ended", 0, "alpha", false, 5, false).needsConfirm).toBe(true);
    // B902: the queue stays with it too
    const queued = closeGuardVerdict("ready", "idle", 2, "alpha", false, 0, true).message;
    expect(queued).toContain("2 queued messages are waiting (kept");
    expect(queued).not.toContain("discards");
    expect(closeGuardVerdict("ended", "ended", 2, "alpha", false, 0, true).needsConfirm).toBe(false);
  });

  it("unsent text in the composer requires confirm", () => {
    const v = closeGuardVerdict("ready", "ready", 0, "bare", false, 24);
    expect(v.needsConfirm).toBe(true);
    expect(v.message).toContain("unsent text");
  });

  it("an empty composer on a ready pane still closes silently", () => {
    expect(closeGuardVerdict("ready", "ready", 0, "bare", false, 0).needsConfirm).toBe(false);
  });

  it("an ended pane with an unsent draft still warns (the draft would be lost)", () => {
    const v = closeGuardVerdict("ended", "ended", 0, "bare", false, 24);
    expect(v.needsConfirm).toBe(true);
  });

  it("an open TUI menu on an otherwise ready pane requires confirm", () => {
    const v = closeGuardVerdict("ready", "ready", 0, "bare", true);
    expect(v.needsConfirm).toBe(true);
    expect(v.message).toContain("waiting for your answer");
    expect(v.message).toContain("bare");
  });

  it("an open TUI menu on a busy pane mentions both reasons", () => {
    const v = closeGuardVerdict("ready", "busy", 0, "x", true);
    expect(v.needsConfirm).toBe(true);
    expect(v.message).toContain("WORKING");
    expect(v.message).toContain("waiting for your answer");
  });

  it("no menu open on a ready pane still closes silently", () => {
    expect(closeGuardVerdict("ready", "ready", 0, "x", false).needsConfirm).toBe(false);
  });
});

describe("closeTabWithConfirm reads the live menu-open flag (s825 F7)", () => {
  const TAB = {
    tabId: "tab-1",
    agentId: "bare",
    label: "bare",
    status: "ready",
    overrides: {},
  } as unknown as Tab;

  beforeEach(() => {
    useConfirmStore.setState({ pending: null });
    useQueueStore.setState({ byTab: {} });
    usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  });

  it("asks (and does not close) while a permission prompt is on screen", () => {
    const closeTab = vi.fn(() => Promise.resolve());
    useTabsStore.setState({ tabs: [TAB], closeTab } as never);
    usePaneActivityStore.getState().setMenuOpen("tab-1", true);

    const closed = closeTabWithConfirm("tab-1");

    expect(closed).toBe(false);
    expect(closeTab).not.toHaveBeenCalled();
    expect(useConfirmStore.getState().pending?.message).toContain("waiting for your answer");
  });

  it("closes silently when no menu is on screen", () => {
    const closeTab = vi.fn(() => Promise.resolve());
    useTabsStore.setState({ tabs: [TAB], closeTab } as never);

    const closed = closeTabWithConfirm("tab-1");

    expect(closed).toBe(true);
    expect(closeTab).toHaveBeenCalledWith("tab-1");
    expect(useConfirmStore.getState().pending).toBeNull();
  });
});

// B518 (the maintainer's pick 2026-11-17): a session that can keep running is asked about first.

describe("B518 closing a pane whose session can keep running", () => {
  const TAB = {
    tabId: "tab-2",
    agentId: "alpha",
    label: "alpha",
    status: "ready",
    overrides: {},
    session: { session_id: "11111111-2222-4333-8444-555555555555", keepable: true },
  } as unknown as Tab;
  const flush = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(async () => {
    const { useUiPrefsStore } = await import("@/stores/uiPrefsStore");
    useUiPrefsStore.setState({ paneClose: "ask" });
    useConfirmStore.setState({ pending: null, rememberChecked: false });
    useQueueStore.setState({ byTab: {} });
    usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  });

  it("asks Cancel / End session / Keep running; Keep with 'remember' keeps it and the next close does not ask", async () => {
    const closeTab = vi.fn(() => Promise.resolve());
    useTabsStore.setState({ tabs: [TAB], closeTab } as never);
    expect(closeTabWithConfirm("tab-2")).toBe(false);
    await flush();
    const p = useConfirmStore.getState().pending!;
    expect(p.choices?.map((c) => c.value)).toEqual(["end", "keep"]);
    expect(p.focusChoice).toBe("keep");
    useConfirmStore.getState().setRememberChecked(true);
    useConfirmStore.getState().settleChoice("keep");
    await flush();
    expect(closeTab).toHaveBeenCalledWith("tab-2", { keep: true });
    const { useUiPrefsStore } = await import("@/stores/uiPrefsStore");
    expect(useUiPrefsStore.getState().paneClose).toBe("keep");

    closeTab.mockClear();
    closeTabWithConfirm("tab-2");
    await flush();
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(closeTab).toHaveBeenCalledWith("tab-2", { keep: true });
  });

  it("B932: by default it keeps running without a question; the corner notice's Undo opens it again", async () => {
    const { useUiPrefsStore } = await import("@/stores/uiPrefsStore");
    const { useInAppNoticeStore } = await import("@/stores/inAppNoticeStore");
    expect(useUiPrefsStore.getInitialState().paneClose).toBe("keep");
    useUiPrefsStore.setState({ paneClose: "keep" });
    const closeTab = vi.fn(() => {
      useTabsStore.setState({ tabs: [] });
      return Promise.resolve();
    });
    const openTab = vi.fn(() => Promise.resolve());
    useTabsStore.setState({ tabs: [TAB], closeTab, openTab } as never);
    closeTabWithConfirm("tab-2");
    await flush();
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(closeTab).toHaveBeenCalledWith("tab-2", { keep: true });
    const n = useInAppNoticeStore.getState().notices.at(-1)!;
    expect([n.title, n.action?.label]).toEqual(["alpha closed", "Undo"]);
    n.action!.run();
    await vi.waitFor(() => expect(openTab).toHaveBeenCalledOnce());
    expect(openTab.mock.calls[0]).toMatchObject(["alpha", "alpha", { resume_uuid: TAB.session!.session_id }, undefined, { at: 0 }]);
  });

  it("B932: unsent words of a session that cannot be opened again are asked about, not dropped", async () => {
    const { useUiPrefsStore } = await import("@/stores/uiPrefsStore");
    useUiPrefsStore.setState({ paneClose: "keep" });
    const closeTab = vi.fn(() => Promise.resolve());
    useTabsStore.setState({ tabs: [TAB], closeTab } as never);
    useQueueStore.setState({ byTab: { "tab-2": [{ id: "q1", text: "a long note" }] } } as never);
    closeTabWithConfirm("tab-2");
    await flush();
    expect(useConfirmStore.getState().pending?.message).toContain("unsent text");
    expect(closeTab).not.toHaveBeenCalled();
  });

  it("a session that cannot keep running closes as before", async () => {
    const closeTab = vi.fn(() => Promise.resolve());
    useTabsStore.setState({ tabs: [{ ...TAB, session: { session_id: "11111111-2222-4333-8444-555555555555" } }], closeTab } as never);
    closeTabWithConfirm("tab-2");
    await flush();
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(closeTab).toHaveBeenCalledWith("tab-2");
  });
});
