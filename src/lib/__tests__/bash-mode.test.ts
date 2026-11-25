// s825-fix2 C6 — fixtures VERBATIM from the s825 parity sweep's transcript (report § 1 row 8).
// CC ran the command; the rich view showed only the blue `!echo hello-s825-bang` bubble and no
// output at all, because nothing classified these two user-role rows.

import { describe, it, expect } from "vitest";
import { parseBashModeRow } from "../bash-mode";

const SWEEP_INPUT_ROW = "<bash-input>echo hello-s825-bang</bash-input>";
const SWEEP_OUTPUT_ROW = "<bash-stdout>hello-s825-bang</bash-stdout><bash-stderr></bash-stderr>";

describe("parseBashModeRow (s825 sweep row 8)", () => {
  it("reads the command out of the sweep's bash-input row", () => {
    expect(parseBashModeRow(SWEEP_INPUT_ROW)).toEqual({
      kind: "input",
      command: "echo hello-s825-bang",
    });
  });

  it("reads stdout and the empty stderr out of the sweep's output row", () => {
    expect(parseBashModeRow(SWEEP_OUTPUT_ROW)).toEqual({
      kind: "output",
      stdout: "hello-s825-bang",
      stderr: "",
    });
  });

  it("keeps stderr when the command failed", () => {
    expect(
      parseBashModeRow("<bash-stdout></bash-stdout><bash-stderr>ls: no such file</bash-stderr>"),
    ).toEqual({ kind: "output", stdout: "", stderr: "ls: no such file" });
  });

  it("handles multi-line output", () => {
    const row = parseBashModeRow("<bash-stdout>a\nb\nc</bash-stdout><bash-stderr></bash-stderr>");
    expect(row).toEqual({ kind: "output", stdout: "a\nb\nc", stderr: "" });
  });

  it("leaves an ordinary message alone", () => {
    expect(parseBashModeRow("!echo hello-s825-bang")).toBeNull();
    expect(parseBashModeRow("what did that command print?")).toBeNull();
    expect(parseBashModeRow("")).toBeNull();
  });

  it("does not claim prose that merely QUOTES the tags", () => {
    expect(
      parseBashModeRow(
        "The transcript carries <bash-stdout>hello</bash-stdout> as a user-role row, which is the whole point.",
      ),
    ).toBeNull();
  });
});
