// B621 (run task 17; no expectation of the agreement names it - it was put off, then planned as this
// task): the send rules mid-turn. A slash command waits for the turn's end; what Claude Code never read
// before his Stop comes back into the box as one draft.
import { describe, it, expect } from "vitest";
import { slashWaitsForTurnEnd } from "@/lib/send-mode";
import { draftOf } from "@/lib/draft-of";
import { justStopped, stoppedTurn, unreadAtStop } from "@/lib/stop-draft";

const STOP_DRAFT_WINDOW_MS = 15_000; // the window the rule names
import type { RenderedMessage } from "@/lib/claude-session";

describe("B621 - a slash command typed mid-turn waits for the turn's end", () => {
  it("a command Claude Code runs waits", () => {
    for (const t of ["/compact", "/context", "/clear", "/usage", "/model sonnet", "/effort high", "/code-review", "/plugin:skill args", "  /cost  "]) {
      expect(slashWaitsForTurnEnd(t), t).toBe(true);
    }
  });

  it("what Mizar does in its own window runs at once", () => {
    for (const t of ["/help", "/status", "/config", "/resume", "/mcp", "/model", "/effort", "/exit"]) {
      expect(slashWaitsForTurnEnd(t), t).toBe(false);
    }
  });

  it("a message that only starts with a path, or is not a command, is a message", () => {
    for (const t of ["/mock/alpha/notes.md is gone", "/opt/x", "fix /compact later", "/", "/ 2"]) {
      expect(slashWaitsForTurnEnd(t), t).toBe(false);
    }
  });
});

const bubble = (id: string, over: Partial<RenderedMessage>): RenderedMessage =>
  ({ id, role: "user", contentBlocks: [{ type: "text", text: id }], timestamp: 100, finalized: true, ...over }) as RenderedMessage;
const reply = (id: string): RenderedMessage =>
  ({ id, role: "assistant", contentBlocks: [{ type: "text", text: "ok" }], timestamp: 200, finalized: true }) as RenderedMessage;

describe("B621 - his message absorbed into the turn and never answered before Stop", () => {
  it("an inserted message with nothing from the model after it is unread", () => {
    const m = bubble("steer", { midTurn: "inserted" });
    expect(unreadAtStop([reply("a0"), m], 50).map((x) => x.id)).toEqual(["steer"]);
  });

  it("one the model answered was read", () => {
    const m = bubble("steer", { midTurn: "inserted" });
    expect(unreadAtStop([m, reply("a1")], 50)).toEqual([]);
  });

  it("only this turn's, only his, and only once", () => {
    const old = bubble("old", { midTurn: "inserted", timestamp: 10 });
    const first = bubble("first", {});
    const done = bubble("done", { midTurn: "inserted", unreadAtStop: true });
    const report = bubble("r", { midTurn: "inserted", contentBlocks: [{ type: "text", text: "<task-notification><task-id>x</task-id></task-notification>" }] });
    expect(unreadAtStop([old, first, done, report], 50)).toEqual([]);
  });

  it("two unread messages come back oldest first", () => {
    const a = bubble("a", { midTurn: "inserted" });
    const b = bubble("b", { midTurn: "inserted" });
    expect(unreadAtStop([reply("x"), a, b], 50).map((x) => x.id)).toEqual(["a", "b"]);
  });
});

describe("B621 - his Stop and the turn it ended", () => {
  it("a Stop sent during the turn ended it; one from before did not", () => {
    expect(stoppedTurn(500, 400)).toBe(true);
    expect(stoppedTurn(300, 400)).toBe(false);
    expect(stoppedTurn(0, 400)).toBe(false);
  });

  it("what Claude Code hands back right after the Stop is his stopped words", () => {
    expect(justStopped(1000, 1000 + STOP_DRAFT_WINDOW_MS)).toBe(true);
    expect(justStopped(1000, 1001 + STOP_DRAFT_WINDOW_MS)).toBe(false);
    expect(justStopped(0, 10)).toBe(false);
  });
});

describe("B621 - one draft from what came back", () => {
  it("words a blank line apart, the attached paths as files, not as text", () => {
    const d = draftOf([
      { text: "check the log\n\n/mock/a.png", attachmentPaths: ["/mock/a.png"] },
      { text: "then the tests" },
      { text: "/mock/a.png /mock/b.png", attachmentPaths: ["/mock/a.png", "/mock/b.png"] },
    ]);
    expect(d.text).toBe("check the log\n\nthen the tests");
    expect(d.attachmentPaths).toEqual(["/mock/a.png", "/mock/b.png"]);
  });

  it("words without a paths line are kept whole", () => {
    expect(draftOf([{ text: "look at /mock/a.png first", attachmentPaths: ["/mock/a.png"] }]).text).toBe("look at /mock/a.png first");
  });
});
