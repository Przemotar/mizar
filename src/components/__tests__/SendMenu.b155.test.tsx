// @vitest-environment jsdom
//
// B155 stage 4 (A4, owner 2026-10-13): the composer keeps "+" and ONE send button; Park, "Send after
// this turn" (or "Send now") and Broadcast are its menu. The rows by state, when it opens (300 ms
// hover, right-click, focus + ↑; never on an empty composer), Esc, and the status line's ctx colour.
// FAILS BEFORE: lib/send-menu.ts and SendButton did not exist - Park and "More send options" were
// buttons of their own and the send button was amber.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { sendMenuRows, sendMenuOpens, SEND_MENU_HOVER_MS } from "@/lib/send-menu";
import { SendButton } from "@/components/pane-input/SendButton";
import { ctxShownTone } from "@/lib/statusline-bridge";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const base = { sendDefault: "send-now" as const, mac: true, readyPeers: 2, canSend: true, canPark: true };

describe("the send menu's rows by state", () => {
  it("Mac, default send-now: Send ↵ · Send after this turn ⌥↵ · Park ⇧⌘↵ · Broadcast ⌃⇧↵", () => {
    expect(sendMenuRows(base).map((r) => [r.label, r.keys, r.disabled])).toEqual([
      ["Send", "↵", false],
      ["Send after this turn", "⌥↵", false],
      ["Park", "⇧⌘↵", false],
      ["Broadcast to all ready sessions", "⌃⇧↵", false],
    ]);
  });
  it("the agent's default is to queue: the second row is Send now", () => {
    expect(sendMenuRows({ ...base, sendDefault: "queue" })[1]).toMatchObject({ id: "send-now", label: "Send now" });
  });
  it("Windows / Linux spell the keys; Park is Alt+Shift+Enter there (B197; Ctrl+Shift+Enter is Broadcast)", () => {
    const rows = sendMenuRows({ ...base, mac: false });
    expect(rows.map((r) => r.keys)).toEqual(["Enter", "Alt+Enter", "Alt+Shift+Enter", "Ctrl+Shift+Enter"]);
  });
  it("broadcast needs another ready session; parking needs no session", () => {
    expect(sendMenuRows({ ...base, readyPeers: 1 })[3]).toMatchObject({ disabled: true, why: "No other session is ready" });
    const noSession = sendMenuRows({ ...base, canSend: false });
    expect(noSession.map((r) => r.disabled)).toEqual([true, true, false, true]);
  });
  it("never on an empty composer", () => {
    expect(sendMenuOpens({ canSend: false, canPark: false })).toBe(false);
    expect(sendMenuOpens({ canSend: false, canPark: true })).toBe(true);
  });
});

describe("the send button", () => {
  it("opens after a 300 ms hover, not before; a pick closes it and acts", () => {
    vi.useFakeTimers();
    const onAction = vi.fn();
    render(<SendButton menu={base} disabled={false} onAction={onAction} />);
    const wrap = screen.getByTestId("composer-send").parentElement!;
    fireEvent.pointerEnter(wrap);
    act(() => vi.advanceTimersByTime(SEND_MENU_HOVER_MS - 50));
    expect(screen.queryByTestId("send-menu-list")).toBeNull();
    act(() => vi.advanceTimersByTime(60));
    expect(screen.getByTestId("send-menu-list")).toBeTruthy();
    fireEvent.click(screen.getByTestId("park-button"));
    expect(onAction).toHaveBeenCalledWith("park");
    expect(screen.queryByTestId("send-menu-list")).toBeNull();
  });
  it("opens on right-click and on focus + ↑; Esc closes it", () => {
    render(<SendButton menu={base} disabled={false} onAction={() => {}} />);
    fireEvent.contextMenu(screen.getByTestId("composer-send"));
    expect(screen.getByTestId("send-menu-list")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("send-menu-list")).toBeNull();
    fireEvent.keyDown(screen.getByTestId("composer-send"), { key: "ArrowUp" });
    expect(screen.getByTestId("send-menu-list")).toBeTruthy();
  });
  it("an empty box: the button is off, and the menu never opens", () => {
    vi.useFakeTimers();
    render(<SendButton menu={{ ...base, canSend: false, canPark: false }} disabled onAction={() => {}} />);
    const btn = screen.getByTestId("composer-send");
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    fireEvent.contextMenu(btn.parentElement!);
    fireEvent.pointerEnter(btn.parentElement!);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByTestId("send-menu-list")).toBeNull();
  });
  it("B911: while a turn runs, the button of an empty box stops it; with words in it, it sends", () => {
    const onAction = vi.fn();
    const onStop = vi.fn();
    const { rerender } = render(<SendButton menu={{ ...base, canSend: false, canPark: false }} disabled onAction={onAction} onStop={onStop} />);
    fireEvent.click(screen.getByTestId("composer-stop"));
    expect([onStop.mock.calls.length, onAction.mock.calls.length]).toEqual([1, 0]);
    rerender(<SendButton menu={base} disabled={false} onAction={onAction} onStop={onStop} />);
    fireEvent.click(screen.getByTestId("composer-send"));
    expect([onStop.mock.calls.length, onAction.mock.calls.length]).toEqual([1, 1]);
  });
  // review finding 8: text but no session - Send is disabled, yet the menu (and Park) is reachable
  it("a disabled send still opens its menu, and its click sends nothing", () => {
    const onAction = vi.fn();
    render(<SendButton menu={{ ...base, canSend: false, canPark: true }} disabled onAction={onAction} />);
    const btn = screen.getByTestId("composer-send");
    expect(btn.hasAttribute("disabled")).toBe(false);
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(btn);
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.contextMenu(btn);
    const park = screen.getByTestId("park-button") as HTMLButtonElement;
    expect(park.disabled).toBe(false);
    fireEvent.click(park);
    expect(onAction).toHaveBeenCalledWith("park");
  });

  it("a plain click sends", () => {
    const onAction = vi.fn();
    render(<SendButton menu={base} disabled={false} onAction={onAction} />);
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(onAction).toHaveBeenCalledWith("send");
  });
});

describe("the status line's ctx colour", () => {
  it("is painted only when high (from 70 %)", () => {
    expect(ctxShownTone("green")).toBeNull();
    expect(ctxShownTone("unknown")).toBeNull();
    expect(ctxShownTone("yellow")).toBe("yellow");
    expect(ctxShownTone("red")).toBe("red");
  });
});
