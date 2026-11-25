// s839 perf harness — read a real Claude Code JSONL transcript (READ-ONLY) and map it to the
// TranscriptMessage shape the Rust `read_resume_transcript` command returns, so the render cost
// measured here is the cost of the owner's actual session, not of synthetic data.

import { readFileSync, existsSync } from "node:fs";
import type { TranscriptMessage, TranscriptBlock } from "@/lib/tauri";

// R37: the default is the checked-in LONG synthetic transcript (scripts/gen-perf-fixture.mjs) - a
// path to one machine's own session made the test silently measure nothing everywhere else.
export const OWNER_TRANSCRIPT =
  process.env.LC_PERF_TRANSCRIPT ?? "tests/fixtures/transcript-long-synthetic.jsonl";

function textOf(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (Array.isArray(v))
    return v.map((b: any) => (typeof b?.text === "string" ? b.text : "")).join("");
  return null;
}

/** Best-effort JS mirror of the Rust transcript parser (kinds text/thinking/tool_use/tool_result). */
export function loadTranscript(path = OWNER_TRANSCRIPT, tail?: number): TranscriptMessage[] {
  // R37: a missing transcript is an error - an empty list made the perf test pass on nothing.
  if (!existsSync(path)) throw new Error(`perf transcript not found: ${path} (set LC_PERF_TRANSCRIPT, or run scripts/gen-perf-fixture.mjs)`);
  const lines = readFileSync(path, "utf8").split("\n");
  const out: TranscriptMessage[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let rec: any;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    const msg = rec?.message;
    if (!msg || (rec.type !== "user" && rec.type !== "assistant")) continue;
    const content = Array.isArray(msg.content)
      ? msg.content
      : typeof msg.content === "string"
        ? [{ type: "text", text: msg.content }]
        : [];
    const blocks: TranscriptBlock[] = [];
    for (const b of content) {
      const base = {
        text: null,
        tool_use_id: null,
        tool_name: null,
        tool_input: null,
        tool_result_content: null,
        is_error: null,
      };
      if (b?.type === "text") blocks.push({ ...base, kind: "text", text: String(b.text ?? "") });
      else if (b?.type === "thinking")
        blocks.push({ ...base, kind: "thinking", text: String(b.thinking ?? b.text ?? "") });
      else if (b?.type === "tool_use")
        blocks.push({
          ...base,
          kind: "tool_use",
          tool_use_id: b.id ?? null,
          tool_name: b.name ?? null,
          tool_input: b.input ?? {},
        });
      else if (b?.type === "tool_result")
        blocks.push({
          ...base,
          kind: "tool_result",
          tool_use_id: b.tool_use_id ?? null,
          tool_result_content: textOf(b.content),
          is_error: b.is_error === true,
        });
    }
    if (blocks.length === 0) continue;
    out.push({
      role: rec.type,
      blocks,
      timestamp: rec.timestamp ?? null,
      is_meta: rec.isMeta === true ? true : undefined,
      origin_kind: rec?.origin?.kind ?? undefined,
    });
  }
  return tail && out.length > tail ? out.slice(-tail) : out;
}
