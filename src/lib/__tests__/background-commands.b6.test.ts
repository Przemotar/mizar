// B6 (owner request, 2026-09-28) - which background commands a session is still waiting on.
//
// `background-commands-b6.jsonl` is written in Claude Code's record shapes (the start result's
// wording and the notification frame as Claude Code writes them): four background Bash starts and
// one foreground Bash, then a `completed` notification, a `killed` notification and a TaskStop.
// Only the first command is left running. The s849 fixture is a real transcript slice whose start
// result text is redacted: a start with no readable id is never shown (it could never clear).

import { describe, it, expect } from "vitest";
import { lastLines, parseBackgroundStart } from "@/lib/background-commands";

describe("B6 - reading the start result", () => {
  it("a Windows path with spaces, followed by the next sentence", () => {
    expect(
      parseBackgroundStart(
        "Command running in background with ID: bzz9juo9h. Output is being written to: C:\\Users\\Some User\\AppData\\Local\\Temp\\claude\\tasks\\bzz9juo9h.output. You will be notified when it completes.",
      ),
    ).toEqual({ taskId: "bzz9juo9h", outputFile: "C:\\Users\\Some User\\AppData\\Local\\Temp\\claude\\tasks\\bzz9juo9h.output" });
  });

  it("a path at the end of the text, and text that is not a start", () => {
    expect(parseBackgroundStart("Command running in background with ID: b1. Output is being written to: /t/b1.output")).toEqual({
      taskId: "b1",
      outputFile: "/t/b1.output",
    });
    expect(parseBackgroundStart("[tool output: redacted]")).toEqual({ taskId: null, outputFile: null });
  });

  it("lastLines keeps the last n lines and ignores the final newline", () => {
    expect(lastLines("a\nb\nc\n", 2)).toBe("b\nc");
    expect(lastLines("a\r\nb", 5)).toBe("a\nb");
  });
});
