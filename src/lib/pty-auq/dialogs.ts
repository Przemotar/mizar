// Claude Code's start-up dialogs as menus: resume from summary, trust this folder, a new project
// MCP server. B83: split out of `lib/pty-auq.ts`; import from `@/lib/pty-auq`.

import { offers } from "@/lib/cc-key-hints";
import type { AuqMenu, DialogWarning } from "./types";
import { PRODUCT } from "@/lib/product";

// s813 (user-caught): Claude Code's RESUME dialog ("Resume from summary / Resume full session /
// Don't ask me again" — shown on resuming a session >1h idle with >100K tokens of history) is a
// caret list the AUQ parser does not recognize, so the launcher rendered NOTHING — and the first
// launcher-sent CR (a typed message / queue drain) blindly answered the highlighted default,
// "Resume from summary", which runs /compact. The operator saw "resume started compacting by
// itself" with 80% context free. This parser surfaces that dialog as a menu the user must click.
// s813 second iteration (user screenshot): the live dialog says "Resume at full context", not the
// docs' "Resume full session as-is" — the full-resume pattern is widened to any "resume … full …"
// phrasing so the REAL label reaches the operator verbatim.
const RESUME_OPT_RES = [/resume from summary/i, /resume\b.{0,25}\bfull\b/i, /don'?t ask/i];

export function parseResumeDialog(lines: string[]): AuqMenu | null {
  const hits: { i: number; label: string; selected: boolean }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    if (!RESUME_OPT_RES.some((re) => re.test(raw))) continue;
    const selected = /^\s*[>❯]/.test(raw);
    const label = raw.replace(/^\s*[>❯]?\s*(?:\d+\.\s*)?/, "").trim();
    if (label && label.length <= 120) hits.push({ i, label, selected });
  }
  // Guards against prose false-positives (a conversation ABOUT this dialog quotes its labels):
  // at least two DISTINCT option shapes, all inside one tight screen block.
  const distinct = RESUME_OPT_RES.filter((re) => hits.some((h) => re.test(h.label))).length;
  if (distinct < 2 || hits.length < 2 || hits.length > 4) return null;
  if (hits[hits.length - 1]!.i - hits[0]!.i > 8) return null;
  // Header: nearest plain line above the block (fallback to a generic question).
  let header = "Resume this session?";
  for (let i = hits[0]!.i - 1; i >= 0 && i >= hits[0]!.i - 6; i--) {
    const t = (lines[i] ?? "").trim();
    if (!t || RESUME_OPT_RES.some((re) => re.test(t))) continue;
    header = t;
    break;
  }
  const anySelected = hits.some((h) => h.selected);
  return {
    header,
    options: hits.map((h, idx) => ({
      index: idx + 1,
      label: h.label,
      // The TUI opens with the caret on the first option; if no caret parsed, assume that default
      // so the relative-move keystroke path still lands on the clicked row.
      selected: anySelected ? h.selected : idx === 0,
    })),
    tabTitles: null,
    multiSelect: false,
    source: "resume-dialog",
  };
}

// s836 point 15 (owner incident, 16:21) — the FOLDER-TRUST screen.
//
// Verbatim from a live PTY (Claude Code v2.1.270, probe s836; pyte screen dump):
//
//    Accessing workspace:
//    /private/tmp/.../ccprobe
//    Quick safety check: Is this a project you created or one you trust? ...
//    Claude Code'll be able to read, edit, and execute files here.
//    Security guide
//    > No, exit                       <- the caret DEFAULTS to the negative row
//      Yes, I trust this folder
//    Enter to confirm - Esc to cancel
//
// The launcher did not know this screen, so the operator's first message plus Enter answered
// "No, exit": the child died before writing any transcript and the pane said "[session ended]".
// Surfaced as a menu the operator answers himself - the launcher never records trust for him
// (~/.claude.json stays untouched: trusting a folder is his click).
const TRUST_QUESTION_RES = [
  /accessing workspace/i,
  /is this a (?:project|directory) you created or one you trust/i,
  /trust the files in this folder/i,
  /trust this folder/i,
];

const TRUST_AFFIRMATIVE = /^(?:yes, i trust|yes, proceed|yes)\b/i;

const TRUST_NEGATIVE = /^(?:no, exit|no, thanks|no)\b/i;

/** The workspace path the dialog is asking about (the line under "Accessing workspace:", or from 2.1.353
 *  under "Trust this folder?"). */
function trustWorkspacePath(lines: string[]): string | null {
  const i = lines.findIndex((l) => /accessing workspace|^\s*trust this folder\?\s*$/i.test(l));
  if (i < 0) return null;
  for (let j = i + 1; j < lines.length && j <= i + 3; j++) {
    const t = (lines[j] ?? "").trim();
    if (t) return t;
  }
  return null;
}

/** B788 (Mac QA C28: the card dropped Claude Code's own lines, e.g. what trusting the folder lets
 *  run): Claude Code's words on the trust screen, from its question to "Security guide", the warning
 *  or the options - a terminal's wrapped rows joined, its paragraphs kept. */
const TRUST_ASKS = /hasn.t worked here before|is this a (?:project|directory) you created or one you trust|trust the files in this folder|files here can run code/i;

function trustProse(lines: string[]): string {
  const start = lines.findIndex((l) => TRUST_ASKS.test(l));
  if (start < 0) return "";
  const paras: string[][] = [[]];
  for (const raw of lines.slice(start)) {
    const t = raw.trim();
    if (/^security guide$/i.test(t) || /^[>❯▶⚠]/.test(t) || offers(t, { enter: "confirm" }) || TRUST_AFFIRMATIVE.test(t) || TRUST_NEGATIVE.test(t)) break;
    if (t) paras.at(-1)!.push(t);
    else if (paras.at(-1)!.length) paras.push([]);
  }
  return paras.filter((p) => p.length).map((p) => p.join(" ")).join("\n");
}

export function parseTrustDialog(lines: string[]): AuqMenu | null {
  if (!TRUST_QUESTION_RES.some((re) => lines.some((l) => re.test(l)))) return null;
  const rows: { label: string; selected: boolean; affirmative: boolean }[] = [];
  for (const raw of lines) {
    const selected = /^\s*[>\u276f\u25b6]/.test(raw);
    const label = raw.replace(/^\s*[>\u276f\u25b6]?\s*(?:\d+[.)]\s*)?/, "").trim();
    const affirmative = TRUST_AFFIRMATIVE.test(label);
    const negative = TRUST_NEGATIVE.test(label);
    if ((affirmative || negative) && label.length <= 60) rows.push({ label, selected, affirmative });
  }
  // Both choices must be on screen: prose that merely mentions trust has one at most.
  if (!rows.some((r) => r.affirmative) || !rows.some((r) => !r.affirmative)) return null;
  const anySelected = rows.some((r) => r.selected);
  const dir = trustWorkspacePath(lines);
  const warning = trustWarning(lines);
  return {
    header: dir
      ? `Claude Code asks: trust this folder? ${dir}`
      : "Claude Code asks: trust this folder?",
    preamble:
      [trustProse(lines), `The session does not start until you answer. ${PRODUCT} never records trust for you - the choice is yours.`]
        .filter(Boolean)
        .join("\n"),
    ...(warning ? { warning } : {}),
    // B250 A3: Claude Code's own labels, once ("No (No, continue ...)" said the answer twice).
    options: rows.map((r, idx) => ({
      index: idx + 1,
      label: r.label,
      selected: anySelected ? r.selected : idx === 0,
    })),
    tabTitles: null,
    multiSelect: false,
    source: "trust-dialog",
  };
}

/** B250 A3: the warning Claude Code 2.1.303 adds to the trust screen when the folder's
 *  `.claude/settings.json` pre-approves tools. Verbatim (QA run, 2.1.303):
 *
 *    ⚠ This folder pre-approves 3 tool permissions in .claude/settings.json:
 *      Bash(sleep:*), Bash(seq:*), and Bash(node:*)
 *    These will apply without asking. Only proceed if you trust this configuration.
 *
 *  The block runs from the ⚠ row to the first blank row, "Security guide" or an option row (a
 *  screen dump can lose its blank rows). Its rows up to the one ending in ":" are the title, the
 *  rows from "These will apply" on are the note, the rows between are the list. */
function trustWarning(lines: string[]): DialogWarning | null {
  const start = lines.findIndex((l) => /^\s*⚠/.test(l));
  if (start < 0) return null;
  const block: string[] = [];
  for (let i = start; i < lines.length && block.length < 10; i++) {
    const t = (lines[i] ?? "").trim();
    if (!t || /^security guide$/i.test(t) || /^[>❯▶]/.test(t) || offers(t, { enter: "confirm" })) break;
    if (i > start && (TRUST_AFFIRMATIVE.test(t) || TRUST_NEGATIVE.test(t))) break;
    block.push(i === start ? t.replace(/^⚠️?\s*/, "") : t);
  }
  if (!block.length || !block[0]) return null;
  const titleEnd = block.findIndex((l) => l.endsWith(":"));
  if (titleEnd < 0) return { title: block.join(" "), items: null, note: null };
  const noteAt = block.findIndex((l, k) => k > titleEnd && /^these will apply/i.test(l));
  const items = block
    .slice(titleEnd + 1, noteAt < 0 ? block.length : noteAt)
    .join(" ")
    .trim();
  return {
    title: block.slice(0, titleEnd + 1).join(" "),
    items: items || null,
    note: noteAt < 0 ? null : block.slice(noteAt).join(" "),
  };
}

// E1 (run task 55, MEASURED on Claude Code 2.1.332, a ConPTY of 120x30): `/clear` typed in a
// subagent's view (likewise `/compact`, `/rewind`; 2.1.331 changelog: Yes listed first, the caret
// still starting on No) asks above the composer, its rows unnumbered:
//
//     /clear acts on the main conversation, not this agent
//
//       Run /clear on the main conversation
//     ❯ No, cancel
//
//     Enter to confirm · Esc to cancel
//
// Neither the AUQ parser nor the unreadable-menu sensor (numbered rows, below the composer) saw
// it, so the pane read as free and a queued message's Enter would have answered it. A card he
// answers; the caret is read, never moved on its own.
const SCOPE_QUESTION_RE = /^\s*\/(clear|compact|rewind) acts on the main conversation, not this agent\s*$/i;

export function parseSubagentScopeConfirm(lines: string[]): AuqMenu | null {
  const q = lines.findIndex((l) => SCOPE_QUESTION_RE.test(l));
  if (q < 0) return null;
  const rows: { label: string; selected: boolean }[] = [];
  let footer = false;
  for (let i = q + 1; i < lines.length && i <= q + 8; i++) {
    const raw = lines[i] ?? "";
    if (/enter to confirm/i.test(raw)) {
      footer = true;
      break;
    }
    const label = raw.replace(/^\s*[>❯▶]?\s*/, "").trim();
    if (label && label.length <= 80) rows.push({ label, selected: /^\s*[>❯▶]/.test(raw) });
  }
  // The question, its footer, and a decline row among two or more: prose has none of that shape.
  if (!footer || rows.length < 2 || !rows.some((r) => /^no\b/i.test(r.label))) return null;
  const anySelected = rows.some((r) => r.selected);
  return {
    header: lines[q]!.trim(),
    preamble: "Asked in a subagent's view: the command would act on the whole conversation.",
    options: rows.map((r, idx) => ({ index: idx + 1, label: r.label, selected: anySelected ? r.selected : idx === rows.length - 1 })),
    tabTitles: null,
    multiSelect: false,
    source: "scope-confirm",
  };
}

// B250 B2 - the NEW PROJECT MCP SERVER screen. Verbatim (QA run, Claude Code 2.1.303, a folder whose
// `.mcp.json` names a server not approved yet; shown at start-up, after folder trust):
//
//     New MCP server found in this project: everything
//
//     MCP servers may execute code or access system resources. All tool calls require approval.
//     Learn more in the MCP documentation.
//
//       Use this MCP server
//       Use this and all future MCP servers in this project
//     ❯ Continue without using this MCP server
//
//     Enter to confirm · Esc to cancel
//
// Its rows carry no numbers, so neither the AUQ parser nor the unreadable-menu sensor saw it: the
// pane looked like a started session while Claude Code waited. Surfaced as a card the operator
// answers; the launcher picks nothing for him (the caret is read, never moved on its own).
const MCP_QUESTION_RE = /new mcp servers? found in this project/i;
const MCP_OPTION_RES = [
  /^use this mcp server\b/i,
  /^use this and all future mcp servers\b/i,
  /^continue without using\b/i,
];

export function parseMcpServerDialog(lines: string[]): AuqMenu | null {
  const q = lines.findIndex((l) => MCP_QUESTION_RE.test(l));
  if (q < 0) return null;
  const rows: { label: string; selected: boolean }[] = [];
  let firstRow = -1;
  for (let i = q + 1; i < lines.length && i <= q + 16; i++) {
    const raw = lines[i] ?? "";
    const label = raw.replace(/^\s*[>❯▶]?\s*(?:\d+[.)]\s*)?/, "").trim();
    if (label.length > 80 || !MCP_OPTION_RES.some((re) => re.test(label))) continue;
    if (firstRow < 0) firstRow = i;
    rows.push({ label, selected: /^\s*[>❯▶]/.test(raw) });
  }
  // The decline row and at least one "use" row in one block: prose about MCP has neither shape.
  if (rows.length < 2 || !rows.some((r) => /^continue without/i.test(r.label))) return null;
  // Claude Code's explanation between the question and the rows (wrapped rows joined).
  const note = lines
    .slice(q + 1, firstRow)
    .map((l) => l.trim())
    .filter(Boolean)
    .join(" ");
  const anySelected = rows.some((r) => r.selected);
  return {
    // B585 (24a) (QA C43): Claude Code's own title, first and unprefixed; the card draws it above
    // the explanation, as the screen does.
    header: lines[q]!.trim(),
    preamble: "The session does not start until you answer." + (note ? ` ${note}` : ""),
    options: rows.map((r, idx) => ({
      index: idx + 1,
      label: r.label,
      selected: anySelected ? r.selected : idx === 0,
    })),
    tabTitles: null,
    multiSelect: false,
    source: "mcp-server-dialog",
  };
}
