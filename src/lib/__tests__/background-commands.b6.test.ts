// B6 (owner request, 2026-09-28) - which background commands a session is still waiting on.
//
// `background-commands-b6.jsonl` is written in Claude Code's record shapes (the start result's
// wording and the notification frame as Claude Code writes them): four background Bash starts and
// one foreground Bash, then a `completed` notification, a `killed` notification and a TaskStop.
// Only the first command is left running. The s849 fixture is a real transcript slice whose start
// result text is redacted: a start with no readable id is never shown (it could never clear).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TranscriptBlock, TranscriptMessage } from "@/lib/tauri";
import type { RenderedMessage } from "@/lib/claude-session";
import { transcriptToRenderedMessages } from "@/lib/message-reducers";
import { lastLines, parseBackgroundStart, runningBackgroundCommands } from "@/lib/background-commands";

const HERE = dirname(fileURLToPath(import.meta.url));

function load(name: string): any[] {
  return readFileSync(join(HERE, "fixtures", name), "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

/** The transcript reader's shape (`resume.rs` parse_transcript_file), for the fields used here. */
function toTranscript(rows: any[]): TranscriptMessage[] {
  const block = (b: Partial<TranscriptBlock> & { kind: string }): TranscriptBlock => ({
    text: null,
    tool_use_id: null,
    tool_name: null,
    tool_input: null,
    tool_result_content: null,
    is_error: null,
    ...b,
  });
  return rows.map((r) => {
    const c = r.message.content;
    const blocks: TranscriptBlock[] =
      typeof c === "string"
        ? [block({ kind: "text", text: c })]
        : c.map((b: any) =>
            b.type === "text"
              ? block({ kind: "text", text: b.text })
              : b.type === "thinking"
                ? block({ kind: "thinking", text: b.thinking })
                : b.type === "tool_use"
                  ? block({ kind: "tool_use", tool_use_id: b.id, tool_name: b.name, tool_input: b.input })
                  : block({ kind: "tool_result", tool_use_id: b.tool_use_id, tool_result_content: b.content, is_error: b.is_error ?? null }),
          );
    return {
      role: r.message.role,
      blocks,
      timestamp: r.timestamp,
      ...(r.origin?.kind ? { origin_kind: r.origin.kind } : {}),
    };
  });
}

const b6 = load("background-commands-b6.jsonl");
const messagesUpTo = (uuid: string) =>
  transcriptToRenderedMessages(toTranscript(b6.slice(0, b6.findIndex((r) => r.uuid === uuid) + 1)));

describe("B6 - running background commands from the conversation", () => {
  it("started, no notification yet -> running (all four, the foreground Bash is not one)", () => {
    const running = runningBackgroundCommands(messagesUpTo("r5"));
    expect(running.map((c) => c.taskId)).toEqual(["brun0001", "bdone002", "bkill003", "bstop004"]);
    const first = running[0]!;
    expect(first.description).toBe("Run the unit tests");
    expect(first.command).toBe("pnpm test --maxWorkers=2");
    expect(first.outputFile).toBe("/tmp/claude/project dir/tasks/brun0001.output");
    expect(first.startedAt).toBe(Date.parse("2026-09-28T10:00:05.000Z"));
  });

  it("completed, killed, and stopped by the session's own TaskStop -> not running", () => {
    expect(runningBackgroundCommands(messagesUpTo("n1")).map((c) => c.taskId)).toEqual([
      "brun0001",
      "bkill003",
      "bstop004",
    ]);
    expect(runningBackgroundCommands(messagesUpTo("n2")).map((c) => c.taskId)).toEqual(["brun0001", "bstop004"]);
    expect(runningBackgroundCommands(messagesUpTo("r6")).map((c) => c.taskId)).toEqual(["brun0001"]);
  });

  it("a TaskStop that came back with an error did not stop anything", () => {
    const msgs = messagesUpTo("r6");
    const stop = msgs.flatMap((m) => m.contentBlocks).find((b) => b.type === "tool_use" && b.toolName === "TaskStop");
    if (stop?.type === "tool_use" && stop.result) stop.result.isError = true;
    expect(runningBackgroundCommands(msgs).map((c) => c.taskId)).toEqual(["brun0001", "bstop004"]);
  });

  it("a start whose result names no id is not shown (the s849 heartbeat, text redacted)", () => {
    const s849 = transcriptToRenderedMessages(toTranscript(load("background-turns-s849.jsonl")));
    const bgStarts = s849
      .flatMap((m) => m.contentBlocks)
      .filter((b) => b.type === "tool_use" && b.toolName === "Bash" && b.input.run_in_background === true);
    expect(bgStarts.length).toBeGreaterThan(0); // no false zero: the fixture does carry a start
    expect(runningBackgroundCommands(s849)).toEqual([]);
  });

  it("a live result's backgroundTaskId counts (a foreground command moved to the background)", () => {
    const msgs: RenderedMessage[] = [
      {
        id: "m1",
        role: "assistant",
        timestamp: 1000,
        finalized: true,
        contentBlocks: [
          {
            type: "tool_use",
            toolUseId: "t1",
            toolName: "Bash",
            input: { command: "cargo test\n--lib" },
            result: { content: [{ type: "text", text: "still running" }], isError: false, meta: { backgroundTaskId: "bmoved9" } },
          },
        ],
      },
    ];
    expect(runningBackgroundCommands(msgs)).toEqual([
      { taskId: "bmoved9", kind: "shell", toolUseId: "t1", description: "cargo test", command: "cargo test\n--lib", outputFile: null, startedAt: 1000 },
    ]);
  });
});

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
