// @vitest-environment jsdom
//
// R07 (pre-release review 2026-09-29, bugs-3): the broadcast wrote into every "ready" pane - also
// one with an open question, where Claude Code ignores the pasted text and the CR confirms the
// highlighted option (measured s841), and into busy panes although its comment said it skipped
// them. Only a pane that can take a message gets one now, and the skipped ones are counted.

import { describe, it, expect, beforeEach, vi } from "vitest";

const writeSession = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (...a: unknown[]) => writeSession(...a),
}));

import { makeBroadcastSend } from "@/components/pane-input/send-message";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { turnSignal } from "@/components/stream-view/pane-machine";

function tab(id: string): Tab {
  return {
    tabId: id,
    agentId: id,
    label: id,
    status: "ready",
    overrides: {},
    session: { session_id: `s-${id}`, working_dir: "/w", agent_id: id } as Tab["session"],
  };
}

beforeEach(() => {
  writeSession.mockClear();
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
});

describe("R07 - broadcast skips a pane that cannot take a message", () => {
  it("writes only to the idle pane, and the confirmation counts the two it left out", async () => {
    const idle = tab("idle");
    const asking = tab("asking");
    const busy = tab("busy");
    useTabsStore.setState({ tabs: [idle, asking, busy] } as never);
    usePaneActivityStore.getState().setMenuOpen("asking", true);
    turnSignal("busy", { kind: "heartbeat", now: Date.now() });

    const confirmations: unknown[] = [];
    const onConfirm = (e: Event) => confirmations.push((e as CustomEvent).detail);
    window.addEventListener("lc-broadcast-confirm", onConfirm);
    await makeBroadcastSend({ tab: idle, text: "status please", setText: () => {}, setHistoryOffset: () => {} })();
    window.removeEventListener("lc-broadcast-confirm", onConfirm);

    expect(writeSession.mock.calls.map(([sid]) => sid)).toEqual(["s-idle"]);
    expect(confirmations).toEqual([{ count: 1, total: 3, skipped: 2 }]);
  });
});
