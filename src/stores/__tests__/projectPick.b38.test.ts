// @vitest-environment jsdom
//
// B38 (owner 2026-09-30): "I switch the session to Opus 5.5 high, and when I come back it is Fable
// 5.1 medium again." His pick was saved as Claude Code's user-wide default, which the project's own
// .claude/settings.json outranks. The launcher now remembers the pick per project and starts that
// project's NEW sessions with it as flags (which outrank every settings file); a resume keeps the
// session's own model (s811).

import { describe, it, expect, beforeEach, vi } from "vitest";

const spawnSession = vi.fn();
vi.mock("@/lib/tauri", () => ({
  spawnSession: (...args: unknown[]) => spawnSession(...args),
  closeSession: vi.fn(),
}));
vi.mock("@/lib/agent-extras", () => ({ readAgentExtras: async () => [] }));

import { useTabsStore } from "@/stores/tabsStore";
import { forgetProjectPick, projectPick, rememberProjectPick } from "@/lib/project-pick-memory";
import { newSessionSummary } from "@/lib/new-session-intent";

const sent = (i = 0) => spawnSession.mock.calls[i]![1] as { model?: string; effort?: string };

beforeEach(() => {
  window.localStorage.clear();
  spawnSession.mockReset().mockResolvedValue({ session_id: "s1", agent_id: "beta", working_dir: "/p", spawned_at: "" });
  useTabsStore.setState({ tabs: [], activeTabId: null, tabsLimit: 6 } as never);
});

describe("B38 the launcher remembers a project's model and effort", () => {
  it("remembers per project; 'auto' and forget go back to Claude Code's settings", () => {
    rememberProjectPick("beta", { model: "opus-5-5" });
    rememberProjectPick("beta", { effort: "high" });
    expect(projectPick("beta")).toEqual({ model: "opus-5-5", effort: "high" });
    expect(projectPick("alpha")).toBeNull();
    rememberProjectPick("beta", { model: "auto" });
    expect(projectPick("beta")).toEqual({ effort: "high" });
    forgetProjectPick("beta");
    expect(projectPick("beta")).toBeNull();
  });

  it("a new session of that project starts with the flags; another project does not", async () => {
    rememberProjectPick("beta", { model: "opus-5-5", effort: "high" });
    await useTabsStore.getState().openTab("beta", "beta");
    expect(sent(0)).toMatchObject({ model: "opus-5-5", effort: "high" });
    await useTabsStore.getState().openTab("alpha", "alpha");
    expect(sent(1).model).toBeUndefined();
    expect(sent(1).effort).toBeUndefined();
  });

  it("a resume keeps the session's own model - no remembered flags", async () => {
    rememberProjectPick("beta", { model: "opus-5-5", effort: "high" });
    await useTabsStore.getState().openTab("beta", "beta", { resume_uuid: "1c411ebe" });
    expect(sent(0).model).toBeUndefined();
    expect(sent(0).effort).toBeUndefined();
  });

  it("an explicit caller choice still wins over the remembered one", async () => {
    rememberProjectPick("beta", { model: "opus-5-5" });
    await useTabsStore.getState().openTab("beta", "beta", { model: "sonnet-5-5" });
    expect(sent(0).model).toBe("sonnet-5-5");
  });

  it("the sidebar's 'Starts on' names the remembered pick and says where it comes from", () => {
    const cc = { model: "claude-fable-5-1", effort: "medium", permission: null };
    const line = newSessionSummary(cc, false, { model: "opus-5-5", effort: "high" });
    expect(line).toMatch(/Opus 5\.5 · high · manual \(remembered by Mizar for this project\)$/);
    expect(newSessionSummary(cc, false)).toMatch(/\(Claude Code settings\)$/);
  });
});
