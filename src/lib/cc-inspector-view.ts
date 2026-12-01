// Visual audit r2 (s852) — the pure rules behind the Claude Code configuration dialog's rows.

export type McpState = "connected" | "warning" | "failed" | "pending" | "unknown";

/**
 * One `claude mcp list` status, split for a chip and a detail line. MEASURED shapes (CC 2.1.281,
 * the owner's machine):
 *   `✔ Connected`
 *   `! Connected · tools fetch failed — Invalid result for tools/list: … (the bridge applies …)`
 *   `✗ Failed to connect`
 * B632 (CC 2.1.332, mock names): `✘ Failed to connect — ENOTFOUND: …` (the detail after ` — `), and
 * a project server not approved yet: `⏸ Pending approval (run \`claude\` to approve)`.
 * The first clause is the chip; whatever follows ` · ` (else ` — `) is Claude Code's detail, verbatim.
 */
export function mcpStatusParts(status: string): { state: McpState; label: string; detail: string | null } {
  const s = (status ?? "").trim();
  const mark = s.charAt(0);
  const body = /^[✔✓!✗✘×⏸]/.test(mark) ? s.slice(1).trim() : s;
  if (mark === "⏸") {
    const p = body.indexOf(" (");
    const label = (p >= 0 ? body.slice(0, p) : body).trim();
    const detail = p >= 0 ? body.slice(p + 2).replace(/\)\s*$/, "").trim() || null : null;
    return { state: "pending", label: label || "Pending approval", detail };
  }
  const dot = body.indexOf(" · ");
  const sep = dot >= 0 ? dot : body.indexOf(" — ");
  const head = sep >= 0 ? body.slice(0, sep).trim() : body;
  const detail = sep >= 0 ? body.slice(sep + 3).trim() || null : null;
  let state: McpState = "unknown";
  if (mark === "!" || (detail && /connected/i.test(head))) state = "warning";
  else if (mark === "✗" || mark === "✘" || mark === "×" || /fail|error|disconnect/i.test(head)) state = "failed";
  else if (mark === "✔" || mark === "✓" || /^connected$/i.test(head)) state = "connected";
  const label = state === "warning" ? `${head || "Connected"} · warning` : head || "unknown";
  return { state, label, detail };
}

/** `https://very.long/…/tail` - keeps the head and the tail, cuts the middle. */
export function middleTruncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.55);
  const tail = keep - head;
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}

/** Marks the first row of every run of rows that come from the same settings file. */
export function withSourceRuns<T extends { source: string }>(entries: readonly T[]): Array<{ entry: T; startsRun: boolean }> {
  return entries.map((entry, i) => ({ entry, startsRun: i === 0 || entries[i - 1]!.source !== entry.source }));
}

// ---------------------------------------------------------------- B632: adding a server
export type McpFormScope = "local" | "project" | "user";
export type McpFormTransport = "stdio" | "http" | "sse";

/**
 * A command line split into words the way a shell does in the simple cases: spaces separate,
 * "double" or 'single' quotes keep a word whole. A backslash is a character (a Windows path), never
 * an escape. Each word reaches Claude Code as its own argument (no shell in between).
 */
export function splitCommandLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let started = false;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) out.push(cur);
      cur = "";
      started = false;
    } else {
      cur += ch;
      started = true;
    }
  }
  if (started) out.push(cur);
  return out;
}

/** The non-empty lines of a text box (one `KEY=value` or `Name: value` per line). */
export function nonEmptyLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

export interface McpForm {
  name: string;
  transport: McpFormTransport;
  scope: McpFormScope;
  /** stdio: the whole command line; http / sse: the URL */
  target: string;
  /** stdio: KEY=value lines; http / sse: Name: value lines */
  extra: string;
}

export interface McpFormSpec {
  name: string;
  transport: McpFormTransport;
  scope: McpFormScope;
  target: string;
  args: string[];
  env: string[];
  headers: string[];
}

/** What `claude mcp add` is given for the form (src-tauri mcp.rs builds the argv and checks it again). */
export function mcpAddSpecFrom(form: McpForm): McpFormSpec {
  const stdio = form.transport === "stdio";
  const words = stdio ? splitCommandLine(form.target) : [form.target.trim()];
  return {
    name: form.name.trim(),
    transport: form.transport,
    scope: form.scope,
    target: words[0] ?? "",
    args: stdio ? words.slice(1) : [],
    env: stdio ? nonEmptyLines(form.extra) : [],
    headers: stdio ? [] : nonEmptyLines(form.extra),
  };
}

/** Why the form cannot be sent yet, or null. Claude Code judges the rest (a duplicate) itself. */
export function mcpFormProblem(form: McpForm): string | null {
  const name = form.name.trim();
  if (!name) return "Give the server a name.";
  // the rule Claude Code 2.1.332 answers a bad name with, checked before it is asked
  if (!/^[A-Za-z0-9_-]+$/.test(name)) return "A name holds only letters, numbers, hyphens and underscores.";
  const target = form.target.trim();
  if (!target) return form.transport === "stdio" ? "Give the command that starts the server." : "Give the server's URL.";
  if (form.transport !== "stdio" && !/^https?:\/\/\S+$/i.test(target)) return "The URL starts with https:// or http://.";
  const lines = nonEmptyLines(form.extra);
  const bad = form.transport === "stdio"
    ? lines.find((l) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(l))
    : lines.find((l) => !/^[^\s:][^:]*:/.test(l));
  if (bad) return form.transport === "stdio" ? `Not KEY=value: ${bad}` : `Not Name: value: ${bad}`;
  return null;
}

/** The scopes a server can be added to here: the two project scopes need the pane's folder. */
export function mcpScopeChoices(workingDir: string | null): { scope: McpFormScope; label: string; hint: string; enabled: boolean }[] {
  const folder = Boolean(workingDir?.trim());
  return [
    { scope: "local", label: "This project, only me", hint: "Kept in Claude Code's own config for this folder.", enabled: folder },
    { scope: "project", label: "This project, shared", hint: "Written to .mcp.json in this folder; whoever opens it is asked to approve it.", enabled: folder },
    { scope: "user", label: "All my projects", hint: "Claude Code's user config, for every folder.", enabled: true },
  ];
}
