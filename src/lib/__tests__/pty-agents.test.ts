// s827 (C9) — fixtures are VERBATIM screen lines from a live Haiku session on CC 2.1.263, captured
// while two `general-purpose` agents were running (the subagent-strip screenshot of the same
// moment is kept outside this repository). Column widths and glyphs are exactly as the TUI
// drew them, because that is the contract this parser reads.

import { describe, it, expect } from "vitest";
import { parseAgentsStrip, AGENTS_VIEW_KEY } from "../pty-agents";

const LIVE_SCREEN = [
  "  ctx: 21% | 5h: 37% →3:36 | 7d: 48%/29%✗ | 7.6K cr | msg 6s | haiku-4-5-20251001                          /rc  ",
  "  ⚠ 7d over budget: 48%/29% (+19%) day 2/7",
  "  ⏵⏵ bypass permissions on (shift+tab to cycle) · /tasks to see subagents · ← for agents",
  "  ● main",
  "  ◯ general-purpose  Run python3 sleep 90 and reply DONE-s827                                         31s · ↓ 26.0k tokens  ",
  "  ◯ general-purpose  Run python3 sleep 90 and reply DONE-s827                                         30s · ↓ 26.1k tokens  ",
];

describe("parseAgentsStrip", () => {
  it("reads the live strip a running dispatch draws", () => {
    const strip = parseAgentsStrip(LIVE_SCREEN);
    expect(strip).not.toBeNull();
    expect(strip!.rows).toHaveLength(2);
    expect(strip!.rows[0]).toEqual({
      type: "general-purpose",
      activity: "Run python3 sleep 90 and reply DONE-s827",
      elapsed: "31s",
      tokens: "26.0k",
      focused: false,
    });
    expect(strip!.rows[1]!.tokens).toBe("26.1k");
    // The footer advertises the route in, so the UI may offer it.
    expect(strip!.attachable).toBe(true);
  });

  it("B585 (24b): reads agent rows drawn straight under the footer, with no `● main` row (qa/C06)", () => {
    const strip = parseAgentsStrip([
      "─".repeat(80),
      "❯ ",
      "─".repeat(80),
      " ⏸ manual mode on · ← 11 agents · /tasks to see subagents · esc to interrupt",
      " ◯ general-purpose  Write two.txt file                                          15s · ↓ 37.7k tokens",
    ]);
    expect(strip?.rows).toEqual([{ type: "general-purpose", activity: "Write two.txt file", elapsed: "15s", tokens: "37.7k", focused: false }]);
    // a footer with nothing under it is still no strip
    expect(parseAgentsStrip([" ⏸ manual mode on · ← 11 agents", ""])).toBeNull();
    // review (8): only the footer under the prompt box - a reply quoting one above it is not
    expect(
      parseAgentsStrip([
        "● The footer said ⏸ manual mode on · ← 3 agents",
        " ◯ general-purpose  Write two.txt file   15s · ↓ 37.7k tokens",
        "",
        "─".repeat(80),
        "❯ ",
        "─".repeat(80),
        " ⏸ manual mode on",
      ]),
    ).toBeNull();
  });

  it("accepts a row before the TUI has any figures for it", () => {
    const strip = parseAgentsStrip([
      "  ● main",
      "  ◯ code-reviewer  Review the diff",
    ]);
    expect(strip!.rows[0]).toEqual({
      type: "code-reviewer",
      activity: "Review the diff",
      elapsed: "",
      focused: false,
    });
  });

  it("marks the row the caret sits on", () => {
    const strip = parseAgentsStrip([
      "  ● main",
      "  ● general-purpose  Doing the thing                    1m 22s · ↓ 12.0k tokens",
    ]);
    expect(strip!.rows[0]!.focused).toBe(true);
    expect(strip!.rows[0]!.elapsed).toBe("1m 22s");
  });

  it("is null on a screen with no strip — the normal case, not an error", () => {
    expect(parseAgentsStrip(["  ctx: 21% | msg 6s", "❯  ", ""])).toBeNull();
    // `● main` alone (no agents) is not a strip either.
    expect(parseAgentsStrip(["  ● main", "", "❯  "])).toBeNull();
  });

  it("does not mistake the model's own bulleted prose for agents", () => {
    expect(
      parseAgentsStrip([
        "● main branch is clean",
        "● Here is the plan",
      ]),
    ).toBeNull();
  });

  it("names the key CC's own footer advertises", () => {
    // CSI cursor-left — `←`, sent raw through pty_send_keys (writeSession would deliver it as text).
    expect(AGENTS_VIEW_KEY).toBe("\x1b[D");
  });
});
