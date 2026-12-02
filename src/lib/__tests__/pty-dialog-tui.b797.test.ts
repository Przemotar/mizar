// B797 (cc-update 2.1.334, D0082: every window and option of a new command walked live first): /sandbox
// is a panel with three tabs (Mode, Overrides, Config), the tab row holding the keys as it opens; /access
// an info panel. Fixtures sandbox-*-2.1.334 and access-panel-2.1.334, captured by walking every tab, row,
// Enter and Esc on a throwaway session.
//
// FAILS BEFORE: the tab-row screens and both "not enabled" tabs parsed to null (no card), the list-
// focused ones to a card titled "Sandbox  Mode   Overrides   Config" with a choice missing or a "✔" in
// a label. /access already read as an info panel; its test keeps it so.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { parseDialogTui, dialogTabPlan, dialogTabbedSelectPlan } from "../pty-dialog-tui";

const FIXTURES = join(__dirname, "..", "tui-fixtures");
const screen = (name: string) => parseFixtureFile(readFileSync(join(FIXTURES, `${name}-2.1.334.txt`), "utf8"), name).lines;
const labels = (s: ReturnType<typeof parseDialogTui>) => s?.options.map((o) => `${o.selected ? ">" : " "}${o.current ? "✔" : " "}${o.label}`);

describe("B797 - /sandbox's tabs, each as Claude Code draws it", () => {
  it("as it opens: Mode drawn, three choices, No sandbox in force, the tab row has the keys", () => {
    const s = parseDialogTui(screen("sandbox-mode-tabs"));
    expect(s?.title).toBe("Sandbox");
    expect(s?.tabs).toEqual({ titles: ["Mode", "Overrides", "Config"], current: 0 });
    expect(s?.tabFocus).toBe(true);
    expect(labels(s)).toEqual(["  Sandbox commands, with auto-allow", "  Sandbox commands, with regular permissions", ">✔No sandbox"]);
    expect(s?.after[0]).toMatch(/^Auto-allow mode: Commands will try to run in the sandbox/);
  });

  it("in a Mizar pane (the rule above the panel is ▔): the same card", () => {
    const s = parseDialogTui(screen("sandbox-mode-tabs-pane"));
    expect(s?.tabs).toEqual({ titles: ["Mode", "Overrides", "Config"], current: 0 });
    expect(labels(s)).toEqual(["  Sandbox commands, with auto-allow", "  Sandbox commands, with regular permissions", ">✔No sandbox"]);
  });

  it("the list focused: Enter selects, the caret apart from the value in force", () => {
    const s = parseDialogTui(screen("sandbox-mode-list"));
    expect(s?.tabFocus).toBe(false);
    expect(labels(s)).toEqual([" ✔Sandbox commands, with auto-allow", "  Sandbox commands, with regular permissions", "> No sandbox"]);
  });

  it("Overrides while the sandbox is off: no choices, the hint", () => {
    const s = parseDialogTui(screen("sandbox-overrides-off"));
    expect(s?.tabs?.current).toBe(1);
    expect(s?.options).toEqual([]);
    expect(s?.body).toEqual(["Sandbox is not enabled", "Turn the sandbox on in the Mode tab to set overrides"]);
    expect(s?.footer).toBe("←/→ to switch · Esc to close");
  });

  it("Overrides with the sandbox on: two choices and their explanations", () => {
    const s = parseDialogTui(screen("sandbox-overrides-on"));
    expect(s?.tabs?.current).toBe(1);
    expect(labels(s)).toEqual([">✔Allow unsandboxed fallback", "  Strict sandbox mode"]);
    expect(s?.after.join(" ")).toMatch(/Strict sandbox mode: All commands invoked by the model must run in the sandbox/);
  });

  it("Config while the sandbox is off", () => {
    const s = parseDialogTui(screen("sandbox-config-off"));
    expect(s?.tabs?.current).toBe(2);
    expect(s?.body).toEqual(["Sandbox is not enabled"]);
  });

  it("Config with the sandbox on, taller than the pane: read with the scrollback, read only", () => {
    const all = screen("sandbox-config-on");
    const viewport = all.slice(-50);
    const back = all.slice(0, -50);
    expect(parseDialogTui(viewport)).toBeNull(); // its tab row is in the scrollback
    const s = parseDialogTui(viewport, () => back);
    expect(s?.tabs?.current).toBe(2);
    expect(s?.options).toEqual([]);
    expect(s?.body[0]).toMatch(/^Excluded commands:\s+none$/);
    expect(s?.body.some((l) => /^Writes denied:/.test(l))).toBe(true);
  });
});

describe("B797 - /sandbox's Config in a pane, its footer below the screen", () => {
  it("is the same tabbed card, read only, Config drawn", () => {
    const s = parseDialogTui(screen("sandbox-config-on-pane"));
    expect(s?.title).toBe("Sandbox");
    expect(s?.tabs).toEqual({ titles: ["Mode", "Overrides", "Config"], current: 2 });
    expect(s?.options).toEqual([]);
    expect(s?.body[0]).toMatch(/^Excluded commands:\s+none$/);
    expect(s?.tabFocus).toBe(true);
  });
  it("a screen whose last row is the prompt box is no clipped panel", () => {
    const rows = screen("sandbox-config-on-pane");
    expect(parseDialogTui([...rows.slice(0, -3), "─".repeat(60), "❯ ", "─".repeat(60)])).toBeNull();
  });
});

describe("B797 - /sandbox's keys", () => {
  it("a choice from the tab row: ↓ into the list, the move, Enter - each a write of its own", () => {
    expect(dialogTabbedSelectPlan(-2, true)).toEqual([
      { keys: "\x1b[B", delayMs: 0 },
      { keys: "\x1b[A\x1b[A", delayMs: 150 },
      { keys: "\r", delayMs: 150 },
    ]);
    expect(dialogTabbedSelectPlan(0, false)).toEqual([{ keys: "\r", delayMs: 0 }]);
  });
  it("a tab: ←/→ by its distance", () => {
    expect(dialogTabPlan(2)).toEqual([{ keys: "\x1b[C\x1b[C", delayMs: 0 }]);
    expect(dialogTabPlan(-1)).toEqual([{ keys: "\x1b[D", delayMs: 0 }]);
    expect(dialogTabPlan(0)).toEqual([]);
  });
});

describe("B797 - /access", () => {
  it("in a Mizar pane (the rule above it is ▔): the same panel", () => {
    const s = parseDialogTui(screen("access-panel-pane"));
    expect(s?.title).toBe("Your programs");
    expect(s?.body).toEqual(["No programs to show", "If you expected a program, ask your admin."]);
  });

  it("is an info panel: its rows and Close", () => {
    const s = parseDialogTui(screen("access-panel"));
    expect(s?.title).toBe("Your programs");
    expect(s?.body).toEqual(["No programs to show", "If you expected a program, ask your admin."]);
    expect(s?.options).toEqual([]);
    expect(s?.tabs).toBeUndefined();
  });
});
