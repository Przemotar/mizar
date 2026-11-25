// T1855 (s850) — the helpers of accept.mjs's `--image` step.

import { describe, it, expect } from "vitest";
import { inflateSync } from "node:zlib";
import { IMAGE_PROMPT, composerEmptied, tinyPngBase64, transcriptHasUserText } from "./image-send.mjs";

describe("tinyPngBase64", () => {
  it("is a well-formed PNG of the size asked for", () => {
    const png = Buffer.from(tinyPngBase64(4), "base64");
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
    expect(png.readUInt32BE(16)).toBe(4);
    expect(png.readUInt32BE(20)).toBe(4);
    // IDAT holds 4 rows of (1 filter byte + 4 RGB pixels).
    const idatLen = png.readUInt32BE(33);
    expect(png.subarray(37, 41).toString("ascii")).toBe("IDAT");
    expect(inflateSync(png.subarray(41, 41 + idatLen)).length).toBe(4 * (1 + 4 * 3));
    expect(png.subarray(-8, -4).toString("ascii")).toBe("IEND");
  });
});

describe("transcriptHasUserText", () => {
  const user = (content) => JSON.stringify({ type: "user", message: { role: "user", content } });

  it("finds the prompt in a string or a text block of a user turn", () => {
    expect(transcriptHasUserText(user(`/tmp/a.png ${IMAGE_PROMPT}`), IMAGE_PROMPT)).toBe(true);
    const blocks = [{ type: "image", source: {} }, { type: "text", text: `[Image #1] ${IMAGE_PROMPT}` }];
    expect(transcriptHasUserText(["{}", user(blocks)].join("\n"), IMAGE_PROMPT)).toBe(true);
  });

  it("does not count the prompt quoted by the assistant or a broken line", () => {
    const assistant = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: IMAGE_PROMPT }] } });
    expect(transcriptHasUserText(assistant, IMAGE_PROMPT)).toBe(false);
    expect(transcriptHasUserText(`{"type":"user" ${IMAGE_PROMPT}`, IMAGE_PROMPT)).toBe(false);
  });
});

describe("composerEmptied", () => {
  it("needs both an empty value and no chip", () => {
    expect(composerEmptied({ ok: true, value: "" }, { ok: false, error: "NOT_FOUND:x" })).toBe(true);
    expect(composerEmptied({ ok: true, value: "" }, { ok: true, matches: 1 })).toBe(false);
    expect(composerEmptied({ ok: true, value: IMAGE_PROMPT }, { ok: false })).toBe(false);
  });

  it("an unreadable composer is not an empty one", () => {
    expect(composerEmptied({ ok: false, error: "NOT_FOUND" }, { ok: false })).toBe(false);
    expect(composerEmptied({ ok: true }, { ok: false })).toBe(false);
  });
});
