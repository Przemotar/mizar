// T1852 (owner s850 19:37) - "when a multi-question AskUserQuestion has several questions and I
// answer one, it skips the next one (I have to open the terminal, go back and pick)".
//
// The card is driven here against a SIMULATED Claude Code question form whose key semantics are
// taken from the CC 2.1.280 binary (read, not guessed):
//   - the form's key bindings: `right: "tabs:next"`, `left: "tabs:previous"`, tab/shift+tab the same;
//   - a multi-select question draws its own button row under the checkboxes, labelled
//     `submitButtonText: Z === Q.length - 1 ? "Submit" : "Next"` (the owner's screenshot shows it:
//     "Type something / Next");
//   - Enter on a single-select row answers it AND advances (`set-answer ... shouldAdvance`);
//     Enter on a multi-select row toggles its checkbox and stays;
//   - after the last question the form shows "Review your answers ... Ready to submit your
//     answers?" with `Submit answers` / `Cancel`.
// The screen the driver reads is the fake's RENDERED text run through the real `parseAuqMenu`,
// and a key only shows on screen after the next repaint (one `sleep`), like the real poller.

import { describe, it, expect } from "vitest";
import { parseAuqMenu, type AuqMenu } from "../pty-auq";
import { driveAuqAction, type AuqAction } from "../auq-driver";

interface Q {
  title: string;
  question: string;
  labels: string[];
  multi: boolean;
}

const FOUR: Q[] = [
  { title: "Problem", question: "Which problem first?", labels: ["Noise", "Silence", "Both"], multi: false },
  { title: "Sound", question: "Which sound style?", labels: ["Soft chime", "Click", "Voice"], multi: false },
  {
    title: "Events",
    question: "Which events get a sound? (pick several)",
    labels: ["Turn finished", "Question waiting", "Error", "Worker done"],
    multi: true,
  },
  { title: "Toasts", question: "Where do toasts go?", labels: ["Top right", "Bottom right", "Nowhere"], multi: false },
];

/** Claude Code's AskUserQuestion form, reduced to the keys the card sends. */
class FakeForm {
  q = 0; // current question; === questions.length means the review screen
  caret = 0;
  checks: boolean[][];
  answers: (string | string[] | undefined)[];
  /** every answer-setting event, in order - a question answered twice or out of turn shows here */
  log: string[] = [];
  submitted = false;
  cancelled = false;
  private visible: string[];

  constructor(public questions: Q[]) {
    this.checks = questions.map((x) => x.labels.map(() => false));
    this.answers = questions.map(() => undefined);
    this.visible = this.render();
  }

  /** rows of the current question as the list draws them (options, Type something, Next/Submit) */
  private rowCount(): number {
    if (this.q >= this.questions.length) return 2; // Submit answers, Cancel
    const cur = this.questions[this.q]!;
    // options + "Type something." (+ the multi-select button row) + "Chat about this"
    return cur.labels.length + 1 + (cur.multi ? 1 : 0) + 1;
  }

  render(): string[] {
    if (this.submitted || this.cancelled) return ["⏺ User answered Claude's questions:", "", "> "];
    const tabs =
      "←  " +
      this.questions.map((x, i) => `${this.answers[i] !== undefined ? "☒" : "☐"} ${x.title}`).join("  ") +
      "  ✔ Submit  →";
    const out = ["────────────────────────────────", tabs, ""];
    if (this.q >= this.questions.length) {
      out.push("Review your answers", "");
      this.questions.forEach((x, i) => {
        const a = this.answers[i];
        out.push(` ● ${x.question}`, `   → ${Array.isArray(a) ? a.join(", ") : (a ?? "")}`);
      });
      out.push("", "Ready to submit your answers?", "");
      out.push(`${this.caret === 0 ? "❯" : " "} 1. Submit answers`);
      out.push(`${this.caret === 1 ? "❯" : " "} 2. Cancel`);
      return out;
    }
    const cur = this.questions[this.q]!;
    out.push(cur.question, "");
    const c = (i: number) => (this.caret === i ? "❯" : " ");
    cur.labels.forEach((l, i) => {
      const box = cur.multi ? `[${this.checks[this.q]![i] ? "✔" : " "}] ` : "";
      out.push(`${c(i)} ${i + 1}. ${box}${l}`, `     about ${l}`);
    });
    const n = cur.labels.length;
    out.push(`${c(n)} ${n + 1}. ${cur.multi ? "[ ] " : ""}${!cur.multi && this.field ? this.field : "Type something."}`);
    // B39 (MEASURED on 2.1.287): the button row is a caret stop of its own - `❯    Submit`
    if (cur.multi) out.push(`${c(n + 1)}    ${this.q === this.questions.length - 1 ? "Submit" : "Next"}`);
    out.push("────────────────────────────────");
    out.push(`${c(this.rowCount() - 1)} ${n + 2}. Chat about this`);
    out.push("", "Enter to select · Tab/Arrow keys to navigate · Esc to cancel");
    return out;
  }

  private nextTab() {
    const cur = this.questions[this.q];
    // a multi-select keeps its checkboxes as its answer when the form moves on, however it moves
    if (cur?.multi) this.log.push(`Q${this.q + 1}=${(this.answers[this.q] as string[] | undefined)?.join("+") ?? ""}`);
    if (this.q < this.questions.length) {
      this.q += 1;
      this.caret = 0;
    }
  }

  /** B42 (MEASURED on 2.1.287, fixtures auq-ss-*): the "Type something." row is an inline field
   *  that the caret alone focuses; typed text replaces the row's label. */
  field = "";

  private onFreeTextRow(): boolean {
    const cur = this.questions[this.q];
    return !!cur && !cur.multi && this.caret === cur.labels.length;
  }

  press(keys: string) {
    let rest = keys;
    while (rest.length) {
      if (this.onFreeTextRow() && rest[0] !== "\r" && rest[0] !== "\x1b") {
        this.field += rest[0];
        rest = rest.slice(1);
      } else if (rest.startsWith("\x1b[B")) {
        this.caret = Math.min(this.rowCount() - 1, this.caret + 1);
        rest = rest.slice(3);
      } else if (rest.startsWith("\x1b[A")) {
        this.caret = Math.max(0, this.caret - 1);
        rest = rest.slice(3);
      } else if (rest.startsWith("\x1b[C")) {
        this.nextTab(); // tabs:next
        rest = rest.slice(3);
      } else if (rest.startsWith("\x1b[D")) {
        if (this.q > 0) {
          this.q -= 1;
          this.caret = 0;
        }
        rest = rest.slice(3);
      } else if (rest[0] === "\r") {
        this.enter();
        rest = rest.slice(1);
      } else {
        throw new Error(`the fake form got a key it does not model: ${JSON.stringify(rest)}`);
      }
    }
  }

  private enter() {
    if (this.submitted || this.cancelled) return;
    if (this.q >= this.questions.length) {
      if (this.caret === 0) {
        this.submitted = true;
        this.log.push("SUBMIT");
      } else this.cancelled = true;
      return;
    }
    const cur = this.questions[this.q]!;
    const n = cur.labels.length;
    if (this.caret === this.rowCount() - 1) {
      this.cancelled = true; // Chat about this
      return;
    }
    if (cur.multi) {
      if (this.caret < n) {
        this.checks[this.q]![this.caret] = !this.checks[this.q]![this.caret];
        this.answers[this.q] = cur.labels.filter((_, i) => this.checks[this.q]![i]);
      } else if (this.caret === n + 1) {
        this.nextTab(); // the Next / Submit button row
      }
      return;
    }
    if (this.caret === n) {
      // B42: Enter on the EMPTY field declines the whole question; with text it is the answer
      if (!this.field) {
        this.cancelled = true;
        this.log.push("DECLINED");
        return;
      }
      this.answers[this.q] = this.field;
      this.log.push(`Q${this.q + 1}=${this.field}`);
      this.field = "";
      this.nextTab();
      return;
    }
    if (this.caret < n) {
      this.answers[this.q] = cur.labels[this.caret]!;
      this.log.push(`Q${this.q + 1}=${cur.labels[this.caret]}`);
      this.nextTab();
    }
  }

  /** the next poller tick: what the launcher's hidden terminal shows from now on */
  repaint() {
    this.visible = this.render();
  }

  screen(): AuqMenu | null {
    return parseAuqMenu(this.visible);
  }
}

function deps(form: FakeForm, sent: string[]) {
  let t = 0;
  return {
    send: async (keys: string) => {
      sent.push(keys);
      form.press(keys);
    },
    screen: () => form.screen(),
    sleep: async (ms: number) => {
      t += ms;
      form.repaint();
    },
    now: () => t,
  };
}

/** The owner's hand on the card: what he clicks is read off the card the screen produced. */
function rowOf(menu: AuqMenu, label: string): { pos: number; label: string } {
  const pos = menu.options.findIndex((o) => o.label === label);
  if (pos < 0) throw new Error(`no row "${label}" on the card: ${menu.options.map((o) => o.label).join(" | ")}`);
  return { pos, label };
}

describe("T1852 - a mixed 4-question card answered from the card", () => {
  it("answers every question exactly once, in order, and submits (single, single, multi, single)", async () => {
    const form = new FakeForm(FOUR);
    const sent: string[] = [];
    const d = deps(form, sent);
    const act = async (a: AuqAction) => {
      const r = await driveAuqAction(a, d);
      expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
      return r;
    };

    await act({ kind: "select", ...rowOf(form.screen()!, "Silence") });
    await act({ kind: "select", ...rowOf(form.screen()!, "Voice") });
    await act({ kind: "select", ...rowOf(form.screen()!, "Turn finished") });
    await act({ kind: "select", ...rowOf(form.screen()!, "Error") });
    await act({ kind: "confirm" });
    // the card must now be on question 4, not past it
    expect(form.screen()!.header).toBe("Where do toasts go?");
    await act({ kind: "select", ...rowOf(form.screen()!, "Bottom right") });
    // the review screen: his last click on the card is its Submit row
    await act({ kind: "select", ...rowOf(form.screen()!, "Submit answers") });

    expect(form.log).toEqual([
      "Q1=Silence",
      "Q2=Voice",
      "Q3=Turn finished+Error",
      "Q4=Bottom right",
      "SUBMIT",
    ]);
    expect(form.answers).toEqual(["Silence", "Voice", ["Turn finished", "Error"], "Bottom right"]);
    // a navigation key and its Enter never share one write (s825-fix2 C2)
    for (const k of sent) expect(k === "\r" || !k.includes("\r"), JSON.stringify(k)).toBe(true);
  });

  it("confirming a multi-select that is the LAST question submits the whole form", async () => {
    const qs: Q[] = [FOUR[0]!, FOUR[2]!];
    const form = new FakeForm(qs);
    const d = deps(form, []);
    expect(await driveAuqAction({ kind: "select", ...rowOf(form.screen()!, "Both") }, d)).toMatchObject({ ok: true });
    expect(await driveAuqAction({ kind: "select", ...rowOf(form.screen()!, "Worker done") }, d)).toMatchObject({ ok: true });
    expect(await driveAuqAction({ kind: "confirm" }, d)).toMatchObject({ ok: true, outcome: "submitted" });
    expect(form.log).toEqual(["Q1=Both", "Q2=Worker done", "SUBMIT"]);
  });

  // B39 (owner report 2026-09-30): "Chat about this" on a multi-select - the card said the cursor
  // did not reach it. The Submit row between it and "Type something" is a caret stop the option
  // list does not count; FAILS BEFORE: three Downs from the first row ended on Submit.
  it("multi-select: 'Chat about this' is reached across the Submit row, and back up again", async () => {
    const form = new FakeForm([FOUR[2]!]);
    const sent: string[] = [];
    const d = deps(form, sent);
    const chat = rowOf(form.screen()!, "Chat about this");
    expect(await driveAuqAction({ kind: "move", ...chat }, d)).toMatchObject({ ok: true, outcome: "moved" });
    expect(sent).toEqual(["\x1b[B".repeat(chat.pos + 1)]);
    sent.length = 0;
    const first = rowOf(form.screen()!, "Turn finished");
    expect(await driveAuqAction({ kind: "move", ...first }, d)).toMatchObject({ ok: true, outcome: "moved" });
    expect(sent).toEqual(["\x1b[A".repeat(chat.pos + 1)]);
  });

  it("multi-select: with Claude Code's caret ON the Submit row, a click still lands on its row", async () => {
    const form = new FakeForm([FOUR[2]!]);
    const n = FOUR[2]!.labels.length;
    form.caret = n + 1; // the Submit row
    form.repaint();
    expect(form.screen()!.options.some((o) => o.selected)).toBe(false);
    const sent: string[] = [];
    const d = deps(form, sent);
    expect(await driveAuqAction({ kind: "move", ...rowOf(form.screen()!, "Chat about this") }, d)).toMatchObject({ ok: true });
    expect(sent).toEqual(["\x1b[B"]);
    form.caret = n + 1;
    form.repaint();
    sent.length = 0;
    expect(await driveAuqAction({ kind: "move", ...rowOf(form.screen()!, "Type something.") }, d)).toMatchObject({ ok: true });
    expect(sent).toEqual(["\x1b[A"]);
  });

  it("multi-select: a move that does not cross the Submit row takes no extra key", async () => {
    const form = new FakeForm([FOUR[2]!]);
    const sent: string[] = [];
    const typeRow = rowOf(form.screen()!, "Type something.");
    expect(await driveAuqAction({ kind: "move", ...typeRow }, deps(form, sent))).toMatchObject({ ok: true });
    expect(sent).toEqual(["\x1b[B".repeat(typeRow.pos)]);
  });

  it("a ONE-question multi-select: Confirm submits it (the s825 sweep case keeps working)", async () => {
    const form = new FakeForm([FOUR[2]!]);
    const d = deps(form, []);
    expect(await driveAuqAction({ kind: "select", ...rowOf(form.screen()!, "Turn finished") }, d)).toMatchObject({
      ok: true,
      outcome: "toggled",
    });
    expect(await driveAuqAction({ kind: "select", ...rowOf(form.screen()!, "Worker done") }, d)).toMatchObject({
      ok: true,
      outcome: "toggled",
    });
    expect(await driveAuqAction({ kind: "confirm" }, d)).toMatchObject({ ok: true, outcome: "submitted" });
    expect(form.log).toEqual(["Q1=Turn finished+Worker done", "SUBMIT"]);
  });

  it("free text: row, text, Enter - each its own write, and the text is the answer", async () => {
    const form = new FakeForm([FOUR[0]!, FOUR[1]!]);
    const sent: string[] = [];
    const d = deps(form, sent);
    const r = await driveAuqAction(
      { kind: "free-text", ...rowOf(form.screen()!, "Type something."), text: "Purple-s825" },
      d,
    );
    expect(r).toMatchObject({ ok: true, outcome: "advanced" });
    // B42: no Enter before the text - on the empty field it declines the whole question
    expect(sent).toEqual(["\x1b[B\x1b[B\x1b[B", "Purple-s825", "\r"]);
    expect(form.log).toEqual(["Q1=Purple-s825"]);
    expect(form.screen()!.header).toBe("Which sound style?");
  });

  it("a card row that does not match the terminal's row stops without sending a key", async () => {
    const form = new FakeForm(FOUR);
    const sent: string[] = [];
    const r = await driveAuqAction({ kind: "select", pos: 1, label: "Something else entirely" }, deps(form, sent));
    expect(r.ok).toBe(false);
    expect(sent).toEqual([]);
    expect(form.log).toEqual([]);
  });

  it("a terminal that does not move stops and says so instead of sending the next key", async () => {
    const form = new FakeForm(FOUR);
    const sent: string[] = [];
    const d = deps(form, sent);
    // Claude Code swallows every key (busy, or a screen the card does not know)
    d.send = async (keys: string) => {
      sent.push(keys);
    };
    const r = await driveAuqAction({ kind: "select", ...rowOf(form.screen()!, "Both") }, d);
    expect(r.ok).toBe(false);
    // the caret move went out; the Enter that would answer a row nobody checked did NOT
    expect(sent).toEqual(["\x1b[B\x1b[B"]);
  });

  it("no menu on the terminal screen: nothing is sent", async () => {
    const sent: string[] = [];
    const r = await driveAuqAction(
      { kind: "confirm" },
      { send: async (k) => void sent.push(k), screen: () => null, sleep: async () => {}, now: () => 0 },
    );
    expect(r.ok).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("B30 - moving the cursor to look, without answering", () => {
  it("move: arrows only, the cursor proven on the row, no Enter, nothing answered", async () => {
    const form = new FakeForm(FOUR);
    const sent: string[] = [];
    const r = await driveAuqAction({ kind: "move", ...rowOf(form.screen()!, "Both") }, deps(form, sent));
    expect(r).toEqual({ ok: true, outcome: "moved" });
    expect(sent.join("")).not.toContain("\r");
    expect(form.screen()!.options[2]!.selected).toBe(true);
    expect(form.log).toEqual([]);
  });
});
