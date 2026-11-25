// @vitest-environment jsdom
//
// Pre-release review 2026-09-29, keyboard and focus batch.
// R10: the app's global shortcuts (Ctrl+W closes the active pane) asked nine overlay flags and no
//      dialog, so they acted behind Report a problem, Resume and the confirms. `anyDialogOpen()`.
// R12: eight overlays had no focus trap and no focus restore (the pickers left focus in the
//      composer, where an arrow key recalled history). `useModalLayer`.
// R13: controls drawn as span / img / tr were mouse-only. `keyActivate`.

import { describe, it, expect, afterEach, vi } from "vitest";
import { useRef } from "react";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Dialog, anyDialogOpen, useModalLayer } from "@/components/ui/Dialog";
import { keyActivate } from "@/lib/key-activate";

afterEach(cleanup);

function Overlay() {
  const ref = useRef<HTMLDivElement | null>(null);
  useModalLayer(ref);
  return (
    <div ref={ref} tabIndex={-1} data-testid="overlay">
      <button type="button">first</button>
      <button type="button">last</button>
    </div>
  );
}

describe("R10 - any open modal layer is visible to the global shortcuts", () => {
  it("a shell dialog and a modal overlay both count; closing them clears it", () => {
    expect(anyDialogOpen()).toBe(false);
    const d = render(
      <Dialog ariaLabel="Report" onClose={() => {}}>
        <textarea />
      </Dialog>,
    );
    expect(anyDialogOpen()).toBe(true);
    d.unmount();
    expect(anyDialogOpen()).toBe(false);
    const o = render(<Overlay />);
    expect(anyDialogOpen()).toBe(true);
    o.unmount();
    expect(anyDialogOpen()).toBe(false);
  });
});

describe("R12 - a modal overlay takes focus, keeps Tab inside, and gives focus back", () => {
  it("the composer's caret moves into the overlay and returns on close", () => {
    const composer = document.createElement("textarea");
    document.body.appendChild(composer);
    composer.focus();
    const o = render(<Overlay />);
    expect(document.activeElement).toBe(screen.getByTestId("overlay"));
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(document.activeElement?.textContent).toBe("first");
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(document.activeElement?.textContent).toBe("last");
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(document.activeElement?.textContent).toBe("first"); // wraps, never leaves
    o.unmount();
    expect(document.activeElement).toBe(composer);
    composer.remove();
  });
});

describe("R13 - a span / img / row control answers Enter and Space like a button", () => {
  it("Enter and Space press it; other keys do not", () => {
    const hit = vi.fn();
    render(
      <span data-testid="ctl" {...keyActivate(hit, "Close panel")}>
        x
      </span>,
    );
    const el = screen.getByTestId("ctl");
    expect(el.getAttribute("role")).toBe("button");
    expect(el.tabIndex).toBe(0);
    expect(el.getAttribute("aria-label")).toBe("Close panel");
    fireEvent.keyDown(el, { key: "Enter" });
    fireEvent.keyDown(el, { key: " " });
    fireEvent.keyDown(el, { key: "a" });
    expect(hit).toHaveBeenCalledTimes(2);
  });
});
