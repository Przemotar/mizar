// B6 (owner request, 2026-09-28) - the pane-footer chip for background commands still running.
//
// "N in background: <first description> · <elapsed>", hidden at zero. A click opens a small popover:
// one entry per running command (description, command, elapsed) with a live tail of its output
// file, re-read every 2 s while the popover is open and never after it closes or unmounts. When the
// notification arrives the command leaves this list and its end is drawn by BackgroundCommandRow
// in the conversation, as before.
//
// B536 (owner 2026-11-18: "shouldn't there be a way to see what it does, or a status?" - the view
// was there, unseen): the chip ends in a caret like the subagents header; the done line's "1 shell
// still running" opens the same view while it runs (the pane carries `data-bg-running`, the line
// sends `lc-open-background`); a command whose stdout goes to a file of its own shows that file.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, SquareTerminal } from "lucide-react";
import type { RenderedMessage } from "@/lib/claude-session";
import {
  lastLines,
  backgroundCountLabel,
  backgroundExpiry,
  backgroundStartsAndEnds,
  isExpired,
  startedInThisProcess,
  sameRunning,
  type RunningBackgroundCommand,
} from "@/lib/background-commands";
import { formatElapsedClock } from "@/lib/subagent-row";
import { readFileTail } from "@/lib/tauri";
import { OPEN_BACKGROUND_EVENT, commandOutputRedirect, type RedirectContext } from "@/lib/background-redirect";
import { homeDirOnce } from "@/lib/home-dir";
/** B536: set on the pane while a background command runs (the done line's words act only then). */
export const BG_RUNNING_ATTR = "data-bg-running";

function useHomeDir(on: boolean): string | null {
  const [home, setHome] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void homeDirOnce().then((h) => {
      if (live) setHome(h);
    });
    return () => {
      live = false;
    };
  }, [on]);
  return home;
}

/** B492: the longest delay setTimeout honours (2^31 - 1 ms). */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** Popover refresh cadence and tail size (owner ask: "last ~40 lines, every ~2 s"). */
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
 * B79 (owner report 2026-10-06: the row blinks, shows and hides). The pane's message list is not a
 * stable record: live eviction moves a start 300+ messages back out of it, a resume reads only a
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

/** A 1 s clock while `on`; no timer at all while off. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

function CommandTail({ cmd, now, ctx }: { cmd: RunningBackgroundCommand; now: number; ctx: RedirectContext }) {
  // B536: stdout sent to a file of its own leaves Claude Code's file empty: read that file instead
  const redirect = cmd.kind === "shell" && cmd.command ? commandOutputRedirect(cmd.command, ctx) : null;
  const tailPath = redirect?.path ?? cmd.outputFile;
  const tail = useFileTail(tailPath);
  const preRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = preRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [tail.text]);
  return (
    <li className="lc-bg-item" data-testid="background-running-item">
      <div className="lc-bg-item-head">
        <span className="lc-bg-desc">{cmd.description}</span>
        <span className="lc-bg-elapsed">{formatElapsedClock(now - cmd.startedAt)}</span>
      </div>
      {cmd.command && (
        <div className="lc-bg-cmd" title={cmd.command}>
          {cmd.command}
        </div>
      )}
      {redirect && (
        <div className="lc-bg-cmd" data-testid="background-running-redirect" title={redirect.path ?? redirect.target}>
          {redirect.path ? `Output goes to ${redirect.target}` : `Output goes to ${redirect.target} (not reachable from here)`}
        </div>
      )}
      {cmd.kind === "monitor" ? (
        <div className="lc-bg-cmd">Monitor · each line it prints arrives in the conversation as an event.</div>
      ) : tailPath ? (
        <pre ref={preRef} className="lc-bg-tail" data-testid="background-running-tail" title={tailPath}>
          {tail.text === null
            ? tail.error
              ? `Cannot read the output file: ${tail.error}`
              : "Reading output…"
            : tail.text || "(no output yet)"}
        </pre>
      ) : (
        <div className="lc-bg-cmd">The start did not name an output file.</div>
      )}
    </li>
  );
}

export function BackgroundCommandsPopover({
  commands,
  now,
  onClose,
  ctx = { cwd: null, home: null, jobId: null },
}: {
  commands: RunningBackgroundCommand[];
  now: number;
  onClose: () => void;
  /** B536: what a redirect's path is resolved against. */
  ctx?: RedirectContext;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onDown = (e: MouseEvent) => {
      const root = ref.current?.parentElement;
      if (root && e.target instanceof Node && !root.contains(e.target)) onClose();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="lc-bg-popover" role="dialog" aria-label="Background commands" data-testid="background-popover">
      <div className="lc-bg-popover-head">Running in the background</div>
      <ul className="lc-bg-list">
        {commands.map((c) => (
          <CommandTail key={c.taskId} cmd={c} now={now} ctx={ctx} />
        ))}
      </ul>
    </div>
  );
}

export function BackgroundCommandsChip({
  messages,
  onRunningChange,
  processStartedAt,
  sessionId = null,
  cwd = null,
}: {
  messages: RenderedMessage[];
  /** B536: the pane's session id (its first 8 characters are the background job id). */
  sessionId?: string | null;
  /** B536: the session's working directory (a relative redirect is read from there). */
  cwd?: string | null;
  onRunningChange?: (n: number) => void;
  /** B492: when the Claude Code process behind the pane started (RFC 3339; a host re-attach
   *  carries the host's start); a start before it is from a process that is gone (a resume). Null
   *  = unknown (joined a running process): every start counts. */
  processStartedAt?: string | null;
}) {
  const startedMs = processStartedAt ? Date.parse(processStartedAt) : NaN;
  const running = useStableRunning(useStickyRunning(messages, Number.isFinite(startedMs) ? startedMs : null));
  // B135: the pane counts what still runs, so a finished turn is not read as his turn.
  useEffect(() => {
    onRunningChange?.(running.length);
  }, [running.length, onRunningChange]);
  const [open, setOpen] = useState(false);
  const now = useNow(running.length > 0);
  const close = useCallback(() => setOpen(false), []);
  const home = useHomeDir(open);
  const anchorRef = useRef<HTMLDivElement>(null);
  const live = running.length > 0;
  // B536: while something runs, the pane says so and the done line's words open this view
  useEffect(() => {
    const pane = anchorRef.current?.closest(".lc-pane");
    if (!live || !pane) return;
    pane.setAttribute(BG_RUNNING_ATTR, "1");
    const onOpen = () => setOpen(true);
    pane.addEventListener(OPEN_BACKGROUND_EVENT, onOpen);
    return () => {
      pane.removeAttribute(BG_RUNNING_ATTR);
      pane.removeEventListener(OPEN_BACKGROUND_EVENT, onOpen);
    };
  }, [live]);
  // The last command ended while the popover was open: the next one starts with it closed.
  useEffect(() => {
    if (running.length === 0) setOpen(false);
  }, [running.length]);
  if (running.length === 0) return null;
  const first = running[0]!;
  // B492: Claude Code's footer words, shells and monitors apart (`1 shell, 1 monitor`).
  const label = backgroundCountLabel(running);
  return (
    <div className="lc-bg-anchor" ref={anchorRef}>
      {open && (
        <BackgroundCommandsPopover
          commands={running}
          now={now}
          onClose={close}
          ctx={{ cwd, home, jobId: sessionId ? sessionId.slice(0, 8) : null }}
        />
      )}
      <button
        type="button"
        className="lc-bg-chip"
        data-testid="background-chip"
        aria-expanded={open}
        title="Commands and monitors this session started in the background and is still waiting on. Click for a live view of their output."
        onClick={() => setOpen((o) => !o)}
      >
        <SquareTerminal size={12} aria-hidden />
        <span className="count">{label}</span>
        {/* B153 (owner 2026-10-13: "it runs too far right - the preview need not say what the
            processes do, details can be on opening"): the row says how many and how long; what
            each one runs is in the popover. The raw command it fell back to ran off the pane. */}
        <span className="lc-bg-chip-elapsed">· {formatElapsedClock(now - first.startedAt)}</span>
        {/* B536: it opens, like the subagents header says with its caret */}
        <ChevronRight size={12} aria-hidden className="lc-bg-chip-caret" data-open={open || undefined} />
      </button>
    </div>
  );
}
