// B94 stage 1: Claude Code's "Program Status Protocol" (OSC 7501), the states half. Pure.
//
// The terminal says it supports the protocol by answering the query `ESC]7501;?` with an OSC 7501
// whose data starts with `?`; that answer is written by the PTY's reader (Rust,
// `src-tauri/src/program_status.rs`), ahead of the DA reply Claude Code waits on. Claude Code then
// writes its states (MEASURED, 2.1.309 / 2.1.310):
//
//   ESC]7501;state=<idle|working|done|blocked|error>:app=claude-code[:id=<row>][:kind=permission|
//            question|auth][:progress=N][:title=<base64>][:msg=<base64 one-line summary>] BEL
//   ESC]7501;state=clear[:id=<row>] BEL                         (on exit)
//
// Fields are joined by `:`; `title` and `msg` are base64 of UTF-8 text. Stage 1 only RECORDS the
// last state per pane (report + diagnostics); nothing a pane shows is derived from it.

/** One parsed OSC 7501 state. `state` keeps an unknown word as written (a newer Claude Code). */
export interface ProgramStatus {
  state: string;
  app: string | null;
  /** A subagent row's id; absent for the main session. */
  id: string | null;
  /** On `blocked`: permission / question / auth. */
  kind: string | null;
  progress: number | null;
  title: string | null;
  msg: string | null;
  /** Every field as written (title / msg still base64), unknown ones included. */
  fields: Record<string, string>;
}

/** What one OSC 7501 payload (the data after `7501;`) is. */
export type Osc7501Payload = { type: "query" } | { type: "state"; status: ProgramStatus };

const FIELD_KEY = /^[A-Za-z][A-Za-z0-9_-]*$/;
const STATE_WORD = /^[A-Za-z][A-Za-z_-]*$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** base64 -> UTF-8 text, or null when it is not base64 / not UTF-8. */
export function decodeBase64Utf8(b64: string): string | null {
  if (b64.length % 4 === 1 || !BASE64.test(b64)) return null;
  try {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** One line of plain text: control characters (newlines, escapes, C1) become spaces, runs of
 *  spaces one. These values go into a report as written; `null` when nothing is left. */
export function oneLine(v: string | null): string | null {
  if (v === null) return null;
  let out = "";
  for (const ch of v) {
    const c = ch.codePointAt(0) ?? 0;
    out += c < 0x20 || (c >= 0x7f && c <= 0x9f) ? " " : ch;
  }
  out = out.replace(/ {2,}/g, " ").trim();
  return out || null;
}

/** Parse the data of an OSC 7501 sequence. Anything that is neither the query nor a record
 *  starting with a well-formed `state=` is `null`; a later field that is not `key=value` is
 *  skipped. */
export function parseOsc7501(data: string): Osc7501Payload | null {
  if (data.startsWith("?")) return { type: "query" };
  if (!data.startsWith("state=")) return null;
  const fields: Record<string, string> = {};
  for (const part of data.split(":")) {
    const eq = part.indexOf("=");
    const key = eq > 0 ? part.slice(0, eq) : "";
    if (!FIELD_KEY.test(key)) continue;
    fields[key] = part.slice(eq + 1);
  }
  const state = fields.state;
  if (!state || !STATE_WORD.test(state)) return null;
  const text = (v: string | undefined) => (v === undefined || v === "" ? null : v);
  const progressRaw = text(fields.progress);
  const progress = progressRaw !== null && /^\d+$/.test(progressRaw) ? Number(progressRaw) : null;
  const b64 = (v: string | undefined) => (text(v) === null ? null : decodeBase64Utf8(v as string));
  return {
    type: "state",
    status: {
      state,
      app: text(fields.app),
      id: oneLine(text(fields.id)),
      kind: oneLine(text(fields.kind)),
      progress,
      title: oneLine(b64(fields.title)),
      msg: oneLine(b64(fields.msg)),
      fields,
    },
  };
}

/** The last state a pane received, and when (epoch ms). `replayed` = read from the session's
 *  backlog when the pane mounted, so `at` is the mount time, not when Claude Code sent it. */
export interface ProgramStatusRecord {
  status: ProgramStatus;
  at: number;
  replayed: boolean;
}

/** `blocked (permission: approve Bash: ...)`, `working 40%`, `idle`. `withMsg: false` leaves the
 *  message out (it quotes the conversation: a question, a command). */
export function describeProgramStatus(s: ProgramStatus, withMsg = true): string {
  const detail = [s.kind, withMsg ? s.msg : null].filter((x): x is string => !!x).join(": ");
  const progress = s.progress !== null ? ` ${s.progress}%` : "";
  const row = s.id ? ` [${s.id}]` : "";
  return `${s.state}${progress}${detail ? ` (${detail})` : ""}${row}`;
}

/** How long ago, coarse: `12 s`, `4 min`, `2 h`. */
export function agoText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h`;
}

/** Why a pane's PTY path never answers the query (so Claude Code sends no states), or `null` on
 *  the path that answers: stage 1 answers on the Mac / Linux direct path only (Windows: ConPTY
 *  pass-through unmeasured; tmux swallows the OSC; the session host is Windows). `ptyHost` is the
 *  report's PTY host value (`direct` / `tmux` / `host`). */
export function programStatusNotAsked(ptyHost: string | null, windows: boolean): string | null {
  if (windows) return "Windows";
  if (ptyHost === "tmux") return "tmux";
  if (ptyHost === "host") return "session host";
  return null;
}

/** The value of the report's "Claude Code state (OSC 7501)" line. `notAsked`: see
 *  `programStatusNotAsked`. */
export function programStatusSummary(
  rec: ProgramStatusRecord | null | undefined,
  now: number,
  withMsg = true,
  notAsked: string | null = null,
): string {
  if (!rec && notAsked) {
    return `not asked on this path (${notAsked}; B94 stage 1 answers on the Mac/Linux direct path only)`;
  }
  if (!rec) return "none received";
  const when = rec.replayed ? "from the backlog replay" : `${agoText(now - rec.at)} ago`;
  return `${describeProgramStatus(rec.status, withMsg)} ${when}`;
}
