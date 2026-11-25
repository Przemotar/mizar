// s836 point G (owner, variant A, 20:51) — the tray's model column.
//
// It said "Opus" for everything. His shape: family + GENERATION from the subagent's own model id,
// in a fixed ~10-char column, plus the effort as ONE letter (s837 point 8: a plain capital, in the
// row size - the superscript glyph was unreadable).
//
// THE MEASUREMENT THE CARD ASKED FOR FIRST (this machine, 2026-09-14, live subagent transcripts in
// `~/.claude/projects/<cwd>/<session>/subagents/`):
//
//   agent-a2d1cea2…jsonl   "effort":"medium"  x17    message.model = "claude-opus-5"
//   agent-a33346…  jsonl   "effort":"medium"  x175   message.model = "claude-opus-5"
//   agent-a394dc8… jsonl   "effort":"medium"  x858   message.model = "claude-opus-5"
//
// so the child transcript DOES carry effort - at the TOP level of each assistant row, beside the
// model. The `meta.json` sidecar does NOT (its only model hint is the spawn alias `"model":"opus"`).
// The inherited path therefore exists for one case only: an agent that has written no assistant row
// yet. Both cases are tested below, and "neither known" renders no letter at all.

import { describe, it, expect } from "vitest";
import { modelFamily, effortMark, EFFORT_LABEL } from "../subagent-row";

describe("modelFamily — family plus generation", () => {
  it("reads the generation out of the id", () => {
    expect(modelFamily("claude-opus-5")).toBe("Opus 5");
    expect(modelFamily("claude-opus-5-20260115")).toBe("Opus 5");
    expect(modelFamily("claude-haiku-4-5-20250101")).toBe("Haiku 4.5");
    expect(modelFamily("claude-sonnet-4-5")).toBe("Sonnet 4.5");
  });

  it("drops the [1m] suffix and never invents a number", () => {
    expect(modelFamily("claude-opus-5[1m]")).toBe("Opus 5");
    expect(modelFamily("opus")).toBe("Opus");
    expect(modelFamily(null)).toBe(null);
  });

  it("an unknown family is cleaned, not guessed at", () => {
    expect(modelFamily("claude-experimental-9")).toBe("experimental-9");
  });

  it("every rendering fits the fixed column (10 chars)", () => {
    for (const id of [
      "claude-opus-5-20260115",
      "claude-haiku-4-5-20250101",
      "claude-sonnet-4-5",
      "claude-opus-4-8",
    ]) {
      expect(modelFamily(id)!.length).toBeLessThanOrEqual(10);
    }
  });
});

describe("effortMark — measured first, inherited second, never guessed", () => {
  it("the subagent's OWN effort wins (the measured case)", () => {
    expect(effortMark("medium", "high", "low")).toEqual({ label: EFFORT_LABEL.medium, word: "medium", source: "own" });
    expect(effortMark("max", null)).toEqual({ label: "max", word: "max", source: "own" });
  });

  // T1873 item 5: before the first call, the agent definition's `effort:` (dimmed, `~`).
  it("falls back to the definition's effort, then the pane's - plain words, the source in .source (B100)", () => {
    expect(effortMark(null, "high", "xhigh")).toEqual({ label: "xhigh", word: "xhigh", source: "definition" });
    expect(effortMark(null, "high")).toEqual({ label: "high", word: "high", source: "inherited" });
    expect(effortMark(undefined, "low")).toEqual({ label: "low", word: "low", source: "inherited" });
  });

  it("neither known = NO letter (a guessed effort is a display inventing a default)", () => {
    expect(effortMark(null, null)).toBe(null);
    expect(effortMark("", "  ")).toBe(null);
    expect(effortMark("bogus", null)).toBe(null);
  });

  // T1873 item 5 (owner s851 10:06): single letters were ambiguous (M = medium or max).
  it("short words, one per level, none of them ambiguous", () => {
    expect(EFFORT_LABEL.low).toBe("low");
    expect(EFFORT_LABEL.medium).toBe("med");
    expect(EFFORT_LABEL.high).toBe("high");
    expect(EFFORT_LABEL.max).toBe("max");
    const labels = Object.values(EFFORT_LABEL);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
