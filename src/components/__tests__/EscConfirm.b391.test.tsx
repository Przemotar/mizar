// @vitest-environment jsdom
//
// B391 (report 2026-10-27-1042; the maintainer's pick 2026-11-01, variant 1 "Ask first"): an Esc while a turn runs
// opens a card over the prompt box instead of interrupting. Enter or a second Esc stops the turn;
// any other key, a click elsewhere or "Keep working" closes the card; the setting off = Esc stops at
// once, as before.
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { ESC_CONFIRM_FLAG, ESC_CONFIRM_STOP_EVENT, escDecision, useEscConfirmStore } from "@/lib/esc-confirm";
import { EscConfirmCard } from "../pane-input/EscConfirmCard";

const stops: string[] = [];
const onStop = (e: Event) => stops.push((e as CustomEvent<{ tabId: string }>).detail.tabId);

beforeEach(() => {
  stops.length = 0;
  window.localStorage.removeItem(ESC_CONFIRM_FLAG);
  useEscConfirmStore.setState({ openTab: null });
  window.addEventListener(ESC_CONFIRM_STOP_EVENT, onStop);
});
afterEach(() => {
  cleanup();
  window.removeEventListener(ESC_CONFIRM_STOP_EVENT, onStop);
});

describe("B391 - Esc asks first", () => {
  it("the first Esc asks, the second stops; another pane's card is its own", () => {
    expect(escDecision("t1")).toBe("ask");
    expect(useEscConfirmStore.getState().openTab).toBe("t1");
    expect(escDecision("t2")).toBe("ask"); // Esc in another pane opens that pane's card
    expect(useEscConfirmStore.getState().openTab).toBe("t2");
    expect(escDecision("t2")).toBe("stop");
    expect(useEscConfirmStore.getState().openTab).toBeNull();
  });

  it("with the setting off Esc stops at once (the old behaviour)", () => {
    window.localStorage.setItem(ESC_CONFIRM_FLAG, "false");
    expect(escDecision("t1")).toBe("stop");
    expect(useEscConfirmStore.getState().openTab).toBeNull();
  });

  it("the card: Enter stops (and never reaches the composer), Stop turn stops", () => {
    render(
      <div>
        <textarea data-testid="box" />
        <EscConfirmCard tabId="t1" agentName="alpha" />
      </div>,
    );
    expect(screen.queryByTestId("esc-confirm")).toBeNull();
    act(() => useEscConfirmStore.getState().open("t1"));
    expect(screen.getByTestId("esc-confirm").textContent).toContain("Interrupt this turn?");
    expect(screen.getByTestId("esc-confirm").textContent).toContain("alpha is working.");
    let reached = false;
    const box = screen.getByTestId("box");
    box.addEventListener("keydown", () => (reached = true));
    fireEvent.keyDown(box, { key: "Enter" });
    expect(stops).toEqual(["t1"]);
    expect(reached).toBe(false);
    expect(screen.queryByTestId("esc-confirm")).toBeNull();
    act(() => useEscConfirmStore.getState().open("t1"));
    fireEvent.click(screen.getByTestId("esc-confirm-stop"));
    expect(stops).toEqual(["t1", "t1"]);
  });

  it("any other key, a click elsewhere or Keep working closes it without stopping", () => {
    render(
      <div>
        <textarea data-testid="box" />
        <EscConfirmCard tabId="t1" />
      </div>,
    );
    act(() => useEscConfirmStore.getState().open("t1"));
    fireEvent.keyDown(screen.getByTestId("box"), { key: "Shift" }); // a modifier alone keeps it
    expect(screen.queryByTestId("esc-confirm")).not.toBeNull();
    fireEvent.keyDown(screen.getByTestId("box"), { key: "a" });
    expect(screen.queryByTestId("esc-confirm")).toBeNull();
    act(() => useEscConfirmStore.getState().open("t1"));
    fireEvent.mouseDown(screen.getByTestId("box"));
    expect(screen.queryByTestId("esc-confirm")).toBeNull();
    act(() => useEscConfirmStore.getState().open("t1"));
    fireEvent.click(screen.getByTestId("esc-confirm-keep"));
    expect(screen.queryByTestId("esc-confirm")).toBeNull();
    expect(stops).toEqual([]);
  });
});

// B399: a waiting message is taken back before any ask or interrupt; a pane with nothing waiting
// (or none registered) falls through to the B391 decision.
import { registerTakeBack, takeBackWaiting } from "@/lib/esc-confirm";

describe("B399 - Esc takes a waiting message back first", () => {
  it("asks the pane's own take-back; unregistering leaves nothing behind", () => {
    let waiting = 1;
    const off = registerTakeBack("t9", () => (waiting-- > 0));
    expect(takeBackWaiting("t9")).toBe(true);
    expect(takeBackWaiting("t9")).toBe(false);
    expect(takeBackWaiting("other")).toBe(false);
    off();
    waiting = 5;
    expect(takeBackWaiting("t9")).toBe(false);
  });
});
