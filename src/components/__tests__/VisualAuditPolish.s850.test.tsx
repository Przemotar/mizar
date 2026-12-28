// @vitest-environment jsdom
//
// Visual-consistency audit s850 (results/2026-09-23-launcher-visual-audit-s850/FINDINGS.md):
// M4 one Kbd with the platform modifier, M8 text contrast, M10 one badge + asks first.
// FAILS BEFORE: `formatShortcut` / `Kbd` did not exist and the Settings tooltip said "Cmd+," on
// Windows; the value classes painted text with the emerald/amber/red FILLS (2.6-3.7:1 on light);
// a RUNNING row carried opacity 0.6; ASKS YOU and NEEDS YOU were two badge variants; the top-bar
// chip ignored an open question and named the oldest finished session instead.

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Kbd } from "../ui/Kbd";
import { formatShortcut } from "@/lib/platform-keys";
import { waitingTabs } from "@/lib/attention";
import type { PaneActivity } from "@/stores/paneActivityStore";
import { appCss } from "@/__tests__/helpers/app-css";

afterEach(cleanup);

const src = join(__dirname, "..", "..");
const styles = appCss();
const shell = appCss();

function rule(css: string, selector: string): string {
  const i = css.indexOf(`${selector} {`);
  expect(i, selector).toBeGreaterThanOrEqual(0);
  return css.slice(i, css.indexOf("}", i));
}

describe("M4: one Kbd, platform modifier", () => {
  it("spells Mod as Ctrl+ on Windows and as glyphs on macOS", () => {
    expect(formatShortcut("Mod+Shift+F", false)).toBe("Ctrl+Shift+F");
    expect(formatShortcut("Mod+,", false)).toBe("Ctrl+,");
    // B356: Apple's modifier order (⌃ ⌥ ⇧ ⌘).
    expect(formatShortcut("Mod+Shift+F", true)).toBe("⇧⌘F");
    expect(formatShortcut(["Ctrl", "K"], true)).toBe("⌘K");
    expect(formatShortcut("Mod++", false)).toBe("Ctrl++");
    expect(formatShortcut("Esc", false)).toBe("Esc");
  });

  it("renders the lc-kbd chip, right-aligned when asked", () => {
    const { container } = render(<Kbd keys="Esc" end />);
    const kbd = container.querySelector("kbd")!;
    expect(kbd.className).toBe("lc-kbd lc-kbd--end");
    expect(rule(shell, ".lc-kbd--end")).toMatch(/margin-left:\s*auto/);
    expect(rule(shell, ".lc-kbd")).toMatch(/font-size:\s*11px/);
  });

  it("no chrome string hard-codes Cmd", () => {
    for (const f of ["components/top-bar/AppBar.tsx", "components/shell/ShellChrome.tsx", "components/command-palette/ShortcutsHelp.tsx"]) {
      expect(readFileSync(join(src, f), "utf8"), f).not.toMatch(/Cmd\+,|Cmd replaces/);
    }
  });
});

describe("M8: text shades clear AA", () => {
  it("value classes and the pills use the --fg-* text shades, not the fills", () => {
    expect(rule(styles, ".v-green")).toContain("var(--fg-ok)");
    expect(rule(styles, ".v-yellow")).toContain("var(--fg-warn)");
    expect(rule(styles, ".v-red")).toContain("var(--fg-danger)");
    expect(styles).not.toMatch(/var\(--(ok|warn|err),/);
  });

  it("both themes declare every text shade", () => {
    const tokens = readFileSync(join(src, "theme", "tokens.css"), "utf8"); // B191: the theme blocks
    const dark = rule(tokens, ".dark");
    const light = rule(tokens, ":root:not(.dark)");
    for (const t of ["--accent-text", "--fg-ok", "--fg-warn", "--fg-danger", "--fg-thinking"]) {
      expect(dark, t).toContain(`${t}:`);
      expect(light, t).toContain(`${t}:`);
    }
  });

  it("a RUNNING row is not dimmed by opacity, and RUNNING wears the ok text shade", () => {
    expect(rule(shell, ".lc-resume-row:disabled")).not.toMatch(/opacity/);
    expect(rule(shell, ".lc-resume-row .live")).toContain("var(--fg-ok)");
  });
});

/** Every source file the UI is drawn from (tests and the xterm option file excluded). */
function uiSources(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "__tests__") walk(p);
      } else if (/\.(tsx|css)$/.test(e.name) && !/\.test\./.test(e.name) && e.name !== "RawTerminal.tsx") {
        out.push({ file: p.slice(src.length + 1), text: readFileSync(p, "utf8") });
      }
    }
  };
  walk(src);
  return out;
}

describe("M5 + M6: type scale and font tokens", () => {
  it("no UI text is set below the 11 px floor", () => {
    const low = /fontSize: ?(?:[5-9]|10)(?:\.5)?(?![\d.])|font-size: ?(?:[5-9]|10)(?:\.5)?px|text-\[(?:[5-9]|10)px\]/;
    // the two letters of a sign or of the account are a mark, not text: the name stands beside them
    const marks = /^[^{}\n]*(?:-sign|lc-avatar)[^{}\n]*\{[^}]*\}/gm;
    const hits = uiSources().filter((s) => low.test(s.text.replace(marks, ""))).map((s) => s.file);
    expect(hits).toEqual([]);
  });

  it("fonts come from --font-body / --font-mono, never a hard-coded family", () => {
    const literal = /var\(--font-(?:body|mono),|["'](?:Inter|'?JetBrains Mono Variable)[^"']*,/;
    const hits = uiSources().filter((s) => literal.test(s.text)).map((s) => s.file);
    expect(hits).toEqual([]);
  });

  it("one dialog-title class, 14 px / 590", () => {
    const r = rule(shell, ".lc-dialog-title");
    expect(r).toMatch(/font-size:\s*14px/);
    expect(r).toMatch(/font-weight:\s*590/);
    // M14 (s850): the dialogs render the one DialogHeader, which owns the title class.
    expect(readFileSync(join(src, "components/ui/DialogHeader.tsx"), "utf8")).toContain('className="lc-dialog-title');
    for (const f of ["components/command-palette/ShortcutsHelp.tsx", "components/settings/SettingsDialog.tsx", "components/modals/ReportDialog.tsx"]) {
      expect(readFileSync(join(src, f), "utf8"), f).toContain("<DialogHeader");
    }
  });
});

describe("M10: one badge, asks first", () => {
  it("a session with an open question heads the waiting list, before an older finished one", () => {
    const act = (end: number): PaneActivity =>
      ({ lastEndTurnTs: end, lastActivityTs: end, lastUserInputTs: 0 }) as unknown as PaneActivity;
    const tabs = [
      { tabId: "api", status: "ready" as const, label: "api" },
      { tabId: "docs", status: "ready" as const, label: "docs" },
      { tabId: "web", status: "ready" as const, label: "web" },
    ];
    const byTab = { api: act(100), docs: act(0), web: act(0) };
    const waiting = waitingTabs(tabs, byTab, null, { docs: true });
    expect(waiting.map((w) => w.tabId)).toEqual(["docs", "api"]);
    expect(waiting[0]!.asks).toBe(true);
    // without the flag the old order stands (finished sessions only)
    expect(waitingTabs(tabs, byTab, null).map((w) => w.tabId)).toEqual(["api"]);
  });
});
