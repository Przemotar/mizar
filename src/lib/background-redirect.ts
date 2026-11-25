// B536 (owner 2026-11-18: a background `npm run predeploy > "$CLAUDE_JOB_DIR/tmp/predeploy.log"` ran
// for an hour and its live view had nothing to show): a command that sends its stdout to a file of
// its own leaves Claude Code's output file empty. The popover names that file and reads its tail
// instead, when the path can be known from here.

/** B536: the event the done line's "N shells still running" sends up to its pane. */
export const OPEN_BACKGROUND_EVENT = "lc-open-background";

/** B536: a done line's Claude Code tail, "1 shell still running" / "2 shells, 1 monitor still
 *  running", split out so it can open the background view: [before, words, after], or null. */
export function splitStillRunning(text: string): [string, string, string] | null {
  const m = /\d+ (?:shells?|monitors?)(?:, \d+ (?:shells?|monitors?))* still running/.exec(text);
  if (!m) return null;
  return [text.slice(0, m.index), m[0], text.slice(m.index + m[0].length)];
}

/** The last stdout redirect target of a shell command (`> f`, `>> f`, `1> f`), quotes removed; null
 *  when there is none or it goes nowhere (`/dev/null`, `NUL`). `2> f` and `>&2` are not stdout. */
export function stdoutRedirect(command: string): string | null {
  let quote: string | null = null;
  let found: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"') i++;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c !== ">") continue;
    const prev = command[i - 1];
    // `2>` / `3>` redirect another descriptor; `&>` and `1>` carry stdout
    if (prev && /[0-9]/.test(prev) && prev !== "1") continue;
    if (prev === "<") continue; // `<>` (read-write), not an output redirect
    let j = i + 1;
    if (command[j] === ">") j++;
    if (command[j] === "&" || command[j] === "(") continue; // `>&2`, `>(cmd)`
    while (command[j] === " " || command[j] === "\t") j++;
    const q = command[j];
    let target = "";
    if (q === '"' || q === "'") {
      const end = command.indexOf(q, j + 1);
      if (end < 0) break;
      target = command.slice(j + 1, end);
      i = end;
    } else {
      let k = j;
      while (k < command.length && !/[\s;|&<>()]/.test(command[k]!)) k++;
      target = command.slice(j, k);
      i = k - 1;
    }
    if (target) found = target;
  }
  if (!found || /^(\/dev\/null|nul)$/i.test(found)) return null;
  return found;
}

/** The directory a leading `cd <dir> &&` moves into (quotes removed), or null. */
export function leadingCdDir(command: string): string | null {
  const m = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(?:&&|;)/.exec(command);
  return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
}

export interface RedirectContext {
  /** The session's working directory. */
  cwd: string | null;
  /** His home directory (Tauri's homeDir), null when unknown. */
  home: string | null;
  /** The session's background job id (Claude Code sets CLAUDE_JOB_DIR to ~/.claude/jobs/<id>). */
  jobId: string | null;
}

const isAbsolute = (p: string) => /^([a-zA-Z]:[\\/]|[\\/])/.test(p);
const join = (a: string, b: string) => `${a.replace(/[\\/]+$/, "")}/${b.replace(/^\.[\\/]/, "")}`;

/** The file a redirect target names, as a path this app can read; null when it cannot be known
 *  (another variable, no home or job id for `$CLAUDE_JOB_DIR`, a relative path with no directory). */
export function resolveRedirect(target: string, ctx: RedirectContext): string | null {
  let p = target;
  if (/\$\{?CLAUDE_JOB_DIR\}?/.test(p)) {
    if (!ctx.home || !ctx.jobId) return null;
    p = p.replace(/\$\{?CLAUDE_JOB_DIR\}?/g, join(ctx.home, `.claude/jobs/${ctx.jobId}`));
  }
  if (/\$\{?HOME\}?/.test(p) || p.startsWith("~/") || p === "~") {
    if (!ctx.home) return null;
    p = p.replace(/\$\{?HOME\}?/g, ctx.home).replace(/^~(?=\/|$)/, ctx.home);
  }
  if (p.includes("$") || p.includes("`")) return null;
  // Git Bash's drive form: /c/work/... -> C:/work/...
  const drive = /^\/([a-zA-Z])\//.exec(p);
  if (drive) p = `${drive[1]!.toUpperCase()}:/${p.slice(3)}`;
  if (isAbsolute(p)) return p;
  return ctx.cwd ? join(ctx.cwd, p) : null;
}

/** Where a background command's stdout really goes: the redirect's text and, when known, its path. */
export function commandOutputRedirect(command: string, ctx: RedirectContext): { target: string; path: string | null } | null {
  const target = stdoutRedirect(command);
  if (!target) return null;
  const cd = leadingCdDir(command);
  const cdResolved = cd ? resolveRedirect(cd, { ...ctx, cwd: ctx.cwd }) : null;
  return { target, path: resolveRedirect(target, { ...ctx, cwd: cdResolved ?? ctx.cwd }) };
}
