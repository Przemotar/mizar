// Perf A: the one owner of the panes' `git status` (27.11 on his running exe: 884 calls in 30 min,
// 1.3 s each, ~1.6 git processes a second, all on a 10 s clock per pane whether anything changed).
//
// A folder's status is read when a pane showing it mounts, when one of the sessions shown in it
// changes its files (Claude Code edits through tool calls, which grow the transcript), and when
// the window shows or gets focus (his editor, his terminal). Changes that keep coming read it at
// most once per `MIN_GAP_MS` (30 s: on 28.11 his machine ran git 5.6 times a second for Mizar), the
// last change always gets its read. One `git status` runs at a time on the whole machine; panes in
// one folder share its answer.

import { gitStatusDir, type GitStatusDir } from "@/lib/tauri";
import { atMostEvery, onSessionChange, onWindowShown } from "@/lib/session-change";

export type { GitStatusDir };

type Listener = (g: GitStatusDir) => void;

/** At most one read of a folder per this, while its sessions keep writing. */
const MIN_GAP_MS = 30_000;

interface Folder {
  listeners: Set<Listener>;
  last: GitStatusDir | null;
  lastRunAt: number;
  /** queued or running */
  busy: boolean;
  /** I0049: a read now when the last one is old enough, else once at the gap's end (session-change's throttle) */
  ask: ReturnType<typeof atMostEvery>;
}

const folders = new Map<string, Folder>();
const queue: string[] = [];
let running = false;

function runNext(): void {
  if (running) return;
  const dir = queue.shift();
  if (dir === undefined) return;
  const f = folders.get(dir);
  if (!f) return runNext();
  running = true;
  f.lastRunAt = Date.now();
  f.busy = true;
  gitStatusDir(dir)
    .then((g) => {
      f.last = g;
      for (const l of f.listeners) l(g);
    })
    // a folder that is not a repository fails quietly (as the old poll did)
    .catch((err: unknown) => console.debug("git status:", err))
    .finally(() => {
      f.busy = false;
      running = false;
      runNext();
    });
}

function enqueue(dir: string, f: Folder): void {
  if (!queue.includes(dir)) queue.push(dir);
  f.busy = true;
  runNext();
}

/**
 * Follow `dir`'s git status for a pane showing session `sessionId`. `onStatus` gets the last known
 * status at once (when there is one) and every new read. Returns the unsubscribe.
 */
export function watchGitStatus(dir: string, sessionId: string | undefined, onStatus: Listener): () => void {
  let f = folders.get(dir);
  if (!f) {
    const created: Folder = { listeners: new Set(), last: null, lastRunAt: 0, busy: false, ask: atMostEvery(() => enqueue(dir, created), MIN_GAP_MS) };
    folders.set(dir, (f = created));
  }
  const folder = f;
  folder.listeners.add(onStatus);
  if (folder.last) onStatus(folder.last);
  const ask = folder.ask.fn;
  // a folder another pane read a moment ago (or is reading) is not read again for this one
  if (!folder.busy && Date.now() - folder.lastRunAt >= MIN_GAP_MS) ask();
  const stopSession = sessionId ? onSessionChange(sessionId, ask, { onShow: true }) : onWindowShown(ask);
  return () => {
    stopSession();
    folder.listeners.delete(onStatus);
    if (folder.listeners.size === 0) {
      folder.ask.stop();
      folders.delete(dir);
    }
  };
}
