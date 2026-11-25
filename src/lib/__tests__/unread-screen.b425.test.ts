// @vitest-environment jsdom
//
// B425 (owner 2026-11-02): a Claude Code newer than the tested one must degrade gently. A prompt no
// reader recognises gets one quiet note with "Show terminal" in the pane - only on a NEWER version,
// never on a recognised screen, never on plain output; on the tested version it is only logged.
// The "future" screens below are today's captures with the wording a reader keys on moved, which is
// what an untested release does.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { unreadPromptSignal, unreadScreenMode, unreadScreenVerdict, ownScreenStep, OWN_SCREEN_OPEN_WAIT_MS } from "../unread-screen";
import { parseAuqMenu } from "../pty-auq";
import { looksLikeMenuButUnparsed } from "@/components/terminal/PtyLiveStatus";

const TESTED = "2.1.316";
const NEWER = "2.1.330";

const fixture = (name: string) =>
  readFileSync(join(__dirname, "..", "tui-fixtures", name), "utf8").split("\n---\n")[1]!.replace(/\n$/, "").split("\n");

const PERMISSION = fixture("permission-bash-2.1.291.txt");

const verdict = (lines: string[], installed: string | null, recognised = recognisedToday(lines)) =>
  unreadScreenVerdict(lines, { recognised, installed, tested: TESTED });

/** What PtyLiveStatus asks before the note: did any reader take this screen? */
const recognisedToday = (lines: string[]) => Boolean(parseAuqMenu(lines)) || looksLikeMenuButUnparsed(lines);

/** The permission prompt as a later release might draw it: one option left and a reworded footer. */
const FUTURE_ONE_OPTION = PERMISSION.map((l) =>
  l.includes("Esc to cancel · Tab to amend") ? " Press Enter to pick · Esc to dismiss" : l,
).filter((l) => !/^\s+[23]\. /.test(l));

/** A dialog that numbers its options `1)` and draws its hint as glyphs: no reader keys on either. */
const FUTURE_NEW_HINT = [
  "● I need to reach the network for this.",
  "",
  "─".repeat(90),
  " Network access",
  "   fetch https://example.invalid/data",
  "",
  " Do you want to allow this connection?",
  " ❯ 1) Allow once",
  "   2) Allow for this session",
  "   3) Deny",
  "",
  " ⏎ pick · ⎋ dismiss",
];

describe("B425 the unread-prompt signal", () => {
  it("today's readers do not take the future screens (the case this exists for)", () => {
    expect(recognisedToday(FUTURE_ONE_OPTION)).toBe(false);
    expect(recognisedToday(FUTURE_NEW_HINT)).toBe(false);
  });

  it("an unrecognised interactive screen on a NEWER version -> a note naming both versions", () => {
    for (const screen of [FUTURE_ONE_OPTION, FUTURE_NEW_HINT]) {
      expect(unreadPromptSignal(screen)?.caret).toMatch(/^❯ 1[.)] /);
      const v = verdict(screen, NEWER);
      expect(v.shape).not.toBeNull();
      expect(v.note).toEqual({ installed: NEWER, tested: TESTED });
    }
  });

  it("a recognised screen -> no note, though it carries the signal (today's readers decide, not the test)", () => {
    expect(unreadPromptSignal(PERMISSION)).not.toBeNull();
    expect(verdict(PERMISSION, NEWER)).toEqual({ note: null, shape: null, own: null });
    // every other permission / question capture too
    for (const name of ["permission-bash-2.1.303.txt", "permission-edit-2.1.303.txt", "auq-single-2.1.295.txt", "auq-review-2.1.284.txt"]) {
      expect(verdict(fixture(name), NEWER).note, name).toBeNull();
    }
  });

  it("the tested (or an older / unread) version -> logged only, no note", () => {
    const atBaseline = verdict(FUTURE_ONE_OPTION, TESTED);
    expect(atBaseline.note).toBeNull();
    expect(atBaseline.shape).not.toBeNull();
    expect(verdict(FUTURE_ONE_OPTION, "2.1.300").note).toBeNull();
    expect(verdict(FUTURE_ONE_OPTION, null).note).toBeNull();
    expect(unreadScreenMode("not a version", TESTED)).toBe("log");
    expect(unreadScreenMode("2.2.0", TESTED)).toBe("note");
  });

  it("the log key is the screen's shape: another caret row or countdown second is the same shape", () => {
    const moved = FUTURE_NEW_HINT.map((l) =>
      l === " ❯ 1) Allow once" ? "   1) Allow once" : l === "   2) Allow for this session" ? " ❯ 2) Allow for this session" : l,
    );
    expect(unreadPromptSignal(moved)?.caret).toBe("❯ 2) Allow for this session");
    expect(unreadPromptSignal(moved)?.shape).toBe(unreadPromptSignal(FUTURE_NEW_HINT)?.shape);
    const ticked = [...FUTURE_ONE_OPTION, " Auto-answering in 9s"];
    const ticked2 = [...FUTURE_ONE_OPTION, " Auto-answering in 8s"];
    expect(unreadPromptSignal(ticked)?.shape).toBe(unreadPromptSignal(ticked2)?.shape);
  });

  it("a usage-limit row counts only near the caret: an old limit notice up the screen does not hide a prompt", () => {
    const screen = ["Claude usage limit reached. Continuing automatically at 3pm.", ...Array(24).fill("  ordinary output"), ...FUTURE_ONE_OPTION.slice(-8)];
    expect(unreadPromptSignal(screen)).not.toBeNull();
  });
  it("plain output -> nothing: a numbered list he sent, a reply quoting a footer, the working spinner", () => {
    // B17: his numbered message echoed under a question, the prompt box below.
    expect(unreadPromptSignal(fixture("echoed-numbered-list-2.1.284.txt"))).toBeNull();
    // The same screen without its prompt box: still no caret row with a hint or prompt question.
    const echo = fixture("echoed-numbered-list-2.1.284.txt");
    const boxAt = echo.findIndex((l) => /^─{10,}/.test(l));
    expect(unreadPromptSignal(echo.slice(0, boxAt))).toBeNull();
    // A reply that quotes a dialog's footer and lists numbered points (B150), idle prompt box below.
    const prose = [
      "⏺ The dialog's footer reads \"Enter to submit · Esc to cancel\". Do you want to keep it?",
      "  1. Alpha",
      "  2. Beta",
      "",
      "─".repeat(90),
      "❯ ",
      "─".repeat(90),
      "  ⏵⏵ accept edits on (shift+tab to cycle)",
    ];
    expect(verdict(prose, NEWER).note).toBeNull();
    // He typed a numbered list into the prompt box while a turn runs (`esc to interrupt` is no hint).
    const typed = [
      "✻ Working… (12s · esc to interrupt)",
      "─".repeat(90),
      "❯ 1. fix the paths",
      "  2. Do you want to rerun the tests? yes",
      "─".repeat(90),
      "  ? for shortcuts",
    ];
    expect(verdict(typed, NEWER).note).toBeNull();
    // A usage-limit wait ends in "esc to cancel" too (T1817).
    const limit = ["Claude usage limit reached. Continuing automatically at 3pm.", " ❯ 1. Wait", " Esc to cancel"];
    expect(unreadPromptSignal(limit)).toBeNull();
  });
});

describe("B425 Claude Code's own screens the launcher sent are not unread prompts", () => {
  // `/mcp` as Claude Code lists it: a caret row and Enter / Esc hints, no reader of its own.
  const MCP_LIST = [
    "─".repeat(90),
    " Manage MCP servers",
    "",
    " ❯ 1. alpha-server  ✔ connected",
    "   2. beta-server   ✘ failed",
    "",
    " ↑/↓ to navigate · Enter to confirm · Esc to cancel",
  ];
  const IDLE = ["● Done.", "", "─".repeat(90), "❯ ", "─".repeat(90), "  ? for shortcuts"];

  it("from the send, through the list, to the input box coming back", () => {
    let own = ownScreenStep({ phase: "sent", at: 0 }, IDLE, false, 100); // the command is still in the box
    expect(own?.phase).toBe("sent");
    const open = unreadScreenVerdict(MCP_LIST, { recognised: false, installed: NEWER, tested: TESTED, own, now: 200 });
    expect(open).toMatchObject({ note: null, shape: null, own: { phase: "open" } });
    own = open.own;
    expect(ownScreenStep(own, ["─".repeat(90), " alpha-server", " Status: connected"], false, 300)).toEqual(own); // a sub-screen
    expect(ownScreenStep(own, IDLE, false, 400)).toBeNull(); // closed
    // after it closed, the same list is a prompt again
    expect(unreadScreenVerdict(MCP_LIST, { recognised: false, installed: NEWER, tested: TESTED, own: null, now: 500 }).note).not.toBeNull();
  });

  it("a command that never drew a list stops covering after the wait", () => {
    expect(ownScreenStep({ phase: "sent", at: 0 }, IDLE, false, OWN_SCREEN_OPEN_WAIT_MS - 1)).not.toBeNull();
    expect(ownScreenStep({ phase: "sent", at: 0 }, IDLE, false, OWN_SCREEN_OPEN_WAIT_MS + 1)).toBeNull();
  });
});
