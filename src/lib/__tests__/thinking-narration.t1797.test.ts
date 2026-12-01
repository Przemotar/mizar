// T1797 (s848) - on Claude Opus 5.5 the agent's between-tool progress note is a `thinking` block
// whose signature says "narration". The fixture is seven real entries from the s848 transcript
// (Claude Code 2.1.280, claude-opus-5-5), content blocks and signatures verbatim, tool_result text
// cut to 200 chars: a reasoning block + its progress note + a tool call, then a lone reasoning
// block + a tool call.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RenderedMessage } from "@/lib/claude-session";
import type { TranscriptMessage, TranscriptBlock } from "@/lib/tauri";
import { finalizeAssistantMessage, transcriptToRenderedMessages } from "@/lib/message-reducers";
import { groupActions } from "@/lib/action-grouping";
import { isNarrationSignature, thinkingSignatureKind } from "@/lib/thinking-narration";
import { blockAsMarkdown } from "@/components/session/ResumeViewer";
import type { FixtureRecord } from "@/__tests__/helpers/transcript-fixture";
import type { RawContentBlock } from "@/lib/claude-session";

/** This fixture's blocks: thinking with its signature, tool calls and their results. */
type NarrationBlock = RawContentBlock & { type: string; thinking: string; signature: string; id: string; name: string; tool_use_id: string; is_error?: boolean };
const HERE = dirname(fileURLToPath(import.meta.url));
const entries = readFileSync(join(HERE, "fixtures", "opus-5-5-narration.jsonl"), "utf8")
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Omit<FixtureRecord, "message"> & { message: { id: string; role: string; content: NarrationBlock[] } });

const REASONING_1 = entries[0].message.content[0];
const NOTE_1 = entries[1].message.content[0];
const REASONING_2 = entries[4].message.content[0];

/** The shape the Rust transcript reader (resume.rs) hands the UI for these entries. */
function asTranscript(): TranscriptMessage[] {
  return entries.map((e) => {
    const blocks: TranscriptBlock[] = e.message.content.map((b) => {
      const base = { text: null, tool_use_id: null, tool_name: null, tool_input: null, tool_result_content: null, is_error: null };
      if (b.type === "thinking") return { ...base, kind: "thinking", text: b.thinking, signature: b.signature };
      if (b.type === "tool_use") return { ...base, kind: "tool_use", tool_use_id: b.id, tool_name: b.name, tool_input: b.input };
      return {
        ...base,
        kind: "tool_result",
        tool_use_id: b.tool_use_id,
        tool_result_content: typeof b.content === "string" ? b.content : JSON.stringify(b.content),
        is_error: b.is_error ?? false,
      };
    });
    return { role: e.message.role, blocks, timestamp: e.timestamp };
  });
}

function blockShape(msgs: RenderedMessage[]): string[] {
  return msgs.flatMap((m) =>
    m.contentBlocks.map((b) => (b.type === "tool_use" ? `tool_use:${b.toolName}` : b.type)),
  );
}

describe("T1797 - the signature marks the progress note", () => {
  it("decodes the real Opus 5.5 signatures: reasoning = thinking, the note = narration", () => {
    expect(thinkingSignatureKind(REASONING_1.signature)).toBe("thinking");
    expect(thinkingSignatureKind(NOTE_1.signature)).toBe("narration");
    expect(thinkingSignatureKind(REASONING_2.signature)).toBe("thinking");
    expect(isNarrationSignature(NOTE_1.signature)).toBe(true);
    expect(isNarrationSignature(REASONING_1.signature)).toBe(false);
  });

  it("an absent or undecodable signature reads as reasoning (the old behaviour)", () => {
    for (const sig of [undefined, null, "", "not base64 !!", "CAQS", btoa(String.fromCharCode(255, 255, 255))]) {
      expect(isNarrationSignature(sig)).toBe(false);
    }
  });
});

describe("T1797 - transcript path (resume + PTY panes)", () => {
  const msgs = transcriptToRenderedMessages(asTranscript());

  it("reasoning + note: the note becomes an assistant message, the reasoning stays thinking", () => {
    const shape = blockShape(msgs);
    expect(shape).toEqual([
      "thinking",
      "text",
      "tool_use:ToolSearch",
      "thinking",
      "tool_use:WebFetch",
    ]);
    const text = msgs.flatMap((m) => m.contentBlocks).find((b) => b.type === "text");
    expect(text && text.type === "text" && text.text).toBe(NOTE_1.thinking);
  });

  it("renders one folded thinking + one message for the pair; the lone reasoning stays folded", () => {
    const units = groupActions(msgs);
    const flat = units.flatMap((u) =>
      u.kind === "group"
        ? u.items.map((i) => (i.kind === "tool" ? "tool" : i.kind))
        : u.kind === "block"
          ? [u.block.type]
          : ["message"],
    );
    expect(flat.filter((k) => k === "thinking")).toHaveLength(2);
    // The note is a top-level message block, never folded into an action group.
    const noteUnit = units.find(
      (u) => u.kind === "block" && u.block.type === "text" && u.block.text === NOTE_1.thinking,
    );
    expect(noteUnit).toBeDefined();
  });

  it("the resume preview shows the note as plain text and labels only reasoning", () => {
    const [r, n] = asTranscript().slice(0, 2).map((m) => blockAsMarkdown(m.blocks[0]!));
    expect(r!.startsWith("_(thinking)_")).toBe(true);
    expect(n).toBe(NOTE_1.thinking);
  });
});

describe("T1797 - live stream-json path", () => {
  it("per-block assistant events: the note is text, the reasoning thinking", () => {
    let msgs: RenderedMessage[] = [];
    for (const e of entries.filter((x) => x.type === "assistant")) {
      msgs = finalizeAssistantMessage(msgs, { type: "assistant", message: e.message });
    }
    expect(blockShape(msgs)).toEqual([
      "thinking",
      "text",
      "tool_use:ToolSearch",
      "thinking",
      "tool_use:WebFetch",
    ]);
  });
});
