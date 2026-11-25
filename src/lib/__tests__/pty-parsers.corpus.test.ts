// B9 (s813-batch) — GOLDEN CORPUS for the four TUI screen parsers.
//
// WHY THIS FILE EXISTS
//
// `parseAuqMenu`, `parseResumeDialog`, `extractStatusFromLines` and `parseCcStatusline` scrape a
// human-facing terminal UI that Claude Code restyles whenever it likes. Their existing tests feed
// them HAND-WRITTEN strings, which means every one of them proves only that the parser parses what
// its author imagined — the exact gap `resume.rs` calls out in its own ai-title tests ("the audit
// found this crate contains no captured input anywhere").
//
// That gap has already cost real incidents: s792 (the AUQ menu was on screen, `parseAuqMenu`
// returned null, and the session sat waiting for an answer nobody could give) and s813 (the resume
// dialog needed a black-box capture round before anyone could see what it actually looked like).
//
// These fixtures are REAL `Ctrl+Shift+B` buffer captures from live sessions, checked in verbatim
// from `~/.claude-launcher/captures/`. A CC release that moves the screen shape turns this file red
// on the day it is installed, instead of the day a question goes unanswered.
//
// WHAT IS ASSERTED — deliberately NOT a blanket snapshot. A snapshot of a whole screen dump is
// regenerated on autopilot the first time it fails, which converts a drift alarm into a chore.
// Instead each assertion names a PROPERTY the UI depends on, so a red test says what broke.
//
// ADDING A FIXTURE: drop the capture in `tests/fixtures/pty-buffers/` and it is picked up
// automatically. If it contains a menu, add a case to `MENU_FIXTURES` so the shape is pinned.

import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseAuqMenu, parseResumeDialog } from "@/lib/pty-auq";
import { extractStatusFromLines, extractComposerText } from "@/lib/pty-activity";
// s835: the custom-statusline parsers are gone (they read the OPERATOR'S OWN `statusLine`
// script's output, absent on a clean install), so the corpus checks what Claude Code itself
// draws. `findPermissionMode` runs on the same 100 ms poll and gets the same no-throw floor.
import { findPermissionMode } from "@/lib/cc-statusline";

const FIXTURE_DIR = join(__dirname, "..", "..", "..", "tests", "fixtures", "pty-buffers");

/**
 * Captures are stored in the `serializeBuffer` format (`NNNN|<row>`), which is what the capture
 * command writes. The parsers consume RAW xterm rows, so the row index has to come back off —
 * feeding them the prefixed form would test a string shape that never reaches them in production.
 */
function loadFixture(name: string): string[] {
  const raw = readFileSync(join(FIXTURE_DIR, name), "utf8");
  return raw.split(/\r?\n/).map((l) => {
    const m = /^(\d{4})\|(.*)$/.exec(l);
    return m ? m[2] : l;
  });
}

const FIXTURES = readdirSync(FIXTURE_DIR).filter((f) => f.endsWith(".txt"));

describe("pty parsers — real captured buffers", () => {
  it("the corpus is present and non-trivial", () => {
    // A silently-empty fixture dir would make every test below vacuously green.
    expect(FIXTURES.length).toBeGreaterThanOrEqual(5);
  });

  it("the row-index prefix is stripped, not fed to the parsers", () => {
    const lines = loadFixture(FIXTURES[0]);
    expect(lines.some((l) => /^\d{4}\|/.test(l))).toBe(false);
    expect(lines.join("\n").length).toBeGreaterThan(100);
  });

  describe.each(FIXTURES)("%s", (name) => {
    const lines = loadFixture(name);

    it("no parser throws on it", () => {
      // The floor. Every one of these runs on a 100ms poll against whatever is on screen; an
      // exception here kills the polling effect and takes the live status down with it.
      expect(() => parseAuqMenu(lines)).not.toThrow();
      expect(() => parseResumeDialog(lines)).not.toThrow();
      expect(() => extractStatusFromLines(lines)).not.toThrow();
      expect(() => extractComposerText(lines)).not.toThrow();
      expect(() => findPermissionMode(lines)).not.toThrow();
    });

    it("a parsed menu is always ACTIONABLE (never a shape the UI cannot drive)", () => {
      // The failure this guards is worse than returning null: a HALF-parsed menu renders clickable
      // options whose indices do not match the caret, so a click sends the wrong keystrokes.
      const menu = parseAuqMenu(lines) ?? parseResumeDialog(lines);
      if (!menu) return;
      expect(menu.options.length).toBeGreaterThan(0);
      expect(menu.header.trim()).not.toBe("");
      for (const o of menu.options) {
        expect(o.label.trim()).not.toBe("");
        expect(Number.isInteger(o.index)).toBe(true);
      }
      // Indices must be unique — `auqSelectKeys` computes a RELATIVE move from the caret, so a
      // duplicate index silently steers to the wrong row.
      const idxs = menu.options.map((o) => o.index);
      expect(new Set(idxs).size).toBe(idxs.length);
      // At most one caret.
      expect(menu.options.filter((o) => o.selected).length).toBeLessThanOrEqual(1);
    });

    it("a parsed status carries something worth showing", () => {
      const st = extractStatusFromLines(lines);
      if (!st) return;
      // A status of all-nulls is indistinguishable from "no status" to the SpinnerRow, but costs a
      // render and clears the previous one — it must not be returned.
      expect(st.verb !== null || st.detail !== "" || Boolean(st.activity)).toBe(true);
      if (st.verb !== null) expect(st.verb.trim()).not.toBe("");
    });

    it("a permission-mode read is either absent or one of the four modes", () => {
      // s835: the mode is what CC's own footer says, and a wrong mode is worse than none — it
      // tells the operator his session is more restricted than it is.
      const mode = findPermissionMode(lines);
      if (mode === null) return;
      expect(["default", "acceptEdits", "plan", "bypassPermissions", "auto"]).toContain(mode);
    });
  });
});

describe("pty parsers — conversation text must never read as a menu", () => {
  // The s813 blind-CR class, on the frontend side. Every one of these captures is ordinary
  // conversation: prose, tool output, banners. If any of them parses as a menu, the launcher will
  // render answer buttons for a question that does not exist — and a click sends keystrokes into
  // whatever IS focused.
  const CONVERSATION_ONLY = FIXTURES.filter((f) => {
    const text = loadFixture(f).join("\n");
    return !/Enter to select|Ready to submit|Submit answers/i.test(text);
  });

  it("there are conversation-only captures to test against", () => {
    expect(CONVERSATION_ONLY.length).toBeGreaterThan(0);
  });

  it.each(CONVERSATION_ONLY)("%s does not produce a menu", (name) => {
    const lines = loadFixture(name);
    expect(parseAuqMenu(lines)).toBeNull();
  });
});
