// s835 (owner, live) — a message with TWO pasted images rendered ONE thumbnail.
//
// MEASURED on this session's jsonl (line 1120): such a user row is
//   content: [{type:"text", text:"[Image #9] [Image #10]<typed text>"},
//             {type:"image", source:{type:"base64", media_type:"image/png", data:"…"}},
//             {type:"image", source:{…}}]
// — TWO image blocks. The transcript path already mapped them all; the LIVE path built the bubble
// from the text block alone, so every image after the first was dropped before it could render.
//
// This pins the shape-level half (what `imageBlockToRef` accepts and what the reducer keeps); the
// render strip itself is asserted in the Messages render tests.

import { describe, it, expect } from "vitest";
import { imageBlockToRef } from "@/lib/image-record";
import { userContentBlocks } from "@/lib/stream-json";

const IMG = (data: string) => ({
  type: "image",
  source: { type: "base64", media_type: "image/png", data },
});

const ROW = {
  content: [
    { type: "text", text: "[Image #9] [Image #10]Fired up the raw debug terminal" },
    IMG("iVBORw0KGgo="),
    IMG("iVBORw0KGgoAAA="),
  ],
};

describe("a user message with several pasted images", () => {
  it("every image block converts — not just the first", () => {
    const blocks = userContentBlocks(ROW.content);
    const refs = blocks.map(imageBlockToRef).filter(Boolean);
    expect(refs).toHaveLength(2);
    expect(refs[0]!.dataUrl).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(refs[1]!.dataUrl).toBe("data:image/png;base64,iVBORw0KGgoAAA=");
  });

  it("one image is still one", () => {
    const refs = userContentBlocks([{ type: "text", text: "one" }, IMG("AAAA")])
      .map(imageBlockToRef)
      .filter(Boolean);
    expect(refs).toHaveLength(1);
  });

  it("a non-image block never becomes an image", () => {
    expect(imageBlockToRef({ type: "text", text: "x" })).toBeNull();
    // a `url` source is refused on purpose: a viewer must not fetch from the network for a
    // transcript it is merely displaying.
    expect(imageBlockToRef({ type: "image", source: { type: "url", url: "https://x/y.png" } })).toBeNull();
  });
});
