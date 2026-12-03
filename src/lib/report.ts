// T1847 - the Report action's pure half: the file name and Markdown body (the user's words + the
// pane's context). `src-tauri/src/report.rs` puts the screenshot link at `SCREENSHOT_MARKER`.

import type { RenderedMessage } from "@/lib/claude-session";
import { fencedCodeBlock } from "@/lib/conversation-export";
import type { FreezeFacts, SlowCall } from "@/lib/view-health-rules";
import { programStatusNotAsked, programStatusSummary, type ProgramStatusRecord } from "@/lib/osc7501";
import { PRODUCT } from "@/lib/product";

/** Must match `SCREENSHOT_MARKER` in `src-tauri/src/report.rs`. */
export const SCREENSHOT_MARKER = "<!-- screenshot -->";

/** How much of the last user message / assistant reply goes into a report. */
export const REPORT_TURN_MAX_CHARS = 1500;

export interface ReportPaneState {
  label: string;
  /** The tab's lifecycle status (spawning / ready / ended / error). */
  status: string;
  /** The derived activity (busy / ready / idle / ...), when known. */
  activity: string | null;
  awaitingUser: boolean;
  solo: boolean;
  minimized: boolean;
  sidePanels: string[];
  /** The pane's rectangle inside the window, CSS px - the screenshot is the whole window. */
  rect: { x: number; y: number; width: number; height: number } | null;
  window: { width: number; height: number } | null;
  /** B94: the last OSC 7501 state Claude Code sent this pane (`undefined` = not looked up). */
  programStatus?: ProgramStatusRecord | null;
  /** B817: Claude Code's own screen - the rows of the pane's hidden terminal when the report was
   *  opened (`null`: no pane holds the buffer). What Mizar drew is the screenshot; this is what it
   *  read, so a report can tell a row Claude Code drew from one Mizar made. */
  screen?: string[] | null;
  /** B817: the spinner row under a running turn: its height, the height it holds (B801) and that of
   *  its rows now, and how long ago the held height was set (`null`: no spinner row). */
  spinner?: { rowPx: number; heldPx: number | null; contentPx: number; heldForMs: number | null } | null;
}

/** B817: how many of the screen's last rows a report keeps. */
export const REPORT_SCREEN_ROWS = 60;

/** B817: the screen's rows for a report - trailing blank rows dropped, the last REPORT_SCREEN_ROWS,
 *  each row's right padding trimmed and secrets redacted. */
export function screenForReport(lines: readonly string[]): string[] {
  const rows = lines.map((l) => redactSecrets(l.replace(/\s+$/, "")));
  let end = rows.length;
  while (end > 0 && !rows[end - 1]) end--;
  return rows.slice(Math.max(0, end - REPORT_SCREEN_ROWS), end);
}

export interface ReportContext {
  words: string;
  createdAt: Date;
  version: string | null;
  /** Null when no pane was active (the report button works without one). */
  agentId: string | null;
  projectDir: string | null;
  sessionId: string | null;
  transcriptPath: string | null;
  /** Why there is no transcript path. */
  transcriptNote: string | null;
  model: string | null;
  effort: string | null;
  ptyHost: string | null;
  /** B94: the report was made on Windows (no OSC 7501 answer there in stage 1). */
  windows?: boolean;
  pane: ReportPaneState | null;
  /** B5: the image is the user's own, not the window capture. */
  ownImage?: boolean;
  /** B607: several screenshots, in order (each a window capture or the user's own image). */
  shots?: Array<{ own: boolean; label: string }>;
  lastUser: string | null;
  lastAssistant: string | null;
  /** Set when the screenshot could not be taken: the reason, verbatim. */
  screenshotError: string | null;
  /** T1856 row 10: the app log file, and its last lines (redacted here before they are written). */
  logPath?: string | null;
  logTail?: string[];
  /** B642: the flight recorder's last minutes (his dev / build:exe copy only; never in the public issue). */
  flightTail?: string[];
  /** B624: the view's start / ready / crash / freeze history, already scrubbed (`scrubViewHistory`). */
  viewHistory?: string[];
  /** B742: the report was filed from the freeze notice: the freeze and the calls slow during it. */
  freeze?: FreezeFacts | null;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** T1856 row 10: secret shapes in a log line - the report is sent to someone else. */
const SECRET_PATTERNS: [RegExp, string][] = [
  // `Authorization: Bearer <token>` and a bare `Bearer <token>`
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]"],
  // Anthropic API / OAuth keys
  [/\bsk-ant-[A-Za-z0-9_-]+/g, "[redacted]"],
  // key=value / key: value / "key":"value" for anything named like a credential
  [
    // (`input_tokens: 1234` is usage, not a credential: the name must END in the word)
    /\b([A-Za-z_-]*(?:token|secret|password|passwd|api[_-]?key|apikey|authorization|cookie))(?![A-Za-z])(["']?\s*[:=]\s*["']?)([^\s"',;&}]+)/gi,
    "$1$2[redacted]",
  ],
  // any other long opaque run (a uuid is 36, a git sha 40 - both left; 48+ is a credential shape)
  [/\b[A-Za-z0-9+/_-]{48,}={0,2}/g, "[redacted]"],
];

export function redactSecrets(line: string): string {
  return SECRET_PATTERNS.reduce((s, [re, to]) => s.replace(re, to), line);
}

/** Local `YYYY-MM-DD-HHMM`. */
export function reportTimestamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/** A file-safe slug of the first words: ASCII, lowercase, hyphens, at most 6 words / 40 chars. */
export function reportSlug(words: string): string {
  const ascii = words
    // l-with-stroke has no NFD decomposition, so it would be dropped instead of kept as "l".
    .replace(/[\u0141\u0142]/g, "l")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
  const parts = ascii.split(/[^a-z0-9]+/).filter(Boolean).slice(0, 6);
  let slug = "";
  for (const p of parts) {
    const next = slug ? `${slug}-${p}` : p;
    if (next.length > 40) break;
    slug = next;
  }
  return slug || "report";
}

/** `<YYYY-MM-DD-HHMM>-<slug>` - the name of both files, without extension. */
export function reportStem(createdAt: Date, words: string): string {
  return `${reportTimestamp(createdAt)}-${reportSlug(words)}`;
}

/** Cut long text to `max` chars and say how long it was. */
export function trimForReport(text: string, max = REPORT_TURN_MAX_CHARS): string {
  const t = text.trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max).trimEnd()}\n[... trimmed: ${t.length} characters in total]`;
}

function textOf(m: RenderedMessage): string {
  return m.contentBlocks
    .map((b) => (b.type === "text" ? b.text : b.type === "pasted" && b.text ? b.text : ""))
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

/** The last message the operator typed (not injected context) and the last assistant text. */
export function lastTurnTexts(messages: RenderedMessage[]): { lastUser: string | null; lastAssistant: string | null } {
  let lastUser: string | null = null;
  let lastAssistant: string | null = null;
  for (let i = messages.length - 1; i >= 0 && (lastUser === null || lastAssistant === null); i--) {
    const m = messages[i]!;
    if (m.role === "user" && lastUser === null && !m.originLabel) {
      const t = textOf(m);
      if (t) lastUser = t;
    } else if (m.role === "assistant" && lastAssistant === null) {
      const t = textOf(m);
      if (t) lastAssistant = t;
    }
  }
  return { lastUser, lastAssistant };
}

const orUnknown = (v: string | null | undefined) => (v && v.trim() ? v : "unknown");
const code = (v: string | null | undefined) => (v && v.trim() ? `\`${v}\`` : "unknown");

/** B274 (c), owner 2026-10-22: the public GitHub issue leaves the conversation out; the report file
 *  on the machine keeps it. */
export const CONVERSATION_LEFT_OUT =
  "Left out of the public issue: the last message and reply stay in the report file on the reporter's machine.";

/** SEC C (security review 2026-11-27, D0028): what else stays in the report file only - the app
 *  log (its tail can hold terminal rows: B425 / B366 log up to 1,500 characters of a screen), the
 *  session's title (the pane's label), the project's name and folder and the transcript's path. */
export const LOCAL_ONLY_LEFT_OUT =
  "Left out of the public issue: the app log, the session title, the project and its folder stay in the report file on the reporter's machine.";

/** B274 (c): the body of the PUBLIC issue - the report without the last user message and reply
 *  (built without them, never cut out of the text: a reply may hold a line that looks like a
 *  heading). */
export function publicIssueMarkdown(raw: ReportContext): string {
  return buildReportMarkdown(raw, { conversation: false });
}

/** B742: one line per slow command, as the report and the dialog say it. */
export function slowCallText(c: SlowCall): string {
  return `${c.cmd}: ${c.n} slow call${c.n > 1 ? "s" : ""}, the longest ${(c.maxMs / 1000).toFixed(1)} s`;
}

/** B742: the freeze a report was filed from, said by the app itself (tag, how long, when, what ran,
 *  the slow calls), so the user does not have to describe what he could not see. */
function freezeSection(f: FreezeFacts): string[] {
  const back = new Date(f.at);
  return [
    "## Freeze (attached automatically)",
    "",
    "- Tag: `freeze`",
    `- Mizar's window froze for ${(f.ms / 1000).toFixed(1)} s and came back at ${back.toISOString()} (local ${reportTimestamp(back)})`,
    `- Running at the time: ${f.doing ? redactSecrets(f.doing) : "unknown (the engine did not say)"}`,
    ...(f.slowCalls.length
      ? ["- The app's calls that were slow during it:", ...f.slowCalls.map((c) => `  - ${slowCallText(c)}`)]
      : ["- No slow app call was recorded during it (the flight recorder runs in dev and build:exe copies only)."]),
  ];
}

/** The whole report body. The first line after the title is the user's words, verbatim (secret
 *  shapes aside).
 *  B273 (audit 7): the report leaves the machine (a public GitHub issue from an installed copy), so
 *  `redactSecrets` runs over every free text in it - the user's words, the last turn, the pane's
 *  label and state, the failure notes, the log tail - not only the log. The values the app itself
 *  produces (paths, ids, version, model) are left whole: the long-run rule would eat a macOS
 *  transcript path, which is what the reader of a report needs most.
 *  B274 (c): `conversation: false` leaves the last user message and reply out (the public issue). */
export function buildReportMarkdown(raw: ReportContext, opts: { conversation?: boolean } = {}): string {
  const withConversation = opts.conversation !== false;
  const r = (v: string | null) => (v === null ? null : redactSecrets(v));
  const ctx: ReportContext = {
    ...raw,
    words: redactSecrets(raw.words),
    transcriptNote: r(raw.transcriptNote),
    lastUser: r(raw.lastUser),
    lastAssistant: r(raw.lastAssistant),
    screenshotError: r(raw.screenshotError),
    pane: raw.pane
      ? {
          ...raw.pane,
          label: redactSecrets(raw.pane.label),
          status: redactSecrets(raw.pane.status),
          activity: r(raw.pane.activity),
        }
      : null,
  };
  const p = ctx.pane;
  const rect = p?.rect
    ? `${Math.round(p.rect.x)},${Math.round(p.rect.y)} ${Math.round(p.rect.width)}x${Math.round(p.rect.height)}` +
      (p.window ? ` of a ${Math.round(p.window.width)}x${Math.round(p.window.height)} window` : "")
    : "unknown";
  const paneLines = p
    ? [
        `- Pane: ${withConversation ? p.label : "(left out)"}`,
        `- Status: ${p.status}${p.activity ? ` / activity: ${p.activity}` : ""}${p.awaitingUser ? " / waiting for the user" : ""}`,
        ...(p.programStatus !== undefined
          ? // Its msg quotes the conversation (a question, a command): redacted like the log lines,
            // and left out of the public issue with the rest of the conversation (B274 c).
            [
              `- Claude Code state (OSC 7501): ${redactSecrets(
                programStatusSummary(
                  p.programStatus,
                  ctx.createdAt.getTime(),
                  withConversation,
                  programStatusNotAsked(ctx.ptyHost, !!ctx.windows),
                ),
              )}`,
            ]
          : []),
        `- View: ${p.solo ? "full window" : p.minimized ? "minimized to the dock" : "in the grid"}`,
        `- Side panels: ${p.sidePanels.length ? p.sidePanels.join(", ") : "none"}`,
        `- Pane on screen (CSS px): ${rect}`,
        ...(p.spinner !== undefined
          ? [
              `- Spinner row: ${
                p.spinner
                  ? `${p.spinner.rowPx} px; its rows ${p.spinner.contentPx} px; held height ${
                      p.spinner.heldPx === null ? "none" : `${p.spinner.heldPx} px`
                    }${p.spinner.heldForMs === null ? "" : `, set ${(p.spinner.heldForMs / 1000).toFixed(1)} s before the report`}`
                  : "none (no turn running in the pane)"
              }`,
            ]
          : []),
      ]
    : ["- No pane was active when the report was opened."];
  const transcript = ctx.transcriptPath
    ? code(ctx.transcriptPath)
    : `none${ctx.transcriptNote ? ` (${ctx.transcriptNote})` : ""}`;
  const lines = [
    `# Launcher report: ${reportSlug(ctx.words.trim() || (ctx.freeze ? "freeze" : "")).replace(/-/g, " ")}`,
    "",
    "## What the user reports",
    "",
    ctx.words.trim() || (ctx.freeze ? "(no words: filed from the freeze notice; the freeze is below)" : "(no words given)"),
    "",
    ...(ctx.freeze ? [...freezeSection(ctx.freeze), ""] : []),
    "## Context",
    "",
    `- Time: ${ctx.createdAt.toISOString()} (local ${reportTimestamp(ctx.createdAt)})`,
    `- Launcher version: ${orUnknown(ctx.version)}`,
    // SEC C: the public issue names no project, folder or transcript path
    ...(withConversation
      ? [`- Agent: ${code(ctx.agentId)}`, `- Project dir: ${code(ctx.projectDir)}`]
      : ["- Project: (left out)"]),
    `- Session id: ${code(ctx.sessionId)}`,
    ...(withConversation ? [`- Transcript: ${transcript}`] : []),
    `- Model: ${orUnknown(ctx.model)} / effort: ${orUnknown(ctx.effort)}`,
    `- PTY host: ${orUnknown(ctx.ptyHost)}`,
    "",
    "## Pane state",
    "",
    ...paneLines,
    "",
    ...(withConversation
      ? [
          "## Last user message",
          "",
          ctx.lastUser ? fencedCodeBlock(trimForReport(ctx.lastUser), "text") : "(none)",
          "",
          "## Last assistant reply",
          "",
          ctx.lastAssistant ? fencedCodeBlock(trimForReport(ctx.lastAssistant), "text") : "(none)",
          "",
        ]
      : ["## Conversation", "", CONVERSATION_LEFT_OUT, ""]),
    // B817: the screen quotes the conversation - the report file only, never the public issue
    ...(withConversation && p && p.screen !== undefined
      ? [
          "## Claude Code's screen (the pane's hidden terminal)",
          "",
          p.screen && screenForReport(p.screen).length
            ? `What Claude Code drew when the report was opened, the last ${screenForReport(p.screen).length} rows (secrets redacted); the screenshot shows what ${PRODUCT} made of it:\n\n` +
              fencedCodeBlock(screenForReport(p.screen).join("\n"), "text")
            : p.screen
              ? "(the screen was blank)"
              : "(no terminal buffer for this pane)",
          "",
        ]
      : []),
    "## App log",
    "",
    ...(withConversation
      ? [
          `- File: ${code(ctx.logPath)}`,
          "",
          ctx.logTail && ctx.logTail.length
            ? `The last ${ctx.logTail.length} lines, tokens redacted:\n\n` +
              fencedCodeBlock(ctx.logTail.map(redactSecrets).join("\n"), "text")
            : "(no log lines)",
        ]
      : [LOCAL_ONLY_LEFT_OUT]),
    "",
    // B624: every build, the public issue too (scrubbed of paths and tokens before it got here)
    ...(ctx.viewHistory && ctx.viewHistory.length
      ? [
          "## View history (starts, crashes, freezes)",
          "",
          `The last ${ctx.viewHistory.length} records (view-history.jsonl next to the app log), paths and tokens scrubbed:`,
          "",
          fencedCodeBlock(ctx.viewHistory.join("\n"), "jsonl"),
          "",
        ]
      : []),
    // B642: his dev / build:exe copy only, and never in the public issue (`conversation: false`)
    ...(withConversation && ctx.flightTail && ctx.flightTail.length
      ? [
          `## Flight recorder (the last minutes)`,
          "",
          `${ctx.flightTail.length} records (flight-recorder.jsonl next to the app log), tokens redacted:`,
          "",
          fencedCodeBlock(ctx.flightTail.map(redactSecrets).join("\n"), "jsonl"),
          "",
        ]
      : []),
    "## Screenshot",
    "",
    ctx.shots && ctx.shots.length > 1
      ? `${ctx.shots.length} screenshots, in order: ` +
        ctx.shots.map((s, k) => `${k + 1} ${s.own ? `an image the user attached (${s.label})` : `a capture of the whole launcher window (${s.label})`}`).join("; ") +
        (p && ctx.shots.some((s) => !s.own) ? "; the pane is at the rectangle above." : ".")
      : ctx.ownImage
        ? "An image the user attached in place of the window capture."
        : p
          ? "The whole launcher window when the report was opened; the pane is at the rectangle above."
          : "The whole launcher window when the report was opened.",
    ...(ctx.screenshotError ? ["", `Capture failed: ${ctx.screenshotError}`] : []),
    "",
    SCREENSHOT_MARKER,
    "",
  ];
  return lines.join("\n");
}

/**
 * B145: the dialog says one plain sentence about a failed capture (the raw error was developer text);
 * the raw reason still goes into the report file (`screenshotError`).
 * B236 (F38): only the reasons a user can act on are named (the system refused, it took too long);
 * any other raw reason - the backend's own words, which read as jargon - stays in the report file.
 */
export function captureFailureText(raw: string | null | undefined, what: "screenshot" | "clip" = "screenshot"): string {
  const permission = /SCREEN_RECORDING|Screen Recording|not permitted|denied/i.test(raw ?? "");
  const slow = /did not finish|timed? ?out/i.test(raw ?? "");
  const head = what === "clip" ? "The clip could not be recorded" : "Couldn't capture the window";
  const unsupported = /not supported/i.test(raw ?? "");
  const why = permission
    ? " (the system did not allow it)"
    : slow
      ? " (it took too long)"
      : unsupported
        ? " (not supported on this platform yet)"
        : "";
  const next = what === "clip" ? "." : ". Paste or choose an image, or save without one.";
  return `${head}${why}${next}`;
}
