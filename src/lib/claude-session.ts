// T320 Phase 3: Session UUID generator + state helpers.

import type { CompactCardData } from "./compact-card";
import type { TurnHooks } from "./turn-hooks";

export interface ToolResultData {
  content: string | unknown[];
  isError: boolean;
  /** T1746 item 13 (s832): the OUTER transcript record's `toolUseResult` object. Claude Code puts
   *  things there that the tool_result block itself does not carry — `bashEditDiff` (the files a
   *  Bash command edited), `structuredPatch`, `timedOutAfterMs` — and nothing in the launcher read
   *  it, so a Bash edit the terminal rendered as "Updated <file> (+1 -4)" was invisible here. */
  meta?: Record<string, unknown>;
  /** B585 review (1): when the result's record was written (epoch ms); absent = unknown. A
   *  synchronous subagent's row stops its clock here. */
  atMs?: number;
}

export type RenderedBlock =
  | { type: "text"; text: string }
  // T569 #2 session 226: `skillBody` holds the injected SKILL.md body for a Skill tool_use,
  // captured from the user-message that follows "Launching skill: X". Rendered compactly
  // (chip + preview), NOT inline as a full message.
  | { type: "tool_use"; toolUseId: string; toolName: string; input: Record<string, unknown>; result?: ToolResultData; skillBody?: string }
  // B69: `durationMs` = the record's `thinkingDurationMs` (Claude Code 2.1.287+); absent = unknown.
  | { type: "thinking"; thinking: string; durationMs?: number }
  // T1746 item 9 (s832): an image the transcript carries, either as inline base64 (`dataUrl`) or
  // as a path into Claude Code's image cache (`path`). See lib/image-record.ts.
  | { type: "image"; dataUrl: string | null; path: string | null; caption: string }
  // s836 point 12 (owner): a long paste travels as a snippet FILE and renders as its content -
  // "Pasted text · N lines", folded, click to expand. The path is transport, never text.
  // T1779 (s847): the same block, second transport - Claude Code folds a long composer input into
  // `<pasted_content id="…">…</pasted_content id="…">` and the body arrives INLINE, with no file
  // to read. Exactly one of `path` / `text` is set.
  | { type: "pasted"; path?: string; text?: string }
  // s836 point M: `title` = the tooltip (a full path the line itself must not carry). System
  // notes are one muted line OUTSIDE any bubble - they are the launcher talking, not the operator.
  // B526: a done line carries the turn's end hooks ("· 2 hooks", folded).
  | { type: "system"; text: string; title?: string; hooks?: TurnHooks }  // system init/retry notifications
  // s839 obs 15b: `/compact`'s result block - the Compacted line, the files CC re-read and the
  // summary it wrote - assembled from several transcript records (see lib/compact-card.ts).
  | { type: "compact"; data: CompactCardData };

/** A content block as Claude Code writes it, before it is read: every field may be missing, and a
 *  block of a kind nobody knows yet carries others. */
export interface RawContentBlock {
  type?: string;
  id?: string;
  name?: string;
  text?: string;
  thinking?: string;
  signature?: unknown;
  input?: unknown;
  content?: unknown;
  [field: string]: unknown;
}

export interface RenderedMessage {
  id: string;
  role: "user" | "assistant" | "system";
  contentBlocks: RenderedBlock[];
  timestamp: number;
  finalized: boolean;  // false during token-level streaming, true post AssistantEvent
  /** s797, `user` role only: set when the turn was NOT typed by the operator (injected context,
   *  a task notification, a command expansion). Null/absent = he actually wrote it. Carries the
   *  badge text; the classifier lives in `lib/user-turn-origin`. */
  originLabel?: string | null;
  /** T1790, painted bubbles only: this bubble has already absorbed ITS transcript row. One send,
   *  one row — so the next row carrying the same words belongs to the next bubble, not this one. */
  echoClaimed?: boolean;
  /** T1875, painted bubbles only: `queued` = sent while a turn ran and still in Claude Code's own
   *  queue (drawn in the tray above the composer, not in the conversation); `inserted` = it went
   *  into the running turn at a pause, and sits in the conversation where it entered; `dequeued` =
   *  B573 (d): Claude Code took it as its next turn, its own row not written yet (out of the tray,
   *  drawn after the finishing turn's last records). */
  midTurn?: "queued" | "inserted" | "dequeued";
  /** B621: an `inserted` message the model never answered before his Stop - its words went back to the box. */
  unreadAtStop?: boolean;
  /** B622: an assistant record of a request Claude Code gave up on - what its end lets him do. */
  apiError?: import("@/lib/api-error-record").ApiErrorInfo;
  /** B45, painted bubbles only: the paths the composer appended to the payload. Claude Code's
   *  queue records carry them; the bubble's words do not. */
  attachmentPaths?: string[];
  /** B282, rows the stream drew for another agent's message (a cross-session wrapper or a
   *  subagent's envelope): which of its two records drew it, and whether the other one has been
   *  paired with it since (each pair at most once, so a real repeat is a second card). */
  peerPair?: { via: "enqueue" | "peer"; claimed: boolean };
  /** B324, set where the list is drawn (settleInterruptRows): this "[Request interrupted by user
   *  for tool use]" row follows a call stopped while it ran - he declined nothing. */
  stoppedCall?: boolean;
}
