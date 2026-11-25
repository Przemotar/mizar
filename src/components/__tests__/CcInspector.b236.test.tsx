// @vitest-environment jsdom
//
// B236 (F17 / F18): the Claude Code configuration dialog. A settings read that fails names the
// files, the reason and the next step; none found says so; the footer has one button and no Close
// beside the head's ×; the tabs are the Settings dialog's segment size.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

let permsAnswer: () => Promise<unknown> = async () => null;
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class {} }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ccPermissions: () => permsAnswer(),
}));

import { CcInspector, settingsFiles } from "../diagnostics/CcInspector";

afterEach(cleanup);

describe("B236 F17 / F18: the Claude Code configuration dialog", () => {
  it("lists the files Claude Code reads, the project's first", () => {
    expect(settingsFiles("/mock/alpha/")).toEqual([
      "/mock/alpha/.claude/settings.local.json",
      "/mock/alpha/.claude/settings.json",
      "~/.claude/settings.local.json",
      "~/.claude/settings.json",
    ]);
    expect(settingsFiles(null)).toEqual(["~/.claude/settings.local.json", "~/.claude/settings.json"]);
  });

  it("a failed read names the files, the reason and the next step", async () => {
    permsAnswer = async () => {
      throw "Permission denied (os error 13)";
    };
    render(<CcInspector tab="permissions" sessionId="s" workingDir="/mock/alpha" onClose={() => {}} />);
    const note = await screen.findByTestId("cc-inspector-unread");
    expect(note.textContent).toContain("Permission denied (os error 13)");
    expect(note.textContent).toContain("/mock/alpha/.claude/settings.json");
    expect(note.textContent).toContain("~/.claude/settings.json");
    expect(note.textContent).toMatch(/Open \/permissions in the terminal/);
  });

  it("none found is not a failure: it says so, where Claude Code looks, and what creates one", async () => {
    permsAnswer = async () => ({ default_mode: null, default_mode_source: null, entries: [], sources_read: [] });
    render(<CcInspector tab="permissions" sessionId={null} workingDir="/mock/alpha" onClose={() => {}} />);
    const note = await screen.findByTestId("cc-inspector-none");
    expect(note.textContent).toMatch(/No settings file found/);
    expect(note.textContent).toMatch(/Run \/permissions in Claude Code .* creates the file/);
    expect(screen.queryByTestId("cc-inspector-unread")).toBeNull();
  });

  it("the footer: the hand-off button only, no Close beside the ×; Settings-size tabs", async () => {
    permsAnswer = async () => null;
    render(<CcInspector tab="permissions" sessionId="s" workingDir="/mock/alpha" onClose={() => {}} />);
    const actions = document.querySelector("[data-testid='cc-inspector'] .lc-dialog-actions")!;
    expect([...actions.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Open /permissions in the terminal"]);
    expect(screen.getByTestId("cc-inspector-tab-config").closest(".lc-seg")!.className).toContain("is-settings");
  });
});
