// The commands a session left running in the background, and what each prints.
import { useEffect, useMemo, useRef, useState } from "react";
import type { RenderedMessage } from "@/lib/claude-session";
import { backgroundExpiry, backgroundStartsAndEnds, isExpired, lastLines, sameRunning, startedInThisProcess, type RunningBackgroundCommand } from "@/lib/background-commands";
import { homeDirOnce } from "@/lib/home-dir";
import { readFileTail } from "@/lib/tauri";

/** The longest delay setTimeout honours. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** How often an open command reads its output again, and how much of it. */
export const TAIL_POLL_MS = 2000;
export const TAIL_LINES = 40;
const TAIL_BYTES = 16 * 1024;

type TailState = { text: string | null; error: string | null };

/**
 * Poll the tail of `path` every TAIL_POLL_MS while mounted. The next read is scheduled only after
 * the previous one settles (no overlap on a slow disk), and a read that settles after unmount is
 * dropped (bug class 1: async resolving after unmount).
 */
export function useFileTail(path: string | null): TailState {
  const [state, setState] = useState<TailState>({ text: null, error: null });
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = () => {
      readFileTail(path, TAIL_BYTES)
        .then((t) => {
          if (!cancelled) setState({ text: lastLines(t.text, TAIL_LINES), error: null });
        })
        .catch((e) => {
          if (!cancelled) setState((prev) => ({ text: prev.text, error: String(e) }));
        })
        .finally(() => {
          if (!cancelled) timer = setTimeout(tick, TAIL_POLL_MS);
        });
    };
    tick();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [path]);
  return state;
}

/**
 * The pane's message list is not a stable record (B79): live eviction moves a start 300+ messages back out of it, a resume reads only a
 * tail, and a notification delivered mid-turn passes through the queue tray. Recomputing "running"
 * from each version of the list made the row come and go. A command seen starting stays until its
 * end is seen; an end, once seen, is final. Both sets only grow, so a list that loses a start (or
 * briefly loses an end) no longer moves the row. The ref is only ever added to, so a re-run of
 * the memo (StrictMode) is harmless.
 */
function useStickyRunning(messages: RenderedMessage[], processStartedMs: number | null): RunningBackgroundCommand[] {
  const memo = useRef({ known: new Map<string, RunningBackgroundCommand>(), ended: new Set<string>() });
  // B492: a monitor past its timeout may end with no notice; one timer for the earliest expiry
  // re-reads the list then (no clock ticks for it).
  const [clock, setClock] = useState(() => Date.now());
  const list = useMemo(() => {
    const { started, ended } = backgroundStartsAndEnds(messages);
    const { known, ended: allEnded } = memo.current;
    for (const id of ended) {
      allEnded.add(id);
      known.delete(id);
    }
    for (const c of started) if (!allEnded.has(c.taskId) && !known.has(c.taskId)) known.set(c.taskId, c);
    // B492: a resume's history holds starts from a process that is gone; they are not running.
    return [...known.values()].filter((c) => startedInThisProcess(c, processStartedMs) && !isExpired(c, clock));
  }, [messages, processStartedMs, clock]);
  useEffect(() => {
    const next = Math.min(...list.map((c) => backgroundExpiry(c) ?? Infinity));
    if (!Number.isFinite(next)) return;
    // A delay past setTimeout's 32-bit limit (~24.8 days) would fire at once: wait the most it
    // allows, re-read, and schedule again.
    const t = setTimeout(() => setClock(Date.now()), Math.min(MAX_TIMEOUT_MS, Math.max(0, next - Date.now()) + 50));
    return () => clearTimeout(t);
  }, [list]);
  return list;
}

/** Keep the previous list while it is the same commands, so the popover's children keep identity. */
function useStableRunning(value: RunningBackgroundCommand[]): RunningBackgroundCommand[] {
  const ref = useRef(value);
  if (ref.current !== value && !sameRunning(ref.current, value)) ref.current = value;
  return ref.current;
}

/** The commands that still run. `processStartedAt`: when the Claude Code process behind the pane started; a start before it
 *  is from one that is gone (a resume). Unknown: every start counts. */
export function useBackgroundCommands(messages: RenderedMessage[], processStartedAt?: string | null): RunningBackgroundCommand[] {
  const at = processStartedAt ? Date.parse(processStartedAt) : NaN;
  return useStableRunning(useStickyRunning(messages, Number.isFinite(at) ? at : null));
}

/** The user's home folder, asked for once something needs it. */
export function useHomeDir(on: boolean): string | null {
  const [home, setHome] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void homeDirOnce().then((h) => live && setHome(h));
    return () => void (live = false);
  }, [on]);
  return home;
}
