// @vitest-environment jsdom
//
// T1861: "Remove project" opened its confirm UNDER the Project settings dialog. The dialog's
// backdrop carried zIndex 1000, the confirm host a Tailwind z-[60]: two private numbers, the later
// overlay lost. The Dialog shell now owns the stacking (one scale, `src/lib/z-layers.ts`): every
// dialog opened later sits above every dialog already open, whatever its caller wrote, and is
// portalled to <body> so no ancestor's stacking context can trap it.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

vi.mock("@/lib/tauri", () => ({
  updateProject: vi.fn(async () => {}),
  removeProject: vi.fn(async () => {}),
}));

import { ProjectSettingsDialog } from "../modals/ProjectSettingsDialog";
import { ConfirmHost } from "../modals/ConfirmHost";
import { useAgentsStore } from "@/stores/agentsStore";
import { useConfirmStore } from "@/stores/confirmStore";

const agent = { id: "proj-a", label: "proj-a", path: "/srv/work/proj-a", user_added: true } as never;

beforeEach(() => {
  useAgentsStore.setState({ agents: [agent] } as never);
  useConfirmStore.setState({ pending: null });
});
afterEach(cleanup);

const z = (el: Element | null) => Number((el as HTMLElement | null)?.style.zIndex || NaN);

describe("T1861 a confirm opened from a dialog stacks above it", () => {
  it("renders above, takes focus, and Esc closes the confirm first, then the dialog", async () => {
    const onClose = vi.fn();
    // ConfirmHost mounts at the app root BEFORE any dialog, as in App.tsx: DOM order must not decide.
    render(
      <>
        <ConfirmHost />
        <ProjectSettingsDialog onClose={onClose} configColors={{}} />
      </>,
    );
    const settings = screen.getByRole("dialog", { name: "Project settings" });
    await act(async () => {
      fireEvent.click(screen.getByTitle("Remove project from launcher (folder stays on disk)"));
    });
    const confirm = screen.getByRole("dialog", { name: "Confirm" });

    const settingsBackdrop = settings.parentElement;
    const confirmBackdrop = confirm.parentElement;
    expect(z(confirmBackdrop)).toBeGreaterThan(z(settingsBackdrop));
    // Both live directly under <body>, so no ancestor stacking context can reorder them.
    expect(settingsBackdrop?.parentElement).toBe(document.body);
    expect(confirmBackdrop?.parentElement).toBe(document.body);

    expect(confirm.contains(document.activeElement)).toBe(true);

    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog", { name: "Confirm" })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
