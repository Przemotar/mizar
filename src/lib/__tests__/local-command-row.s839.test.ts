// s839 obs 3 -- "some odd command expansion got printed at me".
//
// Every payload here is COPIED VERBATIM out of the owner's own transcript: CC 2.1.272, project
// a project session, 4560f0e9-ca9f-4e7b-b9e2-0c7ceee09733, lines 5/6 and 9/10, written at
// 12:30:38Z and 12:30:41Z when he changed model and effort from the launcher's bottom bar. The
// leading whitespace inside the invocation rows is CC's, not a formatting accident here.

import { describe, it, expect } from "vitest";
import { parseLocalCommandRow } from "@/lib/slash-token";

const REAL_MODEL_INVOCATION =
  "<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args>claude-opus-5</command-args>";
const REAL_MODEL_STDOUT =
  "<local-command-stdout>Set model to `Opus 5` and saved as your default for new sessions</local-command-stdout>";
const REAL_EFFORT_INVOCATION =
  "<command-name>/effort</command-name>\n            <command-message>effort</command-message>\n            <command-args>high</command-args>";
const REAL_EFFORT_STDOUT =
  "<local-command-stdout>Set effort level to high (saved as your default for new sessions): Comprehensive implementation with extensive testing and documentation</local-command-stdout>";

describe("the two rows the bottom bar's model/effort switch writes", () => {
  it("THE CASE: the /effort invocation is an invocation, with its name and args", () => {
    expect(parseLocalCommandRow(REAL_EFFORT_INVOCATION)).toEqual({
      kind: "invocation",
      name: "/effort",
      args: "high",
    });
  });

  it("THE CASE: the /effort answer is one status row, XML gone", () => {
    const row = parseLocalCommandRow(REAL_EFFORT_STDOUT);
    expect(row?.kind).toBe("stdout");
    expect(row).toEqual({
      kind: "stdout",
      text: "Set effort level to high (saved as your default for new sessions): Comprehensive implementation with extensive testing and documentation",
    });
    // The thing he saw on screen must not survive anywhere in what we render.
    expect(JSON.stringify(row)).not.toContain("<");
  });

  it("the /model pair is classified the same way", () => {
    expect(parseLocalCommandRow(REAL_MODEL_INVOCATION)).toEqual({
      kind: "invocation",
      name: "/model",
      args: "claude-opus-5",
    });
    expect(parseLocalCommandRow(REAL_MODEL_STDOUT)).toEqual({
      kind: "stdout",
      text: "Set model to `Opus 5` and saved as your default for new sessions",
    });
  });

  it("an EMPTY answer is still a stdout row — it renders as nothing, never as its raw tag", () => {
    expect(parseLocalCommandRow("<local-command-stdout></local-command-stdout>")).toEqual({
      kind: "stdout",
      text: "",
    });
  });
});

describe("what must NOT be swallowed", () => {
  it("an ordinary message stays an ordinary message", () => {
    expect(parseLocalCommandRow("switch the model to opus")).toBeNull();
    expect(parseLocalCommandRow("")).toBeNull();
  });

  it("prose that QUOTES the tag is prose — he may be asking about it", () => {
    expect(
      parseLocalCommandRow(
        "why is it showing <command-name>/effort</command-name> instead of a single line?",
      ),
    ).toBeNull();
  });

  it("a command the operator typed himself (`/effort high`) is not one of these rows", () => {
    expect(parseLocalCommandRow("/effort high")).toBeNull();
  });
});
