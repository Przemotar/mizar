// B675 (run task 23; MEASURED 27.11: of 14 background sessions only the 4 whose claude process carries
// Mizar's statusLine shim wrote readings - Claude Code sends its status-line JSON only to the command
// set at its start, and an attach does not restart it). The pane reads the figures from the transcript
// and its ctx tooltip says why Claude Code's own ones are missing.
import { describe, expect, it } from "vitest";
import { noReadingNote } from "@/lib/status-reading-note";

describe("B675: the ctx tooltip says why a session reports no status line", () => {
  it("with a reading: nothing added", () => {
    expect(noReadingNote(true, true)).toBe("");
    expect(noReadingNote(true, false)).toBe("");
  });

  it("no reading and no reply yet: the B338 note as before (disableAllHooks)", () => {
    const n = noReadingNote(false, false);
    expect(n).toMatch(/^\nNo status-line reading from Claude Code for this session yet\./);
    expect(n).toMatch(/disableAllHooks: true/);
    expect(n).not.toMatch(/outside Mizar/);
  });

  it("no reading after replies: a session started outside Mizar, the figure from the transcript, no cost", () => {
    const n = noReadingNote(false, true);
    expect(n).toMatch(/started outside Mizar \(another agent, your phone, claude --bg\)/);
    expect(n).toMatch(/read from the transcript, and no cost is shown\.$/);
  });
});
