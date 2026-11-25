// T1778 (s847) — the `/plugin` TUI parser, against the screen Claude Code actually drew.
//
// The fixture is a CAPTURE, not a transcription of the owner's screenshot: audit instance,
// 2026-09-20, CC 2.1.278, raw PTY bytes (`LC_PTY_RAW_DUMP`) replayed through the same emulator the
// pane runs. That matters here more than usual, because the screenshot and the screen disagree on
// the one line the detector keys off: the footer is `Type to search · Space to toggle · Enter to
// view · Esc to go back`, not `Enter to select · Esc to go back`. A parser written from the
// screenshot would have recognised nothing and the card would never have appeared.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parsePluginTui,
  pluginSelectPlan,
  pluginTabPlan,
  pluginBackPlan,
} from "../pty-plugin-tui";
import { parseAuqMenu, parseResumeDialog, parseTrustDialog } from "../pty-auq";

const HERE = dirname(fileURLToPath(import.meta.url));
const CAPTURE = readFileSync(join(HERE, "..", "tui-fixtures", "plugin-tui.txt"), "utf8")
  .split(/\r?\n/)
  .slice(
    readFileSync(join(HERE, "..", "tui-fixtures", "plugin-tui.txt"), "utf8")
      .split(/\r?\n/)
      .findIndex((l) => l.trim() === "---") + 1,
  );

describe("parsePluginTui — the captured /plugin screen (CC 2.1.278)", () => {
  it("recognises the screen and reads its tab row", () => {
    const screen = parsePluginTui(CAPTURE);
    expect(screen, "the captured /plugin TUI is no longer recognised").not.toBeNull();
    expect(screen!.tabs.map((t) => t.title)).toEqual([
      "Discover",
      "Installed",
      "Marketplaces",
      "Errors",
      "Stats",
    ]);
    // The only textual evidence of WHICH tab is the heading; reverse video does not survive the
    // buffer read, so nothing else may be claimed current.
    expect(screen!.tabs.filter((t) => t.current).map((t) => t.title)).toEqual(["Discover"]);
    expect(screen!.heading).toBe("Discover plugins (1/312)");
  });

  it("reads the plugin rows, the caret and the descriptions — and no chrome", () => {
    const screen = parsePluginTui(CAPTURE)!;
    expect(screen.rows).toHaveLength(5);
    expect(screen.rows[0]!.label).toBe(
      "frontend-design · claude-plugins-official · 1.3M installs",
    );
    expect(screen.rows[0]!.selected).toBe(true);
    expect(screen.rows[0]!.desc).toContain("Create distinctive, production-grade frontend");
    expect(screen.rows.slice(1).every((r) => !r.selected)).toBe(true);
    expect(screen.rows.map((r) => r.index)).toEqual([1, 2, 3, 4, 5]);
    // the search box, the marketplace warning and "↓ more below" are chrome, never choices
    const labels = screen.rows.map((r) => r.label).join(" ");
    expect(labels).not.toMatch(/Search|Warning|more below/);
    expect(screen.scopeMenu).toBe(false);
  });

  // B68: `/plugin` still drew `↓ more below` on 2.1.291, and a row without a ◯/✔ glyph was never
  // a choice; this pins that for the day the overlay takes 2.1.286's counted form.
  it("B68: an overflow row with a count (CC 2.1.286's `↓ 3 more`) is chrome, not a choice", () => {
    const at = CAPTURE.findIndex((l) => /↓ more below/.test(l));
    expect(at).toBeGreaterThan(0);
    for (const row of ["   ↓ 3 more", "   ↑ 12 more"]) {
      const lines = [...CAPTURE];
      lines[at] = row;
      const screen = parsePluginTui(lines)!;
      expect(screen.rows.map((r) => r.label).join(" ")).not.toMatch(/more/);
      expect(screen.rows).toHaveLength(5);
    }
  });

  it("is NOT a question — the question parsers still decline it, and it declines prose", () => {
    expect(parseAuqMenu(CAPTURE)).toBeNull();
    expect(parseTrustDialog(CAPTURE)).toBeNull();
    expect(parseResumeDialog(CAPTURE)).toBeNull();
    expect(parsePluginTui(["just some", "terminal output", "✻ Hatching… (21s)"])).toBeNull();
    // a tab row with no footer is prose about plugins, not a menu that takes keys
    expect(
      parsePluginTui(["  Plugins  Discover   Installed   Marketplaces   Errors   Stats"]),
    ).toBeNull();
  });
});

describe("parsePluginTui — the install-scope menu (owner F26)", () => {
  // The scope screen as Claude Code writes it (the owner's s847 screenshot, the ledger entry of
  // T1770 F26). Kept next to the capture above rather than pretending to be one: it is his
  // screenshot's text, and the header says so.
  const SCOPE = [
    "  Plugins  Discover   Installed   Marketplaces   Errors   Stats",
    "  Install unity@unity-agent-plugin",
    "    Install for you (user)",
    "  ❯ Install for all collaborators (project)",
    "    Install for this repo only (local)",
    "    Open homepage",
    "    Back",
    "  Enter to select · Esc to go back",
  ];

  it("reads the scope rows, marks the screen as the scope menu, and keeps the caret", () => {
    const screen = parsePluginTui(SCOPE)!;
    expect(screen).not.toBeNull();
    expect(screen.scopeMenu).toBe(true);
    expect(screen.rows.map((r) => r.label)).toEqual([
      "Install for you (user)",
      "Install for all collaborators (project)",
      "Install for this repo only (local)",
      "Open homepage",
      "Back",
    ]);
    expect(screen.rows.findIndex((r) => r.selected)).toBe(1);
  });
});

describe("the key plans — by index, and never one write", () => {
  it("moves the caret and presses Enter as SEPARATE writes with a repaint gap", () => {
    expect(pluginSelectPlan(2)).toEqual([
      { keys: "\x1b[B\x1b[B", delayMs: 0 },
      { keys: "\r", delayMs: 150 },
    ]);
    expect(pluginSelectPlan(-1)).toEqual([
      { keys: "\x1b[A", delayMs: 0 },
      { keys: "\r", delayMs: 150 },
    ]);
    // already on the row: Enter alone, and no wait for a repaint that will not happen
    expect(pluginSelectPlan(0)).toEqual([{ keys: "\r", delayMs: 0 }]);
  });

  it("walks the tabs with the arrow keys and leaves with Claude Code's own Esc", () => {
    expect(pluginTabPlan(2)).toEqual([{ keys: "\x1b[C\x1b[C", delayMs: 0 }]);
    expect(pluginTabPlan(-1)).toEqual([{ keys: "\x1b[D", delayMs: 0 }]);
    expect(pluginTabPlan(0)).toEqual([]);
    expect(pluginBackPlan()).toEqual([{ keys: "\x1b", delayMs: 0 }]);
    // never Ctrl+C: leaving a menu is Esc, and an interrupt is the operator's decision (s836 13)
    expect(JSON.stringify(pluginBackPlan())).not.toContain("\\u0003");
  });
});
