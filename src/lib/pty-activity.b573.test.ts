// B573 (h), audit QA C01 / C02 (Claude Code 2.1.329): after `echo one >> note-b.txt` finished, the
// pane drew its finished `Ran` row AND a live copy of Claude Code's row, which still read
//   Running 2 shell commands…
//    ⎿  $ echo one >> note-b.txt
// while the next call waited for a permission. The screen shape is the run's capture (mock path).

import { describe, expect, it } from "vitest";
import { extractActivity, shellCommandsOfTurn, withoutFinishedCommand, type PtyStatus } from "./pty-activity";
import type { RenderedMessage } from "./claude-session";

const SCREEN = [
  "❯ Run exactly this shell command with the Bash tool: echo one >> note-b.txt . After it succeeds, run exactly: echo two >> note-b.txt .",
  "",
  "  Running 2 shell commands…",
  " ⎿  $ echo one >> note-b.txt",
  "",
  "✽ Crystallizing… (2s · ↓ 89 tokens)",
];

const bash = (id: string, command: string, done: boolean) => ({
  type: "tool_use" as const,
  toolUseId: id,
  toolName: "Bash",
  input: { command },
  ...(done ? { result: { content: "", isError: false } } : {}),
});

const prompt = (id: string, text: string, midTurn?: RenderedMessage["midTurn"]) =>
  ({ id, role: "user", contentBlocks: [{ type: "text", text }], timestamp: 1, finalized: true, ...(midTurn ? { midTurn } : {}) }) as RenderedMessage;

const turn = (blocks: ReturnType<typeof bash>[]): RenderedMessage[] => [
  prompt("u1", "Run exactly ..."),
  { id: "a1", role: "assistant", contentBlocks: blocks, timestamp: 2, finalized: true } as RenderedMessage,
];

describe("B573 (h): the live row of a finished command goes", () => {
  const read = extractActivity(SCREEN)!;
  const status: PtyStatus = { verb: "Crystallizing", detail: "2s", activity: read.summary, activityDetail: read.detail };

  it("is dropped once that command's row is finished in the transcript", () => {
    expect(read).toMatchObject({ summary: "Running 2 shell commands", detail: "$ echo one >> note-b.txt" });
    const out = withoutFinishedCommand(status, shellCommandsOfTurn(turn([bash("t1", "echo one >> note-b.txt", true)])));
    expect(out?.activity).toBeNull();
    expect(out?.verb).toBe("Crystallizing");
  });

  it("stays while the command still runs, or runs again", () => {
    expect(withoutFinishedCommand(status, shellCommandsOfTurn(turn([bash("t1", "echo one >> note-b.txt", false)])))).toBe(status);
    const again = turn([bash("t1", "echo one >> note-b.txt", true), bash("t2", "echo one >> note-b.txt", false)]);
    expect(withoutFinishedCommand(status, shellCommandsOfTurn(again))).toBe(status);
  });

  // review: a message he typed DURING the turn (a queued / dequeued / inserted bubble) is not the
  // turn's prompt - the walk stopped at it and the finished command's live line came back.
  it("a bubble he typed during the turn does not end the turn's walk", () => {
    const typed = [...turn([bash("t1", "echo one >> note-b.txt", true)]), prompt("u2", "also check the log", "queued")];
    expect(withoutFinishedCommand(status, shellCommandsOfTurn(typed))?.activity).toBeNull();
  });

  // review: a cut line (`…`) is a prefix; a longer command still running with that prefix keeps it.
  it("a cut line that may name a longer running command stays", () => {
    const cut: PtyStatus = { ...status, activityDetail: "$ pnpm vitest run src/a.test.ts…" };
    const both = turn([bash("t1", "pnpm vitest run src/a.test.ts", true), bash("t2", "pnpm vitest run src/a.test.ts src/b.test.ts", false)]);
    expect(withoutFinishedCommand(cut, shellCommandsOfTurn(both))).toBe(cut);
    const onlyDone = turn([bash("t1", "pnpm vitest run src/a.test.ts", true)]);
    expect(withoutFinishedCommand(cut, shellCommandsOfTurn(onlyDone))?.activity).toBeNull();
  });
});
