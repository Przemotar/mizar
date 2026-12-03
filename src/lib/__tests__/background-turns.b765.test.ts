// B765 (two reports 2.12): a background command finished (a task-notification) and
// the session worked on in that turn for minutes - 15 tool calls, no prose. T1830 folds a turn a
// notification started to one row, so the whole running turn stood behind 'Background update ...
// 26 tools hidden 0:38' (29 a minute later) under a spinner, and read as a pane that stopped showing
// new messages (a restart a minute later was a coincidence). As with the action groups (B415,
// "Folded when done"): the background turn that is RUNNING stays open, its work in view; it folds
// to its row when the turn ends; a click closes it while it runs too.
import { describe, it, expect } from "vitest";
import type { RenderedMessage } from "@/lib/claude-session";
import { groupActions, computeUnitKeys } from "@/lib/action-grouping";
import { buildDisplayRows, collapseBackgroundTurns, runningBackgroundKey, type ListRow } from "@/lib/background-turns";

let n = 0;
const id = () => `b765-${n++}`;
const human = (text: string): RenderedMessage => ({ id: id(), role: "user", contentBlocks: [{ type: "text", text }], timestamp: 0, finalized: true });
const note = (summary: string): RenderedMessage => ({
  id: id(),
  role: "user",
  originLabel: "notification",
  contentBlocks: [{ type: "text", text: `<task-notification>\n<task-id>${id()}</task-id>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>` }],
  timestamp: 0,
  finalized: true,
});
const tool = (name: string): RenderedMessage => ({
  id: id(),
  role: "assistant",
  contentBlocks: [{ type: "tool_use", toolUseId: id(), toolName: name, input: { command: "x" }, result: { content: "ok", isError: false } }],
  timestamp: 0,
  finalized: true,
});
const say = (text: string): RenderedMessage => ({ id: id(), role: "assistant", contentBlocks: [{ type: "text", text }], timestamp: 0, finalized: true });

function rowsOf(msgs: RenderedMessage[], live: boolean, expanded: ReadonlySet<string> = new Set(), closed: ReadonlySet<string> = new Set()) {
  const units = groupActions(msgs);
  const keys = computeUnitKeys(units);
  const running = runningBackgroundKey(units, keys, live);
  const rows = collapseBackgroundTurns(buildDisplayRows(units, keys), units, keys, expanded, { running, closed });
  return { units, rows, running };
}
const shownUnits = (rows: ListRow[]) => rows.filter((r) => r.kind === "unit").length;
const bgRow = (rows: ListRow[]) => rows.find((r) => r.kind === "background") as Extract<ListRow, { kind: "background" }>;

// the reported shape: his question answered, a notification, then the session works on (no prose yet)
const reported = [human("can I leave you to it?"), say("Yes - I need your yes on five points."), note('Background command "Run the blind review of iteration 4" completed'), tool("Bash"), tool("Edit"), tool("TaskCreate"), tool("Bash")];

describe("B765: a running background turn stays in view", () => {
  it("while the turn runs, the background turn the session is in shows its work, its row open", () => {
    const { rows, running } = rowsOf(reported, true);
    expect(running).not.toBeNull();
    expect(bgRow(rows).expanded).toBe(true);
    expect(bgRow(rows).key).toBe(running);
    // every tool the session ran since the notification is on screen
    expect(shownUnits(rows)).toBeGreaterThanOrEqual(3);
  });

  it("when the turn ends it folds to its row (T1830), the closing reply under it (B23)", () => {
    const done = [...reported, say("Character sheets are ready.")];
    const { rows, running, units } = rowsOf(done, false);
    expect(running).toBeNull();
    expect(bgRow(rows).expanded).toBe(false);
    const shown = rows.flatMap((r) => (r.kind === "unit" ? [units[r.unitIdx]] : []));
    const text = (u: (typeof shown)[number]) => (u?.kind === "block" && u.block.type === "text" ? [u.block.text] : u?.kind === "message" ? u.msg.contentBlocks.flatMap((b) => (b.type === "text" ? [b.text] : [])) : []);
    expect(shown.some((u) => text(u).includes("Character sheets are ready."))).toBe(true);
  });

  it("a click closes the running turn's row; it stays closed while the turn runs", () => {
    const { running } = rowsOf(reported, true);
    const { rows } = rowsOf(reported, true, new Set(), new Set([running!]));
    expect(bgRow(rows).expanded).toBe(false);
  });

  it("only the turn the session is in: an earlier background turn stays folded while a later one runs", () => {
    const msgs = [human("go"), note('Agent "a" finished'), tool("Read"), say("A is in."), human("and b?"), say("Waiting."), note('Agent "b" finished'), tool("Bash")];
    const { rows, running } = rowsOf(msgs, true);
    const bgs = rows.filter((r) => r.kind === "background") as Extract<ListRow, { kind: "background" }>[];
    expect(bgs).toHaveLength(2);
    expect(bgs.map((b) => b.expanded)).toEqual([false, true]);
    expect(bgs[1]!.key).toBe(running);
  });

  it("a turn his own message opened runs as usual: no background turn is held open", () => {
    const msgs = [human("go"), note('Agent "a" finished'), tool("Read"), say("A is in."), human("next"), tool("Bash")];
    const { rows, running } = rowsOf(msgs, true);
    expect(running).toBeNull();
    expect(bgRow(rows).expanded).toBe(false);
  });
});
