// T1748 item 2 (s832) — the tool-result fields that carry information, read at last.
//
// `toolUseResult` was read NOWHERE in this codebase before s832 (grep: zero hits). These are the
// fields the inventory found there that change what the operator understands, each with its
// measured shape from the s832 transcript (CC 2.1.270):
//
//   Edit   structuredPatch [{oldStart,oldLines,newStart,newLines,lines:[" ctx","+new","-old"]}] (14)
//          originalFile "<whole file before>" · userModified false (14, all false that day)
//   Agent  isAsync true · status "async_launched" · agentId "a8bba54…" · outputFile "/…/x.output"
//          resolvedModel "claude-opus-5[1m]" · resumedAgentId "a8bba54…" on a RESUME (1)
//   Bash   timedOutAfterMs 120000 · backgroundTaskId "b9luj150a" (2) ·
//          returnCodeInterpretation "No matches found" (2)
//
// Everything here is null-in/null-out: a missing field renders nothing, never a zero or a guess.

/** Reconstruct the before/after text from hunk lines. Shared by the Edit and Bash widgets. */
export function hunksToTexts(hunks: unknown): { oldText: string; newText: string; added: number; removed: number } {
  const oldLines: string[] = [];
  const newLines: string[] = [];
  let added = 0;
  let removed = 0;
  for (const h of Array.isArray(hunks) ? hunks : []) {
    if (!h || typeof h !== "object") continue;
    const lines = (h as { lines?: unknown }).lines;
    for (const line of Array.isArray(lines) ? lines : []) {
      if (typeof line !== "string") continue;
      const marker = line[0];
      const body = line.slice(1);
      if (marker === "+") {
        added++;
        newLines.push(body);
      } else if (marker === "-") {
        removed++;
        oldLines.push(body);
      } else {
        oldLines.push(body);
        newLines.push(body);
      }
    }
  }
  return { oldText: oldLines.join("\n"), newText: newLines.join("\n"), added, removed };
}

export interface AppliedPatch {
  oldText: string;
  newText: string;
  added: number;
  removed: number;
  /** true when `originalFile` supplied the left side (the whole file, not just the hunks). */
  fromOriginalFile: boolean;
}

/**
 * The patch that was ACTUALLY APPLIED, from the result.
 *
 * Until now the Edit widget diffed `old_string` against `new_string` from the tool INPUT — what the
 * agent ASKED for. When CC normalises whitespace or the edit lands at a different offset, the input
 * and the applied change are not the same thing, and the result is the one that is true.
 */
export function parseAppliedPatch(meta: Record<string, unknown> | undefined): AppliedPatch | null {
  if (!meta) return null;
  const patch = meta.structuredPatch;
  if (!Array.isArray(patch) || patch.length === 0) return null;
  const { oldText, newText, added, removed } = hunksToTexts(patch);
  if (added === 0 && removed === 0) return null;
  return { oldText, newText, added, removed, fromOriginalFile: false };
}

/** `userModified` — CC's flag for "the file changed on disk after the agent edited it". */
export function userModifiedAfterEdit(meta: Record<string, unknown> | undefined): boolean {
  return meta?.userModified === true;
}

export interface BashRunNotes {
  /** "timed out after 120s -> moved to background" */
  timeout: string | null;
  /** CC's own words for what the exit code meant, e.g. "No matches found". */
  returnCode: string | null;
  backgroundTaskId: string | null;
}

/** Null when the command finished normally — which is the overwhelmingly common case. */
export function bashRunNotes(meta: Record<string, unknown> | undefined): BashRunNotes | null {
  if (!meta) return null;
  const ms = typeof meta.timedOutAfterMs === "number" ? meta.timedOutAfterMs : null;
  const backgroundTaskId = typeof meta.backgroundTaskId === "string" ? meta.backgroundTaskId : null;
  const returnCode =
    typeof meta.returnCodeInterpretation === "string" && meta.returnCodeInterpretation.trim()
      ? meta.returnCodeInterpretation.trim()
      : null;
  const timeout =
    ms === null
      ? null
      : `timed out after ${Math.round(ms / 1000)}s${backgroundTaskId ? " -> moved to background" : ""}`;
  if (!timeout && !returnCode && !backgroundTaskId) return null;
  return { timeout, returnCode, backgroundTaskId };
}

export interface AgentDispatchResult {
  agentId: string | null;
  /** true when this call RESUMED an existing worker rather than starting a new one. */
  resumed: boolean;
  async: boolean;
  outputFile: string | null;
}

/** The Agent row's link into the worker's own transcript, plus resumed-vs-new. */
export function agentDispatchResult(meta: Record<string, unknown> | undefined): AgentDispatchResult | null {
  if (!meta) return null;
  const resumedId = typeof meta.resumedAgentId === "string" ? meta.resumedAgentId : null;
  const agentId = resumedId ?? (typeof meta.agentId === "string" ? meta.agentId : null);
  const outputFile = typeof meta.outputFile === "string" ? meta.outputFile : null;
  if (!agentId && !outputFile) return null;
  return { agentId, resumed: resumedId !== null, async: meta.isAsync === true, outputFile };
}

export interface HookSummary {
  hookCount: number;
  errors: string[];
  preventedContinuation: boolean;
  hasOutput: boolean;
}

/**
 * A turn's `system:stop_hook_summary`, but ONLY when it has something to say.
 *
 * Deliberate deviation from the card, with its reason: the card asked for a per-turn row. CC writes
 * one of these per turn (50 in the s832 session) and 50 of them said "1 hook, 47 ms, no errors" —
 * a row per turn would be 50 lines of "nothing happened" in a conversation, which is the noise
 * class this card exists to remove. A summary with a hook ERROR, a prevented continuation or
 * output is a row; a clean one is silence.
 */
export function hookSummary(event: unknown): HookSummary | null {
  if (!event || typeof event !== "object") return null;
  const e = event as {
    hookCount?: unknown;
    hookErrors?: unknown;
    preventedContinuation?: unknown;
    hasOutput?: unknown;
  };
  const errors = (Array.isArray(e.hookErrors) ? e.hookErrors : [])
    .map((x) => (typeof x === "string" ? x : JSON.stringify(x)))
    .filter(Boolean);
  const preventedContinuation = e.preventedContinuation === true;
  const hasOutput = e.hasOutput === true;
  if (errors.length === 0 && !preventedContinuation && !hasOutput) return null;
  return {
    hookCount: typeof e.hookCount === "number" ? e.hookCount : 0,
    errors,
    preventedContinuation,
    hasOutput,
  };
}

export interface HookBlock {
  /** The hook event, e.g. "PreToolUse". */
  event: string;
  /** The tool the hook matched, e.g. "Bash"; null when Claude Code names none. */
  tool: string | null;
  /** The bracketed part: the hook's command line, or a tag the hook printed itself. */
  hook: string | null;
  /** What the hook said - the news of the result. */
  reason: string;
}

const HOOK_ERROR_RE = /^\s*(?:<tool_use_error>)?\s*(?:Error:\s*)?([A-Za-z]+)(?::(\S+))? hook error:\s*([\s\S]*?)\s*(?:<\/tool_use_error>)?\s*$/;

/**
 * B312 (QA run C28): the tool_result Claude Code writes when a hook refused the call (exit 2, its
 * stderr the reason). Measured in CC 2.1.282 transcripts, two shapes:
 *   "PreToolUse:Write hook error: [bash \"${CLAUDE_PROJECT_DIR}/.claude/guard.sh\"]: BLOCKED by ..."
 *   "PreToolUse:Bash hook error: [guard] Needs the user's consent ..."   (the hook's own tag)
 * The bracket is split off so the reason, not the hook's command line, is what a row shows.
 * Null for any other text.
 */
/**
 * The bracket that opens a hook error's text: [the hook's command] or [a tag the hook printed].
 * It closes at the "]" that balances the opening one, across lines (a multi-line command), so a
 * command with brackets of its own (`[ -f x ] && node guard.js`) stays whole and a tag's reason
 * keeps its own brackets (`[guard] see [docs]: here`). An unbalanced command falls back to the
 * first "]: ". Returns the bracket's content and where the reason starts.
 */
function bracketPart(text: string): { hook: string; end: number } | null {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "[") depth += 1;
    else if (c === "]" && --depth === 0) {
      const after = /^:?\s+/.exec(text.slice(i + 1));
      if (after) return { hook: text.slice(1, i), end: i + 1 + after[0].length };
      break;
    }
  }
  const colon = /^\[([\s\S]*?)\]:\s+/.exec(text);
  return colon ? { hook: colon[1] ?? "", end: colon[0].length } : null;
}

export function hookBlock(text: string): HookBlock | null {
  const m = HOOK_ERROR_RE.exec(text);
  if (!m) return null;
  let rest = m[3] ?? "";
  let hook: string | null = null;
  if (rest.startsWith("[")) {
    const pick = bracketPart(rest);
    if (pick) {
      hook = pick.hook;
      rest = rest.slice(pick.end);
    }
  }
  return { event: m[1]!, tool: m[2] ?? null, hook, reason: rest.trim() };
}
