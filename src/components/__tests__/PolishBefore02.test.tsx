// @vitest-environment jsdom
//
// The polish before 0.2: what two outside readers of the screens found broken or misleading.

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PtyAuqPrompt } from "@/components/prompts/PtyAuqPrompt";
import { WaitRow } from "@/components/pane-input/WaitRow";

afterEach(cleanup);

describe("the cards", () => {
  it("Claude Code's security notes are no question: one way on, with the Enter hint on it", () => {
    render(<PtyAuqPrompt menu={{ header: "Claude Code's security notes", preamble: "1. Claude can make mistakes.", options: [{ index: 1, label: "Continue", selected: true }], tabTitles: null, multiSelect: false, source: "first-run" }} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByTestId("pty-auq-title").textContent).toBe("Before you start");
    const ways = screen.getAllByTestId("pty-auq-option");
    expect(ways).toHaveLength(1);
    expect(ways[0]!.textContent).toContain("Continue");
    expect(ways[0]!.querySelector("kbd")).not.toBeNull();
  });

  it("a parked picture with no words has nothing to copy", () => {
    const { rerender } = render(<WaitRow kind="parked" text="(attachment)" noText when="when you send it" why="" testId="w">{null}</WaitRow>);
    fireEvent.click(screen.getByTestId("tray-item-text"));
    expect(screen.queryByTestId("tray-copy")).toBeNull();
    rerender(<WaitRow kind="parked" text="words" when="when you send it" why="" testId="w">{null}</WaitRow>);
    expect(screen.queryByTestId("tray-copy")).not.toBeNull();
  });
});
