// B633 (T3 plan K13, his pick 2026-11-24: variant 1) - "Rewind to here" on his message drives
// Claude Code's OWN `/rewind`; Mizar keeps no snapshots of its own (opcode's whole-tree copies are the
// thing to avoid). MEASURED on Claude Code 2.1.332 (a live PTY, mock project, 2026-11-26):
//
//   list     `/rewind` draws `Rewind` / `Restore the code and/or conversation to the point before…`,
//            then one block per message of his (its text on one line, then `a.txt +1` or
//            `No code changes`), then `(current)` with the caret `❯` on it, then
//            `Enter to continue · Esc to cancel`. ↑ moves the caret one message up.
//   confirm  Enter on a message: `Restore to the point before you sent this message:`, the message
//            quoted (`│ text` / `│ (17s ago)`), what happens, then numbered rows. With file changes
//            after it: `1. Restore code and conversation` / `2. Restore conversation` /
//            `3. Restore code` / `4. Summarize from here` / `5. Summarize up to here` / `6. Never
//            mind`; with none: `1. Restore conversation` / `2. Summarize from here` / ... - the set
//            changes, so a row is chosen by its LABEL, never by its number. A digit acts at once.
//   after    Restoring the conversation puts the message back into Claude Code's input line; the
//            transcript gets nothing until the next message, whose parentUuid then points before
//            the rewound one (src-tauri resume/transcript.rs drops the abandoned branch on read).
//   Esc      in the confirm screen goes back to the list; in the list it closes it.
//
// Every key is followed by a screen read; a frame that is not the expected one ends the drive and
// Claude Code is walked back out with its own Esc, so a failed rewind changes nothing.

import type { RenderedMessage } from "@/lib/claude-session";
import { offers } from "@/lib/cc-key-hints";
import { composerContent } from "@/lib/pty-activity";
import { restoredAfterInterrupt } from "@/lib/interrupt-restore";
import { messageText } from "@/lib/mid-turn-queue";
import { optionRow } from "@/lib/pty-auq";
import type { ScreenRead } from "@/lib/pty-screen-registry";
import { KEY_DOWN, KEY_ENTER, KEY_ESC, KEY_UP } from "@/lib/subagent-direct";

export type RewindChoice = "conversation" | "code" | "both";

/** Claude Code's own row label for each choice (2.1.332). */
export const REWIND_OPTION_LABEL: Record<RewindChoice, string> = {
  both: "Restore code and conversation",
  conversation: "Restore conversation",
  code: "Restore code",
};

const LIST_LEAD_RE = /Restore the code and\/or conversation/; // the rest wraps in a narrow pane
const isListFooter = (l: string) => offers(l, { enter: "continue", esc: "cancel" });
const CONFIRM_LEAD_RE = /Restore to the point before you/;
const CARET_RE = /^\s*[❯>]\s?/;

export interface RewindListEntry {
  text: string;
  /** the line under it: `a.txt +1`, `No code changes`; null for `(current)`. */
  detail: string | null;
  selected: boolean;
  current: boolean;
}

/** The `/rewind` list on screen, or null when this is not that screen. */
export function parseRewindList(lines: string[]): RewindListEntry[] | null {
  const lead = lines.findIndex((l) => LIST_LEAD_RE.test(l));
  if (lead < 0) return null;
  const foot = lines.findIndex((l, i) => i > lead && isListFooter(l));
  if (foot < 0) return null;
  const blocks: string[][] = [];
  let cur: string[] = [];
  for (const raw of lines.slice(lead + 1, foot)) {
    if (!raw.trim()) {
      if (cur.length) blocks.push(cur);
      cur = [];
      continue;
    }
    cur.push(raw);
  }
  if (cur.length) blocks.push(cur);
  const entries = blocks.map((b) => {
    const selected = CARET_RE.test(b[0]!);
    const text = b[0]!.replace(CARET_RE, "").trim();
    return { text, detail: b[1]?.trim() ?? null, selected, current: text === "(current)" };
  });
  return entries.length ? entries : null;
}

export interface RewindConfirm {
  /** the quoted message, its `(17s ago)` line left out. */
  quote: string;
  options: { n: number; label: string; selected: boolean }[];
}

/** The confirm screen after a message was chosen, or null. */
export function parseRewindConfirm(lines: string[]): RewindConfirm | null {
  const lead = lines.findIndex((l) => CONFIRM_LEAD_RE.test(l));
  if (lead < 0) return null;
  const quote: string[] = [];
  const options: RewindConfirm["options"] = [];
  for (const l of lines.slice(lead + 1)) {
    const q = /^\s*│\s?(.*)$/.exec(l);
    if (q) {
      if (!/^\(.*\bago\)$/.test(q[1]!.trim())) quote.push(q[1]!.trim());
      continue;
    }
    const o = optionRow(l);
    if (o) options.push({ n: o.n, label: o.label.replace(/:.*$/, "").trim(), selected: o.selected });
  }
  if (!options.length) return null;
  return { quote: quote.join(" ").trim(), options };
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** Does a line Claude Code drew (maybe cut short with `…`) show this message of his? */
export function showsMessage(shown: string, message: string): boolean {
  const s = norm(shown);
  const m = norm(message);
  if (!s || !m) return false;
  if (s === m) return true;
  const cut = s.replace(/(?:…|\.\.\.)$/, "").trim();
  return cut.length >= 8 && cut !== s && m.startsWith(cut);
}

/** A message of his that Claude Code's rewind list holds: his own words, not machinery. */
export function isRewindable(msg: RenderedMessage): boolean {
  // B833: one taken into a running turn has no row of its own in Claude Code, so it is not in that list
  if (msg.role !== "user" || msg.originLabel || msg.midTurn) return false;
  const words = messageText(msg).trim();
  return Boolean(words) && !words.startsWith("/") && !words.startsWith("!");
}

const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export interface RewindLoss {
  /** his messages from the target on (each one starts a turn that leaves). */
  turns: number;
  /** Edit / Write calls after the target: what Claude Code's checkpoints restore. */
  edits: number;
  files: string[];
  /** shell commands after it: Claude Code does not undo them (its own warning). */
  shells: string[];
}

/** What a rewind to `messages[index]` takes away, from the conversation the pane holds. */
export function rewindLoss(messages: RenderedMessage[], index: number): RewindLoss {
  const later = messages.slice(index);
  const loss: RewindLoss = { turns: 0, edits: 0, files: [], shells: [] };
  for (const m of later) {
    if (isRewindable(m)) loss.turns++;
    if (m.role !== "assistant") continue;
    for (const b of m.contentBlocks) {
      if (b.type !== "tool_use") continue;
      if (FILE_TOOLS.has(b.toolName)) {
        loss.edits++;
        const p = String(b.input.file_path ?? b.input.notebook_path ?? "");
        if (p && !loss.files.includes(p)) loss.files.push(p);
      } else if (b.toolName === "Bash") {
        const cmd = String(b.input.command ?? "").trim();
        if (cmd) loss.shells.push(cmd);
      }
    }
  }
  return loss;
}

/** How many messages of his AFTER the target carry the same words: the list may repeat them. */
export function sameWordsAfter(messages: RenderedMessage[], index: number): number {
  const words = messageText(messages[index]!);
  return messages.slice(index + 1).filter((m) => isRewindable(m) && norm(messageText(m)) === norm(words)).length;
}

export interface RewindIo {
  read: () => ScreenRead | null;
  /** raw keys (no paste wrap, no CR) */
  keys: (keys: string) => Promise<void>;
  /** a command typed into Claude Code and entered */
  command: (text: string) => Promise<void>;
  wait: (ms: number) => Promise<void>;
}

export interface RewindTarget {
  words: string;
  /** messages of his after this one with the same words (B633: the list is walked from the end) */
  sameAfter: number;
}

export type RewindResult =
  | { ok: true; back: string | null }
  | { ok: false; reason: string };

const STEP_MS = 120;
async function until<T>(io: RewindIo, probe: (s: ScreenRead) => T | null | undefined | false, ms: number): Promise<T | null> {
  for (let t = 0; t < ms; t += STEP_MS) {
    await io.wait(STEP_MS);
    const s = io.read();
    const v = s ? probe(s) : null;
    if (v !== null && v !== undefined && v !== false) return v;
  }
  return null;
}

const selectedOf = (e: RewindListEntry[]) => e.findIndex((x) => x.selected);
const listKey = (e: RewindListEntry[]) => {
  const i = selectedOf(e);
  return `${i}|${e[i]?.text ?? ""}|${e.map((x) => x.text).join("\n")}`;
};

/** Esc until no rewind screen is up (at most three), so a failed drive leaves Claude Code as it was. */
async function walkOut(io: RewindIo): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const s = io.read();
    if (!s || (!parseRewindList(s.lines) && !parseRewindConfirm(s.lines))) return;
    await io.keys(KEY_ESC);
    await until(io, (r) => !parseRewindConfirm(r.lines) || null, 1500);
  }
}

/** The most messages walked up the list before the drive gives up. */
export const MAX_LIST_STEPS = 400;

/**
 * Rewind with Claude Code's own `/rewind`: open the list, walk ↑ to his message (the screen proves
 * each step), Enter, choose the row for `choice` by its label, Enter. For a conversation rewind the
 * message Claude Code put back into its input line is returned in `back`.
 */
export async function driveRewind(io: RewindIo, target: RewindTarget, choice: RewindChoice): Promise<RewindResult> {
  await io.command("/rewind");
  let list = await until(io, (s) => parseRewindList(s.lines), 6000);
  if (!list) {
    await walkOut(io);
    return { ok: false, reason: "Claude Code did not open its rewind list." };
  }
  // walk up from (current); the n-th match from the end is his message
  let seen = 0;
  for (let step = 0; ; step++) {
    const sel = list[selectedOf(list)];
    if (sel && !sel.current && showsMessage(sel.text, target.words)) {
      if (seen === target.sameAfter) break;
      seen++;
    }
    if (step >= MAX_LIST_STEPS) {
      await walkOut(io);
      return { ok: false, reason: "Claude Code's rewind list does not reach this message." };
    }
    const before = listKey(list);
    await io.keys(KEY_UP);
    const next = await until(io, (s) => {
      const l = parseRewindList(s.lines);
      return l && listKey(l) !== before ? l : null;
    }, 1800);
    if (!next) {
      await walkOut(io);
      return { ok: false, reason: "This message is not in Claude Code's rewind list." };
    }
    list = next;
  }
  await io.keys(KEY_ENTER);
  const confirm = await until(io, (s) => parseRewindConfirm(s.lines), 4000);
  if (!confirm || !showsMessage(confirm.quote, target.words)) {
    await walkOut(io);
    return { ok: false, reason: "Claude Code opened a different message; nothing was rewound." };
  }
  const want = REWIND_OPTION_LABEL[choice];
  const at = confirm.options.findIndex((o) => o.label === want);
  if (at < 0) {
    await walkOut(io);
    return { ok: false, reason: `Claude Code offers no "${want}" for this message.` };
  }
  // one row per key, each move seen on screen before the next
  let options = confirm.options;
  for (let guard = 0; guard < 12; guard++) {
    const cur = options.findIndex((o) => o.selected);
    if (cur === at) break;
    await io.keys(cur < at ? KEY_DOWN : KEY_UP);
    const moved = await until(io, (s) => {
      const c = parseRewindConfirm(s.lines);
      return c && c.options.findIndex((o) => o.selected) !== cur ? c : null;
    }, 1800);
    if (!moved) {
      await walkOut(io);
      return { ok: false, reason: "Claude Code's rewind menu did not move; nothing was rewound." };
    }
    options = moved.options;
  }
  if (options.findIndex((o) => o.selected) !== at) {
    await walkOut(io);
    return { ok: false, reason: "Claude Code's rewind menu did not move; nothing was rewound." };
  }
  await io.keys(KEY_ENTER);
  const closed = await until(io, (s) => (!parseRewindConfirm(s.lines) && !parseRewindList(s.lines)) || null, 8000);
  if (!closed) return { ok: false, reason: "Claude Code's rewind did not finish in 8 s." };
  if (choice === "code") return { ok: true, back: null };
  // the message comes back into its input line
  const back = await until(io, (s) => {
    const { typed, cut } = composerContent(s.lines, s.dimRows);
    return typed && typed.trim() ? (restoredAfterInterrupt(typed, target.words, cut) ?? typed) : null;
  }, 3000);
  return { ok: true, back };
}
