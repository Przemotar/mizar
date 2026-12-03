import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { parseMcpServerDialog, parseTrustDialog } from "@/lib/pty-auq";
import { formatSessionEnd, lastMeaningfulLine } from "@/lib/session-end";
import { isStartupDialog, NOT_READY_NOTICE, withoutNotReadyNotice } from "@/lib/startup-notice";
import type { RenderedMessage } from "@/lib/claude-session";

// The fixture is a pyte screen dump of a REAL Claude Code v2.1.270 PTY (probe s836) in a folder
// that had never been trusted - the exact screen the owner's first message was typed into.
const TRUST_SCREEN = [
  "─".repeat(120),
  " Accessing workspace:",
  " /private/tmp/probe-dir",
  " Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source",
  " project, or work from your team). If not, take a moment to review what's in this folder first.",
  " Claude Code'll be able to read, edit, and execute files here.",
  " Security guide",
  " ❯ No, exit",
  "   Yes, I trust this folder",
  " Enter to confirm · Esc to cancel",
];

describe("parseTrustDialog (s836 point 15)", () => {
  it("recognises the live trust screen and names the folder", () => {
    const menu = parseTrustDialog(TRUST_SCREEN);
    expect(menu).not.toBeNull();
    expect(menu!.source).toBe("trust-dialog");
    expect(menu!.header).toContain("/private/tmp/probe-dir");
    // B250 A3: Claude Code's labels, once (it was "No (No, exit)").
    expect(menu!.options.map((o) => o.label)).toEqual(["No, exit", "Yes, I trust this folder"]);
    expect(menu!.warning).toBeUndefined();
  });

  it("reads the caret: Claude Code defaults to the NEGATIVE row", () => {
    const menu = parseTrustDialog(TRUST_SCREEN)!;
    expect(menu.options[0]!.selected).toBe(true);
    expect(menu.options[1]!.selected).toBe(false);
  });

  it("ignores prose that merely mentions trusting a folder", () => {
    expect(
      parseTrustDialog([
        "I asked whether you trust this folder and you said yes, proceed.",
        "Nothing here is a menu.",
      ]),
    ).toBeNull();
  });

  it("ignores an ordinary composer screen", () => {
    expect(parseTrustDialog(["─".repeat(50), "❯ hello", "─".repeat(50)])).toBeNull();
  });
});

// B250 A3: Claude Code 2.1.303's trust screen in a folder whose .claude/settings.json pre-approves
// tools (QA run, rows as drawn at 200 columns; the folder is a mock path).
const TRUST_PREAPPROVED_SCREEN = [
  "─".repeat(120),
  " Accessing workspace:",
  "",
  " /mock/qa-run/C01",
  "",
  " Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this",
  " folder first.",
  "",
  " Claude Code'll be able to read, edit, and execute files here.",
  "",
  " ⚠ This folder pre-approves 3 tool permissions in .claude/settings.json:",
  "   Bash(sleep:*), Bash(seq:*), and Bash(node:*)",
  " These will apply without asking. Only proceed if you trust this configuration.",
  "",
  " Security guide",
  "",
  " ❯ No, continue without these permissions",
  "   Yes, I trust this folder",
  "",
  " Enter to confirm · Esc to cancel",
];

describe("parseTrustDialog with pre-approved permissions (B250 A3, 2.1.303)", () => {
  it("carries Claude Code's warning: what is pre-approved and that it applies without asking", () => {
    const menu = parseTrustDialog(TRUST_PREAPPROVED_SCREEN)!;
    expect(menu.warning).toEqual({
      title: "This folder pre-approves 3 tool permissions in .claude/settings.json:",
      items: "Bash(sleep:*), Bash(seq:*), and Bash(node:*)",
      note: "These will apply without asking. Only proceed if you trust this configuration.",
    });
  });

  it("uses Claude Code's labels once, caret on the decline row", () => {
    const menu = parseTrustDialog(TRUST_PREAPPROVED_SCREEN)!;
    expect(menu.options.map((o) => [o.label, o.selected])).toEqual([
      ["No, continue without these permissions", true],
      ["Yes, I trust this folder", false],
    ]);
  });

  it("reads the block when a screen dump lost its blank rows", () => {
    const menu = parseTrustDialog(TRUST_PREAPPROVED_SCREEN.filter((l) => l.trim()))!;
    expect(menu.warning?.items).toBe("Bash(sleep:*), Bash(seq:*), and Bash(node:*)");
    expect(menu.warning?.note).toMatch(/^These will apply without asking/);
  });

  it("joins a permission list Claude Code wrapped over two rows", () => {
    const screen = [...TRUST_PREAPPROVED_SCREEN];
    screen.splice(11, 1, "   Bash(sleep:*), Bash(seq:*),", "   and Bash(node:*)");
    expect(parseTrustDialog(screen)!.warning?.items).toBe("Bash(sleep:*), Bash(seq:*), and Bash(node:*)");
  });
});

// B250 B2: the start-up question about a new project MCP server (2.1.303, QA run case C43).
const MCP_SCREEN = [
  "─".repeat(120),
  "  New MCP server found in this project: everything",
  "",
  "  MCP servers may execute code or access system resources. All tool calls require approval. Learn more in the MCP documentation.",
  "",
  "    Use this MCP server",
  "    Use this and all future MCP servers in this project",
  "  ❯ Continue without using this MCP server",
  "",
  "  Enter to confirm · Esc to cancel",
];

describe("parseMcpServerDialog (B250 B2, 2.1.303)", () => {
  it("surfaces the screen as a card with its three options and the caret where Claude Code put it", () => {
    const menu = parseMcpServerDialog(MCP_SCREEN);
    expect(menu).not.toBeNull();
    expect(menu!.source).toBe("mcp-server-dialog");
    expect(menu!.header).toBe("New MCP server found in this project: everything");
    expect(menu!.options.map((o) => [o.index, o.label, o.selected])).toEqual([
      [1, "Use this MCP server", false],
      [2, "Use this and all future MCP servers in this project", false],
      [3, "Continue without using this MCP server", true],
    ]);
    expect(menu!.preamble).toContain("The session does not start until you answer.");
    expect(menu!.preamble).toContain("MCP servers may execute code or access system resources.");
  });

  it("is a start-up dialog (the pane hides the 30 s notice while it is up)", () => {
    expect(isStartupDialog(parseMcpServerDialog(MCP_SCREEN))).toBe(true);
    expect(isStartupDialog(parseTrustDialog(TRUST_PREAPPROVED_SCREEN))).toBe(true);
  });

  it("ignores prose about MCP servers and an ordinary composer", () => {
    expect(
      parseMcpServerDialog([
        "The log said: New MCP server found in this project: everything.",
        "I chose to continue without using this MCP server for now.",
      ]),
    ).toBeNull();
    expect(parseMcpServerDialog(["─".repeat(50), "❯ hello", "─".repeat(50)])).toBeNull();
  });
});

describe("the not-started notice (B250 M1)", () => {
  const notice: RenderedMessage = {
    id: "sys-1",
    role: "system",
    contentBlocks: [{ type: "system", text: NOT_READY_NOTICE }],
    timestamp: 0,
    finalized: true,
  };
  const other: RenderedMessage = { ...notice, id: "sys-2", contentBlocks: [{ type: "system", text: "⎯ Subagents stopped" }] };

  it("names the new-MCP-server screen and points at the card first", () => {
    expect(NOT_READY_NOTICE).toMatch(/new MCP server/);
    expect(NOT_READY_NOTICE).toMatch(/If a question card shows below, answer it there/);
  });

  it("is left out while a start-up card is on screen, and only then", () => {
    const trust = parseTrustDialog(TRUST_PREAPPROVED_SCREEN);
    expect(withoutNotReadyNotice([notice, other], trust)).toEqual([other]);
    expect(withoutNotReadyNotice([notice, other], parseMcpServerDialog(MCP_SCREEN))).toEqual([other]);
    expect(withoutNotReadyNotice([notice, other], null)).toEqual([notice, other]);
    // An ordinary question card (no start-up source) is not an answer to "what is it waiting on".
    expect(withoutNotReadyNotice([notice, other], { ...trust!, source: undefined })).toEqual([notice, other]);
  });

  // B313 (Mac QA run, CC 2.1.309): the MCP card was answered after the 30 s, the notice came back
  // and stayed for good above a session at its prompt that then ran a turn.
  it("stays out once a start-up card was answered, and once the session ran a turn (B313)", () => {
    // The card was on screen and is gone now: it was the answer to "what is it waiting on".
    expect(withoutNotReadyNotice([notice, other], null, true)).toEqual([other]);
    // No card was ever drawn (answered in the raw terminal), but a turn ran after the notice.
    const user: RenderedMessage = { ...notice, id: "u-1", role: "user", contentBlocks: [{ type: "text", text: "hi" }] };
    const reply: RenderedMessage = { ...notice, id: "a-1", role: "assistant", contentBlocks: [{ type: "text", text: "hello" }] };
    expect(withoutNotReadyNotice([notice, user, reply], null)).toEqual([user, reply]);
    // Nothing after the notice and no card seen: it still shows (the case it exists for).
    expect(withoutNotReadyNotice([user, notice, other], null)).toEqual([user, notice, other]);
    // His own message after it is the composer's instant bubble: nothing started, it stays (M1's
    // raw-terminal case - no card, he types "hello?").
    const bubble: RenderedMessage = { ...user, id: "user-local-1", contentBlocks: [{ type: "text", text: "hello?" }] };
    expect(withoutNotReadyNotice([notice, bubble], null)).toEqual([notice, bubble]);
  });
});

describe("formatSessionEnd (s836 point 15)", () => {
  it("says the exit code and the child's last line", () => {
    expect(formatSessionEnd(1, ["Accessing workspace:", "No, exit"])).toBe(
      "[session ended] exit 1: No, exit",
    );
  });
  it("falls back to the bare line when the backend knows nothing", () => {
    expect(formatSessionEnd(null, [])).toBe("[session ended]");
  });
  it("reports an unknown exit code when only output survived", () => {
    expect(formatSessionEnd(null, ["boom"])).toBe("[session ended] (exit code unknown): boom");
  });
  it("B49: names Claude Code's background refusal instead of its last wrapped row", () => {
    // The rows Claude Code 2.1.287 printed (85 columns) when `--resume` met a background session.
    const text = formatSessionEnd(1, [
      "That session is running in the background (977dd82a). Run `claude attach 977dd82a` to",
      " open it, or `claude stop 977dd82a` first to resume it here. Add --fork-session to br",
      "anch off a copy instead.",
    ]);
    expect(text).toContain("runs this session in its background (job 977dd82a)");
    expect(text).toContain("claude attach");
  });
  it("skips trailing blank rows", () => {
    expect(lastMeaningfulLine(["a", "b", "   ", ""])).toBe("b");
  });
});

// B788 (Mac QA C28): the card dropped Claude Code's own words on the trust screen - what trusting the
// folder lets run. They come first now, Mizar's own sentence after them.
describe("B788: the trust card carries Claude Code's words", () => {
  it("the 2.1.332 short screen: the question and what Claude Code may do, wrapped rows joined", () => {
    const fixture = readFileSync(join(__dirname, "../tui-fixtures/trust-dialog-short-2.1.332.txt"), "utf8").split("---\n")[1]!.split("\n");
    const menu = parseTrustDialog(fixture)!;
    expect(menu.preamble).toContain(
      "Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team).",
    );
    expect(menu.preamble).toContain("Claude Code'll be able to read, edit, and execute files here.");
    expect(menu.preamble).not.toMatch(/Accessing workspace|trust-probe|Security guide|No, exit/);
    expect(menu.preamble!.split("\n").at(-1)).toMatch(/never records trust for you/);
  });

  // the wording of the 2.1.332 / 2.1.334 binaries for a session in a folder it has not worked in
  it("the newer wording: what loads and can run commands", () => {
    const menu = parseTrustDialog([
      " Accessing workspace:",
      " /mock/qa",
      " This session hasn't worked here before. Is this a directory you created or one you trust?",
      " Claude Code'll be able to read, edit, and execute files here. Its skills, commands, and agents load and can run",
      " commands, and so can the git settings of its repository. Your answer holds for this session.",
      " ❯ No, exit",
      "   Yes, I trust this folder",
    ])!;
    expect(menu.preamble).toContain("Its skills, commands, and agents load and can run commands, and so can the git settings of its repository.");
    expect(menu.header).toContain("/mock/qa");
  });
});
