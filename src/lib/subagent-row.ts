// s836 point 10 (owner chose variant A, 16:01; layout decided by him, not by the worker) — the
// subagent tray row.
//
// What it replaced:
//
//   ◌ ui-worker  Opus 5 248.8k tok last: Bash … started 31s ago · writing · last write 2s ago ⧉ ⏎
//   1 SUBAGENT · FROM DISK PREVIEW
//
// Three phrasings of one fact ("started 31s ago", "writing", "last write 2s ago"), no columns, and
// two words of jargon in the header. His shape, in Claude Code's own order - name, what it is
// doing, then (time, tokens) at the end:
//
//   ◌ ui-worker · Opus    Bash  pnpm vitest run              12:34   248.8k   ⧉ ⏎
//   ● hub-worker · Sonnet Read  preferences/ops.md            3:07    41.2k   ⧉ ⏎
//   ✓ researcher · Opus   report · 3 tools                    8:51   120.4k   ›
//
// The status DOT carries what the prose used to: `◌` pulsing = wrote in the last 30 s, `●` = more
// than 30 s without a write (idle or stuck), `✓` finished, `✕` failed.

import { CC_EFFORT_LEVELS } from "@/generated/cc-capabilities";
import { effortShort } from "@/lib/effort-levels";

/** Wrote within this window = actively working. Beyond it the dot stops pulsing (idle / stuck). */
export const WRITING_WINDOW_MS = 30_000;

/**
 * s836 point E — past this much silence the launcher stops calling a subagent "running".
 *
 * The owner's tray said "1 RUNNING - Queue watcher loop f... 4:05:42" for a worker that had
 * finished at 16:55. The liveness came from the absence of a completion report IN THE CURRENT
 * PROCESS: he had restarted Claude Code, the report had been filed by the previous one, and the
 * row inherited "not finished" and ticked a clock for four hours.
 *
 * "Running" must be positive evidence - a recent transcript write - not the failure to observe an
 * ending. Ten minutes is the owner's number from the card.
 */
export const STALE_WINDOW_MS = 10 * 60_000;

export type SubagentDot = "working" | "idle" | "stale" | "finished" | "stopped" | "failed";

export function subagentDot(args: {
  finished?: boolean;
  failed?: boolean;
  /** s836 point K: the parent transcript filed `stopped` / `killed` for this agent. */
  stopped?: boolean;
  lastActivityMs?: number | null;
  now: number;
}): SubagentDot {
  if (args.failed) return "failed";
  if (args.finished) return "finished";
  if (args.stopped) return "stopped";
  const last = args.lastActivityMs ?? 0;
  if (!last) return "idle"; // nothing written yet: not a claim of work
  const silent = args.now - last;
  if (silent > STALE_WINDOW_MS) return "stale";
  return silent <= WRITING_WINDOW_MS ? "working" : "idle";
}

/** Is this dot a claim that the agent is working RIGHT NOW? The header counts by this. */
export function dotIsRunning(dot: SubagentDot): boolean {
  return dot === "working" || dot === "idle";
}

export const DOT_GLYPH: Record<SubagentDot, string> = {
  working: "◌",
  idle: "●",
  stale: "⊘",
  finished: "✓",
  stopped: "⊗",
  failed: "✕",
};

export const DOT_TITLE: Record<SubagentDot, string> = {
  working: `Wrote to its transcript within the last ${WRITING_WINDOW_MS / 1000} s.`,
  idle: `No write for more than ${WRITING_WINDOW_MS / 1000} s - idle or stuck.`,
  stale: `No write for over ${STALE_WINDOW_MS / 60_000} min and no completion record for it in this session's transcript - unknown, NOT running.`,
  finished: "Claude Code filed a completion report for this subagent.",
  stopped: "stopped by the user",
  failed: "Claude Code filed a FAILED report for this subagent.",
};

/**
 * s836 point K - the tooltip for a row with NO completion record, which needs the one fact the
 * launcher does have: when it last wrote. `null` = the transcript carries no timestamp either.
 */
export function unknownTitle(lastActivityMs: number | null | undefined): string {
  const when =
    typeof lastActivityMs === "number" && lastActivityMs > 0
      ? new Date(lastActivityMs).toLocaleTimeString()
      : "unknown";
  return `no completion record - last write ${when}`;
}

/** The three buckets the tray folds into once nothing is running (s836 point K). */
export type DoneGroup = "finished" | "stopped" | "unknown";

/** Which fold group a dot belongs to. `null` = the row is live and belongs in neither. */
export function doneGroupFor(dot: SubagentDot): DoneGroup | null {
  if (dot === "finished") return "finished";
  if (dot === "stopped" || dot === "failed") return "stopped";
  if (dot === "stale") return "unknown";
  return null;
}

export const DONE_GROUP_LABEL: Record<DoneGroup, string> = {
  finished: "finished",
  stopped: "stopped",
  unknown: "unknown",
};

/**
 * The elapsed counter, ALWAYS to the second and refreshed every second (owner, 16:07): `m:ss`
 * below an hour, `h:mm:ss` from an hour up. Never "2m" / "1h" - a rounded timer next to a worker
 * he is waiting on hides exactly the movement he is watching for.
 */
export function formatElapsedClock(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/**
 * The model FAMILY plus its GENERATION - "Opus 5", "Haiku 4.5" (owner, s836 point G). No date, no
 * patch, no `[1m]` suffix; the full id lives in the row's tooltip.
 *
 * The generation is read from the id's own digits: `claude-opus-5-20260115` -> "Opus 5",
 * `claude-haiku-4-5-2025…` -> "Haiku 4.5". Digit groups are joined with a dot, and an 8-digit run
 * is a DATE, not a version - dropping it is what keeps "Opus 5" from becoming "Opus 5.20260115".
 * An id naming no known family is returned cleaned rather than guessed at.
 */
export function modelFamily(model: string | null | undefined): string | null {
  if (!model) return null;
  // `[1m]` is a CONTEXT-WINDOW marker, not a version - left in, "Opus 5[1m]" became "Opus 5.1".
  const m = model.toLowerCase().replace(/\[[^\]]*\]/g, "");
  const family = m.includes("opus")
    ? "Opus"
    : m.includes("sonnet")
      ? "Sonnet"
      : m.includes("haiku")
        ? "Haiku"
        : m.includes("fable")
          ? "Fable"
          : null;
  if (!family) return model.replace(/^claude-/, "").replace(/\[1m\]$/i, "") || null;
  const after = m.split(family.toLowerCase())[1] ?? "";
  const parts = (after.match(/\d+/g) ?? []).filter((d) => d.length < 5);
  return parts.length > 0 ? `${family} ${parts.join(".")}` : family;
}

/**
 * The efforts Claude Code names, each as its SHORT label (T1873 item 5: `low · med · high · xhigh ·
 * max`; the single letters of s836 point G were ambiguous, M = medium or max).
 *
 * The LIST comes from the generated manifest (`CC_EFFORT_LEVELS`), never from a hand-typed array -
 * that is the T1645 rule and the `cc-literals-gate` test enforces it.
 */
export const EFFORT_LABEL: Record<string, string> = Object.fromEntries(
  CC_EFFORT_LEVELS.map((level) => [level, effortShort(level)]),
);

/** Where a row's effort came from. Only `own` is a measurement of what the agent ran with. */
export type EffortMarkSource = "own" | "dispatch" | "definition" | "inherited";

/**
 * The label for an effort, or null when nothing is known - the row then shows NO effort.
 *
 * MEASURED (s836 point G; T1873: 86x in one worker's transcript): a subagent's own transcript
 * carries `"effort"` at the top level of every assistant row, so the label normally comes from the
 * child itself. Before its first call, the agent DEFINITION's `effort:` frontmatter is what it will
 * run with; failing that, the parent pane's effort. Both are drawn dimmed with a `~` (not measured
 * yet). Neither known = nothing; a guessed effort would be a display inventing Claude Code's
 * default (s829, T1645).
 */
export function effortMark(
  own: string | null | undefined,
  inherited: string | null | undefined,
  definition?: string | null,
  dispatched?: string | null,
): { label: string; word: string; source: EffortMarkSource } | null {
  const pick = (v: string | null | undefined) => {
    const k = (v ?? "").trim().toLowerCase();
    return k && EFFORT_LABEL[k] ? k : null;
  };
  const mine = pick(own);
  if (mine) return { label: EFFORT_LABEL[mine]!, word: mine, source: "own" };
  // B95: the effort the Agent call asked for (2.1.292) - Claude Code runs the child at it.
  const asked = pick(dispatched);
  if (asked) return { label: EFFORT_LABEL[asked]!, word: asked, source: "dispatch" };
  const def = pick(definition);
  // B100 (owner): the effort, plain - no "~"; the tooltip says where it came from.
  if (def) return { label: EFFORT_LABEL[def]!, word: def, source: "definition" };
  const parent = pick(inherited);
  if (parent) return { label: EFFORT_LABEL[parent]!, word: parent, source: "inherited" };
  return null;
}

/** Tokens, right-aligned and bare: `248.8k`, never "248.8k tok" (the column header says it). */
export function formatTokensBare(tokens: number | null | undefined): string {
  // B492: 0 is "no usage read yet" (a just-started agent showed a bare 0 for seconds); the cell
  // stays empty until a figure comes.
  if (tokens === null || tokens === undefined || !Number.isFinite(tokens) || tokens <= 0) return "";
  if (tokens < 1000) return String(tokens);
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}k`;
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}

/**
 * The flexible middle column: what the agent is doing (last tool + its argument), or - for a
 * finished agent - the size of the run. `null` = nothing is known, and nothing is invented.
 */
export function activityColumn(args: {
  finished: boolean;
  lastAction?: string | null;
  lastLine?: string | null;
  toolCalls?: number | null;
  /** T1765: this agent was re-activated after its report, and on what evidence. */
  wokenBy?: "message" | "transcript" | null;
}): string | null {
  if (args.finished) {
    const n = args.toolCalls ?? 0;
    return n > 0 ? `report · ${n} ${n === 1 ? "tool" : "tools"}` : "report";
  }
  const raw = args.lastAction ?? args.lastLine ?? null;
  const text = raw ? raw.trim() || null : null;
  // T1765: in the RESUME case the message that woke it is outside the rendered window, so the only
  // witness is the file it keeps writing. The row says exactly that instead of claiming to know
  // what the agent is doing.
  if (args.wokenBy === "transcript") return text ? `${text} · running (by transcript)` : "running (by transcript)";
  return text;
}

/**
 * The header line: `SUBAGENTS · 1 running · 2 finished` (each half only when it has a count).
 *
 * s836 point E: rows whose transcript went silent are counted apart. Calling them "running" is the
 * claim the owner caught being false.
 */
export function subagentHeader(running: number, finished: number, stale = 0): string {
  const parts = [`${running} running`];
  if (stale > 0) parts.push(`${stale} stopped / unknown`);
  if (finished > 0) parts.push(`${finished} finished`);
  return `SUBAGENTS · ${parts.join(" · ")}`;
}
