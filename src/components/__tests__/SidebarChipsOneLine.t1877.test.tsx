// @vitest-environment jsdom
//
// T1877 (owner s851 10:09-10:17): the new-session chips fit ONE line (icon + value), and the global
// model chip is gone. Three places, one role each: Project settings = the project's default model +
// effort; the session's own picker = that session only; the sidebar = launch toggles, no model.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
// R18: turning skip on is confirmed; this file is about the row, so the confirm says yes.
vi.mock("@/stores/confirmStore", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  confirmInApp: vi.fn(async () => true),
}));

import { LaunchOptionsToggle } from "../sidebar/LaunchOptionsToggle";
import { useUiPrefsStore } from "@/stores/uiPrefsStore";
import { AgentSidebar } from "../sidebar/AgentSidebar";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore } from "@/stores/tabsStore";
import { K_GLOBAL_DEFAULTS_MIGRATION, migrateGlobalSpawnDefaults } from "@/lib/default-model";
import { newSessionSummary } from "@/lib/new-session-intent";
import { useInboxStore } from "@/stores/inboxStore";

beforeEach(() => {
  useInboxStore.setState((s) => ({ open: { ...s.open, projects: true } }));
  // B112: these pin the "short" chips (his B20 / T1877 picks); "words" is the default now.
  useUiPrefsStore.setState({ launchOptionsOpen: true }); // B112: the launch options opened (folded is the default)
  window.localStorage.clear();
});
afterEach(cleanup);

describe("T1877 - one-line chips, no model chip", () => {
  // R18 (owner pick 2026-09-29, variant B): each chip names its setting; still one line, no model chip.
  it("the row is perms · prompt ▾ · worktree, each named, one line, no model chip", async () => {
    render(<LaunchOptionsToggle />);
    const row = screen.getByTestId("launch-chips");
    // B112 (the maintainer's pick "Folded"): the opened options wrap - the "New sessions" fold control takes its
    // own line, the chips the next one.
    expect(row.style.flexWrap).toBe("wrap");
    expect(screen.queryByTestId("launch-model-label")).toBeNull();
    expect(screen.getByTestId("dsp-chip").textContent).toBe("Permissions: project");
    fireEvent.click(screen.getByTestId("dsp-chip"));
    await waitFor(() => expect(screen.getByTestId("dsp-chip").textContent).toBe("Permissions: SKIP"));
    expect(screen.getByTestId("dsp-chip").title).toMatch(/^New sessions start with permissions: skip · click to switch/);
    expect(screen.getByTestId("csp-chip").textContent).toBe("System prompt: default");
    const wt = screen.getByTestId("worktree-chip");
    expect(wt.textContent).toBe("Worktree: off");
    expect(wt.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(wt);
    expect(wt.getAttribute("aria-pressed")).toBe("true");
  });

  it("a stored global model / effort default is dropped once and recorded, never applied", () => {
    window.localStorage.setItem("lc-default-model", "haiku");
    window.localStorage.setItem("lc-default-effort", "low");
    const rec = migrateGlobalSpawnDefaults();
    expect(rec).toMatchObject({ model: "haiku", effort: "low" });
    expect(window.localStorage.getItem("lc-default-model")).toBeNull();
    expect(window.localStorage.getItem("lc-default-effort")).toBeNull();
    expect(window.localStorage.getItem(K_GLOBAL_DEFAULTS_MIGRATION)).toContain("haiku");
    expect(migrateGlobalSpawnDefaults()).toBeNull();
  });

  // Owner principle 2026-09-28: the tooltip reads Claude Code's settings for the project folder,
  // and names the skip chip as the one launcher override.
  it("the project row tooltip says what a new session starts on, from Claude Code's settings", () => {
    const cc = { model: "opus", effort: "high", permission: null };
    expect(newSessionSummary(cc, false)).toMatch(/ · high · manual \(Claude Code settings\)$/);
    expect(newSessionSummary(cc, true)).toMatch(/ · high · skip \(Mizar override\) \(Claude Code settings\)$/);
    expect(newSessionSummary({ model: null, effort: null, permission: "acceptEdits" }, false)).toBe(
      "Claude Code's default model · default effort · edits (Claude Code settings)",
    );
    expect(newSessionSummary(null, false)).toBe("reading Claude Code settings…");
    const agent = { id: "api", label: "Api", working_dir: "/p/api" } as never;
    useAgentsStore.setState({ agents: [agent], loading: false, error: null });
    useTabsStore.setState({ tabs: [], activeTabId: null });
    render(<AgentSidebar />);
    expect(screen.getByTestId("project-row").title).toMatch(/Starts on: reading Claude Code settings/);
  });
});
