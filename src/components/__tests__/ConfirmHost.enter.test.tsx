// @vitest-environment jsdom
//
// s836 point 7 / F3 (s835 audit, cost a live session): Enter was armed on `window` in the capture
// phase, so an Enter meant for something else confirmed the destructive branch and killed a running
// session together with the app.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { ConfirmHost } from "@/components/modals/ConfirmHost";
import { useConfirmStore } from "@/stores/confirmStore";

function open(message = "1 live session will be killed. Close the window?") {
  const settled: boolean[] = [];
  const promise = new Promise<boolean>((resolve) => {
    useConfirmStore.setState({
      pending: {
        message,
        resolve: (v: boolean) => {
          settled.push(v);
          resolve(v);
        },
      } as never,
    });
  });
  void promise;
  return settled;
}

beforeEach(() => {
  useConfirmStore.setState({ pending: null });
});
afterEach(cleanup);

describe("the confirm dialog never takes a stray Enter (s836 point 7 / F3)", () => {
  it("opens with CANCEL focused, not Confirm", () => {
    open();
    render(<ConfirmHost />);
    expect(document.activeElement).toBe(screen.getByTestId("confirm-cancel"));
  });

  it("Enter on the focused default CANCELS", () => {
    const settled = open();
    render(<ConfirmHost />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(settled).toEqual([false]);
  });

  it("Enter confirms only when the Confirm button itself is focused", () => {
    const settled = open();
    render(<ConfirmHost />);
    screen.getByTestId("confirm-confirm").focus();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(settled).toEqual([true]);
  });

  it("an Enter delivered OUTSIDE the dialog does not confirm anything", () => {
    const settled = open();
    render(
      <>
        <button data-testid="elsewhere">pane menu</button>
        <ConfirmHost />
      </>,
    );
    fireEvent.keyDown(screen.getByTestId("elsewhere"), { key: "Enter" });
    fireEvent.keyDown(window, { key: "Enter" });
    expect(settled).toEqual([]);
  });

  it("Escape still cancels from anywhere - the safe direction stays global", () => {
    const settled = open();
    render(<ConfirmHost />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(settled).toEqual([false]);
  });

  it("focus cannot leave the dialog", () => {
    open();
    render(
      <>
        <button data-testid="outside">outside</button>
        <ConfirmHost />
      </>,
    );
    (screen.getByTestId("outside") as HTMLElement).focus();
    expect(document.activeElement).toBe(screen.getByTestId("confirm-cancel"));
  });
});

vi.mock("@/lib/tauri", async (orig) => ({ ...(await orig<Record<string, unknown>>()) }));
