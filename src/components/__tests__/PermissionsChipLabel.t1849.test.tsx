// @vitest-environment jsdom
//
// T1849 item 7 (s850): the sidebar chip read "SKIP PERMS" while it was OFF, so a stranger read the
// label as the state. FAILS BEFORE: the chip text was the constant "skip perms" in both states.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { ConfirmHost } from "../modals/ConfirmHost";
import { LaunchOptionsToggle } from "../sidebar/LaunchOptionsToggle";
import { useUiPrefsStore } from "@/stores/uiPrefsStore";

beforeEach(() => {
  localStorage.clear();
  // B112: these pin the "short" chips (his B20 / T1877 picks); "words" is the default now.
  useUiPrefsStore.setState({ launchOptionsOpen: true }); // B112: the launch options opened (folded is the default)
});
afterEach(cleanup);

describe("the permissions chip names the control in both states (T1849 item 7)", () => {
  // s850 after-fix check: OFF must not claim "ask". Owner principle 2026-09-28: OFF means Claude
  // Code's own `permissions.defaultMode` applies (a project may set any mode).
  // T1877 (owner s851): the chip shows the value only ("project" / "skip"); the tooltip names it.
  // R18 (owner pick 2026-09-29, variant B): the chip names the setting - "perms: project" /
  // "perms: SKIP" - and switching every new session to skip is confirmed once; switching back is not.
  // B236 (F29): the setting's name in full - "Permissions: project" / "Permissions: SKIP".
  it("reads 'Permissions: project' when off and 'Permissions: SKIP' when on, confirming only the way on", async () => {
    render(
      <>
        <LaunchOptionsToggle />
        <ConfirmHost />
      </>,
    );
    const chip = screen.getByTestId("dsp-chip");
    expect(chip.textContent).toBe("Permissions: project");
    expect(chip.getAttribute("title")).toMatch(/permissions\.defaultMode/);
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(chip);
    expect(screen.getByTestId("dsp-chip").textContent).toBe("Permissions: project"); // not yet: asked first
    fireEvent.click(await screen.findByText("Skip permissions"));
    await waitFor(() => expect(screen.getByTestId("dsp-chip").textContent).toBe("Permissions: SKIP"));
    expect(screen.getByTestId("dsp-chip").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("dsp-chip"));
    expect(screen.getByTestId("dsp-chip").textContent).toBe("Permissions: project");
    expect(screen.queryByText("Skip permissions")).toBeNull();
  });

  it("Keep asking leaves the chip where it was", async () => {
    render(
      <>
        <LaunchOptionsToggle />
        <ConfirmHost />
      </>,
    );
    fireEvent.click(screen.getByTestId("dsp-chip"));
    fireEvent.click(await screen.findByText("Keep asking"));
    await waitFor(() => expect(screen.queryByText("Keep asking")).toBeNull());
    expect(screen.getByTestId("dsp-chip").textContent).toBe("Permissions: project");
  });
});
