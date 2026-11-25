// @vitest-environment jsdom
//
// B367: a menu a dialog opens (a Radix dropdown, portalled to <body>) may hold focus. The trap pulled
// focus back to the panel, the menu took it again, and the two handed it to each other until the
// stack overflowed (the Recent sessions' Project picker, gate 367-recent-project-filter).
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Dialog } from "../ui/Dialog";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("B367: focus inside a dialog's menu", () => {
  it("a control in a Radix popper layer outside the panel keeps focus", () => {
    render(
      <Dialog onClose={() => {}} ariaLabel="Recent sessions">
        <button>inside</button>
      </Dialog>,
    );
    const layer = document.createElement("div");
    layer.setAttribute("data-radix-popper-content-wrapper", "");
    const item = document.createElement("button");
    item.textContent = "beta";
    layer.appendChild(item);
    document.body.appendChild(layer);
    item.focus();
    expect(document.activeElement).toBe(item);
  });
  it("an Esc a menu inside the dialog already handled closes the menu only", () => {
    const onClose = vi.fn();
    render(
      <Dialog onClose={onClose} ariaLabel="Recent sessions">
        <button>inside</button>
      </Dialog>,
    );
    const handled = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    handled.preventDefault();
    window.dispatchEvent(handled);
    expect(onClose).not.toHaveBeenCalled();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it("any other control outside the panel is still sent back in", () => {
    render(
      <Dialog onClose={() => {}} ariaLabel="Recent sessions">
        <button>inside</button>
      </Dialog>,
    );
    const stray = document.createElement("button");
    document.body.appendChild(stray);
    stray.focus();
    expect(document.activeElement).toBe(screen.getByText("inside"));
  });
});
