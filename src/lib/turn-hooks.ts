// B526 (owner 2026-11-18, the maintainer's pick H2 on the mockup page: "wyswietlanie to h2"): the hooks that ran
// at the end of a turn sit on the turn's done line as "· 2 hooks", which opens each hook with what it
// answered. Before, a separate row "Hooks (2): a hook produced output" came after almost every turn
// (an HTTP hook answering `{}` counts as output for Claude Code: 747 of 750 turns measured) and said
// nothing about which hook or what it returned.
//
// The data (MEASURED on 2.1.327): a `hook_success` attachment per end-of-turn hook that produced output
// ({hookName, hookEvent, command: "http hook" | "command hook", exitCode, stdout, stderr}; a hook with
// no output writes none), then one `system/stop_hook_summary` ({hookCount, hookInfos: [{command,
// durationMs?}], hookErrors, preventedContinuation}), then the turn's `turn_duration` (the done line).

/** One end-of-turn hook's answer, as the Rust filter forwards it (slim, `turn_end_hook`). */
export interface StopHookOutput {
  /** Claude Code's label: "http hook", "command hook" (no command line or URL in the transcript). */
  label: string;
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface TurnHook {
  /** "HTTP" | "command" | Claude Code's own word for another kind. */
  kind: string;
  status: number | null;
  ms: number | null;
  /** What the hook printed / answered; "" when it wrote nothing. */
  output: string;
  stderr: string;
}

export interface TurnHooks {
  hooks: TurnHook[];
  errors: string[];
  stopped: boolean;
}

/** "http hook 1" -> "http hook": Claude Code numbers same-kind hooks in some records. */
function normLabel(label: string): string {
  return label.trim().toLowerCase().replace(/\s+\d+$/, "");
}

function kindOf(label: string): string {
  const k = normLabel(label).replace(/\s*hook$/, "");
  if (k === "http") return "HTTP";
  return k || "hook";
}

/** An end-of-turn hook's answer (the Rust filter forwards Claude Code's `hook_success` of the turn's
 *  end hooks as `turn_end_hook`) -> its answer; null for any other record. */
export function stopHookOutput(att: Record<string, unknown>): StopHookOutput | null {
  if (att.type !== "turn_end_hook") return null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    label: str(att.command) || "hook",
    status: typeof att.exitCode === "number" ? att.exitCode : null,
    stdout: str(att.stdout) || str(att.content),
    stderr: str(att.stderr),
  };
}

/**
 * The turn's hooks from its `stop_hook_summary` and the hook answers that came before it. Each entry
 * of `hookInfos` is one hook; an answer is matched to the first hook of the same kind still without
 * one. Null when no hook ran.
 */
export function turnHooksFromSummary(summary: unknown, outputs: StopHookOutput[]): TurnHooks | null {
  if (!summary || typeof summary !== "object") return null;
  const s = summary as { hookCount?: unknown; hookInfos?: unknown; hookErrors?: unknown; preventedContinuation?: unknown };
  const infos = Array.isArray(s.hookInfos) ? (s.hookInfos as Array<{ command?: unknown; durationMs?: unknown }>) : [];
  const count = typeof s.hookCount === "number" ? s.hookCount : infos.length;
  if (count <= 0 && infos.length === 0) return null;
  const left = [...outputs];
  const hooks: TurnHook[] = [];
  for (let i = 0; i < Math.max(count, infos.length); i++) {
    const info = infos[i];
    const label = typeof info?.command === "string" ? info.command : "hook";
    const at = left.findIndex((o) => normLabel(o.label) === normLabel(label));
    const out = at >= 0 ? left.splice(at, 1)[0]! : null;
    hooks.push({
      kind: kindOf(label),
      status: out?.status ?? null,
      ms: typeof info?.durationMs === "number" ? info.durationMs : null,
      output: out?.stdout ?? "",
      stderr: out?.stderr ?? "",
    });
  }
  const errors = (Array.isArray(s.hookErrors) ? s.hookErrors : [])
    .map((x) => (typeof x === "string" ? x : JSON.stringify(x)))
    .filter(Boolean);
  return { hooks, errors, stopped: s.preventedContinuation === true };
}

/** An answer that carries nothing: empty, `{}`, `null` (the HTTP hook's usual 200 reply). */
export function isEmptyAnswer(output: string): boolean {
  const t = output.trim();
  return t === "" || t === "{}" || t === "null" || t === "[]";
}

/** A hook status that means success: none recorded, exit 0, or an HTTP 2xx. */
export function hookStatusOk(s: number | null): boolean {
  return s === null || s === 0 || (s >= 200 && s < 300);
}

/**
 * B549 (owner 2026-11-19, after talking his two user-wide hooks through with their agents: both stay,
 * Mizar stops counting them): a hook that succeeded and said nothing (exit 0 / HTTP 2xx, an empty
 * answer, no stderr) is not worth a mark after every turn. The done line counts and opens only the
 * rest; a failed hook, one that answered something, an error or a stopped turn still shows.
 */
export function isQuietHook(h: TurnHook): boolean {
  return hookStatusOk(h.status) && isEmptyAnswer(h.output) && h.stderr.trim() === "";
}

/** The hooks the done line names (B549): the quiet ones dropped. */
export function shownHooks(hooks: TurnHooks): TurnHook[] {
  return hooks.hooks.filter((h) => !isQuietHook(h));
}

export function hooksCountLabel(n: number): string {
  return `${n} ${n === 1 ? "hook" : "hooks"}`;
}
