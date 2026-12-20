// @vitest-environment jsdom
//
// B251 (owner 2026-10-19, a shot: a message stuck in the tray as "Claude Code queue · goes in at the
// next pause", Edit greyed out, the text cut off - "I cannot even copy its text to send it again"):
// a message Claude Code never took can be put back into the box, every row copies, and a click shows
// the whole text. FAILS BEFORE: Edit was disabled while Claude Code had not drawn its queue, and
// there was no Copy.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { MidTurnTray } from "@/components/stream-view/MidTurnTray";
import type { RenderedMessage } from "@/lib/claude-session";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
afterEach(cleanup);

const TEXT = "And for the nostalgia it would be nice if the UI elements, panels and buttons looked like the old game's";
const msg = { id: "m1", role: "user", contentBlocks: [{ type: "text", text: TEXT }], midTurn: "queued" } as unknown as RenderedMessage;

describe("B251 - a stuck message is never lost", () => {
  it("Edit puts a message Claude Code never took back into the box, while its queue is not drawn", () => {
    const onCcRemove = vi.fn();
    const inserted: string[] = [];
    const on = (e: Event) => inserted.push((e as CustomEvent<{ content: string }>).detail.content);
    window.addEventListener("lc-insert-prompt", on);
    render(
      <MidTurnTray tabId="t1" sessionId="s1" ccItems={[msg]} ccQueueOnScreen={false} onCcSendNow={() => {}} onCcEdit={() => {}} onCcRemove={onCcRemove} inCcQueue={() => false} />,
    );
    const edit = screen.getByTestId("tray-cc-edit") as HTMLButtonElement;
    expect(edit.disabled).toBe(false);
    fireEvent.click(edit);
    expect(inserted).toEqual([TEXT]);
    expect(onCcRemove).toHaveBeenCalledWith("m1");
    window.removeEventListener("lc-insert-prompt", on);
  });

  it("a message in Claude Code's queue keeps the queue's own Edit (off until the queue is drawn)", () => {
    render(
      <MidTurnTray tabId="t1" sessionId="s1" ccItems={[msg]} ccQueueOnScreen={false} onCcSendNow={() => {}} onCcEdit={() => {}} onCcRemove={() => {}} inCcQueue={() => true} />,
    );
    expect((screen.getByTestId("tray-cc-edit") as HTMLButtonElement).disabled).toBe(true);
  });

  it("every row copies its text, and a click shows the whole message", () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    render(
      <MidTurnTray tabId="t1" sessionId="s1" ccItems={[msg]} ccQueueOnScreen={false} onCcSendNow={() => {}} onCcEdit={() => {}} onCcRemove={() => {}} inCcQueue={() => false} />,
    );
    // C2 (pick A): Copy stands with the whole text, one click away
    const t = screen.getByTestId("tray-item-text");
    expect(t.getAttribute("data-full")).toBeNull();
    fireEvent.click(t);
    expect(t.getAttribute("data-full")).toBe("1");
    fireEvent.click(screen.getByTestId("tray-copy"));
    expect(writeText).toHaveBeenCalledWith(TEXT);
  });
});
