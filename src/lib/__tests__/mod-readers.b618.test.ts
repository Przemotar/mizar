// @vitest-environment jsdom
// B618 (his pick 2026-11-25, "before 0.2, two places"): the two readers from Mizar's own mod - the
// turn's end with its reason (turn.complete) and the permission card's call (classic.PermissionRequest);
// the screen stays the fallback.
import { describe, it, expect } from "vitest";
import { initialSessionState, reduce, turnMarks, type Effect, type SessionState, type Signal } from "@/lib/session-machine";
import { modTurnEnd, nextModPermission } from "@/lib/mod-lines";
import type { ModLine } from "@/lib/tauri";
import { modWriteFile, type ModPermission } from "@/components/conversation/pending-approval";
import { awaitsApproval, type ToolBlock } from "@/lib/conversation-new";
import type { AuqMenu } from "@/lib/pty-auq";

function run(signals: Signal[], from: SessionState = initialSessionState()) {
  let state = from;
  const effects: Effect[] = [];
  for (const sig of signals) {
    const step = reduce(state, sig);
    state = step.state;
    effects.push(...step.effects);
  }
  return { state, effects };
}
const send = (now: number): Signal[] => [
  { kind: "userInput", now },
  { kind: "heartbeat", now },
  { kind: "localSend", now },
];
const line = (ev: string, extra: Partial<ModLine> = {}): ModLine => ({ sessionId: "s1", t: 1, ev, ...extra });

describe("B618: the turn's end from turn.complete", () => {
  it("an answer ends the running turn at once, with its reason, its result owed for the done line", () => {
    const { state, effects } = run([...send(1000), { kind: "modTurnEnd", reason: "answer", now: 5000 }]);
    expect(state).toMatchObject({ inProgress: false, endReason: "answer", lastEndAt: 5000 });
    expect(effects.map((e) => e.kind)).toEqual(["turnStarted", "turnEnded", "screenEnd"]);
    expect(effects).toContainEqual({ kind: "turnEnded", how: "mod" });
    // the transcript's result that follows writes the done line only, it does not end anything twice
    const after = reduce(state, { kind: "transcriptRecord", record: "result", now: 5135 });
    expect(after.effects.some((e) => e.kind === "turnEnded")).toBe(false);
    expect(after.effects).toContainEqual({ kind: "owedResult" });
  });

  it("an interrupt ends it as a confirmed interrupt does, without the wait", () => {
    const { state, effects } = run([...send(1000), { kind: "interrupt", now: 3000 }, { kind: "modTurnEnd", reason: "aborted", now: 3016 }]);
    expect(state).toMatchObject({ inProgress: false, endReason: "aborted", interruptPending: false });
    expect(effects).toContainEqual({ kind: "announceEnd", quiet: false });
  });

  it("a turn the screen already ended keeps its end; the mod adds the reason", () => {
    const ended = run([...send(1000), { kind: "transcriptRecord", record: "result", now: 4000 }]).state;
    const step = reduce(ended, { kind: "modTurnEnd", reason: "error", now: 4030 });
    expect(step.effects.some((e) => e.kind === "turnEnded")).toBe(false);
    expect(step.state.endReason).toBe("error");
    expect(turnMarks(step.state).endReason).toBe("error");
  });

  it("a new turn has no reason yet", () => {
    const { state } = run([...send(1000), { kind: "modTurnEnd", reason: "answer", now: 5000 }, ...send(9000)]);
    expect(state.inProgress).toBe(true);
    expect(state.endReason).toBeNull();
  });

  it("only the main agent's turn end is the pane's; a subagent's is not", () => {
    expect(modTurnEnd(line("turn.complete", { reason: "answer", agent: null }))).toBe("answer");
    expect(modTurnEnd(line("turn.complete", { reason: "answer", agent: "a1b2" }))).toBeNull();
    expect(modTurnEnd(line("turn.complete", { reason: "something-new", agent: null }))).toBeNull();
    expect(modTurnEnd(line("permission", { tool: "Bash" }))).toBeNull();
  });
});

describe("B618: the permission card from classic.PermissionRequest", () => {
  const write = { file_path: "/mock/alpha/notes.txt", content: "one\ntwo\nthree\n" };
  const menu = { source: "permission", header: "Create file", permission: { tool: "Create file", command: "notes.txt" }, options: [] } as unknown as AuqMenu;

  it("the prompt names its call until the call finishes or the turn ends", () => {
    let p = nextModPermission(null, line("permission", { tool: "Write", input: write, useId: "toolu_1", t: 7 }));
    expect(p).toEqual({ tool: "Write", input: write, useId: "toolu_1", at: 7 });
    expect(nextModPermission(p, line("tool.done", { tool: "Bash" }))).toBe(p);
    expect(nextModPermission(p, line("tool.done", { tool: "Write" }))).toBeNull();
    p = nextModPermission(null, line("permission", { tool: "Bash", input: { command: "ls" } }));
    expect(nextModPermission(p, line("turn.complete", { reason: "aborted", agent: null }))).toBeNull();
  });

  it("a Write card shows the whole file Claude Code asked about, numbered", () => {
    const mod: ModPermission = { tool: "Write", input: write, useId: "toolu_1", at: 7 };
    expect(modWriteFile(menu, mod)).toEqual({ title: "Create file notes.txt", name: "notes.txt", text: "1 one\n2 two\n3 three", lineCount: 3 });
    // no card up, or not a Write: the other witnesses stay
    expect(modWriteFile(null, mod)).toBeNull();
    expect(modWriteFile(menu, { ...mod, tool: "Bash", input: { command: "ls" } })).toBeNull();
  });

  it("the call's row says it waits for approval - that call only, by its id", () => {
    const block = (id: string, path: string) => ({ type: "tool_use", toolUseId: id, toolName: "Write", input: { file_path: path } }) as unknown as ToolBlock;
    const text = "Create file\nnotes.txt";
    // the text alone matches both calls that write a notes.txt
    expect(awaitsApproval(block("toolu_0", "/mock/old/notes.txt"), text)).toBe(true);
    // Claude Code named toolu_1: only it
    expect(awaitsApproval(block("toolu_0", "/mock/old/notes.txt"), text, "toolu_1")).toBe(false);
    expect(awaitsApproval(block("toolu_1", "/mock/alpha/notes.txt"), text, "toolu_1")).toBe(true);
    // no card up: nothing waits
    expect(awaitsApproval(block("toolu_1", "/mock/alpha/notes.txt"), null, "toolu_1")).toBe(false);
  });
});
