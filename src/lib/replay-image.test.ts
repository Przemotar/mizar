// T1790 — replaying a user row that is `[Image #1]` + inline bytes must show the PICTURE.
//
// What it did instead: the Rust reader synthesised the text "📎 _[Attached image]_" for every
// `image` content block, so a resumed session showed a note where the live one showed the
// screenshot. The bytes are in the transcript (Claude Code writes them inline) and they were
// already parsed — they simply stopped at the reader.
//
// The fixture is the shape CC writes for a pasted screenshot with a caption: its own `[Image #N]`
// marker as the text block, then the image block. The Rust half is gated in `resume.rs`
// (`image_block_carries_its_bytes_to_the_ui`); this is the TS half, from the reader's output down.

import { describe, expect, it } from "vitest";
import { transcriptToRenderedMessages } from "./message-reducers";
import type { TranscriptMessage } from "@/lib/tauri";

const PNG_1PX =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** The row as the Rust reader now hands it over: marker text, then the bytes. */
const ROW: TranscriptMessage[] = [
  {
    role: "user",
    blocks: [
      { kind: "text", text: "[Image #1]what is wrong here?", tool_use_id: null, tool_name: null, tool_input: null, tool_result_content: null, is_error: null },
      { kind: "image", text: PNG_1PX, tool_use_id: null, tool_name: null, tool_input: null, tool_result_content: null, is_error: null },
    ],
    timestamp: "2026-09-20T10:00:00.000Z",
  } as unknown as TranscriptMessage,
];

describe("replaying a message with an inline picture", () => {
  const msgs = transcriptToRenderedMessages(ROW);

  it("is ONE bubble", () => {
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.role).toBe("user");
  });

  it("carries a thumbnail, not a note about an attachment", () => {
    const images = msgs[0]!.contentBlocks.filter((b) => b.type === "image");
    expect(images, "no image block reached the bubble").toHaveLength(1);
    expect((images[0] as { dataUrl: string | null }).dataUrl).toBe(PNG_1PX);
    const text = msgs[0]!.contentBlocks
      .filter((b) => b.type === "text")
      .map((b) => (b as { text: string }).text)
      .join(" ");
    expect(text).not.toContain("Attached image");
  });

  it("keeps the operator's words", () => {
    const text = msgs[0]!.contentBlocks
      .filter((b) => b.type === "text")
      .map((b) => (b as { text: string }).text)
      .join(" ");
    expect(text).toContain("what is wrong here?");
  });
});

describe("a wordless picture", () => {
  it("still renders as a message rather than being skipped as protocol noise", () => {
    const msgs = transcriptToRenderedMessages([
      {
        role: "user",
        blocks: [
          { kind: "image", text: PNG_1PX, tool_use_id: null, tool_name: null, tool_input: null, tool_result_content: null, is_error: null },
        ],
        timestamp: "2026-09-20T10:01:00.000Z",
      } as unknown as TranscriptMessage,
    ]);
    // The `hasNonToolResult` gate drops user messages with nothing to show; an image IS something.
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.contentBlocks.filter((b) => b.type === "image")).toHaveLength(1);
  });
});
