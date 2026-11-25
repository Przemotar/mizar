// @vitest-environment jsdom
//
// B264 (owner 2026-10-21): a removed setting's stored value goes once at start-up.
import { describe, it, expect, beforeEach } from "vitest";
import { REMOVED_PREF_KEYS, dropRemovedPrefs } from "../removed-prefs";

beforeEach(() => window.localStorage.clear());

describe("dropRemovedPrefs", () => {
  it("deletes every removed key and leaves the live ones alone", () => {
    for (const k of REMOVED_PREF_KEYS) window.localStorage.setItem(k, "x");
    window.localStorage.setItem("claude-launcher:context-tab", "heavy");
    dropRemovedPrefs();
    for (const k of REMOVED_PREF_KEYS) expect(window.localStorage.getItem(k)).toBeNull();
    expect(window.localStorage.getItem("claude-launcher:context-tab")).toBe("heavy");
  });

  it("lists the Debug usage mode's keys and the three removed Settings rows", () => {
    expect(REMOVED_PREF_KEYS).toEqual(
      expect.arrayContaining([
        "claude-launcher:pane-mode",
        "claude-launcher:mode-features",
        "claude-launcher:actions-shape",
        "cl-diagnostics-v1",
        "claude-launcher:usage-inline-debug",
        "claude-launcher:hooks-in-normal",
      ]),
    );
  });

  it("lists the settings removed in B264 and the orphans of earlier removals (O20)", () => {
    expect(REMOVED_PREF_KEYS).toEqual(
      expect.arrayContaining([
        // B264's own removed settings
        "lc-default-view-mode",
        "cl-diagnostics-v1",
        "cl-sound-enabled-v1",
        "cl-debug-keystroke-log-v1",
        "cl-context-1m-v1",
        "claude-launcher:row-density",
        "claude-launcher:usage-inline-debug",
        "claude-launcher:hooks-in-normal",
        "cl-onboarding-dismissed-v1",
        // earlier removals (B168, T592, T1838, B155, T1877, the billing banner)
        "claude-launcher:action-scale",
        "claude-launcher:msg-scale",
        "claude-launcher:pane-borders",
        "claude-launcher:content-max-width",
        "claude-launcher:prose-measure",
        "claude-launcher:collapse-intermediate",
        "claude-launcher:final-answer-style",
        "claude-launcher:expand-diffs",
        "claude-launcher:show-injected",
        "claude-launcher:render-mode",
        "claude-launcher:conversation-style",
        "claude-launcher:top-bar-quota",
        "claude-launcher:mode-migration",
        "lc-sidebar-projects-cap",
        "lc-default-permission",
        "lc-default-model",
        "lc-default-effort",
        "cl.banner.billing.dismissed",
      ]),
    );
  });

  it("names no key the live code still reads, and none twice", () => {
    // The one-time migration records stay (retired after 0.2, not now).
    for (const kept of ["lc-global-defaults-migration", "claude-launcher:context-tab", "theme", "lc-command-aliases"]) {
      expect(REMOVED_PREF_KEYS).not.toContain(kept);
    }
    expect(new Set(REMOVED_PREF_KEYS).size).toBe(REMOVED_PREF_KEYS.length);
  });

  it("a storage that throws does not stop the start-up", () => {
    expect(() =>
      dropRemovedPrefs({
        removeItem: () => {
          throw new Error("denied");
        },
      }),
    ).not.toThrow();
  });
});
