// B117 (owner report 2026-10-12 00:00: "we have no UI for feedback") - Claude Code's `/feedback`,
// read off the PTY screen and mirrored as a card, the T1778 way (`pty-plugin-tui.ts`): a CC-owned
// screen gets custom UI here, never "open the raw terminal".
//
// THE SCREENS, MEASURED (cc-update drive on 2.1.296, 2026-10-12, 120x40; the rows below are
// neutralised - the live picker listed the owner's own drafts):
//
//   drafts    Feedback drafts
//               This session | Other sessions                     <- group headings
//             ❯ Pane title flickers when … ·   bug · 9d · C:\…    <- a draft; ❯ = the caret
//               + Write new feedback
//             Drafts live only on this machine and are never sent without you. …
//             Enter to review · d to discard · Esc to close       <- the footer
//
//   review    Feedback drafts
//               Type: bug / Title: / Area: / Failure mode: / Task: / Details: (│ rows)
//               Send transcript: yes · sends this conversation to Anthropic
//               Environment info (…) … are always attached.
//             ❯ Send feedback
//             ↑/↓ to move · Enter to send · d to discard · Esc to later
//
//   new       Submit feedback / bug report
//             Describe the issue below:
//             Enter to continue · Esc to cancel
//
// B149 (owner reports 2026-10-13 11:34 + 11:35) - the screens after "Continue" on a new report,
// which B117 did not probe (reaching them files a report). Wording read from the 2.1.296 binary's
// strings and the owner's two shots, never by submitting:
//
//   history   Submit feedback / bug report
//             How much session history should we include?
//             ❯ 1. This session only / 2. This session + the last 24 hours / 3. … the last 7 days
//             Enter to choose · Esc to cancel
//
//   confirm   This report will include:          (or "An archive will be saved to disk containing:",
//               - Your feedback / bug description: …          "This shared conversation will include:")
//               - Environment info: … / - Git repo metadata: … / - Session transcript: …
//             We may use these to debug related issues and improve Claude Code.
//             Enter to submit · ← to change · Esc to cancel
//
//   done      Thank you for your report! / Feedback sent / Feedback bundle saved
//             Feedback ID: … (or Reference ID: …)
//             … open GitHub issue · any key to close   (or "Press any key to close")
//
// Every footer is the required marker (the AUQ rule): words alone are prose until Claude Code says
// the screen takes keys. Nothing here sends anything; the card asks, the caller writes the keys.
// B150: Claude Code hides its prompt box while one of these screens is up, so with a prompt box on
// screen only the rows below it are read - a reply quoting these words is not the dialog.

import { offers } from "@/lib/cc-key-hints";
import { optionRow, stripQuoteBar } from "@/lib/pty-auq";
import { rowsBelowComposer } from "@/lib/pty-activity";
import type { AuqKeyStep } from "@/lib/pty-auq";

export interface FeedbackDraftRow {
  /** 0-based position among the caret rows, in screen order (drafts, then "+ Write new feedback"). */
  pos: number;
  label: string;
  /** `bug · 9d · C:\…` - what Claude Code prints after the title, as drawn. */
  meta: string;
  /** the group heading the row sits under (`This session`, `Other sessions`), when there is one. */
  group: string | null;
  selected: boolean;
  /** the "+ Write new feedback" row. */
  isNew: boolean;
}

export interface FeedbackField {
  name: string;
  value: string;
}

export type FeedbackTuiScreen = (
  | { kind: "drafts"; rows: FeedbackDraftRow[]; note: string | null }
  | { kind: "review"; fields: FeedbackField[]; details: string; notes: string[]; sendSelected: boolean }
  | { kind: "new"; typed: string }
  | { kind: "history"; question: string; options: FeedbackChoice[] }
  | { kind: "confirm"; title: string; items: FeedbackField[]; notes: string[] }
  | { kind: "done"; title: string; id: string | null; notes: string[]; canOpenIssue: boolean }
) & {
  /** B358 (c): a menu is drawn on the same screen (set by the poller, not the parser): the pane keeps
   *  its "question" though the /feedback screen he opened himself asks nothing (B323 / B324). */
  asks?: boolean;
};

export interface FeedbackChoice {
  /** 0-based position in screen order. */
  pos: number;
  label: string;
  selected: boolean;
}

const DRAFTS_FOOTER = { enter: "review", d: "discard", esc: "close" };
const REVIEW_FOOTER = { enter: "send", d: "discard", esc: "later" };
const NEW_FOOTER = { enter: ["continue", "retry"], esc: "cancel" };
const HISTORY_FOOTER = { enter: "choose", esc: "cancel" };
const CONFIRM_FOOTER = { enter: "submit", "←": "change", esc: "cancel" };
const DONE_FOOTER = /any key to close/i;
const DONE_TITLE = /^\s*(Thank you for your report!|Feedback sent|Feedback bundle saved)\s*$/;
const CONFIRM_TITLE = /^\s*(This report will include:|An archive will be saved to disk containing:|This shared conversation will include:)\s*$/;
const ITEM_ROW = /^\s*-\s+([^:]{2,48}):\s*(.*)$/;
const ID_ROW = /^\s*(?:Feedback ID|Reference ID):\s*(\S+)/;
const CARET_ROW = /^\s*([❯>])?\s+(\S.*)$/;
const FIELD_RE = /^\s{2,}(Type|Title|Area|Failure mode|Task|Details|Send transcript):\s*(.*)$/;

/** The `/feedback` screen on display, or null when it is not one of its three screens. */
export function parseFeedbackTui(lines: string[]): FeedbackTuiScreen | null {
  const clean = rowsBelowComposer(lines).map((l) => stripQuoteBar(l ?? "").replace(/\s+$/, ""));
  const footerAt = (want: Record<string, string | readonly string[]>) => clean.findIndex((l) => offers(l, want));

  const drafts = footerAt(DRAFTS_FOOTER);
  if (drafts >= 0) return readDrafts(clean, drafts);
  const review = footerAt(REVIEW_FOOTER);
  if (review >= 0) return readReview(clean, review);
  const fresh = footerAt(NEW_FOOTER);
  if (fresh >= 0) {
    // B739: 2.1.332 says "Describe the issue" (no "below:") over a text box; the box's borders are not
    // text, and its rows' bars are trimmed (the left one is gone through stripQuoteBar already)
    const head = clean.findIndex((l) => /Describe the issue below:/.test(l) || /^\s*Describe the issue\s*$/.test(l));
    if (head < 0 || head > fresh) return null;
    if (!/below:/.test(clean[head]!) && !clean.slice(0, head).some((l) => /Submit feedback/.test(l))) return null;
    const typed = clean
      .slice(head + 1, fresh)
      // 2.1.337+ draws no box: a `>` before the text, and `✘ Describe the issue first.` after an empty Enter
      .filter((l) => !/^\s*(?:[╭╰]|✘ )/.test(l))
      .map((l) => l.replace(/^\s*(?:│|>(?=\s|$))/, "").replace(/│\s*$/, "").trim())
      .filter(Boolean)
      .join("\n");
    return { kind: "new", typed };
  }
  const history = footerAt(HISTORY_FOOTER);
  if (history >= 0) return readHistory(clean, history);
  const confirm = footerAt(CONFIRM_FOOTER);
  if (confirm >= 0) return readConfirm(clean, confirm);
  const done = clean.findIndex((l) => DONE_FOOTER.test(l));
  if (done >= 0) return readDone(clean, done);
  return null;
}

function readHistory(clean: string[], footer: number): FeedbackTuiScreen | null {
  const top = lastIndexBefore(clean, footer, (l) => /How much session history should we include\?/.test(l));
  if (top < 0) return null;
  const options: FeedbackChoice[] = [];
  for (const m of clean.slice(top + 1, footer).map((l) => optionRow(l))) if (m) options.push({ pos: options.length, label: m.label, selected: m.selected });
  if (!options.length) return null;
  return { kind: "history", question: clean[top]!.trim(), options };
}

function readConfirm(clean: string[], footer: number): FeedbackTuiScreen | null {
  const top = lastIndexBefore(clean, footer, (l) => CONFIRM_TITLE.test(l));
  if (top < 0) return null;
  const items: FeedbackField[] = [];
  const notes: string[] = [];
  let current: FeedbackField | null = null;
  for (const line of clean.slice(top + 1, footer)) {
    if (!line.trim()) {
      current = null;
      continue;
    }
    const item = ITEM_ROW.exec(line);
    if (item) {
      current = { name: item[1]!.trim(), value: item[2]!.trim() };
      items.push(current);
      continue;
    }
    // A wrapped item continues deeper-indented than its `- ` row.
    if (current && /^\s{4,}\S/.test(line)) {
      current.value = current.value ? `${current.value} ${line.trim()}` : line.trim();
      continue;
    }
    current = null;
    notes.push(line.trim());
  }
  if (!items.length) return null;
  return { kind: "confirm", title: clean[top]!.trim(), items, notes: joinWrapped(notes) };
}

function readDone(clean: string[], footer: number): FeedbackTuiScreen | null {
  const top = lastIndexBefore(clean, footer, (l) => DONE_TITLE.test(l));
  if (top < 0) return null;
  let id: string | null = null;
  const notes: string[] = [];
  for (const line of clean.slice(top + 1, footer)) {
    if (!line.trim()) continue;
    const m = ID_ROW.exec(line);
    if (m) id = m[1]!;
    else notes.push(line.trim());
  }
  const canOpenIssue = /open GitHub issue/i.test(clean[footer]!);
  return { kind: "done", title: clean[top]!.trim(), id, notes: joinWrapped(notes), canOpenIssue };
}

function readDrafts(clean: string[], footer: number): FeedbackTuiScreen | null {
  const top = lastIndexBefore(clean, footer, (l) => /^\s*Feedback drafts\s*$/.test(l));
  if (top < 0) return null;
  const rows: FeedbackDraftRow[] = [];
  let group: string | null = null;
  let note: string | null = null;
  for (const line of clean.slice(top + 1, footer)) {
    if (!line.trim()) continue;
    if (/^\s*Drafts live only/.test(line)) {
      note = line.trim();
      continue;
    }
    const m = CARET_ROW.exec(line);
    if (!m) continue;
    const text = m[2]!;
    const selected = Boolean(m[1]);
    if (/^\+\s*Write new feedback/.test(text)) {
      rows.push({ pos: rows.length, label: "Write new feedback", meta: "", group, selected, isNew: true });
      continue;
    }
    // A draft row carries its kind and age after a run of spaces: `title…   bug · 9d · path`.
    const parts = /^(.*?)\s{2,}(\S+ · \d+\w(?: · .*)?)$/.exec(text);
    if (parts) {
      rows.push({ pos: rows.length, label: parts[1]!.trim(), meta: parts[2]!.trim(), group, selected, isNew: false });
      continue;
    }
    // Anything else under the heading is a group heading (`This session`, `Other sessions`).
    if (!selected) group = text.trim();
  }
  if (!rows.length) return null;
  return { kind: "drafts", rows, note };
}

function readReview(clean: string[], footer: number): FeedbackTuiScreen | null {
  const top = lastIndexBefore(clean, footer, (l) => /^\s*Feedback drafts\s*$/.test(l));
  if (top < 0) return null;
  const fields: FeedbackField[] = [];
  const details: string[] = [];
  const notes: string[] = [];
  let sendSelected = false;
  let current: FeedbackField | null = null;
  let inDetails = false;
  for (const line of clean.slice(top + 1, footer)) {
    if (!line.trim()) continue;
    const f = FIELD_RE.exec(line);
    if (f) {
      inDetails = f[1] === "Details";
      if (inDetails) {
        current = null;
        continue;
      }
      current = { name: f[1]!, value: f[2]!.trim() };
      fields.push(current);
      continue;
    }
    const send = /^\s*([❯>])?\s*Send feedback\s*$/.exec(line);
    if (send) {
      sendSelected = Boolean(send[1]);
      inDetails = false;
      current = null;
      continue;
    }
    // The details are drawn behind a `│` bar, which `stripQuoteBar` may already have taken off:
    // while in the details, any deeper-indented row is one of them.
    if (inDetails && /^\s{6,}\S/.test(line)) {
      details.push(line.trim().replace(/^│\s?/, ""));
      continue;
    }
    // A deeper-indented row continues the field above (the title, the transcript note).
    if (current && /^\s{6,}\S/.test(line)) {
      current.value = current.value ? `${current.value} ${line.trim()}` : line.trim();
      continue;
    }
    inDetails = false;
    current = null;
    notes.push(line.trim());
  }
  if (!fields.length) return null;
  return { kind: "review", fields, details: details.join("\n"), notes: joinWrapped(notes), sendSelected };
}

/** Claude Code wraps a long note over rows; a row starting lowercase continues the one above. */
function joinWrapped(rows: string[]): string[] {
  const out: string[] = [];
  for (const r of rows) {
    if (out.length && /^[a-z(]/.test(r)) out[out.length - 1] += ` ${r}`;
    else out.push(r);
  }
  return out;
}

/** B358 (c): the screen without the /feedback screen's own numbered rows. Its history screen draws
 *  `❯ 1. This session only` (B149), which reads as a question to `ownScreenAsks`; that screen is
 *  his own command, so only a menu drawn beside it may still ask. */
export function withoutFeedbackRows(lines: string[], screen: FeedbackTuiScreen): string[] {
  if (screen.kind !== "history") return lines;
  const own = new Set(screen.options.map((o) => o.label));
  // an option row's label is never empty (optionRow): a row that is not one is kept
  return lines.filter((l) => !own.has(optionRow(stripQuoteBar(l ?? ""))?.label ?? ""));
}

function lastIndexBefore(lines: string[], end: number, test: (l: string) => boolean): number {
  for (let i = end - 1; i >= 0; i--) if (test(lines[i]!)) return i;
  return -1;
}

/** Move the caret from the row it is on to `targetPos` and press Enter - move and Enter as two
 *  writes, the s825 rule every TUI card here follows (`pluginSelectPlan`). */
export function feedbackSelectPlan(delta: number): AuqKeyStep[] {
  const key = delta >= 0 ? "\x1b[B" : "\x1b[A";
  const steps: AuqKeyStep[] = [];
  if (delta !== 0) steps.push({ keys: key.repeat(Math.abs(delta)), delayMs: 0 });
  steps.push({ keys: "\r", delayMs: steps.length ? 150 : 0 });
  return steps;
}

/** `d` on the row at `targetPos` - Claude Code's own discard. */
export function feedbackDiscardPlan(delta: number): AuqKeyStep[] {
  const key = delta >= 0 ? "\x1b[B" : "\x1b[A";
  const steps: AuqKeyStep[] = [];
  if (delta !== 0) steps.push({ keys: key.repeat(Math.abs(delta)), delayMs: 0 });
  steps.push({ keys: "d", delayMs: steps.length ? 150 : 0 });
  return steps;
}

/** The text of a new report, then Enter ("Enter to continue"). */
export function feedbackTypePlan(text: string): AuqKeyStep[] {
  return [
    { keys: text.replace(/\r?\n/g, " "), delayMs: 0 },
    { keys: "\r", delayMs: 150 },
  ];
}

const KEYS = { enter: "\r", discard: "d", esc: "\x1b", left: "\x1b[D" } as const;

/** Enter / d / Esc / ← on the screen as it stands. */
export function feedbackKeyPlan(key: keyof typeof KEYS): AuqKeyStep[] {
  return [{ keys: KEYS[key], delayMs: 0 }];
}
