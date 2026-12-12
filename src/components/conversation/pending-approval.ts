// B250 A4: the text of the permission card the pane shows right now (its question and the rows it
// draws), so the action row of the call it asks about reads "Waiting for approval: create long.txt"
// instead of the done form. Null = no permission card is up in this pane.

import { createContext } from "react";
import type { AuqMenu } from "@/lib/pty-auq";
import type { RenderedMessage } from "@/lib/claude-session";
import { baseName, type ToolBlock } from "@/lib/conversation-new";
import { writesShownBy } from "@/lib/pty-auq/permission-witness-tools";
import { finishedBackgroundDispatches, isAsyncLaunchAck } from "@/lib/subagent-list";

export const PendingApprovalContext = createContext<string | null>(null);
/** B618: the tool_use id of the call the permission prompt asks about, when Claude Code named it
 *  (Mizar's mod); null = only the card's text identifies it. */
export const PendingApprovalCallContext = createContext<string | null>(null);

/**
 * B856a (QA run on 2.1.332, C07 / C09): where the question an AskUserQuestion row asks stands. Its
 * tool_result reaches the transcript only when the turn ends, while Claude Code already shows
 * "Answered Claude's questions" the moment the card goes; the row must not keep saying "waiting
 * for your answer - the question is in the card below" with no card below. Null = the pane does
 * not know (a replayed session, a test): the row keeps its waiting line.
 */
export interface QuestionWait {
  /** a question card is on screen now */
  cardUp: boolean;
  /** the tool_use id of the question the screen took its card away from (answered there) while
   *  its tool_result has not landed yet */
  answeredId: string | null;
}

export const QuestionWaitContext = createContext<QuestionWait | null>(null);

export function questionWait(s: { menu: AuqMenu | null; held: AuqMenu | null; pendingId: string | null }): QuestionWait {
  const cardUp = Boolean(s.menu && !s.menu.source);
  // The lifecycle keeps the id armed until the tool_result answers it; with no card on screen or
  // held for it, the screen already took the question away (auq-lifecycle, buffer-menu null / B763).
  const answeredId = !s.menu && !s.held && s.pendingId && s.pendingId !== "pending" ? s.pendingId : null;
  return { cardUp, answeredId };
}

export function permissionCardText(menu: AuqMenu | null | undefined): string | null {
  if (!menu || menu.source !== "permission") return null;
  const p = menu.permission;
  return [menu.header, p?.tool, p?.command, p?.description].filter(Boolean).join("\n") || null;
}

/** B250 A13: the whole file a Write permission card asks to create, from the transcript. */
export interface PendingWriteFile {
  /** The card's title for it, as Claude Code's own title row reads with the file name: "Create file long.txt". */
  title: string;
  /** The file's name (the card's command row when only that is on screen). */
  name: string;
  /** Every row, numbered the way Claude Code numbers its excerpt (`  1 row 1`). */
  text: string;
  /** How many rows the file has. */
  lineCount: number;
}

/** A Write prompt: Claude Code titles it "Create file" (2.1.303) and asks "Do you want to create x?". */
const WRITE_CARD_RE = /\b(?:create|write|overwrite)\b/i;

/**
 * B250 A13 (QA run C04): a Write prompt for a 120-line file leaves only its last rows on Claude
 * Code's screen (the title and the top rule scroll off), so the card showed rows 114-120 and no
 * title: he approved a file after seeing 7 of its lines. The transcript already holds the pending
 * call with its whole `content`; this finds it - the newest Write with no result that the card on
 * screen is about (same match as the "Waiting for approval" row, A4). Null = no permission card,
 * not a Write card, or no matching call in the transcript (the card keeps the screen's excerpt).
 */
export function pendingWriteFile(
  menu: AuqMenu | null | undefined,
  messages: readonly RenderedMessage[],
): PendingWriteFile | null {
  const cardText = permissionCardText(menu);
  if (!cardText || !menu) return null;
  const tool = menu.permission?.tool ?? "";
  if (tool ? !WRITE_CARD_RE.test(tool) : !WRITE_CARD_RE.test(menu.header ?? "")) return null;
  // B585 review (6): never a guess - of the unanswered Writes, the ONE the screen proves is this
  // card's (the exact path it names, every visible row of the file); none or several = the screen.
  // Second review (C): only this turn's calls (after his last message), and the witness's guards -
  // the title on screen (writesShownBy) and no subagent running.
  let turnStart = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === "user") {
      turnStart = i + 1;
      break;
    }
  }
  const finished = finishedBackgroundDispatches(messages as RenderedMessage[]);
  const subagentOut = messages.some((m) =>
    m.contentBlocks.some((b) => {
      if (b.type !== "tool_use" || (b.toolName !== "Agent" && b.toolName !== "Task")) return false;
      const block = b as ToolBlock;
      if (!block.result) return true;
      return isAsyncLaunchAck(block.result.content) && !finished.has(block.toolUseId);
    }),
  );
  if (subagentOut) return null;
  const pending: Array<{ use: string; path: string; content: string }> = [];
  for (const m of messages.slice(turnStart)) {
    for (const b of m.contentBlocks) {
      if (b.type !== "tool_use" || b.toolName !== "Write") continue;
      const block = b as ToolBlock;
      if (block.result) continue;
      const content = typeof block.input?.content === "string" ? block.input.content : null;
      const path = typeof block.input?.file_path === "string" ? block.input.file_path : "";
      if (content !== null && path) pending.push({ use: path, path, content });
    }
  }
  const proven = pending.filter((p) => writesShownBy(menu, [p]).length === 1);
  if (proven.length !== 1) return null;
  const { path, content } = proven[0]!;
  return writeFileCard(tool || "Create file", path, content);
}

/** A Write's file as the card shows it: titled, every row numbered the way Claude Code numbers its excerpt. */
function writeFileCard(title: string, path: string, content: string): PendingWriteFile {
  const rows = content.split("\n");
  if (rows.length > 1 && rows[rows.length - 1] === "") rows.pop();
  const width = String(rows.length).length;
  const name = baseName(path);
  return {
    title: `${title} ${name}`,
    name,
    text: rows.map((r, n) => `${String(n + 1).padStart(width)} ${r}`).join("\n"),
    lineCount: rows.length,
  };
}

/** B618: the call a permission prompt asks about, as Claude Code itself named it to Mizar's mod
 *  (classic.PermissionRequest): the tool, its input and its tool_use id. */
export interface ModPermission {
  tool: string;
  input: unknown;
  useId?: string;
  at: number;
}

/**
 * B618 (his pick 2026-11-25): the Write a permission card asks about, from the prompt itself - no
 * proof by the screen or the transcript needed, Claude Code said which call it is. Null = no
 * permission card up, no mod word, or not a Write (the transcript / screen witnesses stay).
 */
export function modWriteFile(menu: AuqMenu | null | undefined, mod: ModPermission | null | undefined): PendingWriteFile | null {
  if (!mod || mod.tool !== "Write" || !permissionCardText(menu) || !menu) return null;
  const input = mod.input as { file_path?: unknown; content?: unknown } | null;
  if (typeof input?.file_path !== "string" || typeof input.content !== "string") return null;
  return writeFileCard(menu.permission?.tool || "Create file", input.file_path, input.content);
}

/** B250 A13: how many rows a long file shows before "Show all N lines". */
export const PENDING_FILE_PREVIEW_ROWS = 12;
