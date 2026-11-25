// B417 (owner's pick 2026-11-01, the small variant): a session he continued from his phone. The
// program that takes it over ends the pane's claude with `taskkill /T /F`: exit code 1 and no resume
// line (MEASURED, Claude Code 2.1.316, Windows ConPTY). That reads "Session ended outside Mizar",
// not a crash; every other end keeps today's "[session ended] exit N" row.
//
// FAILS BEFORE: there was no `sessionEndKind`; every exit printed "[session ended] exit 1: <last row>".
// The review cases (signal, gone host, macOS, Bun's crash, "No conversation found", a reply quoting
// `claude --resume`) failed against the first version of the rule.
import { describe, it, expect } from "vitest";
import { sessionEndKind, formatSessionEnd, ENDED_OUTSIDE_NOTE, type PtyEnd } from "../session-end";

const RULE = "─".repeat(80);
// The last rows of a killed Claude Code screen: the reply above, its prompt box, the status row.
const KILLED_TUI = [
  "● The alpha build is green.",
  "",
  RULE,
  "❯ ",
  RULE,
  "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
];
const SID = "0b7c2e4a-1111-4222-8333-944445555666";
const WIN = { hadTranscript: true, windows: true };
const end = (exitCode: number | null, tail: string[], more: Partial<PtyEnd> = {}): PtyEnd => ({ exitCode, tail, ...more });

describe("B417 - a session that ended outside Mizar", () => {
  it("exit 1 with no resume line, on a session with a transcript, on Windows, ended outside", () => {
    expect(sessionEndKind(end(1, KILLED_TUI), WIN)).toBe("outside");
    expect(sessionEndKind(end(1, []), WIN)).toBe("outside");
  });

  it("the conversation above quoting an error does not make it a crash", () => {
    expect(sessionEndKind(end(1, ["● Error: the test failed, fixed it in alpha.ts", "", ...KILLED_TUI]), WIN)).toBe("outside");
  });

  it("review 5: a reply that mentions `claude --resume` does not hide a real takeover", () => {
    const tail = ["● To pick it up later run `claude --resume " + SID + "` in alpha.", "", ...KILLED_TUI];
    expect(sessionEndKind(end(1, tail), WIN)).toBe("outside");
  });

  it("the note names the place and the way back", () => {
    expect(ENDED_OUTSIDE_NOTE).toMatch(/^\[session ended\] Session ended outside Mizar/);
    expect(ENDED_OUTSIDE_NOTE).toMatch(/Resume/);
  });
});

describe("B417 - every other end is unchanged", () => {
  it("exit 1 WITH Claude Code's resume line", () => {
    const tail = [...KILLED_TUI, "", `Resume this session with: claude --resume ${SID}`];
    expect(sessionEndKind(end(1, tail), WIN)).toBe("other");
    expect(formatSessionEnd(1, tail)).toBe(`[session ended] exit 1: Resume this session with: claude --resume ${SID}`);
  });

  it("exit 0 (/exit) and the host closing its own pty (exit 2)", () => {
    expect(sessionEndKind(end(0, [`Resume this session with: claude --resume ${SID}`]), WIN)).toBe("other");
    expect(sessionEndKind(end(0, KILLED_TUI), WIN)).toBe("other");
    expect(sessionEndKind(end(2, KILLED_TUI), WIN)).toBe("other");
  });

  it("a crash: an unknown exit code, an access violation, or exit 1 with the failure on its last rows", () => {
    expect(sessionEndKind(end(null, KILLED_TUI), WIN)).toBe("other");
    expect(sessionEndKind(end(-1073741819, KILLED_TUI), WIN)).toBe("other");
    const stack = [...KILLED_TUI, "TypeError: Cannot read properties of undefined (reading 'x')", "    at render (/mock/cli.js:12:34)"];
    expect(sessionEndKind(end(1, stack), WIN)).toBe("other");
    expect(sessionEndKind(end(1, ["error: unknown option '--bogus'"]), WIN)).toBe("other");
  });

  it("review 1: Bun's crash report, its words above the last rows", () => {
    const bun = [
      ...KILLED_TUI,
      "panic(main thread): Segmentation fault at address 0x0",
      "oh no: Bun has crashed. This indicates a bug in Bun, not your code.",
      "",
      "To send a redacted crash report to the Bun team,",
      "please file a GitHub issue using the link below:",
      "",
      " https://bun.report/1.2.0/mock",
    ];
    expect(sessionEndKind(end(1, bun), WIN)).toBe("other");
  });

  it("review 1: a signal (portable-pty reports exit code 1 for any signal) is a crash", () => {
    expect(sessionEndKind(end(1, KILLED_TUI, { signal: "Segmentation fault" }), WIN)).toBe("other");
    expect(sessionEndKind(end(1, KILLED_TUI, { signal: "Killed" }), WIN)).toBe("other");
    expect(formatSessionEnd(1, ["❯ "], { signal: "Segmentation fault" })).toBe("[session ended] Segmentation fault: ❯");
  });

  it("review 1: not on macOS (or Linux) until a measurement there", () => {
    expect(sessionEndKind(end(1, KILLED_TUI), { hadTranscript: true, windows: false })).toBe("other");
  });

  it("review 2: a session host that died (exit_code null, host_gone) is not a takeover", () => {
    expect(sessionEndKind(end(null, KILLED_TUI, { hostGone: true }), WIN)).toBe("other");
    expect(sessionEndKind(end(1, KILLED_TUI, { hostGone: true }), WIN)).toBe("other");
    expect(formatSessionEnd(null, [], { hostGone: true })).toBe("[session ended] its session host is gone");
  });

  it("review 3: a resume of a session with no transcript ('No conversation found') is a failure", () => {
    expect(sessionEndKind(end(1, [`No conversation found with session ID: ${SID}`]), WIN)).toBe("other");
  });

  it("exit 1 on a session with no transcript (a boot failure: nothing could go on elsewhere)", () => {
    expect(sessionEndKind(end(1, KILLED_TUI), { hadTranscript: false, windows: true })).toBe("other");
  });

  it("B49: Claude Code refusing to resume a session it runs in its background (exit 1)", () => {
    const tail = [
      "That session is running in the background (977dd82a). Run `claude attach 977dd82a` to",
      " open it, or `claude stop 977dd82a` first to resume it here.",
    ];
    expect(sessionEndKind(end(1, tail), WIN)).toBe("other");
  });
});
