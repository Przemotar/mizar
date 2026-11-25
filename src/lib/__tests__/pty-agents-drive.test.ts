// s829 (#6) — the three forms Claude Code's footer takes, and its background dialog.
//
// s847 T1763 subtraction: the drivability-gate half of this file is GONE with the gate it
// tested. The gate lost its only caller when the TUI-shaped subagent strip was deleted (T1784), and
// a test whose subject no longer runs anywhere is a green light wired to nothing. What stays is the
// half that still has a caller: `parseAgentsStrip`'s footer branches and `looksLikeBackgroundDialog`
// are read by `PtyLiveStatus` on every frame, and these cases are their only coverage.
//
// EVIDENCE. The `← for agents` row in `pty-agents.test.ts` is a verbatim capture from a live 2.1.263
// session. The other two forms are not captures — they are the footer component's own branches,
// read out of the shipped `claude` 2.1.269 binary, and the fixtures below place those branch strings
// into the captured row's exact shape:
//
//   if (mounted && (needsInput===0||undefined) && doneCount>0)  → `← ` + N + ` done`
//   if (!mounted || needsInput===undefined || needsInput===0)   → `← ` + `for agents`
//   otherwise                                                    → `← ` + N + ` ` + plural("agent")
//
// The `done` branch is the state s827 measured live: with both agents finished, `←` did not open an
// agents view — Claude Code answered with its "Background this session?" dialog, whose default
// action moves the session to the background.

import { describe, it, expect } from "vitest";
import { parseAgentsStrip, looksLikeBackgroundDialog } from "../pty-agents";

const ROWS = [
  "  ● main",
  "  ◯ general-purpose  Run python3 sleep 90 and reply DONE-s827                                         31s · ↓ 26.0k tokens  ",
];

const footer = (tail: string) =>
  `  ⏵⏵ bypass permissions on (shift+tab to cycle) · /tasks to see subagents · ${tail}`;

describe("the footer's three forms", () => {
  it("recognises `← for agents` (the idle form the old regex knew)", () => {
    const s = parseAgentsStrip([footer("← for agents"), ...ROWS])!;
    expect(s.attachable).toBe(true);
    expect(s.doneOnly).toBe(false);
  });

  it("recognises `← N agents` — the form that fires while agents await the operator", () => {
    // This is the regression: the old `/←\s*for agents/` went silent here, so the ONE state where
    // the operator most needs the way in was the state where the button disappeared.
    const s = parseAgentsStrip([footer("← 2 agents"), ...ROWS])!;
    expect(s.attachable).toBe(true);
    expect(s.doneOnly).toBe(false);
  });

  it("recognises the singular `← 1 agent`", () => {
    expect(parseAgentsStrip([footer("← 1 agent"), ...ROWS])!.attachable).toBe(true);
  });

  it("recognises `← N done` and marks it as NOT a live attach", () => {
    const s = parseAgentsStrip([footer("← 3 done"), ...ROWS])!;
    expect(s.attachable).toBe(true);
    expect(s.doneOnly).toBe(true);
  });

  it("says not-attachable when the footer offers no ← route at all", () => {
    const s = parseAgentsStrip([footer("? for shortcuts"), ...ROWS])!;
    expect(s.attachable).toBe(false);
  });
});

describe("looksLikeBackgroundDialog", () => {
  it("finds Claude Code's own dialog title", () => {
    expect(looksLikeBackgroundDialog(["  Background this session?"])).toBe(true);
  });
  it("stays silent on an ordinary screen", () => {
    expect(looksLikeBackgroundDialog([footer("← for agents"), ...ROWS])).toBe(false);
  });
});
