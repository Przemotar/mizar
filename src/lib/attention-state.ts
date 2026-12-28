// B155 (A4, owner 2026-10-13) - ONE attention state for a session, read by the pane header and by
// the sidebar's Open sessions rows, so the two never disagree.
//
// B217 (owner 2026-10-18, SPEC § 2-4) - the words, one style for every state, never a pill:
//  - a question or permission menu is up: "question · 2m" (stays until answered);
//  - the turn finished and he has not looked: "your turn · 14m" (quiet once he has looked);
//  - waiting on a subagent or a background command only: "subagent 0:05 · you can write". B241
//    (owner 2026-10-19, a warm pane with two subagents running: "why is this window lit when it
//    shows something is working there?"): never warm while they run, unseen main turn or not - his
//    turn comes when they are done (B217's "your turn" on a background pane is gone);
//  - error: red; working: "working 0:42" ("compacting 0:05" while his `/compact` runs, B250 B13); ready: a quiet "idle" (B250 B21, owner pick 2026-10-19:
//    an empty header read as an unknown state; the word is muted and lights nothing).
// The kinds keep their B155 names (`data-attn` on the pane root); the warmth itself is
// `lib/pane-warmth.ts`. Pure, built on paneSignal / isUnseen (the sources the header already used),
// so every case is a unit test.

import { paneSignal, isUnseen, formatClock, DEFAULT_CACHE_TTL_MS, compactDuration } from "@/lib/pane-signal";
import type { PaneActivity } from "@/stores/paneActivityStore";

export type AttentionKind = "needs-you" | "working" | "background" | "error" | "limit" | "starting" | "ended" | "quiet";

export interface AttentionState {
  kind: AttentionKind;
  /** Why it waits for him: a decision on screen, or the finished turn he has not looked at. */
  why?: "decision" | "your-turn";
  /** How long the state has held (ms), or null. */
  ageMs: number | null;
  /** What it is, in one or two words ("question", "your turn", "working"). */
  word: string;
  /** How long, as the state counts it ("7s", "3:22"); absent when unknown. */
  clock?: string;
  /** What follows the clock (" · 2 subagents", " · you can write"). */
  after?: string;
  /** The word, the clock and what follows them, as one line (tooltips, rows, the document title). */
  label: string;
  /** What `label` ends with after the clock (" · you can write"), and its short form for a narrow header (" · writable"). */
  tail?: string;
  tailShort?: string;
  /** The full sentence (tooltip). */
  title: string;
  /** B372: a quiet grey note after the word ("1 in background"); never part of `label`. */
  note?: string;
}

export interface AttentionInput {
  status: "spawning" | "ready" | "ended" | "error";
  activity: PaneActivity | undefined;
  /** A question / permission / plan menu is on screen. */
  menuOpen: boolean;
  /** B585 (14, readers audit): the menu is a permission prompt - the word says "permission", as the
   *  card does, not "question". */
  asksPermission?: boolean;
  /** Claude Code's usage-limit row is up. */
  atLimit?: boolean;
  /** B517: a request was refused because the Claude login ended; nothing goes until he signs in. */
  signedOut?: boolean;
  /** When he last looked at the pane (ms); 0 = never. */
  seenAt: number;
  /** When Claude last replied live (ms); 0 = unknown. */
  lastReplyAt?: number;
  now: number;
  ttlMs?: number;
}

/** B250 B21: the quiet word of a pane nothing runs in and nothing new waits in. */
export const IDLE = "idle";
/** B853: the quiet word of a pane whose send Claude Code has not taken yet. */
export const SENDING = "sending";

type Words = Pick<AttentionState, "word" | "clock" | "after" | "label">;
/** The words of a state: a wait is told with a dot ("question · 7s"), a run with its clock alone ("working 0:12"). */
export function wait(word: string, age: number | null): Words {
  const clock = age === null ? undefined : compactDuration(age);
  return { word, clock, label: clock ? `${word} · ${clock}` : word };
}
export function run(word: string, age: number | null, after = ""): Words {
  const clock = age === null ? undefined : formatClock(age);
  return { word, clock, after: after || undefined, label: `${clock ? `${word} ${clock}` : word}${after}` };
}

function yourTurnTitle(age: number | null): string {
  return `Claude finished - your turn${age === null ? "" : ` (${compactDuration(age)} ago)`}.`;
}

function compactingState(age: number | null): AttentionState {
  return {
    kind: "working",
    ageMs: age,
    ...run("compacting", age),
    title: "Claude Code is compacting the conversation - a message you send now goes to the queue",
  };
}

export function attentionState(i: AttentionInput): AttentionState {
  if (i.status === "error") return { kind: "error", ageMs: null, word: "error", label: "error", title: "The session stopped with an error" };
  if (i.status === "ended") return { kind: "ended", ageMs: null, word: "ended", label: "ended", title: "The session has ended" };
  if (i.status === "spawning") return { kind: "starting", ageMs: null, word: "starting", label: "starting", title: "The session is starting" };
  if (i.atLimit) return { kind: "limit", ageMs: null, word: "limit", label: "limit", title: "The session is at a usage limit" };
  // B517 (the maintainer's pick 2026-11-17): a session whose login ended waits for him like a question - warm,
  // with its own word - until a reply goes through or Claude Code says "Login successful".
  if (i.signedOut) {
    return { kind: "needs-you", why: "decision", ageMs: null, word: "signed out", label: "signed out", title: "Claude Code's login has ended: sign in from the card in this session's pane" };
  }
  const sig = paneSignal(i.status, i.activity, i.menuOpen, i.now, i.ttlMs ?? DEFAULT_CACHE_TTL_MS);
  const age = sig.ageMs;
  if (sig.kind === "decision") {
    return {
      kind: "needs-you",
      why: "decision",
      ageMs: age,
      ...wait(i.asksPermission ? "permission" : "question", age),
      title: `Claude is waiting for your decision (a question or a permission)${age === null ? "" : ` - for ${compactDuration(age)}`}`,
    };
  }
  if (sig.kind === "waiting") {
    if (!isUnseen(sig, i.seenAt, i.lastReplyAt ?? 0)) {
      return { kind: "quiet", ageMs: age, word: IDLE, label: IDLE, title: "Claude finished - your turn (you have seen it)" };
    }
    return {
      kind: "needs-you",
      why: "your-turn",
      ageMs: age,
      ...wait("your turn", age),
      title: `${yourTurnTitle(age)} It quiets once you look at the pane.`,
    };
  }
  if (sig.kind === "background" && (i.activity?.backgroundAgents ?? 0) === 0) {
    // B372 (report 2026-10-26-0915, the maintainer's pick the same day): with no subagent, a background command
    // alone does not keep the session "running" - the main turn is over, so it reads as any finished
    // turn ("your turn" until he looks, then "idle"), and the commands are a quiet grey note.
    const n = i.activity?.backgroundRunning ?? 0;
    const note = `${n} in background`;
    // B492: the count holds monitors as well as shell commands.
    const also = ` ${n === 1 ? "Something it started in the background is" : `${n} things it started in the background are`} still running.`;
    if (!isUnseen({ ...sig, kind: "waiting" }, i.seenAt, i.lastReplyAt ?? 0)) {
      return { kind: "quiet", ageMs: age, word: IDLE, label: IDLE, note, title: `Claude finished - your turn (you have seen it).${also}` };
    }
    return {
      kind: "needs-you",
      why: "your-turn",
      ageMs: age,
      ...wait("your turn", age),
      note,
      title: `${yourTurnTitle(age)}${also} It quiets once you look at the pane.`,
    };
  }
  if (sig.kind === "background") {
    const tail = " · you can write";
    return {
      kind: "background",
      ageMs: age,
      // B245 (owner 2026-10-19, a pane with one background command: "why does it say subagent when
      // no subagent runs?"): "subagent" only when one runs; a background command alone is B372's
      ...run("subagent", age, tail),
      tail,
      tailShort: " · writable",
      title: "The main turn is done, and a subagent or a background command it started is still running - the session goes on by itself; nothing waits for you, and you can write.",
    };
  }
  if (sig.kind === "working") {
    // B250 B13 (QA run C40): his `/compact` is not a model turn; the header says what runs, in
    // Claude Code's word. Assumption: the kind stays "working" - Claude Code is busy and a message
    // queues, so the pane keeps the working motion, and no warmth is added (none is for working).
    if (i.activity?.compacting) return compactingState(age);
    // B491 (coordinator's decision): the wait for background agents is working, in its own words.
    if (sig.agents) {
      const agents = `${sig.agents} ${sig.agents === 1 ? "subagent" : "subagents"}`;
      // review (6): a sub-turn runs meanwhile - working, the agents noted
      if (sig.agentsLive) {
        return {
          kind: "working",
          ageMs: age,
          ...run("working", age, ` · ${agents}`),
          title: "Claude is working, and the background agents it started are still running - a message you send now goes to the queue",
        };
      }
      return {
        kind: "working",
        ageMs: age,
        ...run(`waiting for ${agents}`, age),
        title: "Claude Code waits for the background agents it started, inside this turn - it goes on when they report back",
      };
    }
    return {
      kind: "working",
      ageMs: age,
      ...run("working", age),
      title: "Claude is working - a message you send now goes to the queue",
    };
  }
  // B853: his message is written and Claude Code has not shown it yet - not "working" (nothing runs
  // yet) and not "idle" (it is on its way): quiet, in its own word.
  if (i.activity?.sendUnconfirmed && i.status === "ready") {
    // his `/compact` on its way: the pane's row already says "Compacting conversation…"
    if (i.activity.compacting) return compactingState(null);
    return { kind: "quiet", ageMs: null, word: SENDING, label: SENDING, title: "Sent - Claude Code has not taken the message yet" };
  }
  return { kind: "quiet", ageMs: null, word: IDLE, label: IDLE, title: "Ready - nothing runs and nothing waits for you" };
}

/** B217 (SPEC § 5): the sidebar row's words are the header's words. B585 (22), gate 437 light win:
 *  without the shortenable tail - the 260 px row cut "subagent 0:07 · yo…"; the status word and its
 *  clock stay whole (the B576 rule), and the tooltip keeps the sentence. */
export function rowLabel(s: AttentionState): string {
  return s.tail && s.label.endsWith(s.tail) ? s.label.slice(0, -s.tail.length) : s.label;
}
