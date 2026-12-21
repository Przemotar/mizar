// B664 (run task 24; report 2026-11-26-1516): what a session in Claude Code's background cannot ask, read
// from the Claude Code 2.1.332 binary, and the pane's line when it refused one.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { noAnswerNote } from "@/lib/no-answer-note";

// the refusals as Claude Code 2.1.332 words them (its binary)
const ARTIFACT_REFUSAL = "Claude couldn't check who can see it. Nothing was done. This needs a yes to: Allow Claude to read this artifact? No one can answer in this session.";
const NO_SURFACE = "Permission for this tool use was denied. It requires approval, and this session has no approval surface — nobody can answer a permission prompt here — so it was denied automatically.";

describe("B664: refusals a background session gets, said in the pane", () => {
  it("an Artifact consent: why, and where to do it instead", () => {
    const n = noAnswerNote(ARTIFACT_REFUSAL);
    expect(n).toMatch(/Artifact action that needs your yes/);
    expect(n).toMatch(/background cannot ask for it, even in a Mizar pane/);
    expect(n).toMatch(/session started in a terminal \(claude\)/);
  });

  it("a permission prompt nobody could show: ask again with the pane open", () => {
    expect(noAnswerNote(NO_SURFACE)).toMatch(/no window could show its prompt.*permission card takes the answer/);
  });

  it("any other tool result: nothing", () => {
    expect(noAnswerNote("ok")).toBeNull();
    expect(noAnswerNote("The user doesn't want to proceed with this tool use.")).toBeNull();
  });

  it("the README's Known limits names it", () => {
    const readme = readFileSync("README.md", "utf8");
    expect(readme).toMatch(/Claude Code\s+does not let a background session ask for the Artifact tool's consents/);
  });
});
