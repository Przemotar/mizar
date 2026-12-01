// B626 send set (D0024): the counter that says whether each message reached Claude Code once.
import { describe, it, expect } from "vitest";
import { countCase, occurrences, sendKey, sendRight, userRowText } from "./send-count.mjs";

describe("send-check's counter", () => {
  it("a message pasted 13 times into one row counts 13 (B655), the line-end backslashes of a typed send drop (B658)", () => {
    const msg = "Reply with exactly one word: mango";
    expect(occurrences(msg.repeat(13), msg)).toBe(13);
    expect(sendKey("one\\\ntwo")).toBe("one two");
    expect(occurrences("words?\\\n\\\nmore", "words?\n\nmore")).toBe(1);
  });

  it("only his rows count: no injected context, no tool results", () => {
    expect(userRowText({ type: "user", message: { content: "hi" } })).toBe("hi");
    expect(userRowText({ type: "user", isMeta: true, message: { content: "hi" } })).toBeNull();
    expect(userRowText({ type: "user", message: { content: [{ type: "tool_result", content: "hi" }] } })).toBeNull();
    expect(userRowText({ type: "assistant", message: { content: "hi" } })).toBeNull();
    // a mid-turn send: Claude Code's queued_command attachment (2.1.332)
    expect(userRowText({ type: "attachment", attachment: { type: "queued_command", prompt: "later" } })).toBe("later");
    // the pane draws `code` without its backticks
    expect(occurrences("Run sleep 12 now", "Run `sleep 12` now")).toBe(1);
  });

  it("once in the transcript and one bubble is right; twice, or missing, is not", () => {
    const [ok, twice, lost] = countCase(["a b", "c d", "e f"], ["a b", "c d", "c d"], "a b c d e f");
    expect([sendRight(ok), sendRight(twice), sendRight(lost)]).toEqual([true, false, false]);
    expect(lost.transcript).toBe(0);
  });

  it("B621: a slash command Claude Code ran counts once (its local_command record)", () => {
    const rec = { type: "system", subtype: "local_command", content: "<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>" };
    expect(userRowText(rec)).toBe("/context");
    expect(userRowText({ type: "system", subtype: "turn_duration" })).toBe(null);
  });

  it("B621: a send may expect its own counts ('any' is not counted)", () => {
    const command = { text: "/context", transcript: 1, bubbles: 2, expect: { bubbles: "any" } };
    const draft = { text: "pear", transcript: 1, bubbles: 1, expect: { transcript: "any", bubbles: "any" } };
    const sentTwice = { text: "/context", transcript: 2, bubbles: 1, expect: { bubbles: "any" } };
    expect([sendRight(command), sendRight(draft), sendRight(sentTwice)]).toEqual([true, true, false]);
  });
});
