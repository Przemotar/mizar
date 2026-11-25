import { describe, it, expect } from "vitest";
import {
  auqReduce,
  AUQ_INITIAL,
  AUQ_TRANSCRIPT_GRACE_MS,
  type AuqLifecycleState,
  type AuqEvent,
} from "./auq-lifecycle";
import { parseAuqMenu } from "./pty-auq";

// The payload below is the REAL tool_use block captured from a live CC 2.1.220 session in s792 —
// the same run in which the question never reached the screen. Keeping the captured shape (rather
// than a hand-written one) is the point: every wrong turn in s792 came from inferring a shape
// instead of reading one.
const CAPTURED_TOOL_USE = {
  id: "toolu_01AuqCaptured2126",
  input: {
    questions: [
      {
        question: "Color A or color B?",
        header: "Color",
        multiSelect: false,
        options: [
          { label: "Color A", description: "the first variant" },
          { label: "Color B", description: "the second variant" },
        ],
      },
    ],
  },
};

/** Drive a whole event sequence, exactly as StreamView's handler would. */
function run(events: AuqEvent[], from: AuqLifecycleState = AUQ_INITIAL): AuqLifecycleState {
  return events.reduce(auqReduce, from);
}

describe("AUQ lifecycle — the deadlock sequence (T1652)", () => {
  // THE regression. Live end-to-end verification needs the model to actually call the tool, and
  // s792 asked six times across three models and got prose every time — so the model's decision is
  // taken out of the loop and the event sequence is driven directly. This is the exact order the
  // launcher received on the PTY transport while the session hung.
  it("keeps the question on screen through the SYNTHESIZED end-of-turn, and retires it on the answer", () => {
    // 1. the agent asks
    let s = auqReduce(AUQ_INITIAL, { kind: "assistant", auq: CAPTURED_TOOL_USE });
    expect(s.menu?.header).toBe("Color A or color B?");
    // T1777 (s847): a payload-built card always ends with Claude Code's own exit row.
    expect(s.menu?.options.map((o) => o.label)).toEqual(["Color A", "Color B", "Chat about this"]);
    expect(s.pendingId).toBe(CAPTURED_TOOL_USE.id);

    // 2. PTY synthesizes `result` from turn_duration — CC emits it BECAUSE the turn is now
    //    paused on the question. This is the step that used to delete the card microseconds
    //    after it was built, leaving the operator with no way to answer.
    s = auqReduce(s, { kind: "turn-result" });
    expect(s.menu, "the question must survive the end-of-turn it is blocking").not.toBeNull();
    expect(s.pendingId).toBe(CAPTURED_TOOL_USE.id);

    // 3. the operator clicks an option → CC replies with the tool_result for that id
    s = auqReduce(s, { kind: "tool-results", ids: [CAPTURED_TOOL_USE.id] });
    expect(s.menu).toBeNull();
    expect(s.pendingId).toBeNull();
  });

  it("a repeated end-of-turn does not wear the question down", () => {
    // The synthesized result is not guaranteed to arrive once; a rule that only held for the
    // first one would fail exactly the same way, one poll later.
    const s = run([
      { kind: "assistant", auq: CAPTURED_TOOL_USE },
      { kind: "turn-result" },
      { kind: "turn-result" },
      { kind: "turn-result" },
    ]);
    expect(s.menu).not.toBeNull();
    expect(s.pendingId).toBe(CAPTURED_TOOL_USE.id);
  });

  it("a tool_result for a DIFFERENT tool does not retire the question", () => {
    // A question can sit pending while other tools report back around it.
    const s = run([
      { kind: "assistant", auq: CAPTURED_TOOL_USE },
      { kind: "tool-results", ids: ["toolu_someOtherTool", "toolu_yetAnother"] },
    ]);
    expect(s.menu).not.toBeNull();
    expect(s.pendingId).toBe(CAPTURED_TOOL_USE.id);
  });

  it("a fresh turn clears a question that was never answered", () => {
    // The escape hatch: the operator interrupts and types something else. Nothing may survive.
    const s = run([
      { kind: "assistant", auq: CAPTURED_TOOL_USE },
      { kind: "turn-start" },
    ]);
    expect(s).toEqual(AUQ_INITIAL);
  });

  it("without a pending question, end-of-turn still clears a stale buffer-parsed card", () => {
    // The original clear was not gratuitous — it is what stops a card parsed off the terminal
    // buffer from outliving its turn. Narrowing the rule must not lose that.
    const buffered = parseAuqMenu([
      "Do we stay with this variant?",
      "> 1. Yes",
      "  2. No",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ]);
    expect(buffered, "fixture must parse, else this test proves nothing").not.toBeNull();

    const s = run([{ kind: "buffer-menu", menu: buffered }, { kind: "turn-result" }]);
    expect(s.menu).toBeNull();
  });
});

describe("AUQ lifecycle — the two feeders", () => {
  it("each feeder contributes only what it knows: the buffer the caret, the transcript the text", () => {
    // Only the buffer sees where the caret actually sits, and the keystroke path computes a
    // RELATIVE move from it. But only the transcript has the question and the option DESCRIPTIONS
    // intact — s836: on a two-question menu the buffer's text was two repaint frames on one line.
    const buffered = parseAuqMenu([
      "Color A or color B?",
      "  1. Color A",
      "> 2. Color B",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ]);
    expect(buffered?.options[1]?.selected).toBe(true);
    expect(buffered?.options[1]?.desc, "the buffer never carries descriptions here").toBeUndefined();

    const s = run([
      { kind: "buffer-menu", menu: buffered },
      { kind: "assistant", auq: CAPTURED_TOOL_USE },
    ]);
    expect(s.menu?.options[1]?.selected, "live caret position must be preserved").toBe(true);
    expect(s.menu?.options[1]?.desc, "text comes from the payload").toBe("the second variant");
    // …while the transcript still contributes the id, which is what makes the answer detectable.
    expect(s.pendingId).toBe(CAPTURED_TOOL_USE.id);
  });

  it("a LATER poll still cannot overwrite the card's text with a garbled screen (s836)", () => {
    // The owner's defect, as an event sequence: the transcript arrives first, then the poller
    // delivers a menu whose labels are shredded. The card must keep the payload's text and take
    // only the caret.
    const garbled = parseAuqMenu([
      "Color A or colo B?",
      "  1. Colo A",
      "> 2. Col r B",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ]);
    const s = run([
      { kind: "assistant", auq: CAPTURED_TOOL_USE },
      { kind: "buffer-menu", menu: garbled },
    ]);
    expect(s.menu?.header).toBe("Color A or color B?");
    // T1777 (s847): a payload-built card always ends with Claude Code's own exit row.
    expect(s.menu?.options.map((o) => o.label)).toEqual(["Color A", "Color B", "Chat about this"]);
    expect(s.menu?.options[1]?.selected).toBe(true);
  });

  it("a poll that reads nothing does not un-arm a question that arrived over the transcript", () => {
    // The failing configuration of s792: the buffer parser returned null on every poll while the
    // transcript carried the question. If a null poll cleared the pending id, the next synthesized
    // result would delete the card again and the deadlock would return by another route.
    const s = run([
      { kind: "assistant", auq: CAPTURED_TOOL_USE },
      { kind: "buffer-menu", menu: null },
    ]);
    expect(s.pendingId).toBe(CAPTURED_TOOL_USE.id);
  });

  // s837 point 2 (owner, BOOT): the question "Where do we start?" appeared BEFORE the boot text
  // that explains it. Measured cause: the buffer poller (PtyLiveStatus, 100 ms) reads the menu off
  // the painted screen, while the assistant message carrying the same turn's TEXT only arrives
  // after CC flushes the jsonl line and the Rust tail picks it up (60 ms poll, sessions.rs) - so
  // the buffer wins every time. A buffer-only card is therefore HELD until the transcript delivers
  // that message, with a bounded grace so a menu with no transcript behind it still shows.
  it("a buffer card does not appear before the transcript message of its turn", () => {
    const buffered = parseAuqMenu([
      "Color A or color B?",
      "> 1. Color A",
      "  2. Color B",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ]);
    // the PTY frame lands first: nothing on screen yet, the card waits
    const waiting = auqReduce(AUQ_INITIAL, { kind: "buffer-menu", menu: buffered });
    expect(waiting.menu, "the card must not overtake the turn's text").toBeNull();
    expect(waiting.held).not.toBeNull();

    // the transcript catches up (in the owner's case 500 ms later) and releases it, with the
    // buffer's live caret preserved
    const shown = auqReduce(waiting, { kind: "assistant", auq: CAPTURED_TOOL_USE });
    expect(shown.menu?.header).toBe("Color A or color B?");
    expect(shown.menu?.options[0]?.selected).toBe(true);
    expect(shown.held).toBeNull();
  });

  it("a menu with no transcript behind it still reaches the operator, after the grace window", () => {
    const buffered = parseAuqMenu([
      "Do we stay with this variant?",
      "> 1. Yes",
      "  2. No",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ]);
    const s = run([{ kind: "buffer-menu", menu: buffered }, { kind: "hold-release" }]);
    expect(s.menu?.header).toBe("Do we stay with this variant?");
    expect(AUQ_TRANSCRIPT_GRACE_MS).toBeGreaterThan(500);
  });

  it("a held card does not outlive its turn", () => {
    const buffered = parseAuqMenu([
      "Do we stay with this variant?",
      "> 1. Yes",
      "  2. No",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ]);
    for (const ender of [{ kind: "turn-result" } as const, { kind: "buffer-menu", menu: null } as const]) {
      const s = run([{ kind: "buffer-menu", menu: buffered }, ender, { kind: "hold-release" }]);
      expect(s.menu, `${ender.kind} must not leave a card to surface later`).toBeNull();
    }
  });

  it("an assistant turn with no question leaves the state untouched", () => {
    const s = run([{ kind: "assistant", auq: null }, { kind: "turn-result" }]);
    expect(s).toEqual(AUQ_INITIAL);
  });

  it("a malformed AskUserQuestion payload does not arm a pending id it can never clear", () => {
    // An unconvertible payload used to be reported to the inspector and otherwise ignored; if it
    // armed `pendingId`, it would pin `turn-result` open forever with no card on screen — a hang
    // with no UI, which is the failure this whole task is about.
    for (const bad of [undefined, null, {}, { questions: [] }, { questions: [{ options: [] }] }]) {
      const s = auqReduce(AUQ_INITIAL, { kind: "assistant", auq: { id: "toolu_bad", input: bad } });
      expect(s, `payload ${JSON.stringify(bad)} must not arm`).toEqual(AUQ_INITIAL);
    }
  });

  it("a question with no tool_use id still survives its own end-of-turn", () => {
    // Rare, but the card is useless if it vanishes: the fallback id keeps it pinned even though
    // no tool_result can ever match it (a fresh turn is then the way out).
    const s = run([
      { kind: "assistant", auq: { input: CAPTURED_TOOL_USE.input } },
      { kind: "turn-result" },
    ]);
    expect(s.menu).not.toBeNull();
    expect(s.pendingId).toBe("pending");
  });
});

describe("AUQ lifecycle — the hold's bound is a bound (s839)", () => {
  // Owner, s839: a session opened, the boot turn ended on an AskUserQuestion, and the pane showed
  // NOTHING for about five minutes — until he docked the raw terminal, whose resize makes Claude
  // Code redraw the whole screen, and the card appeared at once.
  //
  // Measured on the audit instance the same day: while a PTY turn is paused on a question Claude
  // Code writes NOTHING to the session JSONL — no assistant message, no tool_use, no
  // turn_duration. So on this transport a question NEVER arrives over the transcript: every one of
  // them is buffer-only, goes into the hold below, and reaches the operator only when the grace
  // timer fires. That timer used to be keyed on the held MENU OBJECT, and the poller republishes
  // the card on every rendered change of the menu — so a repainting TUI restarted the 1200 ms
  // bound on every frame and the card could stay held for as long as the screen kept moving.
  const frame = (caretOn: 1 | 2) =>
    parseAuqMenu([
      "Do we stay with this variant?",
      `${caretOn === 1 ? ">" : " "} 1. Yes`,
      `${caretOn === 2 ? ">" : " "} 2. No`,
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ]);

  it("a repaint refreshes the held card without starting a new hold", () => {
    const first = frame(1);
    const repaint = frame(2);
    expect(first, "fixture must parse, else this test proves nothing").not.toBeNull();

    const held = run([{ kind: "buffer-menu", menu: first }]);
    expect(held.held).not.toBeNull();
    expect(held.holdId).toBe(1);

    const stillHeld = run([{ kind: "buffer-menu", menu: repaint }], held);
    expect(stillHeld.held?.options[1]?.selected, "the card follows the caret").toBe(true);
    // The pre-s839 timer was keyed on THIS object, and it is a different one on every repaint —
    // which is exactly why the bound restarted. `holdId` is what the timer is keyed on now.
    expect(stillHeld.held, "a repaint is a new card object").not.toBe(held.held);
    expect(stillHeld.holdId, "the same hold — its release timer must not restart").toBe(1);
  });

  it("the released card is shown, and the NEXT question starts a hold of its own", () => {
    const shown = run([{ kind: "buffer-menu", menu: frame(1) }, { kind: "hold-release" }]);
    expect(shown.menu).not.toBeNull();
    expect(shown.held).toBeNull();

    const next = run([{ kind: "turn-start" }, { kind: "buffer-menu", menu: frame(1) }], shown);
    expect(next.held).not.toBeNull();
    expect(next.holdId, "a fresh question gets a fresh bound").toBe(1);
  });
});
