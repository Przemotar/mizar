// T1728 (s829) — the parser-drift gate. Read `tui-drift.ts`'s header first: it says what each half
// asks and, more importantly, what a missing binary anchor does NOT prove.
//
// Two halves, split by cost exactly as `src/__tests__/cc-drift.test.ts` splits its own:
//   * ALWAYS — recognition + fixture provenance. Hermetic, milliseconds, green on a fresh clone.
//   * OPT-IN (`CC_TUI_DRIFT_BIN=1`) — the anchors against the installed `claude` bundle and, when
//     it is on disk, against the binary that drew each fixture. `e2e/tui-drift-smoke.mjs` turns it
//     on; `pnpm test` leaves it off and the test below SAYS so rather than implying coverage.
//
// No live `claude` session is spawned by either half. The wording lives in the shipped executable
// and in the captures already in this repo, and a spawn costs the owner quota.

import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { parseLoginScreen } from "@/lib/cc-login";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  classifyAnchor,
  compareCcVersions,
  createNeedleScanner,
  fixtureAge,
  MIN_ANCHOR_LENGTH,
  parseFixtureFile,
  type TuiFixture,
} from "./tui-drift";
import { parseAgentsStrip, looksLikeBackgroundDialog } from "./pty-agents";
import { composerContent, extractCompactProgress } from "./pty-activity";
import { parseCcQueue } from "./pty-queue";
import { heldQuestionFromScreen, parseAuqMenu, parseMcpServerDialog, parseResumeDialog, parseSubagentScopeConfirm, parseTrustDialog, stripQuoteBar } from "./pty-auq";
// s835: the `statusline` surface left this gate with its parser. That row was drawn by the
// OPERATOR'S OWN `statusLine` script — its own fixture header said so ("anchors: none — this
// row is drawn by the USER'S statusLine script, not by Claude Code"), which is exactly why it
// could not be anchored against the binary and exactly why it had no business deciding what a
// stranger's launcher shows. The fixture is deleted too; an unchecked capture fails the
// integrity test below by design.
import { findPermissionMode } from "./cc-statusline";
import { extractLiveReply } from "./pty-reply";
import { parseUsageLimitBanner } from "./cc-usage-limit";
import { parsePluginTui } from "./pty-plugin-tui";
import { parseUsageTui } from "./pty-usage-tui";
import { parseDialogTui } from "./pty-dialog-tui";
import { parseMcpElicitation } from "./pty-mcp-elicitation";
import { parseFirstRunScreen } from "./pty-first-run";
import { parseRewindList } from "./rewind";
import { parseFeedbackTui } from "./pty-feedback-tui";
import { parseSessionSurvey } from "./pty-survey";

// T1770 F18 (worker s846): `new URL(import.meta.url).pathname` carries a leading slash on Windows
// (`/C:/repo/...`), so every path built from it came out with a doubled drive letter and this file
// failed to LOAD (ENOENT, 0 tests) in a Windows worktree while the rest of the suite passed.
// `fileURLToPath` is the one conversion that is correct on both platforms.
const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = join(HERE, "tui-fixtures");

/** Every fixture in a directory, sorted by surface so reports are stable. */
function loadFixtures(dir: string): TuiFixture[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".txt"))
    .map((f) => parseFixtureFile(readFileSync(join(dir, f), "utf8"), f))
    .sort((a, b) => a.surface.localeCompare(b.surface));
}

/** The fs half of the anchor search: 8 MB latin1 chunks into the pure scanner. */
function findInBinary(path: string, needles: readonly string[]): Map<string, boolean> {
  const scanner = createNeedleScanner(needles);
  if (needles.length === 0) return scanner.result();
  const CHUNK = 8 * 1024 * 1024;
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const buf = Buffer.allocUnsafe(CHUNK);
    let pos = 0;
    while (pos < size) {
      const read = readSync(fd, buf, 0, CHUNK, pos);
      if (read <= 0) break;
      if (scanner.feed(buf.toString("latin1", 0, read))) break;
      pos += read;
    }
  } finally {
    closeSync(fd);
  }
  return scanner.result();
}

/**
 * One expectation per surface: does the parser still RECOGNISE this screen, and recognise it as
 * the right thing? A fixture with no entry here fails the integrity test below — an unchecked
 * capture is decoration, and decoration is what let the AUQ parser rot.
 */
const SURFACE_EXPECTATIONS: Record<string, (f: TuiFixture) => void> = {
  // B851 (cc-update 2.1.352 / 2.1.353): the key rows changed case, order and words (cc-key-hints reads
  // them), questions open with `Ask`, the chat row is gone, the review step is a row per question.
  "auq-single-2-1-352": (f) => {
    const m = parseAuqMenu(f.lines)!;
    expect(m).toMatchObject({ header: "Which fruit?", topic: "Fruit", multiSelect: false });
    expect(m.options.map((o) => o.label)).toEqual(["Apple", "Pear", "Type something else"]);
  },
  "auq-multi-question-2-1-352": (f) => {
    const m = parseAuqMenu(f.lines)!;
    expect(m).toMatchObject({ header: "Which fruit?", tabTitles: ["Fruit", "Toppings"] });
    expect(m.options[0]).toMatchObject({ label: "Apple", desc: "red", selected: true });
  },
  "auq-multiselect-2-1-352": (f) => {
    const m = parseAuqMenu(f.lines)!;
    expect(m).toMatchObject({ header: "Which toppings?", tabTitles: ["Fruit", "Toppings"], multiSelect: true, buttonRow: true });
    expect(m.options.map((o) => [o.label, o.checked, o.desc])).toEqual([["Nuts", false, "crunchy"], ["Cream", false, "soft"], ["Type something else", false, undefined]]);
    expect(parseDialogTui(f.lines), "the question was read as a Space-toggle dialog").toBeNull();
  },
  "auq-ms-typed-text-2-1-352": (f) => {
    expect(parseAuqMenu(f.lines)!.options[2]).toMatchObject({ label: "mint", checked: true, selected: true });
  },
  "auq-ms-caret-on-submit-2-1-352": (f) => {
    const m = parseAuqMenu(f.lines)!;
    expect(m.buttonRow).toBe(true);
    expect(m.options.some((o) => o.selected)).toBe(false);
  },
  "auq-ss-typed-text-2-1-352": (f) => {
    expect(parseAuqMenu(f.lines)!.options[2]).toMatchObject({ label: "mango", selected: true });
  },
  "auq-review-2-1-352": (f) => {
    const m = parseAuqMenu(f.lines)!;
    expect(m.options.map((o) => o.label)).toEqual(["Submit answers", "Cancel"]);
    expect(m.review).toEqual([{ question: "Fruit", answer: "Apple · Note: mango" }, { question: "Toppings", answer: "Nuts, mint" }]);
  },
  "auq-ms-single-2-1-352": (f) => {
    expect(parseAuqMenu(f.lines)).toMatchObject({ header: "Which toppings?", topic: "Toppings", tabTitles: null, multiSelect: true, buttonRow: true });
    expect(parseDialogTui(f.lines)).toBeNull();
  },
  "auq-ms-single-on-submit-2-1-352": (f) => {
    const m = parseAuqMenu(f.lines)!;
    expect([m.buttonRow, m.options.some((o) => o.selected), m.options[0]!.checked]).toEqual([true, false, true]);
  },
  "permission-write-2-1-352": (f) => {
    expect(parseAuqMenu(f.lines)).toMatchObject({ source: "permission", permission: { tool: "Create file", command: "notes.txt", amend: true }, preamble: "1 alpha\n2 beta", excerptWhole: true });
  },
  "permission-edit-2-1-352": (f) => {
    expect(parseAuqMenu(f.lines)).toMatchObject({ source: "permission", permission: { tool: "Edit file", command: "notes.txt" }, preamble: "1 -alpha\n1 +gamma\n2  beta" });
  },
  "web-search-permission-2-1-352": (f) => {
    expect(parseAuqMenu(f.lines)!.permission).toMatchObject({ tool: "Tool use", command: 'Web Search("tauri release notes")', description: "Claude wants to search the web for: tauri release notes" });
  },
  "login-method-2-1-352": (f) => {
    expect(parseLoginScreen(f.lines)!.options.map((o) => o.label)).toEqual(["Claude account with subscription", "Anthropic Console account", "3rd-party platform"]);
  },
  "feedback-new-2-1-352": (f) => {
    expect(parseFeedbackTui(f.lines)).toEqual({ kind: "new", typed: "" });
  },
  "changelog-list-2-1-352": (f) => {
    const d = parseDialogTui(f.lines)!;
    expect(d.title).toBe("Changelog");
    expect(d.options.map((o) => o.label.split(/\s{2,}/)[0]).slice(0, 10)).toEqual(["2.1.353", "Everything new", "2.1.352", "2.1.351", "2.1.350", "2.1.349", "2.1.348", "2.1.347", "2.1.346", "2.1.345"]);
    expect(d.options.map((o) => o.pos)).toEqual(d.options.map((_, i) => i));
    expect(d.options[1]!.selected).toBe(true);
  },
  "changelog-version-2-1-352": (f) => {
    const d = parseDialogTui(f.lines)!;
    expect([d.title, d.options.length, d.enterLabel]).toEqual(["Changelog", 0, undefined]);
    expect(d.body.slice(0, 2).map((l) => l.trim())).toEqual(["2.1.352", "Features"]);
  },
  "notifications-2-1-352": (f) => {
    expect(parseDialogTui(f.lines)).toMatchObject({ title: "Notifications", body: ["No notifications"], options: [], footer: "s to open settings · esc to close" });
  },
  "permission-bash-2-1-352": (f) => {
    const m = parseAuqMenu(f.lines)!;
    expect(m.source).toBe("permission");
    expect(m.permission).toMatchObject({ tool: "Bash command", command: "echo probe > probe-note.txt", description: 'Write "probe" into probe-note.txt in the working directory', amend: true });
    expect(m.options.map((o) => o.label)).toEqual(["Yes", "Yes, and always allow access to C:\\work\\demo from this project", "Yes, and switch to auto mode", "No"]);
    expect(m.options[3]!.desc).toBeUndefined();
  },
  "plan-approval-2-1-352": (f) => {
    const m = parseAuqMenu(f.lines)!;
    expect(m.options.map((o) => [o.label, o.desc])).toEqual([["Yes, and use auto mode", undefined], ["Yes, manually approve edits", undefined], ["Tell Claude what to change", undefined]]);
  },
  "confirm-switch-model-2-1-352": (f) => {
    const m = parseAuqMenu(f.lines)!;
    expect(m.header).toBe("Switch model?");
    expect(m.options.map((o) => [o.label, o.desc])).toEqual([["Yes, switch to Sonnet 5.5", undefined], ["No, go back", undefined]]);
  },
  "rewind-list-2-1-352": (f) => {
    expect(parseRewindList(f.lines)).toEqual([
      { text: "Reply with the single word ok.", detail: "No code changes", selected: false, current: false },
      { text: "(current)", detail: null, selected: true, current: true },
    ]);
  },
  // 2.1.353 asks in one line, names the folder under it and gives one warning
  "trust-dialog-2-1-353": (f) => {
    const m = parseTrustDialog(f.lines)!;
    expect(m.source).toBe("trust-dialog");
    expect(m.header).toBe("Claude Code asks: trust this folder? C:\\work\\demo");
    expect(m.preamble).toMatch(/^Files here can run code without asking\. Learn more: https:\/\/code\.claude\.com\//);
    expect(m.options.map((o) => [o.label, o.selected])).toEqual([["No, exit", true], ["Yes, I trust this folder", false]]);
  },
  "first-run-notes-2-1-353": (f) => {
    const m = parseFirstRunScreen(f.lines)!;
    expect(m).toMatchObject({ source: "first-run", options: [{ label: "Continue", selected: true }] });
    expect(m.preamble!.split("\n")).toEqual([
      "1. Claude can make mistakes. You're responsible for Claude's actions and should always review them, especially when running code.",
      "2. Due to prompt injection risks, only use it with code you trust",
      "Learn more: https://code.claude.com/docs/en/security",
    ]);
  },
  "first-run-theme-2-1-353": (f) => {
    const m = parseFirstRunScreen(f.lines)!;
    expect(m).toMatchObject({ source: "first-run", header: "How should Claude Code's own terminal look?" });
    expect(m.options.map((o) => o.label).slice(0, 3)).toEqual(["Auto (match terminal)", "Dark mode", "Light mode"]);
    expect(m.options.map((o) => o.selected)).toEqual([true, false, false, false, false, false, false]);
    expect(parseDialogTui(f.lines)).toBeNull();
  },
  "first-run-login-2-1-353": (f) => {
    expect(parseFirstRunScreen(f.lines)?.header).toMatch(/Select login method:/);
    expect(parseLoginScreen(f.lines)).toBeNull();
  },
  // T1778 (s847) — Claude Code's `/plugin` TUI. Recognising it means the launcher can draw its
  // own card for it; not recognising it is the owner's F26, where the pane said "a command the
  // launcher has no UI of its own for" and the whole menu sat invisible in the terminal.
  // B68 (2026-10-06): the same overlay on 2.1.291 - a marketplace filter row is new under the search box.
  "plugin-tui-2-1-291": (f) => {
    const s = parsePluginTui(f.lines);
    expect(s, "the 2.1.291 /plugin TUI is no longer recognised").not.toBeNull();
    expect(s!.tabs.map((t) => t.title)).toEqual(["Discover", "Installed", "Marketplaces", "Errors", "Stats"]);
    expect(s!.heading).toBe("Discover plugins (1/3265)");
    expect(s!.rows.map((r) => r.label.split(" · ")[0])).toEqual([
      "frontend-design",
      "Superpowers",
      "code-review",
      "context7",
      "skill-creator",
    ]);
    expect(s!.rows[0]!.selected).toBe(true);
    expect(s!.rows.map((r) => r.label).join(" ")).not.toMatch(/ctrl\+s|filter by marketplace|more below/);
  },
  // B250 B7 (2026-10-19): the same overlay on 2.1.303 - a 4-digit count, the filter on one row, and the
  // previous command's answer rows above it on the screen.
  // B585 (9): 2.1.329's loading frame (no rows, `Esc to close`) is the card already.
  "plugin-tui-loading-2-1-329": (f) => {
    const s = parsePluginTui(f.lines);
    expect(s, "the 2.1.329 /plugin loading frame is no longer recognised").not.toBeNull();
    expect(s!.loading).toBe("Loading plugins…");
    expect(s!.rows).toEqual([]);
  },
  "plugin-tui-2-1-303": (f) => {
    const s = parsePluginTui(f.lines);
    expect(s, "the 2.1.303 /plugin TUI is no longer recognised").not.toBeNull();
    expect(s!.heading).toBe("Discover plugins (1/3703)");
    expect(s!.rows.map((r) => r.label.split(" · ")[0])).toEqual([
      "frontend-design",
      "Superpowers",
      "code-review",
      "context7",
      "skill-creator",
    ]);
    expect(s!.rows[0]!.selected).toBe(true);
    expect(s!.rows.map((r) => r.label).join(" ")).not.toMatch(/unknown skill|ctrl\+s|more below/);
  },
  "plugin-tui": (f) => {
    const s = parsePluginTui(f.lines);
    expect(s, "the /plugin TUI is no longer recognised").not.toBeNull();
    expect(s!.tabs.map((t) => t.title)).toEqual([
      "Discover",
      "Installed",
      "Marketplaces",
      "Errors",
      "Stats",
    ]);
    expect(s!.heading).toBe("Discover plugins (1/312)");
    expect(s!.rows.length).toBeGreaterThanOrEqual(5);
    expect(s!.rows[0]!.selected, "the caret row is the card's aim point").toBe(true);
  },
  // T1794 (s847 batch-8) — Claude Code's /usage report. Recognising it is what keeps the card up;
  // not recognising it puts the launcher back to opening the raw terminal, which the owner ruled
  // out for a CC-owned screen (s847 08:59).
  "usage-tui": (f) => {
    const s = parseUsageTui(f.lines);
    expect(s, "the /usage report is no longer recognised").not.toBeNull();
    expect(s!.tables.map((t) => t.title)).toEqual(["Skills", "Subagents", "MCP servers"]);
    expect(s!.insights.length).toBeGreaterThanOrEqual(4);
    expect(s!.period).toBe("24h");
  },
  // B250 B3 (2026-10-19): 2.1.303 draws no period switch while the per-model breakdown scans or is
  // rate-limited; the card must still come, from the tab row and the limit bars.
  // B572: 2.1.329 closes the report with "Esc to close" (was "Esc to cancel").
  "usage-tui-ratelimited-2-1-329": (f) => {
    const s = parseUsageTui(f.lines);
    expect(s, "the 2.1.329 /usage report (Esc to close) is not recognised").not.toBeNull();
    expect(s!.limits.map((l) => [l.label, l.used])).toEqual([["Current week (all models)", "62%"]]);
    expect(s!.notes.join(" ")).toMatch(/rate limited/);
    expect(s!.retry).toBe(true);
  },
  // B585 (19): /cost on 2.1.329 draws the Session block first, under its heading.
  "cost-tui-session-first-2-1-329": (f) => {
    const s = parseUsageTui(f.lines);
    expect(s, "the 2.1.329 /cost report is not recognised").not.toBeNull();
    expect(s!.statsFirst).toBe(true);
    expect(s!.statsTitle).toBe("Session");
  },
  "usage-tui-ratelimited-2-1-303": (f) => {
    const s = parseUsageTui(f.lines);
    expect(s, "the 2.1.303 /usage report (breakdown unavailable) is not recognised").not.toBeNull();
    expect(s!.limits.map((l) => [l.label, l.used])).toEqual([
      ["Current session", "34%"],
      ["Current week (all models)", "50%"],
    ]);
    expect(s!.notes.join(" ")).toMatch(/rate limited/);
    expect(s!.periodSwitch).toBe(false);
    expect(s!.retry).toBe(true);
  },
  // B278 P2 (2026-10-22): the full 2.1.308 report is taller than the screen; its Esc hint is below
  // the fold, and the card must still come (from the tab row and the limit bars).
  "usage-tui-full-2-1-308": (f) => {
    const s = parseUsageTui(f.lines);
    expect(s, "the full 2.1.308 /usage report (no Esc hint on screen) is not recognised").not.toBeNull();
    expect(s!.limits.map((l) => l.label)).toEqual(["Current session", "Current week (all models)"]);
    expect(s!.tables.map((t) => t.title)).toEqual(["Skills", "Subagents", "Plugins", "MCP servers"]);
    expect(s!.periodSwitch).toBe(true);
  },
  // B315 (Mac QA run 2026-10-23, CC 2.1.309): a wrapped "contributing" row is one row, long skill
  // names are kept whole.
  "usage-tui-wrapped-row-2-1-309": (f) => {
    const s = parseUsageTui(f.lines);
    expect(s, "the /usage report with a wrapped contributing row is not recognised").not.toBeNull();
    expect(s!.insights.at(-1)!.headline).toMatch(/md in parts · up to 17k tokens, 3 times$/);
    expect(s!.tables[0]!.rows[0]!.label).toBe("/alpha-kit-session-close");
  },
  // /cost draws the SAME screen (measured twice: s827 on 2.1.263, s847 on 2.1.278). The day this
  // stops being true, this entry is the one that says so.
  "cost-tui": (f) => {
    const s = parseUsageTui(f.lines);
    expect(s, "/cost no longer draws the /usage report").not.toBeNull();
    expect(s!.tables.map((t) => t.title)).toEqual(["Skills", "Subagents", "MCP servers"]);
  },
  "auq-menu": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the AskUserQuestion menu is no longer recognised").not.toBeNull();
    expect(m!.options.map((o) => o.index)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(m!.options[0]!.selected).toBe(true);
    expect(m!.options[4]!.label).toBe("Type something.");
    expect(m!.tabTitles).toEqual(["First steps", "Inbox", "Testing"]);
  },
  // s842 obs 28 — a long assistant message and the question in ONE turn, the shape that made the
  // owner's boot look frozen. Recognising it means BOTH: the menu, and the message above it, which
  // exists nowhere else while the turn is paused (Claude Code writes no assistant record to the
  // transcript until the question is answered — measured on the audit instance and on his own
  // s842 session).
  "auq-with-assistant-message": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the AskUserQuestion menu is no longer recognised").not.toBeNull();
    expect(m!.header).toBe("Where do we start?");
    expect(m!.options.map((o) => o.label).slice(0, 4)).toEqual(["Alpha", "Beta", "Gamma", "Delta"]);
    expect(m!.pendingText, "the message above the menu is the pane's only copy").toContain(
      "Project Status Update",
    );
    expect(m!.pendingText!.length).toBeGreaterThan(1200);
  },
  // T1755 (owner scar, s843 14:24) — 14 questions back to back, one per turn. The screen the
  // SECOND one arrives on still carries Claude Code's echo of the answer to the FIRST
  // (`⏺ User answered Claude's questions:` + its `⎿` result row), directly above the new menu.
  // Recognising this screen means the new question AND none of the answered one.
  "auq-back-to-back": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the second question of a back-to-back pair is no longer recognised").not.toBeNull();
    expect(m!.header).toBe("Which colour?");
    expect(m!.options.map((o) => o.label)).toEqual(["Red", "Green", "Blue", "Type something.", "Chat about this"]);
    expect(m!.options[0]!.selected).toBe(true);
    const body = [m!.header, m!.preamble ?? "", m!.pendingText ?? ""].join("\n");
    expect(body, "the previous answer may not bleed into the new card").not.toMatch(/User answered|Which fruit/);
  },
  // s839 point 10 — the shape the owner's session hung on: several questions in one
  // AskUserQuestion call. The card must be able to say how many are waiting, so the tab titles are
  // part of recognising this screen, not decoration.
  "auq-multi-question": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the multi-question AskUserQuestion menu is no longer recognised").not.toBeNull();
    expect(m!.options.map((o) => o.index)).toEqual([1, 2, 3, 4, 5]);
    expect(m!.options[0]).toMatchObject({ label: "Write new code", selected: true });
    expect(
      m!.tabTitles,
      "without the tab titles the card cannot tell the operator that two more questions follow",
    ).toEqual(["Focus", "Autonomy", "Output"]);
  },
  // s839 obs 15 — CC's own `/compact` progress row. The three screens are one capture at three
  // moments, and they exist as separate surfaces because each pins a different fact: that the row
  // arrives WITHOUT an elapsed, that it later carries one, and that it goes away.
  "compact-progress-start": (f) => {
    const p = extractCompactProgress(f.lines);
    expect(p, "CC's compaction progress row is no longer recognised").not.toBeNull();
    expect(p!.elapsed, "CC prints no elapsed for the first ~16 s — the row must not require it").toBeNull();
    expect(p!.percent).toBe(0);
  },
  "compact-progress": (f) => {
    const p = extractCompactProgress(f.lines);
    expect(p, "CC's compaction progress row is no longer recognised").not.toBeNull();
    expect(p).toMatchObject({ label: "Compacting conversation", elapsed: "17s", percent: 17 });
  },
  "compact-done": (f) => {
    expect(
      extractCompactProgress(f.lines),
      "a finished compaction must leave no progress row behind",
    ).toBeNull();
    const screen = f.lines.join("\n");
    expect(screen).toContain("Compacted (ctrl+o to see full summary)");
    expect(screen, "the re-read file rows the post-compact card is built from").toContain("Read a.txt (2 lines)");
  },
  "auq-multiselect": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the multi-select AskUserQuestion menu is no longer recognised").not.toBeNull();
    expect(m!.multiSelect).toBe(true);
    expect(m!.options.map((o) => o.index)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(m!.options[0]).toMatchObject({ selected: true, checked: false });
  },
  "permission-prompt": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "CC's native permission prompt is no longer recognised").not.toBeNull();
    expect(m!.options.map((o) => o.index)).toEqual([1, 2, 3]);
    expect(m!.options[0]).toMatchObject({ label: "Yes", selected: true });
    expect(m!.options[2]!.desc, "the footer became option 3's description").toBeUndefined();
    expect(m!.header).toContain("Do you want to proceed?");
    // T1853: it is marked as a permission prompt and carries what is being approved.
    expect(m!.source).toBe("permission");
    expect(m!.permission).toMatchObject({
      tool: "Bash command",
      agent: null,
      command: 'echo probe > "C:/tmp/s825-probe.txt"',
      description: "Write probe marker file to specified directory",
      reason: null,
    });
  },
  "permission-dangerous-rm": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the subagent's dangerous-path permission prompt is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.options.map((o) => o.label)).toEqual(["Yes", "No"]);
    expect(m!.permission).toMatchObject({
      tool: "Bash command",
      agent: "ui-worker",
      description: "Stop my pid, restore config, copy captures, clean up",
      reason: "Dangerous rm operation on critical path: C:/demo",
    });
    expect(m!.permission!.command).toMatch(/rm -rf C:\/demo; echo demo_removed=\$\?$/);
  },
  // B55: the same prompt on 2.1.289 - description under the title, the command between two `╌`
  // rules, the reason, then the auto-deny countdown.
  "permission-dangerous-rm-2-1-289": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the 2.1.289 dangerous-path permission prompt is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.options.map((o) => o.label)).toEqual(["Yes", "No"]);
    expect(m!.permission).toMatchObject({
      tool: "Bash command",
      command: "rm -f /tmp_probe_b55.txt; echo done",
      description: "Remove file and echo done",
      reason: "Dangerous rm operation on critical path: /tmp_probe_b55.txt",
    });
    expect(m!.permission!.autoDeny).toMatch(/^Claude Code will automatically deny this request in \d+:\d\d/);
  },
  // B366: 2.1.310 draws a │ gutter on the command rows; a command taller than the terminal pushes the
  // title off the top, and what is still on screen is kept.
  "permission-dangerous-rm-long-2-1-310": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the 2.1.310 dangerous-path permission prompt is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.options.map((o) => o.label)).toEqual(["Yes", "No"]);
    expect(m!.permission).toMatchObject({ tool: "Bash command", reason: "Dangerous rm operation on critical path: /tmp_probe_b366_none" });
    expect(m!.permission!.command).not.toMatch(/│/);
    expect(m!.permission!.autoDeny).toMatch(/^Claude Code will automatically deny this request in \d+:\d\d/);
  },
  "permission-dangerous-rm-tall-2-1-310": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the 2.1.310 tall dangerous-path permission prompt is not recognised").not.toBeNull();
    expect(m!.options.map((o) => o.label)).toEqual(["Yes", "No"]);
    expect(m!.permission!.reason).toBe("Dangerous rm operation on critical path: /tmp_probe_b366_none");
    expect(m!.permission!.command!.startsWith("…\n")).toBe(true);
    expect(m!.permission!.autoDeny).toMatch(/^Claude Code will automatically deny this request in \d+:\d\d/);
  },
  "permission-subagent-rm-2-1-289": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a subagent's 2.1.289 permission prompt is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.options.map((o) => o.label)).toEqual(["Yes", "No"]);
    expect(m!.permission).toMatchObject({
      tool: "Bash command",
      agent: "general-purpose",
      command: "rm -f /tmp_probe_b55b.txt; echo done",
      description: "Remove file if it exists and echo done",
      reason: "Dangerous rm operation on critical path: /tmp_probe_b55b.txt",
      autoDeny: null,
    });
  },
  // B67 (2026-10-06): the cc-update probe on Claude Code 2.1.291. Since 2.1.286 every Bash prompt
  // puts its command between ╌ rules, not only the dangerous-rm one above.
  "permission-bash-2-1-291": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a plain 2.1.291 Bash permission prompt is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, and always allow access to C:\\work\\demo from this project",
      "No",
    ]);
    expect(m!.permission).toMatchObject({
      tool: "Bash command",
      agent: null,
      command: "echo probe > probe-note.txt",
      description: 'Write "probe" to probe-note.txt',
      reason: null,
      autoDeny: null,
    });
  },
  // B90 (2.1.295): a "Tip:" row about auto mode above the description, and a fourth option whose
  // label carries its hint after " · ".
  "permission-bash-2-1-295": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a 2.1.295 Bash permission prompt is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, and always allow access to C:\\work\\demo from this project",
      "Yes, and switch to auto mode",
      "No",
    ]);
    expect(m!.options[2]!.desc).toBe("auto mode handles these prompts for you");
    expect(m!.permission).toMatchObject({
      tool: "Bash command",
      agent: null,
      command: "echo probe > probe-note.txt",
      description: 'Write "probe" into probe-note.txt',
      reason: null,
      autoDeny: null,
    });
  },
  // cc-update 2.1.296: the prompt itself is unchanged; the running tool above it is now its
  // description under the bullet with the command on a `⎿  $` row - B123: not the live reply.
  "permission-bash-2-1-296": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a 2.1.296 Bash permission prompt is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, and always allow access to C:\\work\\demo from this project",
      "Yes, and switch to auto mode",
      "No",
    ]);
    expect(m!.permission).toMatchObject({
      tool: "Bash command",
      command: "echo probe > probe-note.txt",
      description: 'Write "probe" into probe-note.txt in the working directory',
    });
    const top = f.lines.findIndex((l) => l.startsWith("────"));
    expect(extractLiveReply(f.lines.slice(0, top))).toBeNull();
  },
  // B70: three subagents asking at once - the title row ends with the stack count.
  "permission-stacked-subagents-2-1-291": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a stacked subagent permission prompt (2.1.291) is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, and always allow access to C:\\work\\demo from this project",
      "No",
    ]);
    expect(m!.permission).toMatchObject({
      tool: "Bash command",
      agent: "general-purpose",
      stack: { index: 1, total: 3 },
      command: "echo 1 > s1.txt",
      description: 'Echo "1" to a file named s1.txt',
      reason: null,
    });
  },
  // B250 A1 (QA run, 2.1.303): a Bash prompt's footer is a bare `Esc to cancel`.
  "permission-bash-2-1-303": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a 2.1.303 Bash permission prompt is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, and always allow access to /mock/qa-run/C02 from this project",
      "Yes, and switch to auto mode",
      "No",
    ]);
    expect(m!.permission).toMatchObject({ tool: "Bash command", command: "echo one >> note-b.txt" });
  },
  // E5 (B606): a hook's 'ask' on an MCP tool, title scrolled off, reads as a permission card.
  "permission-hook-ask-mcp-2-1-331": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a hook-asked MCP permission prompt is not recognised (report 2026-11-24-1107)").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, and don't ask again for mockserver — Run Script commands in /mock/claude-projects/alpha-astro",
      "No",
    ]);
    expect(m!.options[1].selected).toBe(true);
    expect(m!.permission!.reason).toContain("Hook PreToolUse:mcp__mockserver__run_script requires confirmation");
  },
  // E1 (B644): the 2.1.331 Bash permission prompt still reads as a card, with its amend footer.
  "permission-bash-2-1-331": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a 2.1.331 Bash permission prompt is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, and always allow access to /mock/probe from this project",
      "Yes, and switch to auto mode",
      "No",
    ]);
    expect(m!.permission).toMatchObject({
      tool: "Bash command",
      command: "echo probe > probe-note.txt",
      description: "Write probe text into probe-note.txt",
      amend: true,
    });
  },
  "permission-stacked-subagents-2-1-303": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a stacked 2.1.303 permission prompt is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.options[3]).toMatchObject({ label: "No" });
    expect(m!.options[3]!.desc).toBeUndefined();
    expect(m!.permission).toMatchObject({ tool: "Bash command", agent: "general-purpose", stack: { index: 1, total: 2 } });
  },
  // 2.1.358 (seen on macOS): the title row's report hint made the asker unreadable - the card said "main session"
  "permission-stacked-subagents-2-1-358": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a stacked 2.1.358 permission prompt is not recognised").not.toBeNull();
    expect(m!.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, and always allow access to /mock/qa-run/C06 from this project",
      "Yes, and switch to auto mode",
      "No",
    ]);
    expect(m!.permission).toMatchObject({ tool: "Bash command", agent: "general-purpose", stack: { index: 1, total: 2 }, command: "echo one > one.txt" });
  },
  // B250 A12: the Edit excerpt without its `╌` rules.
  // B261 (f) (QA re-run C04 on 2.1.306): a tall Write prompt with the caret on option 2 - the title
  // and the top rule are above the screen, the footer is a bare `Esc to cancel`.
  "permission-write-tall-2-1-306": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a tall Write prompt whose title is off screen is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.permission?.tool).toBe("Create file");
    expect(m!.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session", // B585 (15): key hint gone
      "No",
    ]);
    expect(m!.options[1]!.selected).toBe(true);
    // B366 review: the cut-prompt reader must not take the excerpt for a command or the question for a reason
    // (B585 6: the command is the file the question names)
    expect(m!.permission?.command).toBe("long.txt");
    expect(m!.permission?.reason ?? null).toBeNull();
  },
  "permission-edit-2-1-303": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a 2.1.303 Edit permission prompt is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.permission?.tool).toBe("Edit file");
    expect(m!.preamble).toBe("1  one\n2 -two\n2 +TWO\n3  three\n4  four\n5  five");
  },
  // B573 (a) (audit QA C04 on 2.1.329): Claude Code's `↑ 81 more lines` under the options is chrome.
  "permission-write-tall-2-1-329": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a 2.1.329 tall Write prompt is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.permission?.tool).toBe("Create file");
    expect(m!.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session", // B585 (15): key hint gone
      "No",
    ]);
    expect(m!.options[2]!.desc).toBeUndefined();
  },
  // B573 (i) (audit QA C43 on 2.1.329): the MCP server's "About" block under the ruled call is
  // neutral text (B375), not the red-railed reason, and Claude Code's `│` rail is not part of it.
  "permission-mcp-ruled-2-1-329": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a 2.1.329 MCP tool permission prompt is not recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.permission).toMatchObject({
      tool: "Tool use",
      command: 'message: "qa echo"',
      description: "everything — Echo Tool: (MCP)",
      about: "About the everything — Echo Tool: Echoes back the input string",
      reason: null,
    });
  },
  "auq-single-2-1-291": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the one-question AskUserQuestion menu (2.1.291) is no longer recognised").not.toBeNull();
    expect(m!.options.map((o) => o.label)).toEqual(["Apple", "Pear", "Type something.", "Chat about this"]);
    expect(m!.options[0]).toMatchObject({ desc: "red", selected: true });
    expect(m!.header).toBe("Which fruit?");
    expect(m!.multiSelect).toBe(false);
  },
  // 2.1.290 gave the `/` list's selected row a ❯ pointer - the caret glyph of every menu.
  "slash-suggestions-2-1-291": (f) => {
    expect(parseAuqMenu(f.lines), "the `/` suggestion list was read as a menu").toBeNull();
  },
  // B92 (cc-update 2.1.295): the same two surfaces on the version installed 2026-10-09.
  "auq-single-2-1-295": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the one-question AskUserQuestion menu (2.1.295) is no longer recognised").not.toBeNull();
    expect(m!.options.map((o) => o.label)).toEqual(["Apple", "Pear", "Type something.", "Chat about this"]);
    expect(m!.options[0]).toMatchObject({ desc: "red", selected: true });
    expect(m!.header).toBe("Which fruit?");
    expect(m!.multiSelect).toBe(false);
  },
  // 2.1.295 opens the `/` list below the input; it is still never a menu.
  "slash-suggestions-2-1-295": (f) => {
    expect(parseAuqMenu(f.lines), "the `/` suggestion list was read as a menu").toBeNull();
  },
  // B278 (cc-update 2.1.308): the `/` list on the version installed 2026-10-22; still never a menu.
  "slash-suggestions-2-1-308": (f) => {
    expect(parseAuqMenu(f.lines), "the `/` suggestion list was read as a menu").toBeNull();
  },
  // B9 (2026-09-29): the parity sweep on Claude Code 2.1.284 - the same surfaces, drawn by the
  // version the owner runs today. The older captures above stay: they say what earlier versions drew.
  "auq-single-2-1-284": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the one-question AskUserQuestion menu (2.1.284) is no longer recognised").not.toBeNull();
    expect(m!.options.map((o) => o.index)).toEqual([1, 2, 3, 4, 5]);
    expect(m!.options[0]).toMatchObject({ label: "Apple (Recommended)", desc: "Crisp and common", selected: true });
    expect(m!.options[3]!.label).toBe("Type something.");
    expect(m!.header).toBe("Which fruit should the demo use?");
  },
  "auq-multi-question-2-1-284": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the multi-question AskUserQuestion menu (2.1.284) is no longer recognised").not.toBeNull();
    expect(m!.tabTitles).toEqual(["Colour", "Size", "Extras"]);
    expect(m!.options.map((o) => o.label)).toEqual(["Blue", "Green", "Grey", "Type something.", "Chat about this"]);
  },
  "auq-multiselect-2-1-284": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the multi-select question (2.1.284) is no longer recognised").not.toBeNull();
    expect(m!.multiSelect).toBe(true);
    expect(m!.options.slice(0, 3).map((o) => o.checked)).toEqual([true, true, false]);
    expect(m!.options[1]!.selected).toBe(true);
    expect(m!.options[3], "the Submit row under the options is chrome, not option 4's description").toMatchObject({
      label: "Type something",
    });
    expect(m!.options[3]!.desc).toBeUndefined();
  },
  // B37: a multi-select's "Type something" row is an inline field on 2.1.285 - the caret on it,
  // then typed text with no Enter, turns the row into the text, ticked.
  "auq-ms-type-something-2-1-285": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the multi-select question (2.1.285) is no longer recognised").not.toBeNull();
    expect(m!.multiSelect).toBe(true);
    expect(m!.options.map((o) => o.label).slice(0, 4)).toEqual(["Apple", "Banana", "Cherry", "Type something"]);
    expect(m!.options[3]!.selected).toBe(true);
    expect(m!.options[3]!.checked).toBe(false);
  },
  // B58 (2.1.289): on a several-question form the multi-select's button row reads `Next`; it is a
  // caret stop of its own, never the description of the row above it.
  "auq-ms-next-typed-2-1-289": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the multi-select with a Next row is not recognised").not.toBeNull();
    expect(m!.options[3]).toMatchObject({ label: "Pick yourself", checked: true, selected: true });
    expect(m!.options[3]!.desc ?? "").not.toMatch(/Next/);
  },
  "auq-ms-caret-on-next-2-1-289": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the multi-select with the caret on Next is not recognised").not.toBeNull();
    expect(m!.options.some((o) => o.selected)).toBe(false);
    expect(m!.options[3]).toMatchObject({ label: "Pick yourself", checked: true });
  },
  "auq-ms-next-advanced-2-1-289": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "question 2 after Next is not recognised").not.toBeNull();
    expect(m!.header).toBe("Which format?");
    expect(m!.multiSelect).toBe(false);
  },
  "auq-ms-typed-text-2-1-285": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the multi-select question with typed text is no longer recognised").not.toBeNull();
    expect(m!.options[3]).toMatchObject({ label: "Mango", checked: true, selected: true });
    expect(m!.options.slice(0, 3).map((o) => o.checked)).toEqual([false, false, false]);
  },
  // B42: a single-select's "Type something" row is an inline field too (2.1.287) - the caret on it
  // focuses it, typed text replaces the label, and only then may an Enter go (on the empty field
  // it cancels the whole question).
  "auq-ss-type-something-2-1-287": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the single-select question (2.1.287) is no longer recognised").not.toBeNull();
    expect(m!.multiSelect).toBe(false);
    expect(m!.options.map((o) => o.label)).toEqual(["Apple", "Pear", "Type something.", "Chat about this"]);
    expect(m!.options[2]!.selected).toBe(true);
  },
  "auq-ss-typed-text-2-1-287": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the single-select question with typed text is no longer recognised").not.toBeNull();
    expect(m!.options[2]).toMatchObject({ label: "Mango", selected: true });
  },
  // B39: a multi-select's Submit row is a caret stop of its own (2.1.287). With the caret on it the
  // question is still on screen - no option is under the caret.
  "auq-ms-caret-on-submit-2-1-287": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a multi-select with the caret on Submit is no longer recognised").not.toBeNull();
    expect(m!.multiSelect).toBe(true);
    expect(m!.options.map((o) => o.label)).toEqual(["Apple", "Pear", "Type something", "Chat about this"]);
    expect(m!.options.some((o) => o.selected)).toBe(false);
  },
  // B257: an own-text answer longer than the row - Claude Code draws the Submit row over its wrapped
  // tail (`❯    Submitworks`). The caret is on Submit, and the tail belongs to the answer.
  "auq-ms-other-wrapped-onto-submit-2-1-304": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a multi-select whose own-text answer wrapped onto Submit is no longer recognised").not.toBeNull();
    expect(m!.multiSelect).toBe(true);
    expect(m!.options).toHaveLength(6);
    expect(m!.options.some((o) => o.selected)).toBe(false);
    expect(m!.options[4]).toMatchObject({ checked: true });
    expect(m!.options[4]!.label.endsWith("we check what works")).toBe(true);
    expect(m!.options[4]!.desc).toBeUndefined();
    expect(m!.options[5]!.label).toBe("Chat about this");
  },
  "auq-ms-caret-on-chat-2-1-287": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a multi-select with the caret on Chat about this is no longer recognised").not.toBeNull();
    expect(m!.options[3]).toMatchObject({ label: "Chat about this", selected: true });
  },
  // B40: a question under a reply longer than the pane - the menu is complete in the viewport, the
  // reply's start (and its marker) is not.
  "auq-long-reply-viewport-2-1-287": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "a question under a long reply is no longer recognised").not.toBeNull();
    expect(m!.options.map((o) => o.label)).toEqual(["Apple", "Pear", "Type something.", "Chat about this"]);
    expect(m!.pendingText).toBeUndefined();
  },
  "auq-review-2-1-284": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the review screen (2.1.284) is no longer recognised").not.toBeNull();
    expect(m!.options.map((o) => o.label)).toEqual(["Submit answers", "Cancel"]);
    expect(m!.options[0]!.selected).toBe(true);
  },
  "auq-review-2-1-329": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the review screen (2.1.329) is no longer recognised").not.toBeNull();
    expect(m!.options.map((o) => o.label)).toEqual(["Submit answers", "Cancel"]);
    expect(m!.review?.length).toBe(2);
  },
  "permission-prompt-2-1-284": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the permission prompt (2.1.284) is no longer recognised").not.toBeNull();
    expect(m!.source).toBe("permission");
    expect(m!.options.map((o) => o.index)).toEqual([1, 2, 3]);
    expect(m!.options[0]).toMatchObject({ label: "Yes", selected: true });
    expect(m!.options[2]!.label).toBe("No");
    expect(m!.permission?.tool).toBe("Bash command");
    // B16: 2.1.284 no longer draws the command behind a quote bar; the description row is told
    // apart by its colour (grey, measured in the raw bytes), which the text alone does not carry.
    // Without the row colours the old reading stands (description folded into the command).
    expect(m!.permission?.command?.split("\n")[0]).toBe("echo parity > parity.txt");
    const mutedRows = f.lines.map((l) => l.trim().startsWith('Write "parity"'));
    const coloured = parseAuqMenu(f.lines, { mutedRows });
    expect(coloured!.permission).toMatchObject({
      tool: "Bash command",
      command: "echo parity > parity.txt",
      description: 'Write "parity" to parity.txt file',
    });
  },
  // B17 (owner report 2026-09-29, reproduced live on 2.1.284): the confirm route must read the real,
  // framed confirm - and must not read his own numbered message as one.
  "confirm-switch-model-2-1-284": (f) => {
    const m = parseAuqMenu(f.lines);
    expect(m, "the model-switch confirm is no longer recognised").not.toBeNull();
    expect(m!.header).toBe("Switch model?");
    expect(m!.options.map((o) => o.label)).toEqual(["Yes, switch to Sonnet 5.5", "No, go back"]);
    expect(m!.options[0]!.selected).toBe(true);
  },
  // B812: 2.1.332 frames it with a rule of U+2594 and ends it with "Enter to confirm · Esc to cancel"; the
  // rows are trimmed as the live reader trims them (the capture keeps the padding)
  // B813: /mcp's windows on 2.1.332 (a local server asking sign-in, a stdio one) are dialog cards
  "mcp-list": (f) => {
    const d = parseDialogTui(f.lines.map((l) => l.trimEnd()));
    expect(d?.title).toBe("MCP servers");
    expect(d?.options.map((o) => o.label.split(/\s{2,}/)[0])).toEqual(["✔ claude-in-chrome", "… local-tool", "⚠ needs-auth"]);
    expect(d?.body).toContain("Other MCPs");
  },
  "mcp-detail": (f) => {
    const d = parseDialogTui(f.lines.map((l) => l.trimEnd()));
    expect(d?.options.map((o) => o.label)).toEqual(["View tools", "Reconnect", "Disable in this project", "Back"]);
  },
  "mcp-detail-auth": (f) => {
    const d = parseDialogTui(f.lines.map((l) => l.trimEnd()));
    expect(d?.title).toBe("needs-auth");
    expect(d?.options.map((o) => o.label)).toEqual(["Authenticate", "Disable in this project", "Back"]);
  },
  "mcp-auth-wait": (f) => {
    const d = parseDialogTui(f.lines.map((l) => l.trimEnd()));
    expect(d?.title).toBe("Authenticate with example-server");
    expect(d?.options).toEqual([]);
    expect(d?.footer).toBe("Esc to go back");
  },
  // B850: an MCP server's own question (elicitation) is an open question: the rows as drawn, Show
  // terminal, sends held. The generic dialog reader leaves it alone, so the menu chain reaches it.
  // B847: Claude Code's first-run setup is an open question in the pane (rows as drawn, Show
  // terminal); the login method is not the /login card's (no Login title, no key row).
  "first-run-theme-2-1-332": (f) => {
    const m = parseFirstRunScreen(f.lines)!;
    expect(m).toMatchObject({ source: "first-run", multiSelect: false });
    expect(m.options.filter((o) => o.selected)).toHaveLength(1);
    expect(m.options.map((o) => o.label)).toContain("Dark mode");
    expect(parseLoginScreen(f.lines)).toBeNull();
    expect(parseDialogTui(f.lines)).toBeNull();
  },
  "first-run-login-2-1-332": (f) => {
    const m = parseFirstRunScreen(f.lines);
    expect(m, "the 2.1.332 first-run login method is no longer recognised").not.toBeNull();
    expect(m!.header.split(String.fromCharCode(10))[1]).toBe("Select login method:");
    expect(m!.header).toMatch(/3rd-party platform/);
    expect(parseLoginScreen(f.lines)).toBeNull();
    expect(parseDialogTui(f.lines)).toBeNull();
  },
  "mcp-elicitation-form-2-1-332": (f) => {
    const m = parseMcpElicitation(f.lines);
    expect(m, "the 2.1.332 MCP form question is no longer recognised").not.toBeNull();
    expect(m!.source).toBe("unreadable");
    expect(m!.header.split("\n")).toEqual([
      "MCP server “probe” requests your input",
      "Which colour do you like?",
      "❯ * Colour: ▸ not set",
      "    Note: not set",
      "  Accept    Decline",
      "Esc to cancel · ↑/↓ to navigate · Backspace to unset · → to expand",
    ]);
    expect(parseDialogTui(f.lines)).toBeNull();
    expect(parseAuqMenu(f.lines.map((l) => l.trimEnd()))).toBeNull();
  },
  "mcp-elicitation-form-expanded-2-1-332": (f) => {
    const m = parseMcpElicitation(f.lines);
    expect(m, "the expanded MCP form is no longer recognised").not.toBeNull();
    expect(m!.header).toMatch(/◯ green/);
    expect(parseDialogTui(f.lines)).toBeNull();
    expect(parseAuqMenu(f.lines.map((l) => l.trimEnd()))).toBeNull();
  },
  "mcp-elicitation-url-2-1-332": (f) => {
    const m = parseMcpElicitation(f.lines);
    expect(m, "the 2.1.332 MCP open-a-URL question is no longer recognised").not.toBeNull();
    expect(m!.header.split("\n")).toEqual([
      "MCP server “probe” wants to open a URL",
      "Sign in to the probe service to continue.",
      "https://example.com/sign-in",
      "❯ Accept    Decline",
      "Esc to cancel · ←/→ to switch",
    ]);
    expect(parseDialogTui(f.lines)).toBeNull();
    expect(parseAuqMenu(f.lines.map((l) => l.trimEnd()))).toBeNull();
  },
  "confirm-switch-model-2-1-332": (f) => {
    const m = parseAuqMenu(f.lines.map((l) => l.trimEnd()));
    expect(m, "the 2.1.332 model-switch confirm is no longer recognised").not.toBeNull();
    expect(m!.header).toBe("Switch model?");
    expect(m!.options.map((o) => [o.label, o.desc ?? ""])).toEqual([["Yes, switch to Opus 5.5", ""], ["No, go back", ""]]);
  },
  "echoed-numbered-list-2-1-284": (f) => {
    expect(parseAuqMenu(f.lines), "a numbered user message was read as a question card (B17)").toBeNull();
  },
  "resume-dialog": (f) => {
    const m = parseResumeDialog(f.lines);
    expect(m, "the resume dialog is no longer recognised — a blind CR here ran /compact in s813").not.toBeNull();
    expect(m!.options).toHaveLength(3);
    expect(m!.options[0]).toMatchObject({ label: "Resume from summary", selected: true });
  },
  "agents-strip": (f) => {
    const s = parseAgentsStrip(f.lines);
    expect(s, "the live agents strip is no longer recognised").not.toBeNull();
    expect(s!.rows).toHaveLength(2);
    expect(s!.rows[0]).toMatchObject({ type: "general-purpose", elapsed: "31s", tokens: "26.0k" });
    expect(s!.attachable).toBe(true);
    expect(s!.doneOnly).toBe(false);
  },
  // B218: 2.1.302 stops drawing `← for agents` 10 s after the session opens; the rows still read, and
  // the composer focus comes from the caret (subagent-direct), not from the hint.
  "agents-strip-no-hint": (f) => {
    const s = parseAgentsStrip(f.lines);
    expect(s, "the agents strip without the footer hint is no longer recognised").not.toBeNull();
    expect(s!.rows).toHaveLength(1);
    expect(s!.rows[0]).toMatchObject({ type: "general-purpose" });
    expect(s!.attachable).toBe(false);
    expect(s!.caret).toBeUndefined();
  },
  "agents-footer-done": (f) => {
    const s = parseAgentsStrip(f.lines);
    expect(s, "the `← N done` footer branch is no longer recognised").not.toBeNull();
    expect(s!.attachable).toBe(true);
    expect(s!.doneOnly, "a done-only footer must not read as a live attach").toBe(true);
  },
  "background-dialog": (f) => {
    expect(
      looksLikeBackgroundDialog(f.lines),
      "the dialog whose confirm backgrounds the operator's session is no longer recognised",
    ).toBe(true);
  },
  // T1764 (card L19) — the live reply mirror. These four are the whole contract of
  // `extractLiveReply`: an unfinished block, the same block once it is finished, one carrying a
  // code block, and the thinking summary that wears the same bullet and must NOT be mirrored.
  "stream-reply-inflight": (f) => {
    const text = extractLiveReply(f.lines);
    expect(text, "a reply being printed no longer parses off the screen").not.toBeNull();
    expect(text!.startsWith("The sea is salty because water continuously erodes")).toBe(true);
    // Two wrapped lines were painted when this frame was taken; the third had not arrived.
    expect(text!.split("\n")).toHaveLength(2);
    expect(text, "the spinner row was swallowed into the reply").not.toMatch(/Mustering/);
    expect(text, "the tip line was swallowed into the reply").not.toContain("Tip:");
  },
  "stream-reply-done": (f) => {
    const text = extractLiveReply(f.lines);
    expect(text!.split("\n")).toHaveLength(4);
    expect(text!.endsWith("making it increasingly salty over geological time.")).toBe(true);
    expect(text, "CC's own turn-end row is not part of the answer").not.toMatch(/Worked for/);
  },
  "stream-reply-code": (f) => {
    const text = extractLiveReply(f.lines);
    expect(text!.split("\n")[0]).toContain("Here's a simple function that reverses a string");
    // The blank row between the prose and the code is kept; the code keeps its own indent.
    expect(text!.split("\n")[1]).toBe("");
    expect(text!.split("\n")[2]).toBe("def reverse_string(s):");
    expect(text!.split("\n")[3]).toBe("    return s[::-1]");
    expect(text, "the previous answer on the same screen leaked in").not.toMatch(/sea is salty/);
  },
  "stream-reply-thinking": (f) => {
    expect(
      extractLiveReply(f.lines),
      "the thinking summary was mirrored as if it were the reply",
    ).toBeNull();
  },
  // B160 — a running tool under the reply (its bullet lit) is skipped, not the end of the search.
  "stream-reply-tool-summary-row": (f) => {
    const text = extractLiveReply(f.lines);
    expect(text, "the reply above a running tool was lost").toMatch(/^Publishing an Open-Source Desktop App: Plan/);
    expect(text).not.toMatch(/Running 1 shell command/);
  },
  "stream-reply-tool-description": (f) => {
    const text = extractLiveReply(f.lines);
    expect(text, "the reply above a running tool was lost").toMatch(/^Publishing an Open-Source Desktop App: Plan/);
    expect(text).not.toMatch(/Running the 8-second|python3/);
  },
  // B798 — /plugin on 2.1.334 (walked tab by tab, D0082)
  "plugin-discover-list": (f) => {
    expect(parsePluginTui(f.lines)?.rows[0]?.mark, "Discover's rows are picks").toBe("off");
  },
  "plugin-installed-list": (f) => {
    expect(parsePluginTui(f.lines)?.tabs.find((t) => t.current)?.title).toBe("Installed");
  },
  "plugin-builtin-list": (f) => {
    expect(parsePluginTui(f.lines)?.tabs.find((t) => t.current)?.title, "the Built-in tab").toBe("Built-in");
  },
  "plugin-builtin-toggled": (f) => {
    expect(parsePluginTui(f.lines)?.rows.find((r) => r.selected)?.note).toBe("will turn off");
  },
  "plugin-builtin-favorite": (f) => {
    expect(parsePluginTui(f.lines)?.keys?.favorite).toBe("unfavorite");
  },
  "plugin-marketplaces": (f) => {
    expect(parsePluginTui(f.lines)?.rows[0]?.mark).toBe("add");
  },
  "plugin-errors-empty": (f) => {
    expect(parsePluginTui(f.lines)?.view).toBe("text");
  },
  "plugin-stats": (f) => {
    expect(parsePluginTui(f.lines, () => ["", "─".repeat(40), "  Plugins  Discover   Installed   Built-in   Marketplaces   Errors   Stats"])?.view).toBe("text");
  },
  "plugin-discover-details": (f) => {
    expect(parsePluginTui(f.lines)?.scopeMenu, "the install scopes").toBe(true);
  },
  "plugin-installed-details": (f) => {
    expect(parsePluginTui(f.lines)?.rows[0]?.label).toBe("Disable plugin");
  },
  "plugin-builtin-details": (f) => {
    const heading = parsePluginTui(f.lines)?.heading;
    // the page of the list's first built-in plugin: Easel on 2.1.334, Buddy on 2.1.353
    expect(["Easel", "Buddy"], `a built-in plugin's page, read as ${heading}`).toContain(heading);
  },
  "plugin-builtin-configure": (f) => {
    expect(parsePluginTui(f.lines)?.rows[0]?.value).toBe("true");
  },
  "plugin-marketplace-details": (f) => {
    expect(parsePluginTui(f.lines)?.view).toBe("details");
  },
  "plugin-add-marketplace": (f) => {
    expect(parseDialogTui(f.lines)?.input, "Add marketplace's field").toEqual({ label: "Marketplace source", placeholder: "anthropics/claude-plugins-official" });
    expect(parseDialogTui(f.lines)?.after, "the source shapes under it").toHaveLength(4);
  },
  "held-permission": (f) => {
    expect(parseAuqMenu(f.lines), "no answer goes to a held prompt").toBeNull();
    expect(heldQuestionFromScreen(f.lines)).toMatchObject({ source: "unreadable", held: "my unsent words", options: [] });
  },
  "held-question": (f) => {
    expect(parseAuqMenu(f.lines), "no answer goes to a held question").toBeNull();
    expect(heldQuestionFromScreen(f.lines)).toMatchObject({ source: "unreadable", held: "my unsent words", options: [] });
  },
  "add-dir": (f) => {
    const d = parseDialogTui(f.lines);
    expect(d?.input, "/add-dir's field").toEqual({ label: "Directory path", placeholder: "../other-project" });
    expect(d?.options, "no choices: Enter on them would add an empty path").toEqual([]);
  },
  "plugin-discover-search": (f) => {
    expect(parsePluginTui(f.lines)?.keys?.inSearch, "Discover in search mode").toBe(true);
  },
  // B794 — the transcript-share question of 2.1.334 (built from the binary's component)
  "survey-share-transcript": (f) => {
    expect(parseSessionSurvey(f.lines)?.choices.map((c) => c.key), "the share question's choices").toEqual(["y", "n", "d"]);
  },
  // B801 — the message above a permission card is the same with the folded tool row's bullet lit or off
  "permission-pending-summary-lit": (f) => {
    expect(parseAuqMenu(f.lines)?.pendingText ?? "", "the folded tool row read as the message").not.toMatch(/Searching for/);
  },
  "permission-pending-summary-dark": (f) => {
    expect(parseAuqMenu(f.lines)?.pendingText ?? "", "the folded tool row glued onto the message").not.toMatch(/Searching for/);
  },
  // B797 — /sandbox's tabs and /access (cc-update 2.1.334, every tab and row walked, D0082)
  "sandbox-mode-tabs": (f) => {
    const d = parseDialogTui(f.lines);
    expect(d?.tabs, "/sandbox's tabs").toEqual({ titles: ["Mode", "Overrides", "Config"], current: 0 });
    expect(d?.options.map((o) => o.label)).toEqual(["Sandbox commands, with auto-allow", "Sandbox commands, with regular permissions", "No sandbox"]);
  },
  "sandbox-mode-tabs-pane": (f) => {
    expect(parseDialogTui(f.lines)?.tabs?.current, "/sandbox in a pane (▔ rule)").toBe(0);
  },
  "sandbox-mode-list": (f) => {
    expect(parseDialogTui(f.lines)?.tabFocus, "/sandbox's list has the keys").toBe(false);
  },
  "sandbox-overrides-off": (f) => {
    expect(parseDialogTui(f.lines)?.tabs?.current).toBe(1);
  },
  "sandbox-overrides-on": (f) => {
    expect(parseDialogTui(f.lines)?.options.map((o) => o.label)).toEqual(["Allow unsandboxed fallback", "Strict sandbox mode"]);
  },
  "sandbox-config-off": (f) => {
    expect(parseDialogTui(f.lines)?.tabs?.current).toBe(2);
  },
  "sandbox-config-on": (f) => {
    const d = parseDialogTui(f.lines.slice(-50), () => f.lines.slice(0, -50));
    expect(d?.tabs?.current, "/sandbox's Config read with the scrollback").toBe(2);
  },
  "sandbox-config-on-pane": (f) => {
    expect(parseDialogTui(f.lines)?.tabs?.current, "/sandbox's Config, clipped at the screen's end").toBe(2);
  },
  "access-panel-pane": (f) => {
    expect(parseDialogTui(f.lines)?.title, "/access in a pane (▔ rule)").toBe("Your programs");
  },
  "access-panel": (f) => {
    expect(parseDialogTui(f.lines)?.title).toBe("Your programs");
  },
  // B792 — a tool whose name has a space (`Web Search(…)`) is a tool row, never the reply.
  "stream-reply-web-search-running": (f) => {
    expect(extractLiveReply(f.lines), "the web search's tool row was mirrored as reply text").toBeNull();
  },
  "stream-reply-web-search-permission": (f) => {
    expect(extractLiveReply(f.lines), "the web search's tool row was mirrored as reply text").toBeNull();
  },
  // B857 — Claude Code's `● Entered plan mode` status block is never the reply, then or later.
  "plan-mode-entered": (f) => {
    expect(extractLiveReply(f.lines), "Claude Code's plan-mode status was mirrored as reply text").toBeNull();
  },
  "plan-mode-approved": (f) => {
    expect(extractLiveReply(f.lines), "Claude Code's plan-mode status was mirrored under the approval").toBeNull();
  },
  // B162 — a task notification under the bullet opens a turn; it is never the reply.
  "stream-reply-notice": (f) => {
    expect(extractLiveReply(f.lines), "the task notification was mirrored as the reply").toBeNull();
  },
  // T1875 — Claude Code's own mid-turn queue.
  "cc-queued": (f) => {
    expect(parseCcQueue(f.lines), "a queued message is no longer read off the screen").toEqual({
      messages: ["Also tell me what 2+2 is."],
    });
    expect(composerContent(f.lines), "CC's queue hint was read as text or a suggestion").toEqual({
      typed: "",
      suggestion: null,
    });
  },
  "mode-footer-bypass": (f) => {
    expect(
      findPermissionMode(f.lines),
      "the permission-mode footer — the ONLY source of truth for the mode — no longer parses",
    ).toBe("bypassPermissions");
  },
  "mode-footer-auto": (f) => {
    expect(
      findPermissionMode(f.lines),
      "CC's fourth cycled mode no longer parses — and its failure mode is `null`, which the UI reads as plain `default`",
    ).toBe("auto");
  },
  "usage-limit-auto-at": (f) => {
    const b = parseUsageLimitBanner(f.lines);
    expect(b?.phase).toBe("auto-continue");
    expect(b?.resetsAt).toBe("8:49pm");
  },
  "usage-limit-reset": (f) => {
    expect(parseUsageLimitBanner(f.lines)?.phase).toBe("reset-pending");
  },
  "usage-limit-grace": (f) => {
    // `credits` is not a separate phase: CC is still answering, so it shares `grace`.
    expect(parseUsageLimitBanner(f.lines)?.phase).toBe("grace");
  },
  // L15 point 3 (owner, s845 09:30) — the quote bar. MEASURED on the audit instance, not deduced:
  // the card printed the question with a leading "| " because Claude Code draws the question
  // row with a bar and the header walk took the row verbatim.
  "auq-quote-bar-4q": (f) => {
    const menu = parseAuqMenu(f.lines);
    expect(menu, "the 4-question screen no longer parses at all").not.toBeNull();
    expect(
      menu!.header.startsWith("│") || menu!.header.startsWith("|"),
      "THE DEFECT: the TUI's quote bar reached the card as part of the question text",
    ).toBe(false);
    expect(menu!.header).toBe(
      "How would you like Claude to explain complicated code or ideas to you by default?",
    );
    expect(menu!.tabTitles).toEqual(["Role", "Explain style", "Ecosystem", "Testing"]);
  },
  // B11 (owner report 2026-09-28, CC 2.1.284): options with a preview draw a framed side panel.
  "auq-preview-panel": (f) => {
    const menu = parseAuqMenu(f.lines);
    expect(menu, "the two-column menu no longer parses").not.toBeNull();
    // B514: the unnumbered "Chat about this" under the rule is the row after the options
    expect(menu!.options.map((o) => o.label.slice(0, 4))).toEqual(["Segm", "Radi", "Chat"]);
    for (const o of menu!.options) expect(`${o.label} ${o.desc ?? ""}`).not.toMatch(/[│┌└]/);
    expect((menu!.options[0]!.preview ?? "").split("\n")[0]).toBe("Motion");
  },
  // B30 (2026-09-30, CC 2.1.285, driven live): the preview panel shows the CARET's option only, so
  // it follows the cursor - on the first screen option 1 carries it, after one ArrowDown option 2.
  // The card browses by moving Claude Code's cursor; this pins that the preview moves with it.
  "auq-preview-browse": (f) => {
    const menu = parseAuqMenu(f.lines);
    expect(menu, "the preview question no longer parses").not.toBeNull();
    expect(menu!.options.map((o) => o.label.slice(0, 2))).toEqual(["A:", "B:", "C:", "Ch"]); // B514: Chat last
    for (const o of menu!.options) expect(`${o.label} ${o.desc ?? ""}`).not.toMatch(/[│┌└]/);
    const caret = menu!.options.findIndex((o) => o.selected);
    expect(menu!.options.filter((o) => o.preview).map((o) => o.index)).toEqual([caret + 1]);
    expect(menu!.options[caret]!.preview).toMatch(/^USAGE · last 24h/);
  },
  // B514 (2026-11-17, CC 2.1.326, driven live): the preview layout's unnumbered Chat row is a caret
  // stop after the last option - Down puts the caret there while the last option keeps its glyph.
  "auq-preview-chat": (f) => {
    const menu = parseAuqMenu(f.lines);
    expect(menu, "the preview question no longer parses").not.toBeNull();
    expect(menu!.options.map((o) => o.label)).toEqual(["Grid", "Stack", "Tabs", "Chat about this"]);
    expect(menu!.options.filter((o) => o.selected)).toHaveLength(1);
  },
  // B517 (2026-11-17, CC 2.1.326, driven live): the /login screens the login card walks.
  "login-method": (f) => {
    const m = parseLoginScreen(f.lines);
    expect(m?.login?.step, "the method step no longer parses").toBe("method");
    expect(m!.options.map((o) => o.label)).toEqual(["Claude account with subscription", "Anthropic Console account", "3rd-party platform"]);
  },
  // SEC E (2026-11-27, CC 2.1.332, driven live): 2.1.332 prints a short claude.ai link; the card keeps
  // only an Anthropic sign-in address.
  "login-code": (f) => {
    const m = parseLoginScreen(f.lines);
    expect(m?.login?.step, "the browser step no longer parses").toBe("browser");
    expect(m!.login!.url, "the sign-in address is no longer an Anthropic one the card accepts").toMatch(/^https:\/\/\S+\?\S+$/);
    expect(m!.login!.foreignHost).toBeUndefined();
  },
  "login-console": (f) => {
    const m = parseLoginScreen(f.lines);
    expect(m?.login?.step, "the Console browser step no longer parses").toBe("browser");
    expect(m!.login!.url).toMatch(/^https:\/\/platform\.claude\.com\/oauth\/authorize\?\S+$/);
  },
  "login-code-rejected": (f) => {
    expect(parseLoginScreen(f.lines)?.login?.error).toMatch(/full code/);
  },
  "login-interrupted": (f) => {
    expect(parseLoginScreen(f.lines)).toBeNull();
  },
  // L15 point 3, the third defect: a question too long for the terminal. MEASURED at 71 columns
  // (the PTY width a docked terminal tile gives Claude Code): four rows, one quoted block, one
  // question — the card showed four fragments.
  "auq-wrapped-question": (f) => {
    const menu = parseAuqMenu(f.lines);
    expect(menu, "the wrapped question no longer parses").not.toBeNull();
    expect(menu!.header).toBe(
      "Would you rather have Claude first work out a detailed plan for a complicated task, " +
        "with an explanation of each step, or would you rather have it start writing code and " +
        "making changes at once, showing the results as it goes, with no planning first?",
    );
    expect(menu!.header, "a fragment of the bar survived the join").not.toContain("│");
    expect(menu!.tabTitles).toEqual(["Approach", "Teamwork"]);
    expect(menu!.options[0]).toMatchObject({ label: "Plan first", selected: true });
  },
  // ...and the same bar landing on an OPTION row. A bar'd row matched no option shape, so it was
  // swallowed as the description of the row above — the owner's "Type something. — 4. Chat about
  // this" in one option.
  "auq-quote-bar-review": (f) => {
    const barred = f.lines.find((l) => /^\s*[│|]\s*\d+\.\s/.test(l));
    expect(barred, "the fixture no longer carries a bar'd option row").toBeTruthy();
    expect(stripQuoteBar(barred!).trim()).toBe("4. Type something.");
    // and nothing on this screen is glued into the row above it
    const glued = f.lines.some((l) => /Type something\..*Chat about this/.test(l));
    expect(glued, "two TUI rows are on one line").toBe(false);
  },
  // The trust dialog is parsed in RUST (`src-tauri/src/pty_transcript.rs`). This side asserts only
  // that the fixture is the screen those tests were written against, so the two cannot drift apart
  // silently; the recognition itself is `cargo test pty_transcript`, which the smoke runs.
  "trust-dialog": (f) => {
    const screen = f.lines.join("\n");
    expect(screen).toContain("Accessing workspace:");
    expect(screen).toContain("Yes, I trust this folder");
    const caretRow = f.lines.findIndex((l) => l.includes("❯"));
    const yesRow = f.lines.findIndex((l) => l.includes("Yes, I trust this folder"));
    expect(caretRow).toBeGreaterThanOrEqual(0);
    expect(
      caretRow < yesRow,
      "the caret must sit ABOVE the affirmative row — that is why a bare CR answers 'No, exit'",
    ).toBe(true);
  },
  // E1 (run task 55, the probe O0004 deferred): the trust screen in a short terminal (120x18) on
  // 2.1.332 - both labels whole, the caret on "No, exit", no warning block.
  "trust-dialog-short-2-1-332": (f) => {
    const m = parseTrustDialog(f.lines);
    expect(m, "the 2.1.332 trust screen at 120x18 is no longer recognised").not.toBeNull();
    expect(m!.options.map((o) => [o.label, o.selected])).toEqual([
      ["No, exit", true],
      ["Yes, I trust this folder", false],
    ]);
    expect(m!.warning ?? null).toBeNull();
  },
  // E1 (run task 55): /clear typed in a subagent's view on 2.1.332 asks above the composer, Yes
  // listed first and the caret on No (2.1.331 changelog); a card, never a free pane.
  "subagent-clear-confirm-2-1-332": (f) => {
    const m = parseSubagentScopeConfirm(f.lines);
    expect(m, "the 2.1.332 subagent-view /clear question is no longer recognised").not.toBeNull();
    expect(m!.header).toBe("/clear acts on the main conversation, not this agent");
    expect(m!.options.map((o) => [o.label, o.selected])).toEqual([
      ["Run /clear on the main conversation", false],
      ["No, cancel", true],
    ]);
    expect(m!.source).toBe("scope-confirm");
    // and the same screen is no AskUserQuestion (no "Chat about this" row would be added)
    expect(parseAuqMenu(f.lines)).toBeNull();
  },
  // B250 A3: the trust screen with a folder that pre-approves tools; the card carries the warning.
  "trust-dialog-preapproved-2-1-303": (f) => {
    const m = parseTrustDialog(f.lines);
    expect(m, "the 2.1.303 trust screen is no longer recognised").not.toBeNull();
    expect(m!.options.map((o) => [o.label, o.selected])).toEqual([
      ["No, continue without these permissions", true],
      ["Yes, I trust this folder", false],
    ]);
    expect(m!.warning).toEqual({
      title: "This folder pre-approves 3 tool permissions in .claude/settings.json:",
      items: "Bash(sleep:*), Bash(seq:*), and Bash(node:*)",
      note: "These will apply without asking. Only proceed if you trust this configuration.",
    });
  },
  // B250 B2: the start-up question about a new project MCP server.
  "mcp-server-dialog-2-1-303": (f) => {
    const m = parseMcpServerDialog(f.lines);
    expect(m, "the new-MCP-server screen is no longer recognised - the session waits with no card").not.toBeNull();
    expect(m!.source).toBe("mcp-server-dialog");
    expect(m!.options.map((o) => [o.label, o.selected])).toEqual([
      ["Use this MCP server", false],
      ["Use this and all future MCP servers in this project", false],
      ["Continue without using this MCP server", true],
    ]);
  },
};

const FIXTURES = loadFixtures(FIXTURE_DIR);

/** The installed CLI's version, or null when `claude` is not on this machine. */
function installedCcVersion(): string | null {
  for (const bin of [process.env.CLAUDE_BIN, join(process.env.HOME ?? "", ".local/bin/claude"), "claude"]) {
    if (!bin) continue;
    try {
      const out = execFileSync(bin, ["--version"], { encoding: "utf8", timeout: 20_000 });
      const m = /\d+\.\d+\.\d+/.exec(out);
      if (m) return m[0];
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/** Where a given version's single-file executable lives, when it is still on disk. */
function binaryForVersion(v: string): string | null {
  const p = join(process.env.HOME ?? "", ".local/share/claude/versions", v);
  return existsSync(p) ? p : null;
}

describe("the fixture corpus itself", () => {
  it("has at least one fixture, and every one carries readable provenance", () => {
    expect(FIXTURES.length).toBeGreaterThan(0);
    for (const f of FIXTURES) {
      expect(f.surface).toMatch(/^[a-z0-9-]+$/);
      expect(f.parser.length, `${f.surface}: parser field is empty`).toBeGreaterThan(5);
      expect(f.captured.length, `${f.surface}: captured field says nothing`).toBeGreaterThan(10);
      expect(f.expect.length, `${f.surface}: expect field says nothing`).toBeGreaterThan(10);
      expect(f.lines.length, `${f.surface}: the screen is empty`).toBeGreaterThan(0);
    }
  });

  it("claims no anchor too short to be evidence in a 200 MB bundle", () => {
    for (const f of FIXTURES) {
      for (const a of f.anchors) {
        expect(a.length, `${f.surface}: anchor ${JSON.stringify(a)} is too short to mean anything`)
          .toBeGreaterThanOrEqual(MIN_ANCHOR_LENGTH);
        expect(
          f.lines.some((l) => l.includes(a)),
          `${f.surface}: anchor ${JSON.stringify(a)} is not on the captured screen`,
        ).toBe(true);
      }
    }
  });

  it("has an expectation for every fixture — an unchecked capture is decoration", () => {
    const missing = FIXTURES.filter((f) => !SURFACE_EXPECTATIONS[f.surface]).map((f) => f.surface);
    expect(missing, "fixtures with no entry in SURFACE_EXPECTATIONS").toEqual([]);
  });

  it("rejects a fixture file with no header", () => {
    expect(() => parseFixtureFile("just a screen\nwith no header\n", "bad.txt")).toThrow(/separating/);
  });

  it("rejects a fixture file that omits a header field", () => {
    expect(() => parseFixtureFile("# surface: x\n---\nscreen\n", "bad.txt")).toThrow(/missing '# parser/);
  });
});

describe("each parsed surface still recognises its captured screen", () => {
  for (const f of FIXTURES) {
    const check = SURFACE_EXPECTATIONS[f.surface];
    if (!check) continue; // the integrity test above is the one that fails for this
    it(`${f.surface} — ${f.expect}`, () => check(f));
  }
});

describe("fixture age against the installed CLI", () => {
  it("reports, per surface, which CC version drew the screen", () => {
    const installed = installedCcVersion();
    const rows = FIXTURES.map((f) => {
      const age = fixtureAge(f.ccVersion, installed);
      return `  ${f.surface.padEnd(22)} ${(f.ccVersion ?? "unknown").padEnd(9)} ${age}`;
    });
    // Printed, not asserted: a stale fixture is a FINDING for the owner (re-capture costs a
    // session), not a red gate. The gate goes red on recognition and on a drifted anchor.
    console.log(
      `\nfixture age vs installed claude ${installed ?? "(not installed)"}:\n` +
        `  ${"surface".padEnd(22)} ${"drawn by".padEnd(9)} verdict\n` +
        rows.join("\n"),
    );
    expect(rows.length).toBe(FIXTURES.length);
  });

  it("orders versions the way the report needs", () => {
    expect(compareCcVersions("2.1.269", "2.1.270")).toBe(-1);
    expect(compareCcVersions("2.1.270", "2.1.270")).toBe(0);
    expect(compareCcVersions("2.2.0", "2.1.999")).toBe(1);
    expect(fixtureAge("2.1.263", "2.1.270")).toBe("stale");
    expect(fixtureAge(null, "2.1.270")).toBe("unknown");
    expect(fixtureAge("2.1.270", null)).toBe("unknown");
  });
});

describe("the anchor verdict — what absence does and does not prove", () => {
  it("calls a present anchor confirmed", () => {
    expect(classifyAnchor(true, false)).toBe("confirmed");
    expect(classifyAnchor(true, null)).toBe("confirmed");
  });

  it("calls an anchor DRIFTED only when the capture's own binary had it and the installed one does not", () => {
    expect(classifyAnchor(false, true)).toBe("drifted");
  });

  it("refuses to call a never-a-literal string drift", () => {
    // `bypass permissions on` was captured verbatim off a 2.1.263 screen and is in NO binary from
    // 2.1.263 to 2.1.270: CC composes that row at render time. Reporting it as drift would be a
    // fabricated alarm, and a gate that cries wolf gets switched off.
    expect(classifyAnchor(false, false)).toBe("not-a-literal");
  });

  it("never returns a pass when it could not look", () => {
    expect(classifyAnchor(false, null)).toBe("unverifiable");
  });
});

describe("findInBinary — the instrument, planted both ways", () => {
  const dir = mkdtempSync(join(tmpdir(), "tui-drift-"));

  it("finds a planted positive and stays silent on a planted negative", () => {
    const f = join(dir, "planted.bin");
    writeFileSync(f, " padding Usage limit reached padding ");
    const hits = findInBinary(f, ["Usage limit reached", "a string that is not there"]);
    expect(hits.get("Usage limit reached")).toBe(true);
    expect(hits.get("a string that is not there")).toBe(false);
  });

  it("finds a needle that straddles a chunk boundary", () => {
    // The chunk is 8 MB; the overlap is what keeps a match across the seam findable. Without it
    // this assertion fails, which is the point of having it.
    const f = join(dir, "straddle.bin");
    const needle = "Quick safety check: Is this a project";
    const half = Math.floor(needle.length / 2);
    writeFileSync(f, "x".repeat(8 * 1024 * 1024 - half) + needle + "x".repeat(1024));
    expect(findInBinary(f, [needle]).get(needle)).toBe(true);
  });

  it("finds a string the compiled program keeps as UTF-16, and a key hint in either case", () => {
    const dir = mkdtempSync(join(tmpdir(), "tui-drift-"));
    const f = join(dir, "compiled.bin");
    writeFileSync(f, Buffer.concat([Buffer.from("esc to cancel"), Buffer.from("\u201d requests your input", "utf16le")]));
    const hits = findInBinary(f, ["requests your input", "Esc to cancel", "Enter to confirm"]);
    expect([...hits.values()]).toEqual([true, true, false]);
  });
});

const BIN_OPT_IN = process.env.CC_TUI_DRIFT_BIN === "1";

describe("anchors against the INSTALLED claude binary", () => {
  it.runIf(!BIN_OPT_IN)("says plainly that no binary was consulted on this run", () => {
    // Not a pass dressed as a check. Run the real thing with:
    //   node e2e/tui-drift-smoke.mjs      (or CC_TUI_DRIFT_BIN=1 pnpm exec vitest run src/lib/tui-drift.test.ts)
    expect(BIN_OPT_IN).toBe(false);
  });

  it.runIf(BIN_OPT_IN)(
    "every anchor is still a literal in the shipped bundle, or is explained",
    () => {
      const installed = installedCcVersion();
      expect(installed, "CC_TUI_DRIFT_BIN=1 but no `claude` is installed").not.toBeNull();
      const installedBin = binaryForVersion(installed!) ?? process.env.CLAUDE_BIN ?? null;
      expect(installedBin, `no binary on disk for ${installed}`).not.toBeNull();

      const drifted: string[] = [];
      const report: string[] = [];
      // one read of each program for all the fixtures (a read per fixture took two minutes)
      const inInstalled = findInBinary(installedBin!, [...new Set(FIXTURES.flatMap((f) => f.anchors))]);
      const captures = new Map<string, Map<string, boolean> | null>();
      const captureHas = (version: string) => {
        if (!captures.has(version)) {
          const bin = binaryForVersion(version);
          const anchors = [...new Set(FIXTURES.filter((f) => f.ccVersion === version).flatMap((f) => f.anchors))];
          captures.set(version, bin ? findInBinary(bin, anchors) : null);
        }
        return captures.get(version)!;
      };
      for (const f of FIXTURES) {
        if (f.supersededBy) {
          report.push(`  ${f.surface.padEnd(22)} - superseded by ${f.supersededBy}`);
          continue;
        }
        if (f.anchors.length === 0) {
          report.push(`  ${f.surface.padEnd(22)} — no anchor claimed (${f.ccVersion ?? "unknown"})`);
          continue;
        }
        const inCapture = f.ccVersion ? captureHas(f.ccVersion) : null;
        for (const a of f.anchors) {
          const verdict = classifyAnchor(
            inInstalled.get(a) === true,
            inCapture ? inCapture.get(a) === true : null,
          );
          report.push(`  ${f.surface.padEnd(22)} ${verdict.padEnd(14)} ${JSON.stringify(a)}`);
          if (verdict === "drifted") {
            drifted.push(`${f.surface}: ${JSON.stringify(a)} was in ${f.ccVersion}, gone in ${installed}`);
          }
        }
      }
      console.log(`\nanchors vs claude ${installed} (${installedBin}):\n${report.join("\n")}`);
      expect(
        drifted,
        "Claude Code removed wording this launcher parses — fix the parser, then re-capture the fixture",
      ).toEqual([]);
    },
    180_000,
  );
});

// B802 (his idea 2.12: recorded command walks for each new Claude Code): `.claude/skills/cc-update/walk.mjs`
// re-drives every walk in docs/qa/cc-commands/walks on the installed Claude Code and saves each shot
// under the surface it is a fixture of; with CC_WALK_DIR set, this checks those FRESH screens against
// the same expectations the committed fixtures meet - a moved screen fails here, by name.
const WALK_DIR = process.env.CC_WALK_DIR;
describe.runIf(Boolean(WALK_DIR))("B802 - the screens a recorded walk just captured", () => {
  const fresh = WALK_DIR ? loadFixtures(WALK_DIR) : [];
  it("captured something", () => expect(fresh.length).toBeGreaterThan(0));
  for (const f of fresh) {
    it(`${f.surface} still reads as its fixture does`, () => {
      const check = SURFACE_EXPECTATIONS[f.surface];
      expect(check, `no expectation for ${f.surface} (a walk shot must name a fixture's surface)`).toBeDefined();
      check!(f);
    });
  }
});
