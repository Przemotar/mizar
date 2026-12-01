// B654 (5): a recorded Claude Code transcript (a JSONL fixture) as the tests read it - its records
// typed loosely as Claude Code writes them, and the shape the Rust transcript reader (resume.rs
// parse_transcript_file) hands the UI. Shared by the fixture tests instead of an `any` each.
import { readFileSync } from "node:fs";
import type { TranscriptBlock, TranscriptMessage } from "@/lib/ipc/resume";
import type { RawContentBlock } from "@/lib/claude-session";

/** One JSONL record of a recorded session, the fields the tests read. */
export interface FixtureRecord {
  type?: string;
  uuid?: string;
  timestamp: string | null;
  isMeta?: boolean;
  origin?: { kind?: string };
  effort?: string;
  perTurnEffort?: string;
  message: { role: string; model?: string; content: string | RawContentBlock[] };
}

/** The records of a JSONL fixture file. */
export function loadFixture(path: string): FixtureRecord[] {
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l) as FixtureRecord);
}

const block = (b: Partial<TranscriptBlock> & { kind: string }): TranscriptBlock => ({
  text: null,
  tool_use_id: null,
  tool_name: null,
  tool_input: null,
  tool_result_content: null,
  is_error: null,
  ...b,
});

/** The records as the transcript reader returns them (text, thinking, tool use, tool result). */
export function toTranscript(rows: FixtureRecord[]): TranscriptMessage[] {
  return rows.map((r) => {
    const c = r.message.content;
    const blocks: TranscriptBlock[] =
      typeof c === "string"
        ? [block({ kind: "text", text: c })]
        : c.map((b) =>
            b.type === "text"
              ? block({ kind: "text", text: b.text ?? null })
              : b.type === "thinking"
                ? block({ kind: "thinking", text: b.thinking ?? null })
                : b.type === "tool_use"
                  ? block({ kind: "tool_use", tool_use_id: b.id ?? null, tool_name: b.name ?? null, tool_input: b.input })
                  : block({ kind: "tool_result", tool_use_id: (b.tool_use_id as string) ?? null, tool_result_content: b.content as string, is_error: (b.is_error as boolean) ?? null }),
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
