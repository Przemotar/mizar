// @vitest-environment jsdom
//
// T1843 stranger test, finding 1 (SAFETY). A fresh identity with an empty WebView profile started
// every session with --dangerously-skip-permissions: the global "skip perms" chip defaulted to ON
// (`LAUNCH_OPTIONS_DEFAULTS.dangerouslySkipPermissions = true`), and `openTab` turned that chip into
// `permission: "bypassPermissions"` for EVERY spawn. The chip also always wrote a permission, so a
// per-agent `default_permission` in agents-config.yaml - the opt-in the README documents - could
// never take effect. Fixed: the chip defaults OFF, and OFF means "no opinion" (the agent's own
// default applies, which is off unless the agent opted in); ON is an explicit override.

import { describe, it, expect, beforeEach, vi } from "vitest";

const spawnSession = vi.fn();
vi.mock("@/lib/tauri", () => ({
  spawnSession: (...args: unknown[]) => spawnSession(...args),
  closeSession: vi.fn(),
}));
vi.mock("@/lib/agent-extras", () => ({ readAgentExtras: async () => [] }));

import { useTabsStore } from "@/stores/tabsStore";
import { LAUNCH_OPTIONS_DEFAULTS, LAUNCH_OPTIONS_STORAGE_KEY, readFromStorage } from "@/lib/launch-options";

beforeEach(() => {
  window.localStorage.clear();
  spawnSession.mockReset().mockResolvedValue({ session_id: "s1", agent_id: "alpha", working_dir: "/p", spawned_at: "" });
  useTabsStore.setState({ tabs: [], activeTabId: null, tabsLimit: 6 } as never);
});

describe("a fresh install asks for permissions", () => {
  it("the skip-permissions chip starts OFF", () => {
    expect(LAUNCH_OPTIONS_DEFAULTS.dangerouslySkipPermissions).toBe(false);
    expect(readFromStorage().dangerouslySkipPermissions).toBe(false);
  });

  it("a spawn from an empty profile never asks for bypassPermissions", async () => {
    await useTabsStore.getState().openTab("alpha", "alpha");
    const sent = spawnSession.mock.calls[0]![1] as { permission?: string };
    expect(sent.permission).not.toBe("bypassPermissions");
    expect(sent.permission).not.toBe("on");
  });

  it("with the chip off the launcher states no permission, so Claude Code's settings decide", async () => {
    await useTabsStore.getState().openTab("alpha", "alpha");
    expect((spawnSession.mock.calls[0]![1] as { permission?: string }).permission).toBeUndefined();
  });

  // Owner principle 2026-09-28: the second argument is Claude Code's `permissions.defaultMode`.
  it("the perms chip names what a spawn with no override got: Claude Code's defaultMode, else ask", async () => {
    const { spawnPermission } = await import("@/components/pane/PaneStatusline");
    expect(spawnPermission(undefined, undefined)).toBe("default");
    expect(spawnPermission(undefined, null)).toBe("default");
    expect(spawnPermission(undefined, "acceptEdits")).toBe("acceptEdits");
    expect(spawnPermission(undefined, "bypassPermissions")).toBe("bypassPermissions");
    expect(spawnPermission("plan", "acceptEdits")).toBe("plan");
  }, 20_000); // dynamic import of PaneStatusline takes > 5 s when the full suite runs under load (s850: 2 timeouts, 6/6 alone)

  // s850 after-fix check: the statusline must say what the SPAWN did. The backend now returns the
  // permission it resolved into argv (`SessionInfo.permission`); that value wins over the
  // frontend re-derivation, whichever way the two disagree. FAILS BEFORE: no third argument.
  it("the backend's resolved permission for the spawn wins over the frontend guess", async () => {
    const { spawnPermission } = await import("@/components/pane/PaneStatusline");
    expect(spawnPermission(undefined, undefined, "on")).toBe("bypassPermissions");
    expect(spawnPermission(undefined, "acceptEdits", "off")).toBe("default");
    expect(spawnPermission("bypassPermissions", undefined, "plan")).toBe("plan");
    expect(spawnPermission(undefined, "acceptEdits", null)).toBe("acceptEdits");
  });

  it("an operator who turned the chip on still gets it (stored choice wins)", async () => {
    window.localStorage.setItem(LAUNCH_OPTIONS_STORAGE_KEY, JSON.stringify({ dangerouslySkipPermissions: true }));
    await useTabsStore.getState().openTab("alpha", "alpha");
    expect((spawnSession.mock.calls[0]![1] as { permission?: string }).permission).toBe("bypassPermissions");
  });
});
