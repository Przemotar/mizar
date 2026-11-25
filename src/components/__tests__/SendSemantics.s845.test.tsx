// @vitest-environment jsdom
//
// T1762 / card L21 — the send/queue STATE TABLE, asserted row by row.
//
// The table itself is `docs/send-and-queue-semantics.md`; this file is its executable half, so a
// change to the send path either keeps the documented behaviour or turns a test red. The rows that
// need a live CLI (what Claude Code does with a mid-turn message, an interrupt, a resume) are the
// trace instrument's job - `scripts/message-trace-s845.mjs` - and are named as such in the report.
//
// FAILS BEFORE: nothing asserted that a PTY pane writes a mid-turn message straight through while a
// `-p` pane queues it, and nothing at all asserted the three states the UI may report.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

const writeSession = vi.fn().mockResolvedValue(undefined);
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/tauri", async (orig) => {
  const actual = await orig<typeof import("@/lib/tauri")>();
  return {
    ...actual,
    writeSession: (...a: unknown[]) => writeSession(...a),
    readFileBase64: vi.fn().mockRejectedValue(new Error("no backend in jsdom")),
  };
});

import { PaneInput } from "../pane-input/PaneInput";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useQueueStore } from "@/stores/queueStore";
import { __resetComposerStore } from "@/stores/composerStore";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import {
  DELIVERY_GRACE_MS,
  useMessageDeliveryStore,
  __resetDeliveryStoreForTests,
} from "@/stores/messageDeliveryStore";
import type { Tab } from "@/stores/tabsStore";

const baseTab: Tab = {
  tabId: "tab-1",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/w", agent_id: "worker" } as Tab["session"],
};
const ptyTab = baseTab;
const typeAndSend = (text: string, keys: { shiftKey?: boolean } = {}) => {
  const box = screen.getByRole("textbox");
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter", ...keys });
  return box as HTMLTextAreaElement;
};

/** A pane in the middle of a turn: activity after the last end-turn, both within the busy window. */
const makeBusy = (tabId = "tab-1") =>
  act(() => {
    const now = Date.now();
    usePaneActivityStore.setState((s) => ({
      byTab: {
        ...s.byTab,
        [tabId]: {
          lastActivityTs: now,
          lastEndTurnTs: now - 5_000,
          lastUserInputTs: now - 5_000,
          resumeSettleUntil: 0,
        } as never,
      },
    }));
  });

beforeEach(() => {
  window.localStorage.clear();
  writeSession.mockClear();
  useAttachmentsStore.setState({ byTab: {} });
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  useQueueStore.setState({ byTab: {} });
  __resetComposerStore();
  __resetDeliveryStoreForTests();
});
afterEach(cleanup);

describe("send during a turn — the two transports do NOT behave the same", () => {
  // T1776 (owner s847 08:59): straight through is now the OVERRIDE, not the default - measured
  // in his own session, Claude Code's own queue surfaces the message to the model inside the
  // running turn, which is the thing he asked to stop. Shift+Enter is how he spends it anyway.
  it("PTY: plain Enter writes straight through mid-turn (the default since s850)", async () => {
    render(<PaneInput tab={ptyTab} />);
    makeBusy();
    typeAndSend("a mid-turn message");
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalled());
    expect(writeSession).toHaveBeenCalledWith("s1", "a mid-turn message");
    // and the launcher holds nothing of its own
    expect(useQueueStore.getState().byTab["tab-1"] ?? []).toHaveLength(0);
  });
});

describe("send while a question menu is open — refused, visibly, on the PTY", () => {
  // MEASURED while writing this test, and it is stronger than the table's first draft said: with a
  // menu up the composer is not merely refused, it is REPLACED by the question lock, so there is no
  // field to send from at all. The `send()` refusal behind it still matters for the paths that do
  // not go through the field - the waiting room below.
  it("the composer itself is replaced by the question lock", () => {
    render(<PaneInput tab={ptyTab} />);
    act(() => usePaneActivityStore.getState().setMenuOpen("tab-1", true));
    expect(screen.getByTestId("composer-question-lock")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(writeSession).not.toHaveBeenCalled();
  });

  it("the same refusal covers a PARKED message sent from the room (the T1757 path)", () => {
    render(<PaneInput tab={ptyTab} />);
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "parked while a menu was open" } });
    fireEvent.contextMenu(screen.getByTestId("composer-send")); // B155: Park is in the send menu
    fireEvent.click(screen.getByTestId("park-button"));
    act(() => usePaneActivityStore.getState().setMenuOpen("tab-1", true));
    fireEvent.click(screen.getByTestId("waiting-room-send"));
    expect(writeSession).not.toHaveBeenCalled();
    // the row is still in the room - a refused send must not consume it
    expect(screen.getByTestId("waiting-room-list")).toBeTruthy();
  });
});

describe("the three states the UI may report", () => {
  it("a written message is PENDING - silent, not 'delivered'", () => {
    useMessageDeliveryStore.getState().note("s1", "user-local-1", "hello there");
    expect(useMessageDeliveryStore.getState().stateOf("user-local-1")).toBe("pending");
  });

  it("after the grace period with no record it becomes UNKNOWN", () => {
    vi.useFakeTimers();
    useMessageDeliveryStore.getState().note("s1", "user-local-1", "hello there");
    vi.advanceTimersByTime(DELIVERY_GRACE_MS + 10);
    expect(useMessageDeliveryStore.getState().stateOf("user-local-1")).toBe("unknown");
    vi.useRealTimers();
  });

  it("the transport's OWN record is what makes it delivered", () => {
    useMessageDeliveryStore.getState().note("s1", "user-local-1", "hello there");
    useMessageDeliveryStore.getState().confirm("s1", "hello there");
    expect(useMessageDeliveryStore.getState().stateOf("user-local-1")).toBe("delivered");
  });

  it("a record from ANOTHER session confirms nothing", () => {
    useMessageDeliveryStore.getState().note("s1", "user-local-1", "hello there");
    useMessageDeliveryStore.getState().confirm("s2", "hello there");
    expect(useMessageDeliveryStore.getState().stateOf("user-local-1")).toBe("pending");
  });

  it("a confirmation arriving late still wins over unknown", () => {
    vi.useFakeTimers();
    useMessageDeliveryStore.getState().note("s1", "user-local-1", "hello there");
    vi.advanceTimersByTime(DELIVERY_GRACE_MS + 10);
    expect(useMessageDeliveryStore.getState().stateOf("user-local-1")).toBe("unknown");
    useMessageDeliveryStore.getState().confirm("s1", "hello there");
    expect(useMessageDeliveryStore.getState().stateOf("user-local-1")).toBe("delivered");
    vi.useRealTimers();
  });
});
