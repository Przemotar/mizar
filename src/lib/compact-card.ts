// s839 obs 15b (owner, 18:02) — the block Claude Code prints once `/compact` finishes.
//
// MEASURED on a live 2.1.272 session (the capture behind `tui-fixtures/compact-done.txt` and the
// transcript records in `tests/fixtures/compact-records.jsonl`), the terminal draws:
//
//   ⎿  Compacted (ctrl+o to see full summary)
//   ⎿  Read poem.txt (286 lines)
//   ⎿  Read a.txt (2 lines)
//
// and the transcript carries the same event in three record shapes:
//
//   system/compact_boundary   {content:"Conversation compacted", compactMetadata:{trigger,
//                              preTokens, postTokens, durationMs, …}}
//   user isCompactSummary     the summary text itself, as message.content
//   attachment type:"file"    one per re-read file: {displayPath, filename, content.file.numLines}
//
// So the launcher does not need `ctrl+o`: the summary it points at is in the transcript, and the
// card can offer it directly. These helpers are the pure half — one record in, one row out — so the
// shapes can be tested against real payloads instead of against a screenshot someone described.

/** One file row under the `Compacted` line. */
export interface CompactFileRow {
  /** the path as CC prints it (its own `displayPath`, which is already relative where it can be). */
  path: string;
  /** how many lines it re-read, or null when the record carried no count (never 0 — build.md 12). */
  lines: number | null;
  /**
   * `read` — CC pulled the file's contents back into context (`Read <path> (N lines)`).
   * `referenced` — it was read before the summary but is too large to re-include, so CC only notes
   * that it exists (`Referenced file <path>`). MEASURED shape: an `attachment` of type
   * `compact_file_reference` carrying just {filename, displayPath} — no count, and printing one
   * would be an invention.
   */
  kind: "read" | "referenced";
}

/** What the post-compact card renders. */
export interface CompactCardData {
  /** CC's own boundary line, e.g. "Conversation compacted". */
  label: string;
  /** manual (`/compact`) or automatic (context full) — CC's own word, or null. */
  trigger: string | null;
  /** context tokens before and after, when CC reported them. */
  preTokens: number | null;
  postTokens: number | null;
  /** the files CC re-read to rebuild context, in the order it re-read them. */
  files: CompactFileRow[];
  /** the summary CC wrote, from the transcript — what `ctrl+o` would show in the terminal. */
  summary: string | null;
}

import type { RenderedMessage } from "./claude-session";

type Rec = Record<string, unknown>;

const obj = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

/** Is this the record that opens the card? */
export function isCompactBoundary(record: unknown): boolean {
  const r = obj(record);
  return r?.type === "system" && r?.subtype === "compact_boundary";
}

/** The card's opening state, from the boundary record. */
export function compactCardFromBoundary(record: unknown): CompactCardData {
  const r = obj(record) ?? {};
  const meta = obj(r.compactMetadata) ?? {};
  return {
    label: str(r.content) ?? "Conversation compacted",
    trigger: str(meta.trigger),
    preTokens: num(meta.preTokens),
    postTokens: num(meta.postTokens),
    files: [],
    summary: null,
  };
}

/**
 * A re-read file row, or null when the record is not one.
 *
 * Note what is NOT required: the file's content. The Rust side forwards only the path and the line
 * count precisely because the body of every re-read file would otherwise cross the IPC channel for
 * a row that prints neither.
 */
export function compactFileRow(record: unknown): CompactFileRow | null {
  const r = obj(record);
  if (r?.type !== "attachment") return null;
  const att = obj(r.attachment);
  const kind = att?.type === "file" ? "read" : att?.type === "compact_file_reference" ? "referenced" : null;
  if (!kind) return null;
  const path = str(att!.displayPath) ?? str(att!.filename);
  if (!path) return null;
  const nested = obj(obj(att!.content)?.file);
  return { path, lines: num(att!.numLines) ?? num(nested?.numLines), kind };
}

/**
 * The summary text CC wrote, from the record it writes it into.
 *
 * `isCompactSummary` is the discriminator; the record is a `user` row only because that is where CC
 * puts the text it feeds back to the model, and rendering it as one would put a wall of summary in
 * the transcript under the operator's name. It belongs to the card.
 */
export function compactSummaryText(record: unknown): string | null {
  const r = obj(record);
  if (r?.type !== "user" || r.isCompactSummary !== true) return null;
  const content = obj(r.message)?.content;
  if (typeof content === "string") return content.trim() || null;
  if (Array.isArray(content)) {
    const text = content
      .map((b) => (obj(b)?.type === "text" ? str(obj(b)?.text) : null))
      .filter((t): t is string => t !== null)
      .join("\n")
      .trim();
    return text || null;
  }
  return null;
}

/**
 * B250 B13 (QA run C40, CC 2.1.303): Claude Code now also writes its terminal line
 * `Compacted (ctrl+o to see full summary)` as a local command's answer. The card already says the
 * conversation was compacted and offers the summary itself, and `ctrl+o` does nothing in the pane,
 * so the row folds into the card. True for that line only (any spacing, any case).
 */
export function isCompactedStdout(text: string): boolean {
  return /^Compacted\b[^\n]*\bctrl\+o\b[^\n]*$/i.test(text.trim());
}

/** B250 B13: Claude Code's own spinner text while `/compact` runs (`✽ Compacting conversation… (1s)`). */
export const COMPACTING_LABEL = "Compacting conversation";

/** B250 B13: is this message his `/compact` (with or without instructions after it)? */
export function isCompactCommand(text: string): boolean {
  return /^\/compact(?:\s|$)/.test(text.trim());
}

/**
 * B250 B13 (QA run C40): is a `/compact` he sent still running? The newest of (his `/compact`, the
 * compact card, any other message of his) decides: the command with no card after it is pending.
 * The pane then names the compaction (Claude Code's own words) instead of a model turn's verb.
 */
export function compactPending(messages: readonly RenderedMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.contentBlocks.some((b) => b.type === "compact")) return false;
    if (m.role !== "user") continue;
    const text = m.contentBlocks.find((b) => b.type === "text");
    if (!text || text.type !== "text") continue;
    if (isCompactCommand(text.text)) return true;
    // his next message ends it; Claude Code's own rows (`<local-command-…>`) do not
    if (!text.text.trimStart().startsWith("<")) return false;
  }
  return false;
}
