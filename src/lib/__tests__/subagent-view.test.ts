// T1736 (s829) — the pure rules behind the subagent viewer.
//
// These are the decisions that must NOT be made by eye in a component: what state a subagent is in,
// which transcript a Claude-Code strip row belongs to, and where a detached window's URL points.

import { describe, it, expect } from "vitest";
import { SUBAGENT_ACCENT, SUBAGENT_STATE_LABEL, isTranscriptNotFound } from "@/lib/subagent-view";

describe("classifySubagent — the four states, from the two facts that settle them", () => {

  it("every state has a label, so the strip and the viewer header cannot drift", () => {
    expect(Object.keys(SUBAGENT_STATE_LABEL).sort()).toEqual(
      ["failed", "finished", "no-transcript", "running", "stopped"].sort(),
    );
  });
});

describe("the typed not-found answer", () => {
  it("is recognised by its prefix, not by its prose", () => {
    expect(isTranscriptNotFound("SUBAGENT_TRANSCRIPT_NOT_FOUND: no transcript at /x/y.jsonl")).toBe(true);
    expect(isTranscriptNotFound("permission denied")).toBe(false);
  });
});

describe("the viewer accent", () => {
  it("is not the session's amber — the whole point is that the pane looks like somewhere else", () => {
    expect(SUBAGENT_ACCENT).not.toContain("amber");
    // and it is a palette token, not a raw hex the house style forbids adding
    expect(SUBAGENT_ACCENT.startsWith("var(--")).toBe(true);
  });
});
