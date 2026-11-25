// B400 (owner 2026-11-01, with a shot: "I sent a message, saw the agent's mid-turn message, then after
// a moment it disappeared and showed up again only some time later"). The text block Claude Code
// printed mid-turn, then a tool call's rows under it pushed its bullet row above the hidden
// terminal's viewport: the viewport-only read (0.1.78) found no reply and the fragment went until the
// transcript row landed. B390's scrollback read (0.1.79) covers it: with no prompt echo on screen,
// the rows above belong to this turn, and the newest reply bullet is found past the tool call.
// FAILS BEFORE (0.1.78): only extractLiveReply(viewport) existed - null here.
import { describe, it, expect } from "vitest";
import { extractLiveReply, extractLiveReplyAcross } from "@/lib/pty-reply";

const RULE = "─".repeat(100);
const above = [
  "❯ check why the build is slow and fix it",
  "",
  "● I'll look at the build log first, then at the bundler config. The slow part is probably the",
  "  type check running twice.",
  "",
];
const toolRows = Array.from({ length: 22 }, (_, i) => `     ${String(i + 1).padStart(3)}  [build] step ${i + 1} took ${(i * 37) % 900} ms`);
const viewport = [
  "● Bash(pnpm build --profile 2>&1 | tail -40)",
  "  ⎿  Running…",
  ...toolRows,
  "",
  "✻ Profiling… (34s · ↓ 1.2k tokens · esc to interrupt)",
  "",
  RULE,
  "❯ ",
  RULE,
];

describe("B400 - a mid-turn reply pushed out of view by a tool call stays", () => {
  it("the viewport alone has only the tool call (the 0.1.78 read: the fragment went)", () => {
    expect(extractLiveReply(viewport, undefined, 100)).toBeNull();
  });
  it("with the scrollback the reply is found past the tool call", () => {
    const reply = extractLiveReplyAcross(viewport, () => above, undefined, 100);
    expect(reply).toMatch(/^I'll look at the build log first, then at the bundler config\. The slow part is probably the\s+type check running twice\.$/);
  });
});
