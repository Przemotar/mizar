import { describe, it, expect } from "vitest";
import { findModStatus, findPermissionMode, stripAnsi, type CcPermissionMode } from "../cc-statusline";

/**
 * REAL captures, not hand-written approximations.
 *
 * The audit found that this crate/bundle contains no captured fixture anywhere — every parser test
 * builds its own input, so the suite proves the parsers parse what the tests hand them. These lines
 * were taken verbatim from a live Claude Code 2.1.220 session driven over CDP on 2026-07-29,
 * reading the hidden xterm buffer the launcher already maintains.
 */

/** Verbatim from the live session: idle, right after boot, nothing measured yet. */
const REAL_IDLE =
  "  ctx: ? | 5h: 7% →0:52 | 7d: 48%/57%✓ | msg ? | opus-5 @high";

/** Same shape mid-session, with the figures CC supplies once a turn has run. */
const _REAL_WORKING =
  "  ctx: 41% | 5h: 23% →3:07 | 7d: 48%/57% | cr 3.4K | msg 12m | opus-5 @high";

// s835 — the parsers of the CUSTOM statusline are GONE, and so are their tests (no skipped
// ghosts). They read the text produced by the OPERATOR'S OWN `statusLine` script, which a clean
// Claude Code install does not have: context %, the 5h / 7d windows, credits, message age,
// model and effort all came from one machine's configuration. Those figures come from the
// transcript and from the launcher's own usage-API reader now.
//
// What is still tested here is what Claude Code itself draws, identically on every install:
// its permission-mode footer, plus the ANSI stripper it shares.

describe("stripAnsi", () => {
  it("removes SGR sequences the buffer carries", () => {
    expect(stripAnsi("[32mctx: 41%[0m")).toBe("ctx: 41%");
  });
});

describe("findPermissionMode", () => {
  // s825-fix2 C3 — the permission mode's only truthful source. The sweep pressed shift+tab three
  // times in the raw terminal and watched CC's footer walk
  // `default → ⏵⏵ accept edits on (shift+tab to cycle) → ⏸ plan mode on`, while every
  // `permission-mode` record in the JSONL still said `default` (3/3) and the launcher's chip
  // still said `ask`.
  it("reads the three footer shapes the sweep captured", () => {
    expect(findPermissionMode(["  ⏸ plan mode on"])).toBe("plan");
    expect(findPermissionMode(["  ⏵⏵ accept edits on (shift+tab to cycle)"])).toBe("acceptEdits");
    expect(findPermissionMode(["  ⏵⏵ bypass permissions on (shift+tab to cycle)"])).toBe(
      "bypassPermissions",
    );
  });

  // s829 (worker AC) — the FOURTH mode. `auto` was absent from the type and from MODE_FOOTERS, so
  // CC's `⏵⏵ auto mode on` matched nothing and the function returned `null` — the same value it
  // returns for "no footer at all", which the UI renders as plain `default`/ask. A session whose
  // tool calls a classifier was auto-approving therefore displayed as the most restrictive of the
  // modes. The table below is the standing proof that the four are told APART, not merely each
  // recognised in isolation: every footer is fed to the parser and asserted to produce its own mode
  // AND none of the other three.
  //
  // The wording is not guessed. The installed bundle carries the label table as a literal in both
  // 2.1.263 and 2.1.270: {label:"default"},{label:"accept edits on"},{label:"plan mode on"},
  // {label:"auto mode on"} — scanned in 8 MB latin1 chunks, no `claude` session spawned.
  const FOUR_MODES: ReadonlyArray<readonly [string, CcPermissionMode, string]> = [
    ["  ⏸ plan mode on", "plan", "  ⏸ plan mode of"],
    ["  ⏵⏵ accept edits on (shift+tab to cycle)", "acceptEdits", "  ⏵⏵ accept edit on (shift+tab to cycle)"],
    [
      "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
      "bypassPermissions",
      "  ⏵⏵ bypass permission on (shift+tab to cycle)",
    ],
    ["  ⏵⏵ auto mode on (shift+tab to cycle)", "auto", "  ⏵⏵ auto mode is on (shift+tab to cycle)"],
  ];

  it.each(FOUR_MODES)("reads %s as its own mode and as no other", (footer, mode) => {
    expect(findPermissionMode([footer])).toBe(mode);
    for (const [, other] of FOUR_MODES) {
      if (other === mode) continue;
      expect(findPermissionMode([footer]), `${footer} must not read as ${other}`).not.toBe(other);
    }
  });

  // The planted failure, one per mode: break the row's own wording and the parser must go silent
  // rather than fall through to a neighbour. Without these, a regex loose enough to match anything
  // ending in "on" would pass the positive half of the table above.
  it.each(FOUR_MODES)("stays silent when %s's wording is broken", (_footer, _mode, broken) => {
    expect(findPermissionMode([broken])).toBeNull();
  });

  it("does not let `auto mode on` be reached through a prose row", () => {
    // The row-start anchor is the whole defence: the launcher's own transcript quotes these strings
    // back at us (this file does), and a quoted footer must never set the session's permissions.
    expect(
      findPermissionMode(["the commit message says the new branch matches ⏵⏵ auto mode on"]),
    ).toBeNull();
  });

  it("returns null when no footer is on screen (CC's own default rendering)", () => {
    expect(findPermissionMode([REAL_IDLE, "┃ ❯ ", ""])).toBeNull();
  });

  it("reads the NEWEST footer, so leaving plan mode clears it", () => {
    const buf = [
      "  ⏸ plan mode on",
      "…the pane redrew…",
      "  ⏵⏵ accept edits on (shift+tab to cycle)",
    ];
    expect(findPermissionMode(buf)).toBe("acceptEdits");
  });

  it("reads the LIVE footer once the agents chip is on it (s829 — the 80-column cap ate it)", () => {
    // Verbatim from the s827 live capture (CC 2.1.263, two agents running): 86 columns trimmed.
    // The old `clean.length > 80` guard skipped it, so on every screen with agents running the
    // only source of truth for the permission mode said "no footer" and the UI showed `default`.
    const live = "  ⏵⏵ bypass permissions on (shift+tab to cycle) · /tasks to see subagents · ← for agents";
    expect(live.trim().length).toBeGreaterThan(80);
    expect(findPermissionMode([live])).toBe("bypassPermissions");
  });

  it("does not mistake prose that quotes a footer for the footer", () => {
    expect(
      findPermissionMode([
        "The banner survived plan exit, so the sweep report says the footer read ⏸ plan mode on at the time, which was never true of the launcher's own state.",
      ]),
    ).toBeNull();
  });

  it("finds the real footer inside a realistic buffer tail", () => {
    // s835: the same captured buffer, now asserting only the part Claude Code itself draws. The
    // statusline row above it belongs to the operator's own script and is no longer parsed.
    const buf = [
      "┃ ❯ ",
      "",
      REAL_IDLE,
      "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
    ];
    expect(findPermissionMode(buf)).toBe("bypassPermissions");
  });
});

// B510 (reports 2026-11-08-1351 / -1355): a plugin's pinned status line, as 2.1.319 drew it.
describe("findModStatus", () => {
  const RULE = "─".repeat(80);
  it("reads the plugin line under the prompt and nothing above it or from a statusLine script", () => {
    const screen = [
      "⚠ old-plugin: a line from the conversation above the prompt",
      RULE, "❯ ", RULE,
      "  ⚠ 7d over budget: 80%/57% (+23%) day 4/7",
      "  ⚠ demo-plugin: run: task 5 of 25, fix E1 after the review of task 2, 0 min; review of task 4 running",
      "  ⏵⏵ bypass permissions on · 1 shell, 1 monitor · ← 7 agents",
    ];
    expect(findModStatus(screen)).toEqual({ plugin: "demo-plugin", text: "run: task 5 of 25, fix E1 after the review of task 2, 0 min; review of task 4 running" });
    expect(findModStatus(screen.filter((l) => !l.includes("demo-plugin")))).toBeNull();
  });
});
