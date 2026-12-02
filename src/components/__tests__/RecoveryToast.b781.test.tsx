// @vitest-environment jsdom
//
// B781 (the Mac pass 2.12): a restored pane whose project is no longer in the list said "Session
// failed to start / unknown agent: osinput" with a Restart that can only fail again. It says the
// project was removed and offers Close only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { RecoveryToast } from "../pane/RecoveryToast";

afterEach(cleanup);

describe("B781 - a pane of a removed project", () => {
  it("THE CASE: says the project was removed, no Restart", () => {
    render(<RecoveryToast status="error" errorMessage="unknown agent: osinput" onRestart={vi.fn()} onClose={vi.fn()} onDismiss={vi.fn()} />);
    const card = screen.getByTestId("refusal-banner");
    expect(card.textContent).toMatch(/This project was removed/);
    expect(card.textContent).toMatch(/"osinput" is no longer in your projects/);
    expect(card.textContent).not.toMatch(/unknown agent/);
    expect(screen.queryByTestId("error-restart")).toBeNull();
    expect(screen.getByText("Close pane")).toBeTruthy();
  });

  it("any other start failure keeps its words and its Restart", () => {
    render(<RecoveryToast status="error" errorMessage="spawn failed: ENOENT" onRestart={vi.fn()} onClose={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByTestId("refusal-banner").textContent).toMatch(/Session failed to start/);
    expect(screen.getByTestId("error-restart")).toBeTruthy();
  });
});
