// B733 (run task 10; measured live on Claude Code 2.1.332, B722's probe): `/desktop` hands the session
// to the Claude Desktop app and ends it in the terminal. The pane must say where it went and offer
// Resume (the ended-outside card), not show a bare exit.
import { describe, expect, it } from "vitest";
import { DESKTOP_COMMAND_NOTE, HANDED_TO_DESKTOP_NOTE, handedOffTo, sessionEndKind } from "@/lib/session-end";

// the last lines Claude Code printed (the probe's screen; the id neutral)
const TAIL = [
  "❯ /desktop",
  "  Claude Desktop",
  "  ✻ Opening in Claude Desktop…",
  "Resume this session with:",
  "claude --resume 00000000-0000-4000-8000-000000000001",
  "Opening this session in Claude Desktop",
];

describe("B733: /desktop moves the session to Claude Desktop", () => {
  it("the exit's last lines say where it went", () => {
    expect(handedOffTo(TAIL)).toBe("in Claude Desktop");
    expect(handedOffTo(["Resume this session with:", "claude --resume x"])).toBeNull();
    expect(handedOffTo([])).toBeNull();
  });

  it("an ordinary exit (exit 0 with the resume line) is not a hand-off", () => {
    expect(handedOffTo(["Bye!", "Resume this session with:", "claude --resume x"])).toBeNull();
    expect(sessionEndKind({ exitCode: 0, signal: null, hostGone: false, tail: ["Bye!"] }, { hadTranscript: true, windows: true })).toBe("other");
  });

  it("the notes say it goes on in Claude Desktop and Resume takes it back", () => {
    expect(HANDED_TO_DESKTOP_NOTE).toMatch(/Claude Desktop/);
    expect(HANDED_TO_DESKTOP_NOTE).toMatch(/Resume continues it here/);
    expect(DESKTOP_COMMAND_NOTE).toMatch(/^\/desktop - .*Resume here takes it back\.$/);
  });
});
