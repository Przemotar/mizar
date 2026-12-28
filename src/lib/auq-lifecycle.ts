// s797 (T1652) — the AskUserQuestion card's LIFECYCLE as one pure reducer.
//
// Why this exists as its own module rather than inline in StreamView:
//
// The bug this closes was not a parsing bug. The question was built correctly and put on screen,
// and then a DIFFERENT branch of the same event handler deleted it microseconds later — on the PTY
// transport a `result` event is synthesized from CC's `turn_duration`, and CC emits that precisely
// when a turn PAUSES on a question. So "the turn looks finished" and "the turn is blocked on a
// question" arrive as the same signal, and the branch that cleared the menu could not tell them
// apart.
//
// What made that possible is structural: the card lived in `useState` while the id it must stay in
// sync with lived in a `useRef`, and SIX separate sites wrote one or both by hand. Two pieces of one
// state, six writers, no place where the transitions are stated together — a later reader could not
// see that the clear at one site contradicted the set at another.
//
// So the state is one object with one writer, and every transition is named here. The rule the bug
// violated is now a line of code with a test on it: a question is retired when it is ANSWERED or
// when a NEW TURN starts — never because the turn blocked on it reported itself finished.
//
// Verifying this end-to-end through a live model is not reliably possible: it needs the model to
// actually call AskUserQuestion, and s792 asked six times across three models and got prose every
// time. The event SEQUENCE, though, is fully deterministic — that is what `auq-lifecycle.test.ts`
// drives, with the real transcript payload captured from CC 2.1.220.

import { auqMenusFromToolUse, mergeAuqMenus, withChatExitRow, type AuqMenu } from "./pty-auq";
import { askKey } from "./auq-driver";
import { witnessToolUse, type OpenToolUse } from "./pty-auq/permission-witness";

export interface AuqLifecycleState {
  /** the question card currently on screen, or null */
  menu: AuqMenu | null;
  /** the `tool_use.id` of the question we are waiting on; its `tool_result` is the answer */
  pendingId: string | null;
  /** s836 pt.1 - every question of the pending AskUserQuestion, built from the TRANSCRIPT payload.
   *  This is the card's source of TEXT; the buffer only contributes the live caret. */
  transcriptMenus: AuqMenu[];
  /** s837 pt.2 - a menu the BUFFER saw while the transcript has not yet delivered the assistant
   *  message of this turn. Held off-screen so the question cannot overtake the text that
   *  introduces it; released by the assistant message, or by the grace timeout. */
  held: AuqMenu | null;
  /** s839 - WHICH hold this is. It increments when a hold STARTS and stays put while the same
   *  hold's card is refreshed by a later repaint, so the release timer keyed on it expires on
   *  schedule. Before this the timer was keyed on the held MENU OBJECT, and the TUI hands a new
   *  object over on every repaint that changes the rendered menu at all - so the 1200 ms bound
   *  restarted with each repaint and a question could wait behind a bound that never expired.
   *  Measured s839: on the PTY transport Claude Code writes NOTHING to the JSONL while a turn is
   *  paused on a question - no assistant message, no tool_use, no turn_duration - so EVERY PTY
   *  question passes through this hold and this timer is the only thing that puts it on screen. */
  holdId: number;
  /** B571: the main session's tool calls no tool_result has answered yet - the content of a
   *  permission card on screen (`withToolUseWitness`); the screen keeps the caret and options. */
  openUses: OpenToolUse[];
  /** B585 review (2): the permission card exactly as the SCREEN read it. A witness always matches
   *  from this, never from a card a witness already rewrote (which would confirm itself). */
  screen: AuqMenu | null;
  /** B585 second review (A): background subagents still out - their Agent call was answered at once
   *  with Claude Code's async launch ack, and no `<task-notification>` has named it yet. They
   *  outlive turns; while one runs, its prompts can read like the main session's. */
  bgAgents: string[];
  /** B763: the questions this turn's screen showed as a card and then took away (answered there).
   *  On the PTY transport their AskUserQuestion record lands only after the answer; it must not
   *  raise the card again for the moment before its tool_result. */
  answered: string[];
}

/** The open calls the witness sees: the main session's, plus a stand-in Agent call per background
 *  subagent still out (the witness refuses while any subagent runs). */
const witnessUses = (s: AuqLifecycleState, open: OpenToolUse[]): OpenToolUse[] =>
  s.bgAgents.length ? [...open, ...s.bgAgents.map((id) => ({ id, name: "Agent", input: null }))] : open;

/** s837 pt.2 - how long a buffer-only card waits for the transcript before it is shown anyway.
 *
 * MEASURED, both sides: the buffer poller (`PtyLiveStatus`, POLL_MS = 100) reads the menu off the
 * rendered screen the moment CC paints it, while the assistant message that carries the same
 * turn's TEXT only reaches the UI after CC appends that line to `<uuid>.jsonl` and the Rust tail
 * picks it up on its 60 ms poll (`sessions.rs`). The buffer therefore wins every race, by however
 * long CC takes to flush the line.
 *
 * The wait is bounded because a question the operator cannot see is worse than a question that
 * arrives before its preamble: if the transcript never comes (a TUI menu with no tool_use at all -
 * the resume dialog, the trust screen, a slash-command menu), the card must still appear. */
export const AUQ_TRANSCRIPT_GRACE_MS = 1200;

export const AUQ_INITIAL: AuqLifecycleState = {
  menu: null,
  pendingId: null,
  transcriptMenus: [],
  held: null,
  holdId: 0,
  openUses: [],
  screen: null,
  bgAgents: [],
  answered: [],
};

export type AuqEvent =
  /** the user sent a new prompt / a local TUI command ended the turn — nothing may survive it */
  | { kind: "turn-start" }
  /** an assistant message finalized; `auq` is its AskUserQuestion tool_use block if it had one */
  | { kind: "assistant"; auq: { id?: string; input?: unknown } | null; uses?: OpenToolUse[] }
  /** end-of-turn. On PTY this is SYNTHESIZED and fires while the turn waits on a question. */
  | { kind: "turn-result" }
  /** a user event carrying tool_result blocks — the answer arrives as one of these ids */
  | {
      kind: "tool-results";
      ids: string[];
      /** B585 second review (A): of `ids`, the results that read as the async launch ack (the reducer
       *  counts only those answering an open Agent / Task call). */
      asyncAgents?: string[];
      /** the dispatch ids a `<task-notification>` in this user record reports as done. */
      notified?: string[];
    }
  /** the terminal-buffer parser's verdict (it sees the live caret, so it wins when it works) */
  | { kind: "buffer-menu"; menu: AuqMenu | null }
  /** s837 pt.2 - the grace window expired: show the held buffer-only card after all */
  | { kind: "hold-release" };

/** B763: a question's text as both sources spell it (the screen may wrap or pad it). */
const questionKey = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();

export function auqReduce(state: AuqLifecycleState, evt: AuqEvent): AuqLifecycleState {
  switch (evt.kind) {
    case "turn-start":
      return state.bgAgents.length ? { ...AUQ_INITIAL, bgAgents: state.bgAgents } : AUQ_INITIAL;

    case "assistant": {
      if (!evt.auq) {
        if (!evt.uses?.length) return state;
        // B571: a permission card already on screen takes its content from the call just written -
        // matched from the screen's own reading (B585 review 2), or the screen's reading when none fits.
        const openUses = [...state.openUses, ...evt.uses];
        const raw = state.screen?.source === "permission" ? state.screen : null;
        if (!raw) return { ...state, openUses };
        const witnessed = witnessToolUse(raw, witnessUses(state, openUses));
        // B585 (5): a permission card held for this message goes on screen with it - only when the
        // message carries the call the screen proves is this prompt's (review 1).
        if (!state.menu && state.held?.source === "permission") {
          return witnessed
            ? { ...state, openUses, menu: withChatExitRow(witnessed), held: null }
            : { ...state, openUses, held: raw };
        }
        return {
          ...state,
          openUses,
          menu: state.menu?.source === "permission" ? (witnessed ?? raw) : state.menu,
          held: state.held?.source === "permission" ? (witnessed ?? raw) : state.held,
        };
      }
      const built = auqMenusFromToolUse(evt.auq.input);
      if (!built.length) return state;
      // B763: the screen already took this question's card away (answered there): the late record
      // only arms its id, so the tool_result right after it is the answer it is.
      if (!state.menu && !state.held && built.some((b) => state.answered.includes(questionKey(b.header)))) {
        return { ...state, pendingId: evt.auq.id ?? "pending", transcriptMenus: built, answered: [] };
      }
      // s836 pt.1 - the TRANSCRIPT now owns the card's text, so a buffer card already on screen is
      // RE-BUILT from the payload (keeping only the live caret) instead of being left to stand.
      // Before this, whichever source arrived first won, and on a 2-question menu that was the
      // buffer - with two repaint frames smeared into one line.
      // `"pending"` as a fallback id: a tool_use with no id still blocks the turn, and a card that
      // cannot be matched to an answer must still outlive the synthesized `result` below.
      // s837 pt.2 - a card held off-screen waiting for exactly this message is released here, with
      // the buffer's caret merged into the payload's text.
      const live = state.menu ?? state.held;
      const merged = live ? mergeAuqMenus(built, live) : null;
      // s842 obs 28: the message Claude wrote before the question exists ONLY on the screen while
      // the turn is paused, so a failed merge must not throw it away with the rest of the buffer
      // card - the payload can never supply it.
      // T1777: whatever source won, the card that goes on screen ends with Claude Code's own
      // exit row - appended only when it is not already there (a merged card gets it from the
      // buffer, in the operator's locale).
      const menu = withChatExitRow(
        merged ??
          (live?.pendingText ? { ...built[0]!, pendingText: live.pendingText } : built[0]!),
      );
      return {
        menu,
        pendingId: evt.auq.id ?? "pending",
        transcriptMenus: built,
        held: null,
        holdId: state.holdId,
        openUses: state.openUses,
        screen: state.screen,
        bgAgents: state.bgAgents,
        answered: state.answered,
      };
    }

    case "turn-result":
      // THE BUG, in one line. An unconditional clear here is what made every question invisible:
      // the turn reports itself finished BECAUSE it is waiting on the question.
      // s837 pt.2: a HELD buffer card is cleared here for the same reason the shown one is - it
      // must not outlive its turn and surface after the grace timeout.
      return state.pendingId ? state : { ...state, menu: null, held: null };

    case "tool-results":
      // The answer. This — and a new turn — are the only two things that retire a question.
      {
        const openUses = state.openUses.filter((u) => !evt.ids.includes(u.id));
        // B585 second review (A): a background subagent stays "running" from its launch ack to the
        // notification that names it.
        // third review: only an ack that answers an Agent / Task call (its name, by id, from the calls
        // still open) marks a background subagent.
        const added = (evt.asyncAgents ?? []).filter(
          (id) => !state.bgAgents.includes(id) && state.openUses.some((u) => u.id === id && (u.name === "Agent" || u.name === "Task")),
        );
        const bgAgents = added.length || evt.notified?.length
          ? [...state.bgAgents, ...added].filter((id) => !(evt.notified ?? []).includes(id))
          : state.bgAgents;
        if (state.pendingId && evt.ids.includes(state.pendingId)) return { ...AUQ_INITIAL, openUses, bgAgents };
        return openUses.length === state.openUses.length && bgAgents === state.bgAgents ? state : { ...state, openUses, bgAgents };
      }

    case "buffer-menu": {
      // Preserved verbatim from the pre-extraction behaviour: the poller owns the card it produced
      // and clears only its own (it tracks that itself), so a null here must not also drop the
      // pending id — otherwise a poll on a screen the parser cannot read would silently un-arm a
      // question that arrived over the transcript.
      //
      // s836 pt.1 — what CHANGED: when a transcript payload is pending, the buffer no longer writes
      // the card's text. It contributes the caret, the checkboxes, the preamble and the TUI's own
      // extra rows; everything readable comes from the payload. `mergeAuqMenus` returns null when
      // the two cannot be matched (a resume dialog, a permission prompt, an unrelated menu) and the
      // buffer card then stands on its own exactly as before.
      if (!evt.menu) {
        // B763: a question card (no special source) the screen took away was answered there.
        const gone = state.menu && !state.menu.source ? [state.menu.header, ...(state.menu.review ?? []).map((r) => r.question)] : [];
        const answered = gone.length ? [...state.answered, ...gone.map(questionKey)] : state.answered;
        return { ...state, menu: null, held: null, screen: null, answered };
      }
      const screen = { ...evt.menu, screenKey: askKey(evt.menu) };
      const witnessed = witnessToolUse(screen, witnessUses(state, state.openUses));
      const seen = witnessed ?? screen;
      // s837 pt.2 - the card the owner saw arrive BEFORE the boot text it belongs to. Nothing had
      // yet come from the transcript for this turn (no `pendingId`, no card on screen), so this is
      // the buffer overtaking the assistant message: hold it instead of drawing it.
      // B585 (5) (QA C17, 2.1.329: two parallel Edits, Claude Code asked while the pane still showed
      // a spinner): a permission prompt comes AFTER the tool call that asks, so when the screen
      // PROVES an open call is this prompt's, the transcript has delivered this turn's message -
      // nothing to wait for, no hold. Any other open call proves nothing (review 1: an auto-allowed
      // read, a running Task): the hold stands.
      const delivered = witnessed !== null;
      if (!state.menu && !state.pendingId && !delivered) {
        // The card is refreshed on every repaint, but the HOLD is the same hold — `holdId` only
        // moves when one starts, which is what keeps its release timer on schedule (s839).
        return { ...state, screen, held: seen, holdId: state.held ? state.holdId : state.holdId + 1 };
      }
      // T1777: same rule on the repaint path - the card on screen always ends with the exit row,
      // and `withChatExitRow` adds nothing when the buffer already reported one.
      return {
        ...state,
        screen,
        menu: withChatExitRow(mergeAuqMenus(state.transcriptMenus, seen) ?? seen),
      };
    }

    case "hold-release":
      return state.held ? { ...state, menu: withChatExitRow(state.held), held: null } : state;
  }
}
