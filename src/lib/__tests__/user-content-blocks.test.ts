// s827 — `message.content` of a user row is sometimes a STRING, and dropping those rows was the
// live half of the s825-fix2 C6 defect.
//
// Fixtures are verbatim from a live Haiku session on CC 2.1.263
// (`~/.claude/projects/C--Bare/2aa048e5-….jsonl`, lines 12-13): `!` bash mode writes the command
// and its output as user rows whose content is a plain string. The rich view called `.find()` on
// that string, so the row never reached `UserTextMessage` → `BashModeBlock` and the pane showed the
// blue bubble and nothing else — while the SAME rows rendered as `$ echo …` + output after a
// reload, because the resume reader normalizes them.

import { describe, it, expect } from "vitest";
import { userContentBlocks, parseStreamLine } from "../stream-json";
import { parseBashModeRow } from "../bash-mode";

const BASH_INPUT_LINE =
  '{"type":"user","message":{"role":"user","content":"<bash-input>echo hello-s827-bang</bash-input>"},"sessionId":"2aa048e5-afa8-4c40-b6a5-ebd5caf32769"}';
const BASH_OUTPUT_LINE =
  '{"type":"user","message":{"role":"user","content":"<bash-stdout>hello-s827-bang</bash-stdout><bash-stderr></bash-stderr>"},"sessionId":"2aa048e5-afa8-4c40-b6a5-ebd5caf32769"}';

describe("userContentBlocks", () => {
  it("turns a string content into one text block", () => {
    expect(userContentBlocks("<bash-input>echo hi</bash-input>")).toEqual([
      { type: "text", text: "<bash-input>echo hi</bash-input>" },
    ]);
  });

  it("passes an array through untouched", () => {
    const blocks = [{ type: "tool_result", tool_use_id: "x", content: "ok" }];
    expect(userContentBlocks(blocks)).toBe(blocks);
  });

  it("is empty — never throwing — for the shapes that carry nothing", () => {
    expect(userContentBlocks("")).toEqual([]);
    expect(userContentBlocks(undefined)).toEqual([]);
    expect(userContentBlocks(null)).toEqual([]);
    expect(userContentBlocks(42)).toEqual([]);
  });

  it("carries the live bash-mode rows all the way to the bash renderer's verdict", () => {
    for (const [line, expected] of [
      [BASH_INPUT_LINE, { kind: "input", command: "echo hello-s827-bang" }],
      [BASH_OUTPUT_LINE, { kind: "output", stdout: "hello-s827-bang", stderr: "" }],
    ] as const) {
      const evt = parseStreamLine(line as string) as { message: { content: unknown } };
      const blocks = userContentBlocks(evt.message.content);
      expect(blocks).toHaveLength(1);
      const text = (blocks[0] as { type: "text"; text: string }).text;
      expect(parseBashModeRow(text)).toEqual(expected);
    }
  });
});
