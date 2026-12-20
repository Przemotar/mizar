// B13 - a message typed in a subagent's view goes TO THAT SUBAGENT. MEASURED on CC 2.1.284 (PTY):
//
//   focus    The keyboard is in the composer (footer ends in `← for agents`), on a footer item
//            (`1 shell`; no hint, no caret) or in the agents list (`❯` caret, `↑/↓ to select`).
//            `↓` from an empty composer walks composer → footer items → list; `↑` walks back.
//   view     Enter on a subagent row opens its conversation (composer `❯ Message @<type>…`, row
//            `●`) and the caret STAYS: a paste's Enter would go to the list. Esc with the caret
//            visible hands the keyboard back to the composer without leaving the view.
//   send     Paste + Enter from that composer lands in `<session>/subagents/agent-*.jsonl` as its
//            next user message; the main transcript gets nothing (2/2).
//   back     `↓` until the caret shows, caret onto `main`, Enter, Esc.
//
// `←` is never sent: on 2.1.276 a message typed in that fleet view started a NEW background session
// (s846, AGENTS_VIEW_DRIVE_DISABLED). Esc is sent only with the caret on screen - in a composer
// mid-turn it would interrupt the turn. Every key is followed by a screen read; an unexpected frame
// ends the drive, the caller falls back to the T1844 relay and the TUI is walked back to `main`.

import { offers } from "@/lib/cc-key-hints";
import { parseAgentsStrip, type PtyAgentsStrip } from "@/lib/pty-agents";
import { composerContent } from "@/lib/pty-activity";
import type { ScreenRead } from "@/lib/pty-screen-registry";

export const KEY_DOWN = "\x1b[B";
export const KEY_UP = "\x1b[A";
export const KEY_ENTER = "\r";
/** Claude Code's own Esc; only ever sent while the list's caret is on screen. */
export const KEY_ESC = "\x1b";

export interface DirectTarget {
  /** the dispatch description; CC prints it (maybe cut short) as the row's activity. */
  title: string;
  /** the agent type (`general-purpose`, …); CC prints it first on the row. */
  agentType?: string | null;
}

export interface DirectIo {
  read: () => ScreenRead | null;
  /** raw keys, no paste wrap, no CR. */
  keys: (keys: string) => Promise<void>;
  /** the operator's text: bracketed paste + CR, as every composer send. */
  submit: (text: string) => Promise<void>;
  wait: (ms: number) => Promise<void>;
}

export type DirectResult = { ok: true } | { ok: false; reason: string; delivered: boolean };

const SUBAGENT_COMPOSER_RE = /^\s*❯\s*Message @(\S+?)(?:…|\.\.\.)?\s*$/;
/** A footer item's details dialog (a background shell), measured on 2.1.302: `← to go back · Esc/Enter/Space to close`. */
const isDetailsFooter = (l: string) => offers(l, { esc: "close", enter: "close", space: "close" });

/** The type named by the subagent view's empty composer, or null when that view is not on screen. */
export function subagentComposerType(lines: string[]): string | null {
  for (const l of lines) {
    const m = l.match(SUBAGENT_COMPOSER_RE);
    if (m) return m[1]!;
  }
  return null;
}

function norm(s: string): string {
  return s.replace(/(?:…|\.\.\.)\s*$/, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** The row (index into `strip.rows`) that is this subagent, or null if none or more than one is. */
export function findTargetRow(strip: PtyAgentsStrip, target: DirectTarget): number | null {
  const title = norm(target.title);
  if (!title) return null;
  const hits: number[] = [];
  strip.rows.forEach((r, i) => {
    if (target.agentType && r.type !== target.agentType) return;
    const shown = norm(r.activity);
    if (shown && (title.startsWith(shown) || shown.startsWith(title))) hits.push(i);
  });
  return hits.length === 1 ? hits[0]! : null;
}

const STEP_MS = 120;
const STEP_TRIES = 15; // ~1.8 s for the TUI to answer one key

async function until<T>(io: DirectIo, probe: (s: ScreenRead) => T | null | undefined | false): Promise<T | null> {
  for (let i = 0; i < STEP_TRIES; i++) {
    await io.wait(STEP_MS);
    const s = io.read();
    const v = s ? probe(s) : null;
    if (v !== null && v !== undefined && v !== false) return v;
  }
  return null;
}

/** Move the list's caret to `want` (0 = main). The list must already have the keyboard. */
async function moveCaret(io: DirectIo, want: number, maxSteps: number): Promise<boolean> {
  for (let step = 0; step <= maxSteps; step++) {
    const s = io.read();
    const caret = s ? parseAgentsStrip(s.lines)?.caret : undefined;
    if (caret === undefined) return false;
    if (caret === want) return true;
    const before = caret;
    await io.keys(caret < want ? KEY_DOWN : KEY_UP);
    const moved = await until(io, (r) => {
      const c = parseAgentsStrip(r.lines)?.caret;
      return c !== undefined && c !== before ? true : null;
    });
    if (!moved) return false;
  }
  return false;
}

/** `↓` until the list has the keyboard (at most 3: composer → footer items → list). */
async function enterList(io: DirectIo): Promise<boolean> {
  for (let i = 0; i < 3; i++) {
    const before = io.read();
    if (!before) return false;
    if (parseAgentsStrip(before.lines)?.caret !== undefined) return true;
    // The focus signal, not "the screen changed" (the status line ticks on its own): leaving the
    // composer drops `← for agents`; reaching the list draws the caret.
    const wasComposer = parseAgentsStrip(before.lines)?.attachable === true;
    await io.keys(KEY_DOWN);
    const moved = await until(io, (r) => {
      const st = parseAgentsStrip(r.lines);
      if (!st) return null;
      return st.caret !== undefined || (wasComposer && !st.attachable) ? true : null;
    });
    if (!moved) {
      // B218 (MEASURED on 2.1.302): the hint is gone after 10 s and a footer item's focus draws
      // nothing, so a step from the composer onto it is silent. It counts as a move unless a
      // details dialog opened instead.
      const now = io.read();
      if (wasComposer || !now || now.lines.some(isDetailsFooter)) return false;
    }
  }
  const s = io.read();
  return !!s && parseAgentsStrip(s.lines)?.caret !== undefined;
}

/** Esc to the LIST (only with its caret on screen), then wait for the composer to have the keyboard. */
async function listToComposer(io: DirectIo): Promise<boolean> {
  const s = io.read();
  if (!s || parseAgentsStrip(s.lines)?.caret === undefined) return false;
  await io.keys(KEY_ESC);
  return (await until(io, (r) => {
    const st = parseAgentsStrip(r.lines);
    // B218: the caret gone is the composer having the keyboard (the hint may never come back)
    return st && st.caret === undefined ? true : null;
  })) === true;
}

/**
 * Walk the TUI back to the main conversation with the composer holding the keyboard. Best effort:
 * every branch reads the screen first and presses nothing it cannot account for.
 */
export async function returnToMain(io: DirectIo): Promise<boolean> {
  const s = io.read();
  const strip = s ? parseAgentsStrip(s.lines) : null;
  if (!strip) return false;
  // B218: no caret and no focused row is the composer; the `← for agents` hint is gone after 10 s on 2.1.302
  if (strip.caret === undefined && !strip.rows.some((r) => r.focused)) return true;
  if (!(await enterList(io))) return false;
  if (!(await moveCaret(io, 0, strip.rows.length + 1))) return false;
  const now = io.read();
  if (now && parseAgentsStrip(now.lines)?.rows.some((r) => r.focused)) {
    await io.keys(KEY_ENTER);
    const back = await until(io, (r) => {
      const st = parseAgentsStrip(r.lines);
      return st && !st.rows.some((x) => x.focused) ? true : null;
    });
    if (!back) return false;
  }
  return listToComposer(io);
}

export async function deliverToSubagent(io: DirectIo, target: DirectTarget, text: string): Promise<DirectResult> {
  // R32: a key write can reject (session closed mid-drive); still walk back to main.
  try {
    return await drive(io, target, text);
  } catch (err) {
    await returnToMain(io).catch(() => false);
    return { ok: false, reason: `a key write failed: ${String(err)}`, delivered: false };
  }
}

async function drive(io: DirectIo, target: DirectTarget, text: string): Promise<DirectResult> {
  const fail = async (reason: string): Promise<DirectResult> => {
    await returnToMain(io).catch(() => false);
    return { ok: false, reason, delivered: false };
  };
  const first = io.read();
  if (!first) return { ok: false, reason: "no screen for this session", delivered: false };
  const strip = parseAgentsStrip(first.lines);
  if (!strip) return { ok: false, reason: "Claude Code shows no agents list", delivered: false };
  // B218: not `attachable` - Claude Code 2.1.302 stops drawing `← for agents` 10 s after the session opens
  if (strip.caret !== undefined || strip.rows.some((r) => r.focused)) {
    return { ok: false, reason: "Claude Code's input line on the main conversation does not have the keyboard", delivered: false };
  }
  const typed = composerContent(first.lines, first.dimRows).typed;
  if (typed === null || typed.trim() !== "") {
    return { ok: false, reason: "Claude Code's input line is not empty", delivered: false };
  }
  const row = findTargetRow(strip, target);
  if (row === null) return { ok: false, reason: "the subagent is not one clear row in Claude Code's list", delivered: false };

  // 1. the list takes the keyboard, the caret goes onto the subagent (re-checked: same row)
  if (!(await enterList(io))) return fail("the agents list did not take the keyboard");
  if (!(await moveCaret(io, row + 1, strip.rows.length + 1))) return fail("the caret did not reach the subagent");
  const onRow = io.read();
  const rowNow = onRow ? parseAgentsStrip(onRow.lines) : null;
  if (!rowNow || findTargetRow(rowNow, target) !== row) return fail("the agents list changed under the caret");
  // 2. into its view, then the keyboard back to (its) composer
  await io.keys(KEY_ENTER);
  const type = await until(io, (r) => subagentComposerType(r.lines));
  if (!type || (target.agentType && type !== target.agentType)) return fail("the subagent's view did not open");
  if (!(await listToComposer(io))) return fail("the subagent's input line did not get the keyboard");
  // 3. the words. Taken = composer empty again AND CC echoes `❯ <text>` (empty alone is true before).
  await io.submit(text);
  const head = norm(text.split("\n")[0] ?? "").slice(0, 30);
  const taken = await until(io, (r) =>
    subagentComposerType(r.lines) === type &&
    r.lines.some((l) => !SUBAGENT_COMPOSER_RE.test(l) && /^\s*❯\s/.test(l) && norm(l.replace(/^\s*❯\s*/, "")).startsWith(head))
      ? true
      : null,
  );
  // 4. back to main either way
  const home = await returnToMain(io).catch(() => false);
  if (!taken) return { ok: false, reason: "the subagent's view did not show the message as sent", delivered: false };
  if (!home) return { ok: false, reason: "sent, but Claude Code did not return to the main conversation", delivered: true };
  return { ok: true };
}

const running = new Map<string, Promise<unknown>>();

/** One drive per session at a time. `null` = a drive is already running (see `driveSettled`). */
export async function withSessionDrive<T>(sessionId: string, fn: () => Promise<T>): Promise<T | null> {
  if (running.has(sessionId)) return null;
  const p = fn();
  running.set(sessionId, p);
  try {
    return await p;
  } finally {
    running.delete(sessionId);
  }
}

/**
 * R08: is a drive moving this session's keyboard? Then a plain write would land on the agents list or
 * in a subagent's view, so every composer write waits on `driveSettled` first.
 */
export function isDriving(sessionId: string): boolean {
  return running.has(sessionId);
}

export async function driveSettled(sessionId: string): Promise<void> {
  for (let p = running.get(sessionId); p; p = running.get(sessionId)) {
    await p.catch(() => undefined);
  }
}
