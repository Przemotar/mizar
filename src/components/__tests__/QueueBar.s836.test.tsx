// @vitest-environment jsdom
//
// s836 point A / s841 point 8 — the queue bar the owner watched hold his messages for ever.
// T1875 (owner ruling s851): the launcher-held messages now sit in the ONE tray above the composer,
// below Claude Code's own queue, with Send now (it joins Claude Code's queue) · Edit · Remove.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";

const writeSession = vi.fn((_sessionId: string, _data: string) => Promise.resolve());
vi.mock("@/lib/tauri", () => ({
  writeSession: (sessionId: string, data: string) => writeSession(sessionId, data),
  openPtyDebugWindow: vi.fn(),
}));

import { HELD_LABEL } from "@/lib/mid-turn-queue";
import { MidTurnTray } from "@/components/stream-view/MidTurnTray";
import { useQueueStore } from "@/stores/queueStore";

const tray = (sessionId?: string) => (
  <MidTurnTray tabId="tab-1" sessionId={sessionId} ccItems={[]} ccQueueOnScreen={false} onCcSendNow={() => {}} onCcEdit={() => {}} onCcRemove={() => {}} inCcQueue={() => false} />
);

describe("the launcher-held messages in the tray", () => {
  beforeEach(() => {
    cleanup();
    writeSession.mockClear();
    useQueueStore.setState({ byTab: {} });
    useQueueStore.getState().push("tab-1", "first note", "sess-1");
    useQueueStore.getState().push("tab-1", "second note", "sess-1");
  });

  it("lists every held message", () => {
    render(tray("sess-1"));
    expect(screen.getAllByTestId("tray-held-item")).toHaveLength(2);
  });

  it("says what the hold means: a new message after this turn", () => {
    render(tray("sess-1"));
    expect(screen.getAllByText("after this turn").map((e) => e.title)).toEqual([HELD_LABEL, HELD_LABEL]);
  });

  it("Send now delivers one held message into Claude Code's queue", () => {
    const echoes: Array<{ midTurn?: boolean; text: string }> = [];
    const on = (e: Event) => echoes.push((e as CustomEvent).detail);
    window.addEventListener("lc-local-user-msg", on);
    render(tray("sess-1"));
    fireEvent.click(screen.getAllByRole("button", { name: "Send now" })[0]);
    window.removeEventListener("lc-local-user-msg", on);
    expect(writeSession).toHaveBeenCalledWith("sess-1", "first note");
    expect(echoes[0]).toMatchObject({ text: "first note", midTurn: true });
    expect(useQueueStore.getState().byTab["tab-1"] ?? []).toHaveLength(1);
  });

  it("Remove drops it without sending", () => {
    render(tray("sess-1"));
    fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]);
    expect(writeSession).not.toHaveBeenCalled();
    expect(useQueueStore.getState().byTab["tab-1"] ?? []).toHaveLength(1);
  });

  it("without a session the tray cannot send", () => {
    render(tray());
    const send = screen.getAllByRole("button", { name: "Send now" }) as HTMLButtonElement[];
    expect(send[0].disabled).toBe(true);
  });
});
