// B495: a plugin-steered agent left only its sidecar (`finished: true`, no transcript, no report in
// the parent) and its row said "working" forever. Claude Code's own `finished` ends it.
import { describe, expect, it } from "vitest";
import { panelDot } from "@/lib/subagent-panel";
import { dotIsRunning } from "@/lib/subagent-row";
import type { SubagentEntry } from "@/lib/subagent-view";

const now = 1_800_000_000_000;
const entry = (over: Partial<SubagentEntry>): SubagentEntry => ({
  agent_id: "judge05",
  tool_use_id: "toolu_plugin_x",
  agent_type: "general-purpose",
  description: "quality judge",
  model: null,
  spawn_depth: 1,
  last_activity_ms: null,
  first_activity_ms: null,
  has_transcript: false,
  last_line: null,
  stopped_by_user: false,
  ...over,
});
const ctx = { reports: new Map(), now };

describe("B495 sidecar finished", () => {
  it("a finished sidecar with no transcript is finished, not running", () => {
    const e = entry({ finished: true });
    expect(panelDot(e, ctx)).toBe("finished");
  });

  it("without the flag the same row still counts as running (no claim either way)", () => {
    expect(dotIsRunning(panelDot(entry({}), ctx))).toBe(true);
  });

  it("a write inside the writing window beats the flag (a finished agent woken again)", () => {
    expect(panelDot(entry({ finished: true, has_transcript: true, last_activity_ms: now - 5_000 }), ctx)).toBe(
      "working",
    );
  });
});
