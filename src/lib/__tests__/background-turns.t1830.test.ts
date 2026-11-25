// T1830 (owner s849) — turns started by a background notification collapse to one row.
//
// The fixture is a REAL slice of the s849 orchestrator transcript (Claude Code 2.1.280): the owner
// asks something, the session answers and dispatches workers, then two notifications arrive (a
// background command "Re-arm the 30-minute run heartbeat" and a worker "H5 host e2e on audit
// instance"), each followed by the session's own work, then the owner writes again. Record shapes,
// ids, origins, timestamps and the notification XML frame are verbatim; free text (the maintainer's words, the
// model's prose, tool inputs and outputs, the worker report body) is replaced by a length marker,
// because the launcher's source ships and the conversation is not the test's business.
//
// FALSE ZERO guard: a collapse test with no notification-shaped row passes by collapsing nothing.
// The first test pins that the fixture really carries the two notifications.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TranscriptBlock, TranscriptMessage } from "@/lib/tauri";
import type { RenderedMessage } from "@/lib/claude-session";
import { transcriptToRenderedMessages } from "@/lib/message-reducers";
import { groupActions, computeUnitKeys, type RenderUnit } from "@/lib/action-grouping";
import { buildDisplayRows, collapseBackgroundTurns, findBackgroundTurns, type ListRow } from "@/lib/background-turns";

const HERE = dirname(fileURLToPath(import.meta.url));
const raw: any[] = readFileSync(join(HERE, "fixtures", "background-turns-s849.jsonl"), "utf8")
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l));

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
      ...(r.isMeta ? { is_meta: true } : {}),
      ...(r.origin?.kind ? { origin_kind: r.origin.kind } : {}),
    };
  });
}

function pipeline(messages: RenderedMessage[], expanded: ReadonlySet<string> = new Set()) {
  const units = groupActions(messages);
  const keys = computeUnitKeys(units);
  const rows = collapseBackgroundTurns(buildDisplayRows(units, keys), units, keys, expanded);
  return { units, keys, rows };
}

const messages = transcriptToRenderedMessages(toTranscript(raw));

/** Every unit index a row list renders (a collapsed background row renders none of its units). */
function renderedUnitIdxs(rows: ListRow[]): Set<number> {
  const out = new Set<number>();
  for (const r of rows) {
    if (r.kind === "unit") out.add(r.unitIdx);
  }
  return out;
}

function textOf(u: RenderUnit | undefined): string {
  if (!u) return "";
  if (u.kind === "message") return u.msg.contentBlocks.map((b) => ("text" in b ? b.text : "")).join(" ");
  if (u.kind === "block" && u.block.type === "text") return u.block.text;
  return "";
}

describe("T1830 - the fixture is a real notification-shaped transcript (no false zero)", () => {
  it("two task-notification rows and two human rows, as measured", () => {
    expect(raw.filter((r) => r.origin?.kind === "task-notification")).toHaveLength(2);
    expect(raw.filter((r) => r.origin?.kind === "human")).toHaveLength(2);
    const notes = messages.filter((m) => m.originLabel === "notification");
    expect(notes).toHaveLength(2);
  });
});

describe("T1830 - background turns collapse, the reply to the maintainer's question stays", () => {
  const { units, rows } = pipeline(messages);
  const turns = findBackgroundTurns(units);

  it("finds exactly the two background turns, each ending before his next message", () => {
    expect(turns.map((t) => t.summary)).toEqual([
      'Background command "Re-arm the 30-minute run heartbeat" completed (exit code 0)',
      'Agent "H5 host e2e on audit instance" finished',
    ]);
    const nextHuman = units.findIndex((u, i) => i > turns[1]!.start && u.kind === "message" && u.msg.role === "user" && !u.msg.originLabel);
    expect(nextHuman).toBeGreaterThan(0);
    expect(turns[1]!.end).toBe(nextHuman - 1);
  });

  it("collapsed by default: one row per background turn; its work hidden, its closing reply shown (B23)", () => {
    const bg = rows.filter((r) => r.kind === "background");
    expect(bg).toHaveLength(2);
    const shown = renderedUnitIdxs(rows);
    for (const t of turns) {
      for (let i = t.start; i < t.replyStart; i++) expect(shown.has(i)).toBe(false);
      for (let i = t.replyStart; i <= t.end; i++) expect(shown.has(i)).toBe(true);
    }
  });

  it("the reply to HIS message keeps full weight (every unit of a human turn renders)", () => {
    const shown = renderedUnitIdxs(rows);
    const firstHuman = units.findIndex((u) => u.kind === "message" && u.msg.role === "user" && !u.msg.originLabel);
    for (let i = firstHuman; i < turns[0]!.start; i++) expect(shown.has(i)).toBe(true);
    // The session's answer to him is in there, as prose, not folded away.
    const answers = [...shown].filter((i) => i > firstHuman && i < turns[0]!.start).map((i) => textOf(units[i]));
    expect(answers.some((t) => t.includes("assistant text"))).toBe(true);
    // And the reply to his SECOND message, after the background turns, renders too.
    const lastHuman = units.length - 1 - [...units].reverse().findIndex((u) => u.kind === "message" && u.msg.role === "user" && !u.msg.originLabel);
    for (let i = lastHuman; i < units.length; i++) expect(shown.has(i)).toBe(true);
  });

  it("expanding a background row renders its units after it; the row stays to close it", () => {
    const key = (rows.find((r) => r.kind === "background") as Extract<ListRow, { kind: "background" }>).key;
    const open = pipeline(messages, new Set([key])).rows;
    const idx = open.findIndex((r) => r.kind === "background" && r.key === key);
    expect(open[idx]).toMatchObject({ expanded: true });
    const shown = renderedUnitIdxs(open);
    for (let i = turns[0]!.start; i <= turns[0]!.end; i++) expect(shown.has(i)).toBe(true);
  });

  it("B471: a background turn below his last message adds no row of its own at the end", () => {
    const beforeSecondHuman = raw.findIndex((r, i) => i > 0 && r.origin?.kind === "human");
    const cut = transcriptToRenderedMessages(toTranscript(raw.slice(0, beforeSecondHuman)));
    const { rows: r2 } = pipeline(cut);
    expect(r2.every((r) => r.kind === "unit" || r.kind === "background")).toBe(true);
  });
});

describe("T1830 - an unknown shape renders normally, never hidden", () => {
  const base = (over: Partial<RenderedMessage>): RenderedMessage => ({
    id: Math.random().toString(36),
    role: "user",
    contentBlocks: [{ type: "text", text: "x" }],
    timestamp: 0,
    finalized: true,
    ...over,
  });
  const reply = (id: string): RenderedMessage => ({
    id,
    role: "assistant",
    contentBlocks: [{ type: "text", text: `reply ${id}` }],
    timestamp: 0,
    finalized: true,
  });

  it("a notification label on a body that is not a notification: no collapse", () => {
    const msgs = [base({ originLabel: "notification", contentBlocks: [{ type: "text", text: "<system-reminder>only</system-reminder>" }] }), reply("a")];
    const { rows } = pipeline(msgs);
    expect(rows.some((r) => r.kind === "background")).toBe(false);
    expect(rows).toHaveLength(2);
  });

  it("notification XML typed or pasted by HIM (human origin): no collapse", () => {
    const xml = "<task-notification>\n<task-id>abc</task-id>\n<status>completed</status>\n<summary>quoted</summary>\n</task-notification>";
    const msgs = [base({ contentBlocks: [{ type: "text", text: xml }] }), reply("b")];
    const { rows } = pipeline(msgs);
    expect(rows.some((r) => r.kind === "background")).toBe(false);
  });

  it("an unmarked user row (machinery) is not treated as background", () => {
    const msgs = [base({ originLabel: "command expansion" }), reply("c")];
    expect(pipeline(msgs).rows.some((r) => r.kind === "background")).toBe(false);
  });
});

// B23 (owner 2026-09-29, "critical"): the shape of the reported session - three worker
// notifications in a row, each answered by the session with work and then prose; the last one
// delivers the finished result and its link. The collapse hid all of it, and after a resume it read
// as lost messages. Owner's pick: the work folds, the closing reply always shows.
describe("B23 - a background turn's closing reply is never hidden", () => {
  let n = 0;
  const id = () => `m${n++}`;
  const human = (text: string): RenderedMessage => ({ id: id(), role: "user", contentBlocks: [{ type: "text", text }], timestamp: 0, finalized: true });
  const note = (summary: string): RenderedMessage => ({
    id: id(),
    role: "user",
    originLabel: "notification",
    contentBlocks: [{ type: "text", text: `<task-notification>
<task-id>${id()}</task-id>
<status>completed</status>
<summary>${summary}</summary>
</task-notification>` }],
    timestamp: 0,
    finalized: true,
  });
  const tool = (name: string): RenderedMessage => ({
    id: id(),
    role: "assistant",
    contentBlocks: [{ type: "tool_use", toolUseId: id(), toolName: name, input: { file_path: "a.md" }, result: { content: "ok", isError: false } }],
    timestamp: 0,
    finalized: true,
  });
  const say = (text: string): RenderedMessage => ({ id: id(), role: "assistant", contentBlocks: [{ type: "text", text }], timestamp: 0, finalized: true });

  const msgs: RenderedMessage[] = [
    human("benchmark the libraries"),
    say("Both waves are running."),
    note('Agent "wave 2" finished'),
    tool("Read"),
    say("Ten of eleven reports are in."),
    note('Agent "wave 1" finished'),
    say("All eleven reports are ready."),
    note('Agent "issues" finished'),
    tool("Read"),
    tool("Write"),
    tool("Artifact"),
    say("The page is ready: https://example.test/page"),
  ];
  const { units, rows } = pipeline(msgs);
  const turns = findBackgroundTurns(units);
  const visibleText = rows
    .flatMap((r) => (r.kind === "unit" ? [r.unitIdx] : []))
    .map((i) => textOf(units[i]))
    .join(" | ");

  it("three background turns, three rows", () => {
    expect(turns).toHaveLength(3);
    expect(rows.filter((r) => r.kind === "background")).toHaveLength(3);
  });

  it("every closing reply shows with the rows closed - the finished result and its link above all", () => {
    expect(visibleText).toContain("Ten of eleven reports are in.");
    expect(visibleText).toContain("All eleven reports are ready.");
    expect(visibleText).toContain("The page is ready: https://example.test/page");
  });

  it("the work is what folds, and the row counts it", () => {
    expect(turns.map((t) => t.hiddenTools)).toEqual([1, 0, 3]);
  });

  it("a turn that ends in work (no closing prose) keeps it all behind the row", () => {
    const { units: u2 } = pipeline([human("go"), note('Agent "x" finished'), tool("Bash")]);
    const [t] = findBackgroundTurns(u2);
    expect(t!.replyStart).toBe(t!.end + 1);
    expect(t!.hiddenTools).toBe(1);
  });

  // B283 (2026-10-22, found in gate renders): the turn's `result` lands as a system row (the
  // "Whisked for 9s · done" footer) AFTER the closing reply, inside the background turn. The reply
  // search started from that footer, found no prose, and the last background turn's reply - the
  // one the session ends on - folded behind its row with the work.
  it("the closing reply still shows when the turn's footer (a system row) follows it", () => {
    const footer: RenderedMessage = { id: id(), role: "system", contentBlocks: [{ type: "system", text: "✻ Whisked for 9s · done 16:20" }], timestamp: 0, finalized: true };
    const { units: u2, rows: r2 } = pipeline([human("go"), note('Agent "x" finished'), tool("Read"), say("Start-up is unchanged at 0.9 s."), footer]);
    const [t] = findBackgroundTurns(u2);
    expect(t!.end).toBe(u2.length - 1);
    const shown = r2.flatMap((r) => (r.kind === "unit" ? [r.unitIdx] : [])).map((i) => textOf(u2[i])).join(" | ");
    expect(shown).toContain("Start-up is unchanged at 0.9 s.");
    expect(shown).toContain("Whisked for 9s");
    expect(t!.hiddenTools).toBe(1);
  });

  it("a turn that ends in work and then its footer still keeps it all behind the row", () => {
    const footer: RenderedMessage = { id: id(), role: "system", contentBlocks: [{ type: "system", text: "✻ Whisked for 9s" }], timestamp: 0, finalized: true };
    const { units: u2 } = pipeline([human("go"), note('Agent "x" finished'), tool("Bash"), footer]);
    const [t] = findBackgroundTurns(u2);
    expect(t!.replyStart).toBe(t!.end + 1);
  });
});
