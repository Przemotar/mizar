// T1736 (s829) — the pure rules behind the subagent viewer.
//
// These are the decisions that must NOT be made by eye in a component: what state a subagent is in,
// which transcript a Claude-Code strip row belongs to, and where a detached window's URL points.

import { describe, it, expect } from "vitest";
import {
  SUBAGENT_ACCENT,
  SUBAGENT_STATE_LABEL,
  classifySubagent,
  isTranscriptNotFound,
  matchTuiRowToEntry,
  type SubagentEntry,
} from "@/lib/subagent-view";
import { subagentWindowLabel, subagentWindowUrl } from "@/lib/subagent-window";

function entry(over: Partial<SubagentEntry>): SubagentEntry {
  return {
    agent_id: "a1",
    tool_use_id: "toolu_1",
    agent_type: "general-purpose",
    description: "Worker J: subagent viewer",
    model: "claude-opus-5",
    spawn_depth: 1,
    last_activity_ms: 1_757_700_000_000,
    has_transcript: true,
    last_line: "Bash",
    stopped_by_user: false,
    ...over,
  };
}

describe("classifySubagent — the four states, from the two facts that settle them", () => {
  it("running: dispatched, no tool_result yet, and the child has written something", () => {
    expect(classifySubagent({ result: null, hasTranscript: true })).toBe("running");
  });

  it("no-transcript: dispatched, nothing written yet — NOT 'finished', NOT an empty conversation", () => {
    expect(classifySubagent({ result: null, hasTranscript: false })).toBe("no-transcript");
  });

  it("finished: the parent transcript carries a non-error tool_result", () => {
    expect(classifySubagent({ result: { isError: false }, hasTranscript: true })).toBe("finished");
  });

  it("failed: the tool_result is an error", () => {
    expect(classifySubagent({ result: { isError: true }, hasTranscript: true })).toBe("failed");
  });

  it("a long silence is NOT evidence of finishing — the state comes from the dispatch's result", () => {
    // The measured max gap between appended turns on a real worker was 417 s (one long tool call).
    // Any rule that read "finished" out of silence would have declared that worker dead 7 minutes
    // before it reported.
    expect(classifySubagent({ result: null, hasTranscript: true })).toBe("running");
  });

  it("every state has a label, so the strip and the viewer header cannot drift", () => {
    expect(Object.keys(SUBAGENT_STATE_LABEL).sort()).toEqual(
      ["failed", "finished", "no-transcript", "running", "stopped"].sort(),
    );
  });
});

describe("matchTuiRowToEntry — bridging Claude Code's id-less strip to a transcript", () => {
  const rows = [
    entry({ agent_id: "a1", description: "Worker J: subagent viewer" }),
    entry({ agent_id: "a2", description: "Worker I: launcher Rust cuts" }),
  ];

  it("matches on type + description", () => {
    const m = matchTuiRowToEntry(
      { type: "general-purpose", activity: "Worker J: subagent viewer" },
      rows,
    );
    expect(m?.agent_id).toBe("a1");
  });

  it("matches when CC truncated the description to its column width", () => {
    const m = matchTuiRowToEntry({ type: "general-purpose", activity: "Worker J: subagent" }, rows);
    expect(m?.agent_id).toBe("a1");
  });

  it("refuses an AMBIGUOUS match rather than guessing", () => {
    // Two agents dispatched with the same description is routine in a fan-out — opening the wrong
    // one under his click is worse than an inert row that says why.
    const dupes = [entry({ agent_id: "a1" }), entry({ agent_id: "a2" })];
    expect(matchTuiRowToEntry({ type: "general-purpose", activity: "Worker J: subagent viewer" }, dupes)).toBeNull();
  });

  it("refuses when the agent type differs", () => {
    expect(matchTuiRowToEntry({ type: "Explore", activity: "Worker J: subagent viewer" }, rows)).toBeNull();
  });

  it("refuses on an empty activity string", () => {
    expect(matchTuiRowToEntry({ type: "general-purpose", activity: "  " }, rows)).toBeNull();
  });
});

describe("the typed not-found answer", () => {
  it("is recognised by its prefix, not by its prose", () => {
    expect(isTranscriptNotFound("SUBAGENT_TRANSCRIPT_NOT_FOUND: no transcript at /x/y.jsonl")).toBe(true);
    expect(isTranscriptNotFound("permission denied")).toBe(false);
  });
});

describe("the detached window's identity", () => {
  it("labels the window under the `detached_` prefix the capability file scopes permissions to", () => {
    // `src-tauri/capabilities/default.json` grants window permissions to ["main", "detached_*"].
    // A window named anything else comes up with no permissions — i.e. blank.
    expect(subagentWindowLabel("a81a545172327635e").startsWith("detached_")).toBe(true);
  });

  it("sanitises the agent id into the label (Tauri labels are alphanumeric + underscore)", () => {
    expect(subagentWindowLabel("a-81/b")).toBe("detached_subagent_a_81_b");
  });

  it("routes by QUERY param, never a #fragment (s672: a fragment came up white on WebView2)", () => {
    const url = subagentWindowUrl("7da471fb", "a81a5451");
    expect(url).toBe("index.html?subagent=a81a5451&parent=7da471fb");
    expect(url).not.toContain("#");
  });
});

describe("the viewer accent", () => {
  it("is not the session's amber — the whole point is that the pane looks like somewhere else", () => {
    expect(SUBAGENT_ACCENT).not.toContain("amber");
    // and it is a palette token, not a raw hex the house style forbids adding
    expect(SUBAGENT_ACCENT.startsWith("var(--")).toBe(true);
  });
});
