// @vitest-environment jsdom
//
// T1792 (s847). This dialog was one of the two that could NOT be closed with Esc — the owner
// closes things with Esc, so the merge onto the shared shell is also the fix. The second case
// pins the reason a blanket Esc would have been wrong: the inline rename editor owns Esc while it
// is open (cancel the field), and only then does the dialog itself answer it.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@/lib/tauri", () => ({
  updateProject: vi.fn(async () => {}),
  removeProject: vi.fn(async () => {}),
}));

import { ProjectSettingsDialog } from "../modals/ProjectSettingsDialog";
import { useAgentsStore } from "@/stores/agentsStore";

const agent = {
  id: "proj-a",
  label: "proj-a",
  path: "/srv/work/proj-a",
  user_added: true,
} as never;

beforeEach(() => {
  useAgentsStore.setState({ agents: [agent] } as never);
});
afterEach(cleanup);

describe("ProjectSettingsDialog (T1792 — Esc closes it now)", () => {
  it("closes on Esc and is a named modal dialog", () => {
    const onClose = vi.fn();
    render(<ProjectSettingsDialog onClose={onClose} configColors={{}} />);
    const panel = screen.getByRole("dialog");
    expect(panel.getAttribute("aria-modal")).toBe("true");
    expect(panel.getAttribute("aria-label")).toBe("Project settings");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("Esc in the inline rename editor cancels the RENAME, not the dialog", () => {
    const onClose = vi.fn();
    render(<ProjectSettingsDialog onClose={onClose} configColors={{}} />);
    fireEvent.click(screen.getByTitle("Rename project"));
    const input = screen.getByDisplayValue("proj-a");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByDisplayValue("proj-a")).toBeNull();
  });
});
