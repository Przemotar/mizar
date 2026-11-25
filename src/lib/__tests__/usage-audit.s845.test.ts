// T1760 step 1 — the usage-audit instrument's METHOD, pinned on a hand-built transcript whose
// arithmetic is known in advance.
//
// Why a synthetic fixture and not a real one: the point of these cases is that each number has a
// derivation, and a fixture whose right answer is itself computed by the thing under test proves
// nothing. The real transcript is what the report's numbers come from; this is what says the method
// is the one described.
//
// FAILS BEFORE: the instrument did not exist. Two of its rules were found BY measuring and are
// pinned here because both were wrong in the first cut:
//   * the assistant's own OUTPUT is part of the next prompt (a 374-char result looked like 9 000
//     tokens - it was a thinking block);
//   * an attachment row's size is its PAYLOAD, not the whole row (a `queued_command` carries an
//     `origin` copy of the record it came from; stringifying it reported 250 k chars for 12 rows).

import { describe, it, expect } from "vitest";
import {
  usageOf,
  apiCalls,
  rounds,
  perTool,
  perUser,
  attachments,
  attachmentSize,
  whatLoaded,
  calibration,
  CALIB_BAND,
  EXACT_OTHER_CHARS_MAX,
} from "../../../scripts/usage-audit.mjs";

const iso = (n: number) => new Date(1_700_000_000_000 + n * 1000).toISOString();

const assistant = (
  requestId: string,
  at: number,
  usage: Record<string, number>,
  content: unknown[] = [],
) => ({ type: "assistant", requestId, timestamp: iso(at), message: { model: "claude-opus-5", content, usage } });

const toolResult = (id: string, at: number, text: string) => ({
  type: "user",
  timestamp: iso(at),
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] },
});

const userText = (at: number, text: string) => ({
  type: "user",
  timestamp: iso(at),
  message: { role: "user", content: [{ type: "text", text }] },
});

const attachmentRow = (at: number, attachment: Record<string, unknown>) => ({
  type: "attachment",
  timestamp: iso(at),
  attachment,
});

describe("usage-audit: the arithmetic", () => {
  it("prompt_total is the three prompt halves; a call is collapsed by requestId", () => {
    expect(usageOf({ input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: 7 }))
      .toEqual({ promptTotal: 115, uncached: 10, cacheRead: 100, cacheWrite: 5, output: 7 });
    // Three rows of ONE request (one per content block) are one call, not three.
    const calls = apiCalls([
      assistant("req-1", 1, { input_tokens: 1, cache_read_input_tokens: 999, output_tokens: 10 }),
      assistant("req-1", 2, { input_tokens: 1, cache_read_input_tokens: 999, output_tokens: 10 }),
      assistant("req-2", 3, { input_tokens: 1, cache_read_input_tokens: 2000, output_tokens: 4 }),
    ]);
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.promptTotal)).toEqual([1000, 2001]);
  });

  it("THE RULE THAT WAS WRONG FIRST: the round delta subtracts the assistant's own output", () => {
    const rowsIn = [
      assistant("r1", 1, { input_tokens: 0, cache_read_input_tokens: 1000, output_tokens: 300 }, [
        { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
      ]),
      toolResult("t1", 2, "x".repeat(200)),
      assistant("r2", 3, { input_tokens: 0, cache_read_input_tokens: 1400, output_tokens: 10 }),
    ];
    const calls = apiCalls(rowsIn);
    const rd = rounds(rowsIn, calls);
    expect(rd[0]!.rawDelta).toBe(400); // what the prompt grew by
    expect(rd[0]!.outputBefore).toBe(300); // the model's own reply, echoed into the next prompt
    expect(rd[0]!.delta).toBe(100); // what the tool result actually cost
  });

  it("one result in a round is `exact`; several are `split N` with no fabricated per-item number", () => {
    const rowsIn = [
      assistant("r1", 1, { cache_read_input_tokens: 1000, output_tokens: 0 }, [
        { type: "tool_use", id: "t1", name: "Bash", input: {} },
        { type: "tool_use", id: "t2", name: "Read", input: {} },
      ]),
      toolResult("t1", 2, "a".repeat(100)),
      toolResult("t2", 3, "b".repeat(100)),
      assistant("r2", 4, { cache_read_input_tokens: 1300, output_tokens: 0 }),
    ];
    const tools = perTool(rounds(rowsIn, apiCalls(rowsIn)), new Map());
    const t1 = (tools as Map<string, Record<string, unknown>>).get("t1")!;
    expect(t1.source).toBe("split");
    expect(t1.nInRound).toBe(2);
    expect(t1.tokens).toBeNull(); // the round's 300 is known; its split is not
    expect(t1.roundDelta).toBe(300);
  });

  it("a per-turn reminder does not spoil a round, but a big attachment does - and the amount is recorded", () => {
    const build = (attChars: number) => {
      const rowsIn = [
        assistant("r1", 1, { cache_read_input_tokens: 1000, output_tokens: 0 }, [
          { type: "tool_use", id: "t1", name: "Bash", input: {} },
        ]),
        attachmentRow(2, { type: "total_tokens_reminder", content: "r".repeat(attChars) }),
        toolResult("t1", 3, "x".repeat(400)),
        assistant("r2", 4, { cache_read_input_tokens: 1250, output_tokens: 0 }),
      ];
      return (perTool(rounds(rowsIn, apiCalls(rowsIn)), new Map()) as Map<string, Record<string, unknown>>).get("t1")!;
    };
    const small = build(50);
    expect(small.source).toBe("exact");
    expect(small.othersChars).toBe(50);
    const big = build(EXACT_OTHER_CHARS_MAX + 1);
    expect(big.source).toBe("split");
    expect(big.tokens).toBeNull();
  });

  it("a user message alone in its round is exact; one that shares it is not", () => {
    const alone = [
      assistant("r1", 1, { cache_read_input_tokens: 1000, output_tokens: 0 }),
      userText(2, "do the thing"),
      assistant("r2", 3, { cache_read_input_tokens: 1090, output_tokens: 0 }),
    ];
    expect(perUser(rounds(alone, apiCalls(alone)))[0]).toMatchObject({ tokens: 90, source: "exact" });
    const shared = [
      assistant("r1", 1, { cache_read_input_tokens: 1000, output_tokens: 0 }, [
        { type: "tool_use", id: "t1", name: "Bash", input: {} },
      ]),
      toolResult("t1", 2, "x"),
      userText(3, "and this too"),
      assistant("r2", 4, { cache_read_input_tokens: 1500, output_tokens: 0 }),
    ];
    expect(perUser(rounds(shared, apiCalls(shared)))[0]).toMatchObject({ tokens: null, source: "split" });
  });
});

describe("usage-audit: the hidden context", () => {
  it("THE OTHER RULE THAT WAS WRONG FIRST: an attachment's size is its PAYLOAD", () => {
    // A `queued_command` carries an `origin` copy of the whole record it came from.
    expect(
      attachmentSize({ type: "queued_command", prompt: "p".repeat(104), origin: { message: "x".repeat(20_000) } }),
    ).toBe(104);
    // `prompt_snapshot.systemPrompt` is an ARRAY of blocks (measured shape).
    expect(attachmentSize({ type: "prompt_snapshot", systemPrompt: [{ text: "abc" }, { text: "de" }] })).toBe(5);
    // `instructions.files[].content` are the loaded files.
    expect(attachmentSize({ type: "instructions", files: [{ content: "abcd" }, { content: "ef" }] })).toBe(6);
  });

  it("rows are grouped by type, counted and sorted by weight", () => {
    const rowsIn = [
      attachmentRow(1, { type: "skill_listing", content: "s".repeat(100), skillCount: 7 }),
      attachmentRow(2, { type: "total_tokens_reminder", content: "r".repeat(10) }),
      attachmentRow(3, { type: "total_tokens_reminder", content: "r".repeat(10) }),
    ];
    expect(attachments(rowsIn)).toEqual([
      { type: "skill_listing", n: 1, chars: 100 },
      { type: "total_tokens_reminder", n: 2, chars: 20 },
    ]);
  });

  it("what loaded before the first message: the prompt, the files, the skill count", () => {
    const loaded = whatLoaded([
      attachmentRow(1, { type: "prompt_snapshot", systemPrompt: [{ text: "S".repeat(538) }] }),
      attachmentRow(2, { type: "instructions", files: [{ path: "/a/CLAUDE.md", content: "c".repeat(5229) }] }),
      attachmentRow(3, { type: "skill_listing", content: "k".repeat(24_875), skillCount: 50 }),
    ]);
    expect(loaded.systemPromptChars).toBe(538);
    expect(loaded.files).toEqual([{ path: "/a/CLAUDE.md", type: null, chars: 5229 }]);
    expect(loaded.skills).toEqual({ chars: 24_875, count: 50 });
  });
});

describe("usage-audit: the calibration is honest about what it dropped", () => {
  it("only exact rounds inside the stated band, and the counts say how many were left out", () => {
    const tools = new Map<string, Record<string, unknown>>([
      ["a", { tool: "Bash", source: "exact", tokens: 1000, resultChars: 1900 }], // 1.90
      ["b", { tool: "Bash", source: "exact", tokens: 1000, resultChars: 2100 }], // 2.10
      ["c", { tool: "Read", source: "exact", tokens: 2600, resultChars: 358_700 }], // 138 - truncated
      ["d", { tool: "Bash", source: "split", tokens: null, resultChars: 500 }], // not exact
    ]);
    const c = calibration(tools as never);
    expect(c.n).toBe(2);
    expect(c.consideredN).toBe(3);
    expect(c.droppedOutsideBand).toBe(1);
    expect(c.band).toEqual(CALIB_BAND);
    expect(c.median).toBeCloseTo(2.1, 5);
    expect(c.byTool[0]).toMatchObject({ tool: "Bash", n: 2 });
  });
});
