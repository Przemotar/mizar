// B375: an MCP tool's permission prompt carries the server's description of the tool under an
// italic "About the <name> Tool:" row (2.1.310 source). The card drew it in the reason's red-railed
// block, and he read it as an error. It is neutral text: its own field, the reason stays empty.

import { describe, it, expect } from "vitest";
import { parsePermissionContext } from "@/lib/pty-auq/permission";

const RULE = "─".repeat(60);
const screen = (between: string[]) => {
  const lines = [
    RULE,
    " Tool use",
    "",
    "   mail - Ask (MCP)(to: \"beta\", question: \"status?\")",
    "   Ask another agent a question and wait for the answer.",
    ...between,
    "",
    " Do you want to proceed?",
    " ❯ 1. Yes",
    "   2. No",
  ];
  return { lines, optionOne: lines.indexOf(" ❯ 1. Yes") };
};

describe("B375: an MCP tool's description is not a reason", () => {
  it("after a blank line: 'about' holds it, 'reason' stays empty", () => {
    const { lines, optionOne } = screen(["", " About the mail - Ask Tool:", " │ Sends a question to another agent", " │ and waits for its reply."]);
    const ctx = parsePermissionContext(lines, optionOne);
    expect(ctx.reason).toBeNull();
    expect(ctx.about).toBe("About the mail - Ask Tool: Sends a question to another agent and waits for its reply.");
    expect(ctx.command).toContain("mail - Ask (MCP)");
  });

  it("with a real reason beside it, each keeps its own field", () => {
    const { lines, optionOne } = screen(["", " About the mail - Ask Tool:", " │ Sends a question.", "", " This tool requires your confirmation on every call"]);
    const ctx = parsePermissionContext(lines, optionOne);
    expect(ctx.about).toBe("About the mail - Ask Tool: Sends a question.");
    expect(ctx.reason).toBe("This tool requires your confirmation on every call");
  });

  // B573 review: at a narrow pane Claude Code cuts the title with "…", and a long description gets
  // its "(ctrl+o to expand description)" hint - both the ruled (2.1.329) and the B375 shape.
  it("a title cut at the pane edge is still 'about', without the expand hint", () => {
    const tail = [" About the claude_ai_Google_Drive — search_fi…", " │ Search files in the user's Drive", " (ctrl+o to expand description)"];
    const want = "About the claude_ai_Google_Drive — search_fi… Search files in the user's Drive";
    const old = screen(["", ...tail]);
    const oldCtx = parsePermissionContext(old.lines, old.optionOne);
    expect(oldCtx).toMatchObject({ reason: null, about: want });
    const RULE2 = "╌".repeat(60);
    const ruled = [RULE, " Tool use", " claude_ai_Google_Drive — search_files (MCP)", RULE2, ' query: "notes"', RULE2, ...tail, "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No"];
    const ctx = parsePermissionContext(ruled, ruled.indexOf(" ❯ 1. Yes"));
    expect(ctx).toMatchObject({ command: 'query: "notes"', reason: null, about: want });
  });

  it("a reason that merely starts 'About' is still a reason", () => {
    const { lines, optionOne } = screen(["", " About to delete 3 files outside the project"]);
    expect(parsePermissionContext(lines, optionOne).reason).toBe("About to delete 3 files outside the project");
  });
});
