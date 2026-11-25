// B324 review (an older bug beside B324): on a RESUMED transcript, mergeConsecutiveSameRole joined
// Claude Code's interrupt row ("[Request interrupted by user for tool use]" / "[Request interrupted
// by user]") with his next prompt when it came within 5 minutes (two user rows, no label), and a
// user message draws only its FIRST text block - so after a resume he saw "Declined by you" /
// "Interrupted by user" and his next prompt was not drawn at all. The live path never merged them
// (it merges by message id).

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { transcriptToRenderedMessages, mergeConsecutiveSameRole } from "../message-reducers";
import { settleInterruptRows } from "../conversation-new";
import type { RenderedMessage } from "../claude-session";
import type { TranscriptBlock, TranscriptMessage } from "../tauri";

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function tb(partial: Partial<TranscriptBlock> & { kind: string }): TranscriptBlock {
  return {
    kind: partial.kind,
    text: partial.text ?? null,
    tool_use_id: partial.tool_use_id ?? null,
    tool_name: partial.tool_name ?? null,
    tool_input: partial.tool_input ?? null,
    tool_result_content: partial.tool_result_content ?? null,
    is_error: partial.is_error ?? null,
  };
}
const tm = (role: string, blocks: TranscriptBlock[], timestamp: string): TranscriptMessage => ({ role, blocks, timestamp });
const userText = (text: string, ts: string) => tm("user", [tb({ kind: "text", text })], ts);

const NO =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";

const texts = (msgs: RenderedMessage[]) =>
  msgs.map((m) => m.contentBlocks.filter((b) => b.type === "text").map((b) => (b as { text: string }).text));

describe("B324 review - a resumed interrupt row never swallows his next prompt", () => {
  it("a declined call: the echo row goes, his next prompt is its own message", () => {
    const out = transcriptToRenderedMessages([
      userText("Append one line to notes.txt.", "2026-10-23T10:00:00Z"),
      tm("assistant", [tb({ kind: "tool_use", tool_use_id: "tu1", tool_name: "Bash", tool_input: { command: "echo one >> notes.txt" } })], "2026-10-23T10:00:05Z"),
      tm("user", [tb({ kind: "tool_result", tool_use_id: "tu1", tool_result_content: NO, is_error: true })], "2026-10-23T10:00:10Z"),
      userText("[Request interrupted by user for tool use]", "2026-10-23T10:00:10Z"),
      userText("Use the other file instead.", "2026-10-23T10:01:00Z"),
    ]);
    expect(texts(out)).toEqual([["Append one line to notes.txt."], [], ["[Request interrupted by user for tool use]"], ["Use the other file instead."]]);
    expect(texts(settleInterruptRows(out))).toEqual([["Append one line to notes.txt."], [], ["Use the other file instead."]]);
  });
  it("a plain Esc: the interrupt line and his next prompt are two messages", () => {
    const out = transcriptToRenderedMessages([
      userText("Count to 200.", "2026-10-23T10:00:00Z"),
      tm("assistant", [tb({ kind: "text", text: "1, 2, 3" })], "2026-10-23T10:00:02Z"),
      userText("[Request interrupted by user]", "2026-10-23T10:00:03Z"),
      userText("Stop at 10 instead.", "2026-10-23T10:00:20Z"),
    ]);
    expect(texts(out).slice(2)).toEqual([["[Request interrupted by user]"], ["Stop at 10 instead."]]);
  });
});

describe("B324 review - no merge hides a user row's text", () => {
  const m = (id: string, ts: number, text: string): RenderedMessage => ({ id, role: "user", timestamp: ts, finalized: true, contentBlocks: [{ type: "text", text }] });
  it("two of his prompts within 5 minutes stay two messages (a user row draws one text block)", () => {
    expect(mergeConsecutiveSameRole([m("a", 0, "first"), m("b", 1000, "second")])).toHaveLength(2);
  });
  it("an image-only row still joins the prompt before it", () => {
    const img: RenderedMessage = { id: "c", role: "user", timestamp: 1000, finalized: true, contentBlocks: [{ type: "image", dataUrl: "data:image/png;base64,AA", path: null, caption: "" }] };
    const out = mergeConsecutiveSameRole([m("a", 0, "look at this"), img]);
    expect(out).toHaveLength(1);
    expect(out[0]!.contentBlocks.map((b) => b.type)).toEqual(["text", "image"]);
  });
});
