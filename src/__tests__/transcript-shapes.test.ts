// T1748 — the inventory IS the test.
//
// `scripts/transcript-shapes.mjs` walks a transcript and classifies every shape Claude Code wrote
// into it. A shape in neither RENDERED nor KNOWN_DROPPED fails here BY NAME, which is the whole
// mechanism: the next CC release cannot add something invisible without saying so.
//
// The fixture is built from the s832 transcript (CC 2.1.270) — one record per distinct shape, with
// every free-text payload replaced by a placeholder, because the shape is what is under test and
// the conversation is not the repo's to carry. s839: the same applies to the payloads that ARE
// structural — a fetched URL, an AskUserQuestion label — which are neutral stand-ins rather than
// the author's own; nothing here asserts their text, and the identity gate scans this file.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  collectShapes,
  unclassified,
  shapesOfRecord,
  RENDERED,
  KNOWN_DROPPED,
  IMAGE_DIMS_NOTE_RE,
} from "../../scripts/transcript-shapes.mjs";
import { isImageDimsNote } from "../lib/image-record";

const FIXTURE = resolve(__dirname, "../../tests/fixtures/transcript-shapes.jsonl");

describe("transcript shape parity (T1748)", () => {
  const { counts, unparsable } = collectShapes(readFileSync(FIXTURE, "utf8"));

  it("the fixture parses whole — an unparsable line would hide shapes", () => {
    expect(unparsable).toBe(0);
    expect(counts.size).toBeGreaterThan(100);
  });

  it("every shape in a real CC 2.1.270 transcript is rendered or knowingly dropped", () => {
    const novel = unclassified(counts);
    expect(
      novel,
      `Unclassified transcript shapes — each needs a verdict in scripts/transcript-shapes.mjs:\n` +
        novel.map((n) => `  ${n.shape} (${n.count})`).join("\n"),
    ).toEqual([]);
  });

  it("FIRES on a shape nobody has classified (positive plant)", () => {
    // Instrument honesty: a gate nobody has seen fail is not known to work.
    const planted = collectShapes(
      [
        '{"type":"brand-new-record-type"}',
        '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t","name":"BrandNewTool","input":{}}]}}',
        '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":"x"}]},"toolUseResult":{"brandNewField":1}}',
      ].join("\n"),
    );
    expect(unclassified(planted.counts).map((n) => n.shape).sort()).toEqual([
      "record:brand-new-record-type",
      "tool:BrandNewTool",
      "toolUseResult.brandNewField",
    ]);
  });

  it("classifies CC's image-dimension note as a DROP, not as rendered isMeta (T1751 item 6)", () => {
    const note =
      "[Image: original 2880x1800, displayed at 2000x1250. Multiply coordinates by 1.44 to map to original image.]";
    expect(shapesOfRecord({ type: "user", isMeta: true, message: { role: "user", content: note } })).toContain(
      "user:isMeta:image-dims-note",
    );
    expect("user:isMeta:image-dims-note" in KNOWN_DROPPED).toBe(true);
    // an ordinary injected row still counts as the rendered isMeta shape
    expect(shapesOfRecord({ type: "user", isMeta: true, message: { role: "user", content: "a skill body" } })).toContain(
      "user:isMeta",
    );
  });

  it("the inventory's regex and the product's own agree on the measured sample", () => {
    // Two copies of one rule (a .mjs script cannot import the TS module); this is the check that
    // keeps them from drifting apart into a shape the inventory calls dropped and the UI still draws.
    const note =
      "[Image: original 2880x1800, displayed at 2000x1250. Multiply coordinates by 1.44 to map to original image.]";
    for (const sample of [note, "[Image: source: /tmp/a.png]", "plain text", `look: ${note}`]) {
      expect(IMAGE_DIMS_NOTE_RE.test(sample)).toBe(isImageDimsNote(sample));
    }
  });

  it("no shape is in BOTH lists — a double entry would make the verdict meaningless", () => {
    const both = Object.keys(RENDERED).filter((k) => k in KNOWN_DROPPED);
    expect(both).toEqual([]);
  });

  it("namespaces the keys so a block type and a tool-result part cannot collide", () => {
    const record = {
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "t", content: [{ type: "text", text: "x" }] }],
      },
    };
    expect(shapesOfRecord(record)).toEqual(["block:tool_result", "tool_result_content:text"]);
  });

  it("counts a queue-operation by its OPERATION, because enqueue renders and the others do not", () => {
    expect(shapesOfRecord({ type: "queue-operation", operation: "enqueue" })).toEqual([
      "queue-operation:enqueue",
    ]);
    expect("queue-operation:enqueue" in RENDERED).toBe(true);
    expect("queue-operation:remove" in KNOWN_DROPPED).toBe(true);
  });
});
