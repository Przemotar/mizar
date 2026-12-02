// B763 (his report 1.12: answering a question card "also blinked oddly"; measured by gate state
// 89-b763-answer-frames: card -> gone -> CARD AGAIN -> gone): on the PTY transport Claude Code writes
// the paused turn's AskUserQuestion record only after the answer, so the screen retires the card
// first and the record then re-built it from the payload until its tool_result landed a moment later.
//
// FAILS BEFORE: the card was back after the assistant record.
import { describe, it, expect } from "vitest";
import { auqReduce, AUQ_INITIAL, type AuqEvent, type AuqLifecycleState } from "./auq-lifecycle";
import type { AuqMenu } from "./pty-auq";

const screenCard: AuqMenu = {
  header: "Which fruit?",
  options: [
    { index: 1, label: "Apple", description: "red" },
    { index: 2, label: "Pear", description: "green" },
  ] as AuqMenu["options"],
  tabTitles: null,
  multiSelect: false,
};
const toolUse = {
  id: "tu_b763",
  input: { questions: [{ question: "Which fruit?", header: "Fruit", multiSelect: false, options: [{ label: "Apple", description: "red" }, { label: "Pear", description: "green" }] }] },
};
const run = (events: AuqEvent[], from: AuqLifecycleState = AUQ_INITIAL) => events.reduce(auqReduce, from);

describe("B763 - a question answered on the screen is not drawn again from its late record", () => {
  it("the record that lands after the answer raises no card; its result clears the rest", () => {
    let s = run([{ kind: "buffer-menu", menu: screenCard }, { kind: "hold-release" }]);
    expect(s.menu?.header).toBe("Which fruit?");
    s = run([{ kind: "buffer-menu", menu: null }], s); // answered: Claude Code redrew without it
    expect(s.menu).toBeNull();
    s = run([{ kind: "assistant", auq: toolUse }], s);
    expect(s.menu, "the answered question came back").toBeNull();
    expect(s.pendingId).toBe("tu_b763");
    s = run([{ kind: "tool-results", ids: ["tu_b763"] }], s);
    expect(s.menu).toBeNull();
    expect(s.pendingId).toBeNull();
  });

  it("a question that arrives over the transcript first still shows (nothing answered on screen)", () => {
    expect(run([{ kind: "assistant", auq: toolUse }]).menu?.header).toBe("Which fruit?");
  });

  it("an answered question does not swallow a DIFFERENT later question", () => {
    let s = run([{ kind: "buffer-menu", menu: screenCard }, { kind: "hold-release" }, { kind: "buffer-menu", menu: null }]);
    const other = { id: "tu_other", input: { questions: [{ question: "Which colour?", header: "Colour", multiSelect: false, options: [{ label: "Red" }, { label: "Blue" }] }] } };
    s = run([{ kind: "assistant", auq: other }], s);
    expect(s.menu?.header).toBe("Which colour?");
  });

  it("a new turn forgets what was answered", () => {
    let s = run([{ kind: "buffer-menu", menu: screenCard }, { kind: "hold-release" }, { kind: "buffer-menu", menu: null }, { kind: "turn-start" }]);
    s = run([{ kind: "assistant", auq: toolUse }], s);
    expect(s.menu?.header).toBe("Which fruit?");
  });
});
