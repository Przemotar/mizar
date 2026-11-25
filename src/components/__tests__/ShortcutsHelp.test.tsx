// @vitest-environment jsdom
//
// First React component test (session 234) — establishes component-test infra
// (@testing-library/react + jsdom, per-file env so node-env lib tests are
// unaffected). Verifies the registry→UI wiring end-to-end (the drift fix: the
// help overlay renders from src/commands/registry.ts, not a hardcoded list).

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ShortcutsHelp } from "../command-palette/ShortcutsHelp";
import { SHORTCUTS } from "@/commands/registry";

afterEach(cleanup);

describe("ShortcutsHelp", () => {
  it("renders nothing when closed", () => {
    const { container } = render(<ShortcutsHelp open={false} onClose={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders the overlay heading + a known shortcut from the registry when open", () => {
    render(<ShortcutsHelp open onClose={() => {}} />);
    expect(screen.getByRole("heading", { name: "Keyboard shortcuts" })).toBeTruthy();
    // A shortcut sourced from registry.ts (would not appear if wiring broke).
    expect(screen.getByText("Open command palette")).toBeTruthy();
    expect(screen.getByText("Navigation")).toBeTruthy(); // category heading
  });

  it("renders every registry shortcut label (no drift between registry and overlay)", () => {
    render(<ShortcutsHelp open onClose={() => {}} />);
    for (const s of SHORTCUTS) {
      expect(screen.getByText(s.label), `missing shortcut label: ${s.label}`).toBeTruthy();
    }
  });

  it("calls onClose when the close button is clicked", () => {
    const onClose = vi.fn();
    render(<ShortcutsHelp open onClose={onClose} />);
    fireEvent.click(screen.getByTitle("Close (Esc)"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("calls onClose on Escape key", () => {
    const onClose = vi.fn();
    render(<ShortcutsHelp open onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
