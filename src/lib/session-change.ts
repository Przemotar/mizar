// Perf A (27.11, measured on his running exe: 4.4 IPC calls/s and ~1.6 git spawns/s with nothing
// happening): every pane re-read its git status every 10 s and its subagents every 3 s on a clock.
// Claude Code writes everything a session does into its files under `~/.claude/projects`; Rust
// watches that tree and emits `projects-changed` with the sessions whose files changed (and the
// panes following them after a `/clear`). Readers subscribe here and re-read on a change instead.
//
// A change that lands while the window is hidden is held and delivered once when it shows (the old
// polls rested while hidden too). `onShow` readers also re-read when the window shows or gets focus:
// what changes outside Claude Code's files (his editor, a commit in his terminal) is seen when he
// comes back.

import { listenEvent } from "@/lib/tauri";
import { isAppHidden as hidden, subscribeAppHidden } from "@/lib/app-hidden";

type Fn = () => void;

const bySession = new Map<string, Set<Fn>>();
const bySubagents = new Map<string, Set<Fn>>();
const showReaders = new Set<Fn>();
const heldWhileHidden = new Set<Fn>();
let started = false;

function deliver(fn: Fn): void {
  if (hidden()) heldWhileHidden.add(fn);
  else fn();
}

function onShown(): void {
  if (hidden()) return;
  const due = new Set<Fn>([...heldWhileHidden, ...showReaders]);
  heldWhileHidden.clear();
  for (const fn of due) fn();
}

function start(): void {
  if (started) return;
  started = true;
  listenEvent<{ sessions?: string[]; subagents?: string[] }>(
    "projects-changed",
    (p) => sessionsChanged(p?.sessions ?? [], p?.subagents ?? []),
    () => {},
  );
  if (typeof window !== "undefined") window.addEventListener("focus", onShown);
  subscribeAppHidden(onShown); // I0048: a minimized WebView2 window counts as hidden too
}

/** The sessions whose files changed, and those whose subagents' files changed (the Rust event). */
function sessionsChanged(ids: readonly string[], subagentIds: readonly string[] = []): void {
  const due = new Set<Fn>();
  for (const id of ids) for (const fn of bySession.get(id) ?? []) due.add(fn);
  for (const id of subagentIds) for (const fn of bySubagents.get(id) ?? []) due.add(fn);
  for (const fn of due) deliver(fn);
}

/**
 * `reader` runs when session `sessionId`'s files change (its transcript, its subagents; with
 * `subagentsOnly`, only its subagents' files); with `onShow`, also when the window shows or gets
 * focus; with `minGapMs`, at most once per that gap. Returns the unsubscribe.
 */
export function onSessionChange(
  sessionId: string,
  reader: Fn,
  opts: { onShow?: boolean; subagentsOnly?: boolean; minGapMs?: number } = {},
): () => void {
  start();
  const { fn, stop: stopGap } = opts.minGapMs ? atMostEvery(reader, opts.minGapMs) : { fn: reader, stop: () => {} };
  const table = opts.subagentsOnly ? bySubagents : bySession;
  let set = table.get(sessionId);
  if (!set) table.set(sessionId, (set = new Set()));
  set.add(fn);
  if (opts.onShow) showReaders.add(fn);
  return () => {
    stopGap();
    set.delete(fn);
    if (set.size === 0) table.delete(sessionId);
    showReaders.delete(fn);
    heldWhileHidden.delete(fn);
  };
}

/**
 * `fn` at most once per `gapMs`: the first change reads at once, changes inside the gap read once
 * at its end (the last change is never lost). A working session writes its transcript every second
 * or so; a reader of the whole transcript (the wakeup chip) must not follow it that closely.
 */
export function atMostEvery(fn: Fn, gapMs: number): { fn: Fn; stop: () => void } {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const run = () => {
    last = Date.now();
    fn();
  };
  return {
    fn: () => {
      if (timer) return;
      const wait = last + gapMs - Date.now();
      if (wait <= 0) run();
      else
        timer = setTimeout(() => {
          timer = null;
          run();
        }, wait);
    },
    stop: () => {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

/** `fn` runs when the window shows or gets focus. Returns the unsubscribe. */
export function onWindowShown(fn: Fn): () => void {
  start();
  showReaders.add(fn);
  return () => {
    showReaders.delete(fn);
    heldWhileHidden.delete(fn);
  };
}
