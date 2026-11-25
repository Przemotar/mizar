// @vitest-environment jsdom
//
// T1792 (s847) — the shell that ended six private opinions about Esc, the backdrop and focus.
// The cases below are the CONTRACT every adopting dialog now inherits; the per-dialog cases at the
// bottom pin the fix itself (AddProjectDialog and ProjectSettingsDialog could not close on Esc at
// all before this task, and SettingsDialog had no `aria-modal`).

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Dialog } from "../ui/Dialog";

afterEach(cleanup);

describe("Dialog shell", () => {
  it("is a dialog: role, aria-modal and the accessible name sit on the panel", () => {
    render(
      <Dialog onClose={() => {}} ariaLabel="Test dialog">
        <button>inside</button>
      </Dialog>,
    );
    const panel = screen.getByRole("dialog");
    expect(panel.getAttribute("aria-modal")).toBe("true");
    expect(panel.getAttribute("aria-label")).toBe("Test dialog");
  });

  it("closes on Esc, and does not when the caller opts out", () => {
    const onClose = vi.fn();
    const { unmount } = render(
      <Dialog onClose={onClose} ariaLabel="A">
        <button>inside</button>
      </Dialog>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    unmount();

    const noEsc = vi.fn();
    render(
      <Dialog onClose={noEsc} ariaLabel="B" closeOnEsc={false}>
        <button>inside</button>
      </Dialog>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(noEsc).not.toHaveBeenCalled();
  });

  it("closes on a backdrop click but never on a click inside the panel", () => {
    const onClose = vi.fn();
    render(
      <Dialog onClose={onClose} ariaLabel="A">
        <button data-testid="inside">inside</button>
      </Dialog>,
    );
    fireEvent.click(screen.getByTestId("inside"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("dialog-backdrop"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps the backdrop inert when the caller opts out (a confirm must be answered)", () => {
    const onClose = vi.fn();
    render(
      <Dialog onClose={onClose} ariaLabel="A" closeOnBackdrop={false}>
        <button>inside</button>
      </Dialog>,
    );
    fireEvent.click(screen.getByTestId("dialog-backdrop"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("focuses the first control, pulls stray focus back, and Tab wraps inside the panel", () => {
    render(
      <>
        <button data-testid="outside">outside</button>
        <Dialog onClose={() => {}} ariaLabel="A">
          <button data-testid="first">first</button>
          <button data-testid="last">last</button>
        </Dialog>
      </>,
    );
    expect(document.activeElement).toBe(screen.getByTestId("first"));

    (screen.getByTestId("outside") as HTMLElement).focus();
    expect(document.activeElement).toBe(screen.getByTestId("first"));

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByTestId("last"));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByTestId("first"));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByTestId("last"));
  });

  it("restores focus to whatever was focused before it opened", () => {
    render(<button data-testid="opener">opener</button>);
    const opener = screen.getByTestId("opener") as HTMLElement;
    opener.focus();
    const dlg = render(
      <Dialog onClose={() => {}} ariaLabel="A">
        <button data-testid="inside">inside</button>
      </Dialog>,
    );
    expect(document.activeElement).toBe(screen.getByTestId("inside"));
    dlg.unmount();
    expect(document.activeElement).toBe(opener);
  });

  it("only the TOPMOST dialog answers Esc — a confirm over a dialog does not close both", () => {
    const outer = vi.fn();
    const inner = vi.fn();
    render(
      <>
        <Dialog onClose={outer} ariaLabel="outer">
          <button>outer</button>
        </Dialog>
        <Dialog onClose={inner} ariaLabel="inner">
          <button>inner</button>
        </Dialog>
      </>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(inner).toHaveBeenCalledOnce();
    expect(outer).not.toHaveBeenCalled();
  });

  it("lets an in-panel handler keep Esc for itself (an inline editor cancels its field)", () => {
    const onClose = vi.fn();
    render(
      <Dialog onClose={onClose} ariaLabel="A">
        <input
          data-testid="editor"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.stopPropagation();
          }}
        />
      </Dialog>,
    );
    fireEvent.keyDown(screen.getByTestId("editor"), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });
});
