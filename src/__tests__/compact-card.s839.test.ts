// s839 obs 15b (owner, 18:02) — the block Claude Code prints once `/compact` finishes.
//
// Every record below is a REAL payload: the same live 2.1.272 session that produced the screen
// fixtures, its transcript records kept verbatim except for the working-directory path (rewritten
// to `/work`), the summary truncated and the re-read file bodies dropped — none of which the card
// renders. The point of using the real records is that the three shapes are CC's, not ours, and
// `attachment:file` was UNCLASSIFIED by the shape inventory until this change.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  compactCardFromBoundary,
  compactFileRow,
  compactSummaryText,
  isCompactBoundary,
} from "../lib/compact-card";
import { collectShapes, unclassified, RENDERED } from "../../scripts/transcript-shapes.mjs";
import { formatTurnDoneTime } from "../lib/turn-duration";

const TEXT = readFileSync(resolve(__dirname, "../../tests/fixtures/compact-records.jsonl"), "utf8");
const RECORDS = TEXT.split("\n").filter(Boolean).map((l) => JSON.parse(l));

describe("the post-compact card (s839 obs 15b)", () => {
  it("classifies every record a real compaction writes — `attachment:file` was the gap", () => {
    const { counts, unparsable } = collectShapes(TEXT);
    expect(unparsable).toBe(0);
    expect(counts.get("attachment:file")).toBe(4);
    expect(counts.get("attachment:compact_file_reference")).toBe(1);
    expect(counts.get("system:compact_boundary")).toBe(1);
    expect(unclassified(counts)).toEqual([]);
    expect("attachment:file" in RENDERED).toBe(true);
  });

  it("opens the card from CC's own boundary record", () => {
    const boundary = RECORDS.find(isCompactBoundary);
    expect(boundary).toBeDefined();
    const card = compactCardFromBoundary(boundary);
    expect(card.label).toBe("Conversation compacted");
    expect(card.trigger).toBe("manual");
    expect(card.preTokens).toBeGreaterThan(card.postTokens!);
    expect(card.files).toEqual([]);
  });

  it("builds one row per file, re-read or merely referenced, with CC's own path", () => {
    const rows = RECORDS.map(compactFileRow).filter(Boolean);
    expect(rows).toEqual([
      { path: "poem.txt", lines: 286, kind: "read" },
      { path: "a.txt", lines: 2, kind: "read" },
      { path: "b.txt", lines: 2, kind: "read" },
      { path: "c.txt", lines: 2, kind: "read" },
      // the row the owner saw as `Referenced file …`: read before the summary, too large to
      // re-include, so CC carries no line count and the row prints none.
      { path: "tools/render.py", lines: null, kind: "referenced" },
    ]);
  });

  it("reads the summary CC wrote, so the card can offer it instead of a `ctrl+o` hint", () => {
    const summary = RECORDS.map(compactSummaryText).find(Boolean);
    expect(summary).toContain("This session is being continued from a previous conversation");
  });

  it("takes the summary OUT of the user-bubble path — it is not something he said", () => {
    const summaryRecord = RECORDS.find((r) => r.isCompactSummary);
    expect(summaryRecord.type, "CC writes it as a user record, which is why this gate exists").toBe("user");
    expect(compactSummaryText(summaryRecord)).not.toBeNull();
    // an ordinary user message must NOT be swallowed by that path
    expect(compactSummaryText({ type: "user", message: { role: "user", content: "hello" } })).toBeNull();
  });

  it("reports a missing line count as nothing, never as zero (build.md 12)", () => {
    expect(compactFileRow({ type: "attachment", attachment: { type: "file", displayPath: "x.txt" } })).toEqual({
      path: "x.txt",
      lines: null,
      kind: "read",
    });
    expect(compactFileRow({ type: "attachment", attachment: { type: "edited_text_file" } })).toBeNull();
  });
});

describe("the turn-end done time (s839 obs 15)", () => {
  it("prints the clock time the terminal's own footer carries", () => {
    // 2026-09-15 19:26 local — the capture's own `✻ Sautéed for 21s · done 7:26 PM`.
    const at = new Date(2026, 8, 15, 19, 26, 0).getTime();
    expect(formatTurnDoneTime(at)).toMatch(/\b7:26\b|\b19:26\b/);
  });

  it("reports nothing rather than a fake time when the moment is unknown", () => {
    expect(formatTurnDoneTime(Number.NaN)).toBeNull();
  });
});
