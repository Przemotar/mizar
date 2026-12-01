// @vitest-environment jsdom
//
// s837 point 28 (owner, 11:04, binary built from master 5253b10b35): with the raw-terminal tile
// docked beside the session pane, his next composer message went to the QUEUE instead of out —
// twice. Without the tile the same messages went straight out.
//
// The chain, end to end, is what this file pins:
//
//   docking resizes the real PTY (measured live on the audit instance: the hidden parser buffer
//   went 200x50 -> 72x38 the moment the tile opened)
//     -> Claude Code repaints the conversation for the new grid
//     -> the repainted screen carries status-shaped lines (a replayed `● Reading 2 files…` is one)
//     -> the old heartbeat beat on them
//     -> `lastActivityTs` passed `lastEndTurnTs`, so `derivePaneState` read "a turn is in progress"
//     -> PaneInput queued the message instead of writing it.
//
// The test drives the heartbeat exactly as PtyLiveStatus does (one call per polled frame) and then
// asks the real composer to send.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue([]),
}));

const writeSession = vi.fn(async (_sessionId: string, _data: string) => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (sessionId: string, data: string) => writeSession(sessionId, data),
}));

import { PaneInput } from "../pane-input/PaneInput";
import type { Tab } from "@/stores/tabsStore";
import { usePaneActivityStore, derivePaneState } from "@/stores/paneActivityStore";
import { useQueueStore } from "@/stores/queueStore";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { resetStoresBetweenTests } from "@/__tests__/helpers/reset-stores";
import { createHeartbeatState, noteRepaint, beatOnStatusFrame } from "@/lib/pty-heartbeat";
import { extractStatusFromLines } from "@/lib/pty-activity";
import { turnSignal } from "@/components/stream-view/pane-machine";

resetStoresBetweenTests(usePaneActivityStore, useQueueStore, useAttachmentsStore);

const TAB: Tab = {
  tabId: "tab-dock",
  agentId: "demo",
  label: "demo",
  status: "ready",
  overrides: {},
  session: { session_id: "s-dock", working_dir: "/tmp", agent_id: "demo" } as Tab["session"],
};

/** The screen a resumed session repaints after the tile is docked: past activity, nothing running. */
const REPLAYED_SCREEN = [
  "⏺ I'll start by reading the card.",
  "● Reading 2 files…",
  "  ⎿ src/components/stream-view/StreamView.tsx",
  "⏺ Done — the card's points 28 and 29 are the cluster.",
  "✻ Cooked for 17s · done 11:02 AM",
];

afterEach(cleanup);

describe("docking the raw-terminal tile beside a ready pane", () => {
  it("leaves the pane READY through 200 repainted frames, and the next message is SENT, not queued", () => {
    const tabId = TAB.tabId;
    const t0 = Date.now();
    // The pane starts where the owner's did: a turn that ended a while ago, nothing running.
    usePaneActivityStore.setState({
      byTab: {
        [tabId]: { lastActivityTs: t0 - 20_000, lastEndTurnTs: t0 - 20_000, lastUserInputTs: t0 - 20_000 },
      },
    });

    const hb = createHeartbeatState(t0);
    noteRepaint(hb, t0); // the tile docked -> `pty-size` -> the buffer follows the tile's grid

    const status = extractStatusFromLines(REPLAYED_SCREEN);
    const key = status ? `${status.verb ?? ""}|${status.detail}` : null;
    for (let i = 0; i < 200; i += 1) {
      const now = t0 + i * 100;
      if (beatOnStatusFrame(hb, key, now)) {
        turnSignal(tabId, { kind: "heartbeat", now: Date.now() });
      }
    }

    const activity = usePaneActivityStore.getState().byTab[tabId];
    expect(derivePaneState("ready", activity, Date.now())).toBe("ready");

    render(<PaneInput tab={TAB} />);
    const composer = screen.getByTestId("composer");
    fireEvent.change(composer, { target: { value: "next message" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(useQueueStore.getState().byTab[tabId] ?? []).toHaveLength(0);
    expect(writeSession).toHaveBeenCalledWith("s-dock", "next message");
  });

  it("pins the defect: under the OLD rule (any status line on screen beats) the pane went busy", () => {
    // The rule this replaced: `onActive()` fired on every polled frame whose status line had
    // changed within the last 3 s — so a repaint that prints a status line at all was enough.
    const tabId = "tab-old-rule";
    const t0 = Date.now();
    usePaneActivityStore.setState({
      byTab: {
        [tabId]: { lastActivityTs: t0 - 20_000, lastEndTurnTs: t0 - 20_000, lastUserInputTs: t0 - 20_000 },
      },
    });
    const status = extractStatusFromLines(REPLAYED_SCREEN);
    expect(status).not.toBeNull(); // the repainted screen DOES carry something the parser reads
    turnSignal(tabId, { kind: "heartbeat", now: Date.now() }); // what the old rule did on that frame

    const activity = usePaneActivityStore.getState().byTab[tabId];
    expect(derivePaneState("ready", activity, Date.now() + 60_000)).toBe("busy");
  });
});
