// @vitest-environment jsdom
//
// T1818 banner action (owner s849 13:22): he did not know what the direct-host banner meant or how
// to clear it. Where the session host can run, the banner offers the fix: "Enable session host"
// (writes `pty_host: host` via Rust), then "Takes effect for new sessions after a restart" with a
// Restart that asks first when a session is working. Elsewhere the banner stays as it was.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
const ask = vi.fn();
vi.mock("@/lib/interrupt-guard", () => ({ askBeforeInterrupting: (...a: unknown[]) => ask(...a) }));

import { DirectHostBanner } from "../app/DirectHostBanner";

afterEach(cleanup);
beforeEach(() => {
  invoke.mockReset();
  ask.mockReset();
});

/** T1841: the note lives behind a top-bar chip; open it first. */
async function openChip() {
  fireEvent.click(await screen.findByTestId("direct-host-chip"));
}

const status = (over: object) => (cmd: string) =>
  Promise.resolve(cmd === "pty_host_status" ? { detached: false, degraded: false, ...over } : "C:/cfg/agents-config.yaml");

describe("DirectHostBanner — the action behind the warning", () => {
  it("T1841: a thin top-bar chip, the note opens under it", async () => {
    invoke.mockImplementation(status({ host_available: true }));
    render(<DirectHostBanner />);
    const chip = await screen.findByTestId("direct-host-chip");
    expect(chip.textContent).toBe("Sessions end with Mizar");
    expect(screen.queryByTestId("direct-host-popover")).toBeNull();
    fireEvent.click(chip);
    expect(screen.getByTestId("direct-host-popover").textContent).toMatch(/do not survive closing Mizar/);
  });

  it("offers Enable + Why? only where the host can run", async () => {
    invoke.mockImplementation(status({ host_available: true }));
    render(<DirectHostBanner />);
    await openChip();
    expect(screen.getByRole("button", { name: "Enable session host" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Why?" }));
    expect(screen.getByTestId("direct-host-why").textContent).toMatch(/own background process/);
  });

  it("no action where the host cannot run: the banner is the old one", async () => {
    invoke.mockImplementation(status({ host_available: false }));
    render(<DirectHostBanner />);
    await openChip();
    expect(screen.queryByRole("button", { name: "Enable session host" })).toBeNull();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
  });

  it("Enable writes through Rust, then says it takes effect after a restart; Restart asks first", async () => {
    invoke.mockImplementation(status({ host_available: true }));
    ask.mockResolvedValue("none");
    render(<DirectHostBanner />);
    await openChip();
    fireEvent.click(await screen.findByRole("button", { name: "Enable session host" }));
    await screen.findByText(/Takes effect for new sessions after a restart/);
    expect(invoke).toHaveBeenCalledWith("enable_session_host");
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("restart_launcher"));
    expect(ask).toHaveBeenCalledWith("restart");
  });

  it("Cancel on the working-sessions question restarts nothing", async () => {
    invoke.mockImplementation(status({ host_available: true }));
    ask.mockResolvedValue("cancel");
    render(<DirectHostBanner />);
    await openChip();
    fireEvent.click(await screen.findByRole("button", { name: "Enable session host" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restart" }));
    await waitFor(() => expect(ask).toHaveBeenCalled());
    expect(invoke).not.toHaveBeenCalledWith("restart_launcher");
  });

  it("a refused write says why instead of claiming success", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === "pty_host_status"
        ? Promise.resolve({ detached: false, degraded: false, host_available: true })
        : Promise.reject("the session host cannot run on this machine"),
    );
    render(<DirectHostBanner />);
    await openChip();
    fireEvent.click(await screen.findByRole("button", { name: "Enable session host" }));
    await screen.findByText(/Could not enable the session host: the session host cannot run/);
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
  });

  // B237: the status is read again; a detached host that comes into effect removes the chip.
  it("B237: the chip goes when a later read finds the session host in effect", async () => {
    let detached = false;
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === "pty_host_status" ? { detached, degraded: false, host_available: true } : null));
    render(<DirectHostBanner />);
    await screen.findByTestId("direct-host-chip");
    detached = true;
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(screen.queryByTestId("direct-host-chip")).toBeNull());
  });
});
