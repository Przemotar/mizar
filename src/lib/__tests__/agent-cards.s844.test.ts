// L12 point 2 (owner, s844 20:35) — "the strip's row titles stay the SPAWN description while the
// worker already runs its next card by message".
//
// The payload shapes are VERBATIM from this run's own transcript (CC 2.1.273): a `SendMessage`
// tool_use with `{to, message}`, the message opening with the card line.
//
// FAILS BEFORE: `lib/agent-cards` did not exist; the strip rendered `s.title` (the dispatch
// description) unconditionally.

import { describe, it, expect } from "vitest";
import { latestCardsByAgent, rowTitle, cardFirstLine } from "@/lib/agent-cards";
import type { RenderedMessage } from "@/lib/claude-session";

const send = (id: string, to: string, message: string): RenderedMessage => ({
  id,
  role: "assistant",
  timestamp: 0,
  finalized: true,
  contentBlocks: [
    {
      type: "tool_use",
      id: `toolu_${id}`,
      toolName: "SendMessage",
      input: { to, message },
    } as unknown as RenderedMessage["contentBlocks"][number],
  ],
});

describe("the card a worker is actually on", () => {
  it("THE CASE: the LAST SendMessage to that id wins over the earlier ones", () => {
    const cards = latestCardsByAgent([
      send("1", "ae7f385bc4ff922b5", "NEXT CARD - E17 (same worktree)\nthe rest of the brief"),
      send("2", "ae7f385bc4ff922b5", "NEXT CARD - E18 (same worktree)\nthe rest of the brief"),
      send("3", "aaaa8ce7ac00dd48c", "OWNER RULING (20:41) - CHANGE TO CARD G9c\nbody"),
    ]);
    expect(cards.get("ae7f385bc4ff922b5")).toBe("NEXT CARD - E18 (same worktree)");
    expect(cards.get("aaaa8ce7ac00dd48c")).toBe("OWNER RULING (20:41) - CHANGE TO CARD G9c");
  });

  it("the row shows the spawn description until the first card, and the card after it", () => {
    expect(rowTitle("Card I8 rules radar", undefined)).toEqual({
      title: "Card I8 rules radar",
      fromCard: false,
    });
    expect(rowTitle("Card I8 rules radar", "NEXT CARD - E18")).toEqual({
      title: "NEXT CARD - E18",
      fromCard: true,
    });
  });

  it("a card sent BEFORE a resume boundary still titles the row (the restored source)", () => {
    // The rendered window is the newest 150 of a 400-entry parse; after a `--resume` the card is
    // behind it and only the whole-file scan has it.
    expect(rowTitle("Card I8 rules radar", undefined, "NEXT CARD - E18").title).toBe(
      "NEXT CARD - E18",
    );
  });

  it("an empty message is not a newer title", () => {
    const cards = latestCardsByAgent([
      send("1", "a1", "NEXT CARD - E18"),
      send("2", "a1", "   \n  "),
    ]);
    expect(cards.get("a1")).toBe("NEXT CARD - E18");
  });

  it("a long first line is bounded, not a paragraph", () => {
    const line = cardFirstLine("x".repeat(400));
    expect(line!.length).toBeLessThanOrEqual(120);
    expect(line!.endsWith("…")).toBe(true);
  });
});
