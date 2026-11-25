// B653 (report 2026-11-25-0033, a 37-frame clip): in a working pane the text above an MCP call
// "flickered" - two rows of reply appeared and vanished every half second and the whole conversation
// jumped with them. Claude Code (fixture permission-mcp-ruled-2.1.329: `  Calling everything…`) draws
// a running MCP call as `● Calling <server>…` and blinks its bullet, B52's class: with the bullet on,
// the row itself was mirrored as the reply; with it off, the reply above it was, with the row glued
// on. The two frames swapped the bubble's text and height.
//
// FAILS BEFORE: the bullet-on frame mirrored "Calling agent-mail…", the bullet-off frame
// "<reply>\n\nCalling agent-mail…".
import { describe, it, expect } from "vitest";
import { extractLiveReply } from "../pty-reply";

const reply = "● I am sending three messages now. The main one goes to beta.";
const frame = (callRow: string) => ["❯ Send them the plan", "", "● ListAgents", "  ⎿  3 agents", "", reply, "", callRow, "", "✻ Determining… (1m 8s · ↓ 4.7k tokens)"];

describe("B653 - a running MCP call row is not the live reply", () => {
  it("both blink phases mirror the same reply, without the call row", () => {
    const on = extractLiveReply(frame("● Calling agent-mail…"));
    const off = extractLiveReply(frame("  Calling agent-mail…"));
    expect(on).toBe("I am sending three messages now. The main one goes to beta.");
    expect(off).toBe(on);
  });

  // `· 3s` MEASURED live on 2.1.332 through `claude attach` (the pane's path): the row counts seconds.
  it.each(["● Calling agent-mail…", "● Calling slow-mail · 3s…", "● Calling claude.ai Gmail…", "● Calling everything... (ctrl+o to expand)"])("%s alone is no reply", (row) => {
    expect(extractLiveReply(["❯ q", "", row, "", "✻ Working… (3s)"])).toBeNull();
  });

  it("a reply that begins with 'Calling' and goes on is still mirrored", () => {
    expect(extractLiveReply(["❯ q", "", "● Calling the API twice was the bug; I fixed it.", "", "✻ Working… (3s)"])).toMatch(/^Calling the API twice/);
  });
});
