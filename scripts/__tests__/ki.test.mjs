// B277: `pnpm ki` edits backlog lines by their id, never by position.
import { describe, it, expect } from "vitest";
import { addLine, doneLine, handoffLine, showLine } from "../ki.mjs";

const FILE = [
  "# Known issues",
  "",
  "## Backlog",
  "",
  "intro line",
  "",
  "- 2026-10-22 (morning, PC) · handoff (session-end) · state",
  "- 2026-10-21 (evening) · handoff · older",
  "  - a sub-line of the handoff",
  "- 2026-10-22 · B276 · open: resume context",
  "  - 2026-10-22 · B276 · a note",
  "- 2026-10-21 · B270 · open: slash list",
].join("\n");

describe("ki", () => {
  it("add puts a line after the handoff lines at the top of the backlog", () => {
    const out = addLine(FILE, "2026-10-22 · B290 · new").split("\n");
    expect(out[9]).toBe("- 2026-10-22 · B290 · new");
    expect(out[10]).toBe("- 2026-10-22 · B276 · open: resume context");
  });
  it("done rewrites the line of that id and keeps its sub-lines", () => {
    const out = doneLine(FILE, "B276", "**DONE (next release)**: shown", "2026-10-22").split("\n");
    expect(out[9]).toBe("- 2026-10-22 · B276 · **DONE (next release)**: shown");
    expect(out[10]).toBe("  - 2026-10-22 · B276 · a note");
  });
  it("B351: done keeps the report stamp of a line opened from a report", () => {
    const f = FILE.replace("· B276 · open: resume context", "· B276 · report 2026-10-16-1308 (0.1.58, Mac) · open: resume context");
    const out = doneLine(f, "B276", "**DONE (next release)**: shown", "2026-10-22").split("\n");
    expect(out[9]).toBe("- 2026-10-22 · B276 · report 2026-10-16-1308 · **DONE (next release)**: shown");
    const again = doneLine(f, "B276", "report 2026-10-16-1308 · **DONE**", "2026-10-22").split("\n");
    expect(again[9]).toBe("- 2026-10-22 · B276 · report 2026-10-16-1308 · **DONE**");
  });
  it("finds a line by its id field only, and refuses an unknown id", () => {
    expect(showLine(FILE, "B270")).toBe("- 2026-10-21 · B270 · open: slash list");
    expect(() => showLine(FILE, "B999")).toThrow(/no line/);
  });
  it("handoff replaces the handoff lines and archives them at the top of the done file's section", () => {
    const done = ["# done", "", "### Superseded handoffs (newest first)", "", "- 2026-10-01 · handoff · oldest", ""].join("\n");
    const r = handoffLine(FILE, done, "2026-10-23 · handoff (session-end) · new");
    const k = r.known.split("\n");
    expect(k[6]).toBe("- 2026-10-23 · handoff (session-end) · new");
    expect(k[7]).toBe("- 2026-10-22 · B276 · open: resume context");
    expect(r.moved).toBe(3);
    expect(r.done.split("\n").slice(4, 8)).toEqual([
      "- 2026-10-22 (morning, PC) · handoff (session-end) · state",
      "- 2026-10-21 (evening) · handoff · older",
      "  - a sub-line of the handoff",
      "- 2026-10-01 · handoff · oldest",
    ]);
  });
  it("handoff refuses a done file without the archive section", () => {
    expect(() => handoffLine(FILE, "# done", "x · handoff · y")).toThrow(/Superseded handoffs/);
  });
});
