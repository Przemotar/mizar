// B857 (qa-run C15 on Claude Code 2.1.332): after EnterPlanMode the pane drew Claude Code's own
// status block (`● Entered plan mode` / `  Claude is exploring and planning an approach.`) as reply
// prose under the pane's own "Entered plan mode" row, and it stayed there - below "Approved Claude's
// plan" and the Write that followed - until the turn ended. The block carries no `⎿` row and names no
// tool, so the live-reply reader took it for the newest reply on every frame of the turn.
//
// The screens are Claude Code's own, as the run captured them (tui-fixtures/plan-mode-*-2.1.332.txt).
// FAILS BEFORE: both frames mirrored "Entered plan mode\nClaude is exploring and planning an approach."
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractLiveReply, isCcStatusText } from "../pty-reply";

function fixture(name: string): string[] {
  const raw = readFileSync(join(__dirname, "..", "tui-fixtures", name), "utf8").replace(/\r\n/g, "\n");
  return raw.slice(raw.indexOf("\n---\n") + 5).replace(/\n$/, "").split("\n");
}

describe("B857 - Claude Code's plan-mode status is never the live reply", () => {
  it("02-seen: plan mode just entered, no reply on screen", () => {
    expect(extractLiveReply(fixture("plan-mode-entered-2.1.332.txt"))).toBeNull();
  });

  it("09-after: the plan approved and the Write running, the status block is not mirrored under them", () => {
    expect(extractLiveReply(fixture("plan-mode-approved-2.1.332.txt"))).toBeNull();
  });

  it("the turn's reply after the plan is read, not the status above it", () => {
    const lines = fixture("plan-mode-approved-2.1.332.txt");
    const write = lines.findIndex((l) => l.startsWith("● Write(plan-out.txt)"));
    const after = [...lines.slice(0, write + 1), "", "● I created plan-out.txt containing done.", ""];
    expect(extractLiveReply(after)).toBe("I created plan-out.txt containing done.");
  });

  it("a reply that begins with the same words is still a reply (whole rows only)", () => {
    expect(extractLiveReply(["❯ q", "", "● Entered plan mode to look around first, then wrote the plan.", "", "✻ Working… (3s)"])).toMatch(
      /^Entered plan mode to look around/,
    );
    expect(isCcStatusText("Entered plan mode")).toBe(true);
    expect(isCcStatusText("Exited plan mode")).toBe(true);
    expect(isCcStatusText("User rejected Claude's plan:")).toBe(true);
    expect(isCcStatusText("Updated plan to cover the tests")).toBe(false);
  });

  it("only the drawn forms of the approval rows are status; a reply that starts like them is not", () => {
    for (const row of ["User approved Claude's plan:", "User rejected Claude's plan:", "Approved Claude's plan", "Rejected Claude's plan", "User declined to answer questions"]) {
      expect(isCcStatusText(row), row).toBe(true);
    }
    expect(isCcStatusText("User rejected the prompt, so I stopped there.")).toBe(false);
    expect(isCcStatusText("User approved the migration, so I ran it.")).toBe(false);
    expect(isCcStatusText("User declined the upgrade.")).toBe(false);
    expect(isCcStatusText("Approved Claude's plan, then edited it.")).toBe(false);
    const reply = "● User approved the migration, so I ran it against the staging database.";
    expect(extractLiveReply(["❯ q", "", "● Earlier words.", "", reply, "", "✻ Working… (3s)"])).toBe(reply.slice(2));
  });
});
