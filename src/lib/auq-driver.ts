// T1852 (owner s850 19:37) - the card answers ONE question per action and proves every step on the
// live screen before it sends the next key.
//
// The skip he hit twice: in a 4-question AskUserQuestion, "Confirm" on a multi-select question
// sent `->` then Enter (the s825 `auqSubmitPlan`). That plan was measured on a ONE-question form,
// where `->` lands on the Submit tab. In a multi-question form Claude Code binds `right` to
// `tabs:next` (CC 2.1.280 binary: `right:"tabs:next",left:"tabs:previous"`), so `->` moved to the
// NEXT QUESTION and the Enter that followed answered it with whatever row the caret opened on - the
// question he never saw. Nothing in the old path looked at the screen between the two writes.
//
// The rule this module holds: a key that changes the answer (Enter) goes out only when the screen
// shows the state it is meant for (the caret on the clicked row; the review screen with its caret
// on "Submit answers"), and an action ends when the screen shows its effect (a new question, the
// review screen, the checkbox flipped, or the menu gone). A screen that does not match stops the
// action and says why - the operator answers in the terminal, the agent is never mis-answered.

import { type AuqMenu, isChatExitOption, sameOptionLabel } from "./pty-auq";

export type AuqAction =
  /** click a row: single-select answers it, multi-select toggles its checkbox */
  | { kind: "select"; pos: number; label: string; /** the tick it is to leave (multi-select) */ want?: boolean }
  /** the free-text row: single-select opens it, types `text`, sends; multi-select (B37) types
   *  `text` into the row, which ticks it */
  | { kind: "free-text"; pos: number; label: string; text: string }
  /** multi-select "Confirm": leave the question with its checkboxes as the answer */
  | { kind: "confirm" }
  /** B30: move Claude Code's cursor to a row WITHOUT answering - the preview follows it */
  | { kind: "move"; pos: number; label: string };

export type AuqDriveResult =
  | { ok: true; outcome: "advanced" | "toggled" | "closed" | "submitted" | "moved" }
  | { ok: false; reason: string };

export interface AuqDriverDeps {
  /** write keys to the PTY */
  send: (keys: string) => Promise<unknown>;
  /** the menu the terminal shows NOW (the settled-frame parse), or null when none is on screen */
  screen: () => AuqMenu | null;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export interface AuqDriverOptions {
  /** `askKey` of the request the card showed when the answer was given: on any other nothing is sent. */
  ask?: string;
  /** how long one step waits for the screen to show its effect */
  timeoutMs?: number;
  pollMs?: number;
}

const DOWN = "\x1b[B";
const UP = "\x1b[A";
const NEXT_TAB = "\x1b[C"; // CC: right = tabs:next
const ENTER = "\r";

/** Which question is on screen, independent of caret and checkboxes. B250 A2: a permission prompt
 *  is also told apart by what it asks to run - two stacked prompts (`1 of 2`, 2.1.303) share the
 *  question and the options, and the answered one's successor read as "Claude Code did not take it". */
export function askKey(m: AuqMenu): string {
  const p = m.permission;
  const perm = p ? `\u0000${p.tool}\u0000${p.agent}\u0000${p.command}\u0000${p.description}\u0000${p.stack?.index ?? ""}/${p.stack?.total ?? ""}` : "";
  return `${m.header}\u0000${m.options.map((o) => o.label).join("\u0000")}${perm}`;
}

/** B250 A2: the caret sits on the row labelled `label`, and no other row of this question reads
 *  the same - checked by the row's own text on the re-parsed screen, not by its index alone. */
function caretOnLabel(m: AuqMenu | null, header: string, label: string): boolean {
  if (!m || m.header !== header) return false;
  const sel = m.options.find((o) => o.selected);
  if (!sel || !sameOptionLabel(sel.label, label)) return false;
  return m.options.filter((o) => sameOptionLabel(o.label, label)).length === 1;
}

function isReviewScreen(m: AuqMenu): boolean {
  return m.options.some((o) => /^submit answers\b/i.test(o.label));
}

/** The caret stop of a multi-select's Next / Submit row: right above the chat row, or under the last
 *  option where Claude Code draws no chat row (2.1.339+); -1 = not on screen. */
function buttonStop(m: AuqMenu): number {
  const chat = m.options.findIndex((o) => isChatExitOption(o.label));
  return chat > 0 ? chat : m.buttonRow ? m.options.length : -1;
}

async function waitFor(
  deps: AuqDriverDeps,
  opts: Required<Omit<AuqDriverOptions, "ask">>,
  pred: (m: AuqMenu | null) => boolean,
): Promise<{ hit: boolean; menu: AuqMenu | null }> {
  const t0 = deps.now();
  for (;;) {
    await deps.sleep(opts.pollMs);
    const m = deps.screen();
    if (pred(m)) return { hit: true, menu: m };
    if (deps.now() - t0 >= opts.timeoutMs) return { hit: false, menu: m };
  }
}

const fail = (reason: string): AuqDriveResult => ({ ok: false, reason });

export async function driveAuqAction(
  action: AuqAction,
  deps: AuqDriverDeps,
  options: AuqDriverOptions = {},
): Promise<AuqDriveResult> {
  const opts: Required<Omit<AuqDriverOptions, "ask">> = { timeoutMs: options.timeoutMs ?? 4000, pollMs: options.pollMs ?? 50 };
  const start = deps.screen();
  if (!start || start.options.length === 0) {
    return fail("The terminal shows no question the card can answer, so no key was sent.");
  }
  const startKey = askKey(start);
  // two permissions read the same but for what they ask to run: a "Yes" is for the one that was on the card
  if (options.ask !== undefined && options.ask !== startKey) {
    return fail("The terminal has moved on to another question, so nothing was sent. Answer the one it shows now.");
  }
  const sameQuestion = (m: AuqMenu | null): m is AuqMenu => !!m && askKey(m) === startKey;
  const moved = (m: AuqMenu | null) => !m || askKey(m) !== startKey;

  if (action.kind === "confirm") {
    if (!start.multiSelect) {
      return fail("The terminal is not on a multi-select question, so Confirm sent nothing.");
    }
    // B58 (owner report 2026-10-05 16:07; MEASURED on 2.1.289, fixtures auq-ms-*-2.1.289): with the
    // caret on the own-text row, `->` moves the text cursor inside that field and the form stays
    // where it is - Confirm dimmed and came back, nothing moved. The button row Claude Code draws
    // under the options (`Next`, or `Submit` on the last question; B39: a caret stop right above
    // "Chat about this") leaves the question from any row: the caret goes there, proven, then Enter.
    // 2.1.339+ draws no chat row: the button sits under the last option (a one-question form has no
    // tab for `->` to go to).
    const button = buttonStop(start);
    if (button > 0) {
      const listed = start.options.findIndex((o) => o.selected);
      const caretStop = listed < 0 ? button : listed >= button ? listed + 1 : listed;
      const delta = button - caretStop;
      if (delta !== 0) {
        await deps.send((delta > 0 ? DOWN : UP).repeat(Math.abs(delta)));
        const onButton = await waitFor(deps, opts, (m) => sameQuestion(m) && !m.options.some((o) => o.selected));
        if (!onButton.hit) {
          return fail("Claude Code's cursor did not reach the question's Next / Submit row, so nothing was confirmed. Check the terminal.");
        }
      }
      await deps.send(ENTER);
    } else {
      await deps.send(NEXT_TAB);
    }
    let next = await waitFor(deps, { ...opts, timeoutMs: Math.min(opts.timeoutMs, 1500) }, moved);
    // B851 (MEASURED twice on 2.1.352): a one-question multi-select swallows the first Enter on its
    // Submit row. Pressed once more only while the caret still stands there; one that was only slow
    // lands on "Submit answers", which is pressed next anyway, or on an empty prompt. B875: never in a
    // form of several questions - there a slow one lands on the NEXT question and answers it.
    if (!next.hit && !start.tabTitles && button > 0 && next.menu && !next.menu.options.some((o) => o.selected)) await deps.send(ENTER);
    if (!next.hit) next = await waitFor(deps, opts, moved);
    if (!next.hit) return fail("Claude Code did not leave this question after Confirm. Check the terminal.");
    if (!next.menu) return { ok: true, outcome: "closed" };
    if (!isReviewScreen(next.menu)) return { ok: true, outcome: "advanced" };
    // It was the last question: the form now asks "Ready to submit your answers?". Enter goes out
    // only with the caret on "Submit answers" - on "Cancel" it would throw every answer away.
    const review = next.menu;
    const submitPos = review.options.findIndex((o) => /^submit answers\b/i.test(o.label));
    if (!review.options[submitPos]?.selected) {
      return fail('Your answers are on the review screen; press "Submit answers" on the card.');
    }
    const reviewKey = askKey(review);
    await deps.send(ENTER);
    const done = await waitFor(deps, opts, (m) => !m || askKey(m) !== reviewKey);
    return done.hit
      ? { ok: true, outcome: "submitted" }
      : fail("Claude Code did not take the submit. Check the terminal.");
  }

  const row = start.options[action.pos];
  if (!row || !sameOptionLabel(row.label, action.label)) {
    return fail(
      `The terminal's question does not match the card ("${action.label}" is not row ${action.pos + 1} there), so no key was sent. Answer it in the terminal.`,
    );
  }
  // a tick that only came late is there already: a second key would take it back
  if (action.kind === "select" && action.want !== undefined && start.multiSelect && row.checked === action.want) return { ok: true, outcome: "toggled" };
  // B39 (MEASURED on 2.1.287, fixtures auq-ms-caret-on-*): a multi-select's Submit row, drawn
  // between "Type something" and "Chat about this", is a caret stop the option list does not
  // count - a move across it takes one more key, or it ends on Submit. Positions here count it:
  // rows from the Chat row down sit one stop lower than their index.
  const button = start.multiSelect ? buttonStop(start) : -1;
  const stop = (i: number) => (button > 0 && i >= button ? i + 1 : i);
  const listed = start.options.findIndex((o) => o.selected);
  const caretStop = listed >= 0 ? stop(listed) : button > 0 ? button : -1; // -1 = no caret at all
  if (caretStop < 0) return fail("The terminal shows no cursor on this question, so no key was sent.");

  // 1. the caret to the clicked row, and PROOF it is there before anything is chosen
  let liveKey = startKey;
  if (stop(action.pos) !== caretStop) {
    const delta = stop(action.pos) - caretStop;
    await deps.send((delta > 0 ? DOWN : UP).repeat(Math.abs(delta)));
    // B250 A2: proof by the row's label too - the QA run on 2.1.303 saw Claude Code's caret on the
    // clicked row while this check (index + the whole question's key) never matched, and the card
    // stood with nothing sent.
    const there = await waitFor(
      deps,
      opts,
      (m) => (sameQuestion(m) && !!m.options[action.pos]?.selected) || caretOnLabel(m, start.header, action.label),
    );
    if (!there.hit) {
      return fail(`Claude Code's cursor did not reach "${action.label}", so nothing was chosen. Check the terminal.`);
    }
    if (there.menu) liveKey = askKey(there.menu);
  }
  // B30: browsing stops here - the cursor is on the row, its preview is on screen, nothing chosen.
  if (action.kind === "move") return { ok: true, outcome: "moved" };

  // 2a. multi-select: Enter toggles the row and the form stays on this question
  if (start.multiSelect && action.kind === "select" && !isChatExitOption(action.label)) {
    const before = row.checked;
    await deps.send(ENTER);
    const toggled = await waitFor(
      deps,
      opts,
      (m) => sameQuestion(m) && m.options[action.pos]?.checked !== before,
    );
    return toggled.hit
      ? { ok: true, outcome: "toggled" }
      : fail(`Claude Code did not toggle "${action.label}". Check the terminal.`);
  }

  // 2a'. B37 - multi-select free text. MEASURED on 2.1.285 (fixtures auq-ms-*-2.1.285): the caret on
  // "Type something" already focuses its field; typed text replaces the label and ticks the row, no
  // Enter needed (ctrl+g / Notepad is only an alternative CC offers). An Enter here would untick it.
  if (start.multiSelect && action.kind === "free-text") {
    await deps.send(action.text);
    const typed = await waitFor(
      deps,
      opts,
      (m) =>
        !!m &&
        m.header === start.header &&
        sameOptionLabel(m.options[action.pos]?.label ?? "", action.text) &&
        !!m.options[action.pos]?.checked,
    );
    return typed.hit
      ? { ok: true, outcome: "toggled" }
      : fail(`Claude Code did not take "${action.text}" as your own answer. Check the terminal.`);
  }

  // 2b. B42 - single-select free text. MEASURED on 2.1.287 (fixtures auq-ss-*-2.1.287), as O27 had
  // on 2.1.283: the caret on "Type something" already focuses its field, and an Enter on the EMPTY
  // field cancels the whole question - the text then went into the main prompt and its Enter sent
  // it as an ordinary message. So: the text first, proof the row reads it, and only then the Enter.
  let answeredKey = liveKey;
  if (action.kind === "free-text") {
    await deps.send(action.text);
    const typed = await waitFor(
      deps,
      opts,
      (m) => !!m && m.header === start.header && sameOptionLabel(m.options[action.pos]?.label ?? "", action.text),
    );
    if (!typed.hit || !typed.menu) {
      return fail(`Claude Code's row did not take "${action.text}", so it was not sent. Check the terminal.`);
    }
    answeredKey = askKey(typed.menu); // the row's label is the text now
  }

  // 2c. single-select (or the exit row): Enter answers and the form moves on
  await deps.send(ENTER);
  const after = await waitFor(deps, opts, (m) => !m || askKey(m) !== answeredKey);
  if (!after.hit) return fail(`Claude Code did not take "${action.label}". Check the terminal.`);
  return { ok: true, outcome: after.menu ? "advanced" : "closed" };
}
