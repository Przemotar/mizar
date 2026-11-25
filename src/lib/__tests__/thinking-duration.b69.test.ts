// B69 (2026-10-06) - since Claude Code 2.1.287 the assistant record that carries a thinking block
// also carries `thinkingDurationMs` (measured on 2.1.291: one thinking block per record,
// `apiBlockIndex` 0, e.g. 1735 / 6723 / 35640 ms). The terminal shows it as "Thought for 2s"; the
// pane's fold said "Thought" because nothing carried the number to it.

import { describe, it, expect } from "vitest";
import type { TranscriptMessage } from "@/lib/tauri";
import { finalizeAssistantMessage, transcriptToRenderedMessages } from "@/lib/message-reducers";

const thinkingOf = (blocks: { type: string }[]) => blocks.find((b) => b.type === "thinking") as
  | { type: "thinking"; thinking: string; durationMs?: number }
  | undefined;

describe("B69: the thinking fold gets the record's thinkingDurationMs", () => {
  it("live: the outer record's duration lands on its thinking block", () => {
    const out = finalizeAssistantMessage([], {
      type: "assistant",
      thinkingDurationMs: 6723,
      message: { id: "m1", content: [{ type: "thinking", thinking: "weighing it", signature: "" }] },
    });
    expect(thinkingOf(out[0]!.contentBlocks)).toEqual({ type: "thinking", thinking: "weighing it", durationMs: 6723 });
  });

  it("live: no field, zero, or garbage claims no time", () => {
    for (const v of [undefined, 0, -5, "6723", Number.NaN]) {
      const out = finalizeAssistantMessage([], {
        type: "assistant",
        thinkingDurationMs: v,
        message: { id: "m1", content: [{ type: "thinking", thinking: "hm", signature: "" }] },
      });
      expect(thinkingOf(out[0]!.contentBlocks)).toEqual({ type: "thinking", thinking: "hm" });
    }
  });

  // B493 (17): on replay the fold takes the span Claude Code prints (the record before it to the
  // thinking record), the field being its floor; a record without the field still shows no time.
  it("replay: the Rust reader's thinking_duration_ms lands on the block too", () => {
    const transcript: TranscriptMessage[] = [
      {
        role: "user",
        timestamp: "2026-10-06T08:59:58.000Z",
        blocks: [{ kind: "text", text: "look", tool_use_id: null, tool_name: null, tool_input: null, tool_result_content: null, is_error: null }],
      },
      {
        role: "assistant",
        timestamp: "2026-10-06T09:00:00.000Z",
        thinking_duration_ms: 1735,
        blocks: [
          {
            kind: "thinking",
            text: "first look",
            tool_use_id: null,
            tool_name: null,
            tool_input: null,
            tool_result_content: null,
            is_error: null,
          },
        ],
      },
      {
        role: "assistant",
        timestamp: "2026-10-06T09:00:05.000Z",
        blocks: [
          {
            kind: "thinking",
            text: "an older record",
            tool_use_id: null,
            tool_name: null,
            tool_input: null,
            tool_result_content: null,
            is_error: null,
          },
        ],
      },
    ];
    const out = transcriptToRenderedMessages(transcript);
    const blocks = out.flatMap((m) => m.contentBlocks).filter((b) => b.type === "thinking");
    expect(blocks).toEqual([
      { type: "thinking", thinking: "first look", durationMs: 2000 },
      { type: "thinking", thinking: "an older record" },
    ]);
  });
});
