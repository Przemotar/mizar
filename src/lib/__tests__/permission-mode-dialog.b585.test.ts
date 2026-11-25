// B585 (12): the plan banner dropped while Claude Code's plan-approval dialog hid its footer (the
// screen's mode read published null), and with the footer hidden a reply row could pass for it.
import { describe, expect, it } from "vitest";
import { EMPTY_CC_STATUS, readPermissionMode } from "@/lib/cc-statusline";
import { useCcStatusStore } from "@/stores/ccStatusStore";
import { useTabsStore } from "@/stores/tabsStore";

const rule = "─".repeat(60);
const withBox = (footer: string, above: string[] = []) => [...above, "", rule, "❯ ", rule, footer];
const dialog = [
  "● Here is the plan.",
  "  plan mode on this branch keeps the old config until the switch",
  "",
  rule,
  " Ready to code?",
  "",
  " ❯ 1. Yes, and auto-accept edits",
  "   2. Yes, and manually approve edits",
  "   3. No, keep planning",
];

describe("B585 (12) the mode under the prompt box, kept while a dialog covers it", () => {
  it("reads the footer under the box", () => {
    expect(readPermissionMode(withBox("  ⏸ plan mode on (shift+tab to cycle)"), undefined)).toBe("plan");
    expect(readPermissionMode(withBox("  ⏸ manual mode on · ← 2 agents"), "plan")).toBe("default");
  });

  it("review (7): his draft inside the box is not the footer", () => {
    const lines = ["● ok", "", rule, "❯ switch the config so that", "plan mode on stays off", rule, "  ? for shortcuts"];
    expect(readPermissionMode(lines, undefined)).toBeNull();
    expect(readPermissionMode([...lines.slice(0, -1), "  ⏸ plan mode on (shift+tab to cycle)"], undefined)).toBe("plan");
  });

  it("a reply row above the box is not the footer", () => {
    const lines = withBox("  ? for shortcuts", ["  plan mode on this branch keeps the old config"]);
    expect(readPermissionMode(lines, undefined)).toBeNull();
  });

  it("review (6): Claude Code exits - the kept mode is dropped with its session", () => {
    useCcStatusStore.getState().setStatus("sid-plan", { ...EMPTY_CC_STATUS, permissionMode: "plan" });
    useTabsStore.setState({ tabs: [{ tabId: "t-plan", status: "ready", session: { session_id: "sid-plan" } }] } as never);
    useTabsStore.getState().markEnded("t-plan", true);
    expect(useCcStatusStore.getState().bySession["sid-plan"]).toBeUndefined();
    // what the screen read keeps after the exit is no mode: no box, nothing kept
    expect(readPermissionMode(dialog, useCcStatusStore.getState().bySession["sid-plan"]?.permissionMode)).toBeNull();
  });

  it("a dialog over the footer keeps the last mode, and never reads a reply row for it", () => {
    expect(readPermissionMode(dialog, "plan")).toBe("plan");
    expect(readPermissionMode(dialog, "acceptEdits")).toBe("acceptEdits");
  });
});
