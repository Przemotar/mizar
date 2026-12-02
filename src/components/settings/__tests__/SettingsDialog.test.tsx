// @vitest-environment jsdom
//
// s829 backlog item 7 — the settings SCREEN. What these lock down is the ORDER (the operator's
// decision: what he changes first comes first) and that nothing here writes Claude Code's own
// settings (B264: the tool-approval hook, the one section that did, is gone).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@/lib/tauri", () => ({
  // T1812: the "Folder for new projects" section asks where new projects go.
  emptyProjectRoot: () => Promise.resolve("/fakehome/claude-projects"),
  // T1843: the New sessions tab shows this identity's projects root.
  projectsRootGet: () => Promise.resolve({ path: null, setting_file: null }),
  projectsRootSet: vi.fn(),
  // T1847: the Interface tab lists where each agent's reports go.
  reportDir: () => Promise.resolve({ dir: "/src/launcher/reports", in_checkout: true }),
  // B419 (4): the New sessions tab's "Let local tools start sessions that skip permissions".
  externalBypassGet: () => Promise.resolve(false),
  externalBypassSet: vi.fn(),
}));

import { SettingsDialog } from "../SettingsDialog";
import { usePerfHudStore } from "@/stores/perfHudStore";

const NAV = () => screen.getByRole("navigation", { name: /settings sections/i });
const openTab = (name: RegExp) => fireEvent.click(within(NAV()).getByRole("button", { name }));

beforeEach(() => {
  localStorage.clear();
});
afterEach(cleanup);

// L004 finding 20 (audit s853): the first nav item was focused on open and its ring read as the
// selection. Focus starts on the dialog itself; the ring appears on the first Tab.
describe("focus on open", () => {
  it("lands on the dialog, not on a nav item", () => {
    render(<SettingsDialog open onClose={() => {}} />);
    expect(document.activeElement).toBe(screen.getByTestId("settings-screen"));
  });
});

describe("ordering — the operator's decision", () => {
  it("lists attention, appearance and new sessions first, and no tool-approval hook (B264)", () => {
    render(<SettingsDialog open onClose={() => {}} />);
    const labels = within(NAV())
      .getAllByRole("button")
      .map((b) => (b.textContent ?? "").trim());
    expect(labels[0]).toMatch(/^Attention/);
    expect(labels[1]).toMatch(/^Appearance/);
    expect(labels[2]).toMatch(/^New sessions/);
    expect(labels.some((l) => /Approve tools here/.test(l))).toBe(false);
    // T1882 item 4: passes alone; timed out at 5 s only under full-suite load (s851, twice) - it is
    // the file's first render, which pays for the dialog's imports.
  }, 20_000);

  it("opens on Attention", () => {
    render(<SettingsDialog open onClose={() => {}} />);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Attention");
  });
});

describe("this app only", () => {
  // B767: the one exception, named where the claim is made
  it("marks the launcher-only settings as this-app and names the one switch that writes Claude Code's settings", () => {
    render(<SettingsDialog open onClose={() => {}} />);
    expect(screen.getAllByText(/this app/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/global · this machine/i)).toBeNull();
    expect(document.body.textContent).toMatch(/Claude Code.s own settings\s+change only while Usage from every session is on/);
  });
});

describe("new sessions", () => {
  // T1877 (owner s851) / B264: no model control, no text-only "Model, effort and permissions"
  // section and no read-only view-mode row - nothing the launcher stores decides a new session.
  it("has no model control and no dead rows", () => {
    localStorage.setItem("lc-default-permission", "plan");
    render(<SettingsDialog open onClose={() => {}} />);
    openTab(/New sessions/);
    expect(screen.queryByTestId("settings-default-model")).toBeNull();
    expect(screen.queryByTestId("settings-model-where")).toBeNull();
    expect(screen.queryByText(/Inherited by new sessions/)).toBeNull();
    expect(screen.queryByText("plan")).toBeNull();
  });
});

describe("interface toggles stay wired to their listeners", () => {
  // The mini-map left with its top-bar slot (owner 2026-10-12: the left panel and Ctrl+1-9 do its
  // job); the same wiring is pinned on the quota gauge's switch.
  it("emits lc-pref-changed with the key the gauge listens for, not the storage key", () => {
    const seen: Array<{ key: string; value: boolean }> = [];
    const onPref = (e: Event) => seen.push((e as CustomEvent<{ key: string; value: boolean }>).detail);
    window.addEventListener("lc-pref-changed", onPref);
    render(<SettingsDialog open onClose={() => {}} />);
    openTab(/Interface/);
    fireEvent.click(screen.getByRole("switch", { name: /quota gauge/i }));
    window.removeEventListener("lc-pref-changed", onPref);
    expect(seen).toContainEqual({ key: "quota-gauge", value: false });
  });

  // s842 (obs 14): the HUD samples processes and counts PTY bytes, so "default off" is not a
  // preference — it is the promise that nothing runs until someone asks for it.
  it("ships the performance HUD OFF and turns it on from the switch", () => {
    render(<SettingsDialog open onClose={() => {}} />);
    openTab(/Interface/);
    const sw = screen.getByRole("switch", { name: /performance hud/i });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(usePerfHudStore.getState().open).toBe(false);
    fireEvent.click(sw);
    expect(usePerfHudStore.getState().open).toBe(true);
    expect(localStorage.getItem("claude-launcher:perf-hud")).toBe("1");
  });
});

describe("interface: B264 removed rows", () => {
  it("offers no sample update, broadcast chirp, keystroke log or 1M context switch", () => {
    render(<SettingsDialog open onClose={() => {}} />);
    openTab(/Interface/);
    expect(screen.queryByTestId("update-preview")).toBeNull();
    for (const name of [/broadcast chirp/i, /keystroke log/i, /1M context window/i]) {
      expect(screen.queryByRole("switch", { name })).toBeNull();
    }
  });
});

describe("messages", () => {
  // B168: the intermediate-messages switch went with the Display panel; B264: the row density,
  // "Usage details inline" and "Show hooks and reminders" went too, and with them the whole tab.
  it("has no Messages tab and none of its old rows anywhere", () => {
    render(<SettingsDialog open onClose={() => {}} />);
    expect(screen.queryByRole("tab", { name: /Messages/ })).toBeNull();
    expect(screen.queryByText(/Messages/)).toBeNull();
    expect(screen.queryByTestId("row-density-choice")).toBeNull();
  });
});

describe("the settings dialog is a dialog (T1792)", () => {
  it("closes on Esc and carries aria-modal, which it lacked before the shared shell", () => {
    const onClose = vi.fn();
    render(<SettingsDialog open onClose={onClose} />);
    const panel = screen.getByTestId("settings-screen");
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(panel.getAttribute("aria-modal")).toBe("true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("closes on a backdrop click and not on a click inside the panel", () => {
    const onClose = vi.fn();
    render(<SettingsDialog open onClose={onClose} />);
    fireEvent.click(screen.getByTestId("settings-screen"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("dialog-backdrop"));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
