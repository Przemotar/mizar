// B858b (qa-run on Claude Code 2.1.332, C54 / C42 / C01): a running command was shown twice - the
// conversation's own "Running du -sh /usr/share" row and, under it, Claude Code's live counter
//   ● Listing 1 directory · 34s
//     ⎿ $ du -sh /usr/share (33s)
// mirrored from the screen. The screens below are the run's captures of Claude Code's own screen.

import { describe, expect, it } from "vitest";
import { extractActivity, shellCommandsOfTurn, withoutDrawnCommand, type PtyStatus } from "./pty-activity";
import type { RenderedMessage } from "./claude-session";

// C54 99-end
const C54 = [
  "● Step 2: I'll check the disk usage of /usr/share with du -sh.",
  "",
  "● Listing 1 directory · 34s…",
  "  ⎿  $ du -sh /usr/share (33s)",
  "     (ctrl+b to run in background)",
  "",
  "· Osmosing… (1m 25s · ↓ 375 tokens)",
];
// C42 99-end
const C42 = [
  "❯ Run sleep 20 with the Bash tool, then reply 'slept'.",
  "",
  "● Running 1 shell command · 1m 2s…",
  "  ⎿  $ sleep 20 (45s)",
  "",
  "✻ Coalescing… (1m 4s · ↓ 142 tokens)",
];
// C01 04-after
const C01 = [
  "❯ Run exactly this shell command with the Bash tool and nothing else: echo qa > note-a.txt",
  "",
  "  Running 1 shell command…",
  "  ⎿  $ echo qa > note-a.txt",
  "",
  "✻ Garnishing… (4s · ↓ 90 tokens)",
];

const bash = (id: string, command: string, done: boolean) => ({
  type: "tool_use" as const,
  toolUseId: id,
  toolName: "Bash",
  input: { command },
  ...(done ? { result: { content: "", isError: false } } : {}),
});
const turn = (blocks: ReturnType<typeof bash>[]): RenderedMessage[] => [
  { id: "u1", role: "user", contentBlocks: [{ type: "text", text: "run it" }], timestamp: 1, finalized: true } as RenderedMessage,
  { id: "a1", role: "assistant", contentBlocks: blocks, timestamp: 2, finalized: true } as RenderedMessage,
];
const statusOf = (screen: string[]): PtyStatus => {
  const read = extractActivity(screen)!;
  return {
    verb: "Working",
    detail: "",
    activity: read.summary,
    activityDetail: read.detail,
    activityDetailRest: read.detailRest,
    ...(read.sentence ? { activitySentence: true } : {}),
  };
};

describe("B858b - a running command the conversation draws is not drawn again from the screen", () => {
  it.each([
    ["C54", C54, "du -sh /usr/share", "ls -la"],
    ["C42", C42, "sleep 20", null],
    ["C01", C01, "echo qa > note-a.txt", null],
  ])("%s: Claude Code's counter naming the running command goes", (_c, screen, cmd, before) => {
    const status = statusOf(screen);
    expect(status.activityDetail).toMatch(new RegExp(`^\\$ ${cmd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    const blocks = before ? [bash("t0", before, true), bash("t1", cmd, false)] : [bash("t1", cmd, false)];
    const out = withoutDrawnCommand(status, shellCommandsOfTurn(turn(blocks)));
    expect(out?.activity).toBeNull();
    expect(out?.activityDetail).toBeNull();
    // the spinner row itself stays
    expect(out?.verb).toBe("Working");
  });

  it("before the command's row is in the transcript, the live block is the only place it shows - it stays", () => {
    const status = statusOf(C54);
    expect(withoutDrawnCommand(status, shellCommandsOfTurn(turn([bash("t0", "ls -la", true)])))).toBe(status);
  });

  it("a sentence is Claude Code's own words (B463): it stays, without the command line its row shows", () => {
    const status: PtyStatus = { ...statusOf(C42), activity: "Waiting out the 20 s sleep", activitySentence: true };
    const out = withoutDrawnCommand(status, shellCommandsOfTurn(turn([bash("t1", "sleep 20", false)])));
    expect(out?.activity).toBe("Waiting out the 20 s sleep");
    expect(out?.activityDetail).toBeNull();
  });
});
