// @vitest-environment jsdom
//
// B610 (report 2026-11-24-1510, his pick variant A): a session another window holds stays live in
// the pane. Part 2 (the maintainer's words 2026-11-25): his send is what takes the attach back -
// the pane lets go with `keep` (never the ending close that could stop the session), a new pane
// attaches, and the message waits in its tray and goes once it holds the session. Cancelled at the
// risk question: nothing is sent and his text stays. Take back from the chip carries the draft.

import { describe, it, expect, beforeEach, vi } from "vitest";

const writeSession = vi.fn().mockResolvedValue(undefined);
const unfollowShared = vi.fn().mockResolvedValue(undefined);
const probeSessionLiveness = vi.fn().mockResolvedValue({ kind: "background" });
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (...a: unknown[]) => writeSession(...a),
  unfollowShared: (...a: unknown[]) => unfollowShared(...a),
  probeSessionLiveness: (...a: unknown[]) => probeSessionLiveness(...a),
}));
const gate = vi.fn((): { action: string; verdict?: unknown } => ({ action: "resume" }));
vi.mock("@/lib/resume-gate", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resumeGate: () => gate(),
}));
const choose = vi.fn().mockResolvedValue(null);
vi.mock("@/stores/confirmStore", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  chooseInApp: (...a: unknown[]) => choose(...a),
}));

import { makeSend } from "@/components/pane-input/send-message";
import { takeBack } from "@/lib/take-back";
import { restoreComposer, writeDraft } from "@/lib/draft-store";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { useQueueStore } from "@/stores/queueStore";

const tab: Tab = {
  tabId: "alpha",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  sharedSince: 1_700_000_000_000,
  overrides: {},
  session: { session_id: "s-alpha", working_dir: "/w", agent_id: "alpha" } as Tab["session"],
};

function sendWith(text: string) {
  const out = { refusal: null as string | null, cleared: false };
  const run = makeSend({
    tab,
    text,
    setText: () => {
      out.cleared = true;
    },
    relayTo: null,
    allCommands: [],
    setSendRefusal: (v) => {
      out.refusal = typeof v === "function" ? v(out.refusal) : v;
    },
    editingRef: { current: null },
    setEditingQueued: () => {},
    setHistoryOffset: () => {},
  });
  return { run, out };
}

let closeTab: ReturnType<typeof vi.fn>;
let openTab: ReturnType<typeof vi.fn>;
beforeEach(() => {
  writeSession.mockClear();
  unfollowShared.mockClear();
  gate.mockReturnValue({ action: "resume" });
  closeTab = vi.fn().mockResolvedValue(undefined);
  openTab = vi.fn().mockResolvedValue(undefined);
  useTabsStore.setState({ tabs: [tab], closeTab, openTab } as never);
});

describe("E9: a session another window holds", () => {
  it("his send takes the session back: keep, a new pane on the session, the message in its tray", async () => {
    const { run, out } = sendWith("then commit it");
    expect(await run()).toBe(true);
    expect(out.cleared).toBe(true);
    expect(writeSession).not.toHaveBeenCalled(); // nothing written into the old, let-go attach
    expect(unfollowShared).toHaveBeenCalledWith("s-alpha");
    expect(closeTab).toHaveBeenCalledWith("alpha", { carried: true, keep: true });
    const [agentId, , overrides, carry] = openTab.mock.calls[0]!;
    expect(agentId).toBe("alpha");
    expect(overrides.resume_uuid).toBe("s-alpha");
    expect(carry.queued).toEqual({ text: "then commit it", sessionId: null, attachmentPaths: [] });
    expect(carry.draft).toBe(""); // the sent words travel once, in the tray
  });

  it("the new pane's tray holds the message until the session is there, then it goes by itself", () => {
    restoreComposer("beta", { draft: "", stash: [], attachments: [], queued: { text: "then commit it", sessionId: null } });
    const [item] = useQueueStore.getState().byTab["beta"] ?? [];
    expect(item?.text).toBe("then commit it");
    expect(item?.waitsForStart).toBe(true);
    expect(item?.sessionId).toBeNull(); // the pane's first session: the one it took back
  });

  it("cancelled at the risk question: nothing is sent, nothing reopens, his text stays", async () => {
    gate.mockReturnValue({ action: "ask", verdict: { kind: "live" } });
    choose.mockResolvedValueOnce(null);
    const { run, out } = sendWith("then commit it");
    expect(await run()).toBe(false);
    expect(out.cleared).toBe(false);
    expect(out.refusal).toMatch(/not taken back/);
    expect(openTab).not.toHaveBeenCalled();
    expect(writeSession).not.toHaveBeenCalled();
  });

  it("Take back from the chip lets go with keep, stops the follow and carries the unsent text", async () => {
    writeDraft("alpha", "then commit it");
    expect(await takeBack(tab, () => {
      throw new Error("no restart for a session with an id");
    })).toBe("resumed");
    expect(unfollowShared).toHaveBeenCalledWith("s-alpha");
    expect(closeTab).toHaveBeenCalledWith("alpha", { carried: true, keep: true });
    const [, , overrides, carry] = openTab.mock.calls[0]!;
    expect(overrides.resume_uuid).toBe("s-alpha");
    expect(carry.draft).toBe("then commit it");
    expect(carry.queued).toBeUndefined();
  });
});
