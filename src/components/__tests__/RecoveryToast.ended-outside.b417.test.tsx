// @vitest-environment jsdom
//
// B417: the card of a session that went on elsewhere (his phone took it over) reads "Session ended
// outside Mizar" and offers Resume - not "Session ended" with Restart, the crash's wording.
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { RecoveryToast } from "../pane/RecoveryToast";

afterEach(cleanup);

describe("RecoveryToast - B417 ended outside Mizar", () => {
  it("says where it went and offers Resume, not Restart", () => {
    const onResume = vi.fn();
    const onRestart = vi.fn();
    render(<RecoveryToast status="ended" endedOutside onResume={onResume} onRestart={onRestart} onClose={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByText("Session ended outside Mizar")).toBeTruthy();
    expect(screen.getByTestId("ended-outside-note").textContent).toMatch(/Resume continues it here/);
    expect(screen.queryByTestId("error-restart")).toBeNull();
    fireEvent.click(screen.getByTestId("ended-outside-resume"));
    expect(onResume).toHaveBeenCalledOnce();
    expect(onRestart).not.toHaveBeenCalled();
    expect(screen.getByTestId("refusal-banner").getAttribute("data-refusal-kind")).toBe("outside");
  });

  it("an ordinary ended session keeps its wording and Restart", () => {
    render(<RecoveryToast status="ended" onRestart={vi.fn()} onClose={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByText("Session ended")).toBeTruthy();
    expect(screen.getByTestId("error-restart")).toBeTruthy();
    expect(screen.queryByTestId("ended-outside-resume")).toBeNull();
    expect(screen.getByTestId("refusal-banner").getAttribute("data-refusal-kind")).toBe("crash");
  });
});
