// B411 stage 2b: what PtyLiveStatus' poll derives from one screen, as one plain object, so the
// differential test and the bench can hold two sources (the hidden xterm, the Rust model's frames)
// against each other. It runs the poll's buffer reads (`screen-read.ts`, the same functions the
// poll calls) and then every parser the poll calls, in the poll's order, on a settled frame. The
// side effects (stores, callbacks, change gates, the repaint nudge) are left out.

import { sweepRowAttrs, composerContent, extractStatusFromLines } from "@/lib/pty-activity";
import { extractLiveReplyAcross } from "@/lib/pty-reply";
import {
  parseAuqMenu,
  parseAuqMenuWithScrollback,
  withPendingTextFromScrollback,
  PENDING_TEXT_SCROLLBACK_ROWS,
  AUQ_SCROLLBACK_ROWS,
  parseResumeDialog,
  parseTrustDialog,
  parseMcpServerDialog,
  unreadableMenuFromScreen,
  menuFrameKey,
} from "@/lib/pty-auq";
import { parsePluginTui } from "@/lib/pty-plugin-tui";
import { parseFeedbackTui } from "@/lib/pty-feedback-tui";
import { parseUsageTui, usageReportLines, USAGE_SCROLLBACK_ROWS } from "@/lib/pty-usage-tui";
import { findPermissionMode } from "@/lib/cc-statusline";
import { parseCcQueue } from "@/lib/pty-queue";
import { parseUsageLimitBanner } from "@/lib/cc-usage-limit";
import { parseAgentsStrip } from "@/lib/pty-agents";
import { parseSessionSurvey } from "@/lib/pty-survey";
import { findScreenTurnDone } from "@/lib/screen-turn-done";
import { looksLikeMenuButUnparsed } from "@/components/terminal/PtyLiveStatus";
import type { ScreenLine, ScreenSource } from "@/lib/screen-buffer";
import { readViewport, readAbove, rowsAbove, styledRow, readScreenRows } from "@/lib/screen-read";

export interface ScreenVerdicts {
  lines: string[];
  dimRows: boolean[];
  mutedRows: boolean[];
  /** Every viewport row as the reply reader styles it (B43). */
  styled: string[];
  menuFrame: string;
  permissionMode: unknown;
  usageLimit: unknown;
  agents: unknown;
  composer: unknown;
  reply: string | null;
  survey: unknown;
  ccQueue: unknown;
  feedback: unknown;
  plugin: unknown;
  usage: unknown;
  menu: unknown;
  status: unknown;
  turnDone: string | null;
  /** B13: the driver's on-demand read. */
  reader: { lines: string[]; dimRows: boolean[] };
}

/** The verdict names, for a per-verdict tally. */
export const VERDICT_KEYS: (keyof ScreenVerdicts)[] = [
  "lines",
  "dimRows",
  "mutedRows",
  "styled",
  "menuFrame",
  "permissionMode",
  "usageLimit",
  "agents",
  "composer",
  "reply",
  "survey",
  "ccQueue",
  "feedback",
  "plugin",
  "usage",
  "menu",
  "status",
  "turnDone",
  "reader",
];

export function screenVerdicts(src: ScreenSource): ScreenVerdicts {
  const buf = src.buffer.active;
  const cellBuf = buf.getNullCell();
  const { lines, bufLines } = readViewport(src);
  const dimRows: boolean[] = [];
  const mutedRows: boolean[] = [];
  for (let i = 0; i < bufLines.length; i++) sweepRowAttrs(bufLines[i], lines[i]!, cellBuf, dimRows, mutedRows, i);
  const aboveLines: string[] = [];
  const aboveBuf: (ScreenLine | undefined)[] = [];
  const reply = extractLiveReplyAcross(
    lines,
    () => {
      readAbove(buf, USAGE_SCROLLBACK_ROWS, aboveLines, aboveBuf);
      return aboveLines;
    },
    (i) => {
      const row = i - aboveLines.length;
      const line = row < 0 ? aboveBuf[i] : bufLines[row];
      if (!line) return (row < 0 ? aboveLines[i] : lines[row]) ?? "";
      return styledRow(line, cellBuf);
    },
    src.cols,
  );
  const styled = bufLines.map((l, i) => (l ? styledRow(l, cellBuf) : lines[i]!));
  const feedback = parseFeedbackTui(lines);
  const plugin = feedback ? null : parsePluginTui(lines);
  const usage =
    !feedback && !plugin && parseUsageTui(lines)
      ? (() => {
          const above = rowsAbove(buf, USAGE_SCROLLBACK_ROWS);
          return parseUsageTui(usageReportLines([...above, ...lines], above.length));
        })()
      : null;
  const parsedMenu =
    (parseAuqMenu(lines, { mutedRows }) ?? parseAuqMenuWithScrollback(lines, rowsAbove(buf, AUQ_SCROLLBACK_ROWS))) ??
    parseTrustDialog(lines) ??
    parseMcpServerDialog(lines) ??
    parseResumeDialog(lines) ??
    (looksLikeMenuButUnparsed(lines) ? unreadableMenuFromScreen(lines) : null);
  const menu =
    parsedMenu && !parsedMenu.pendingText && !parsedMenu.source
      ? withPendingTextFromScrollback(parsedMenu, lines, rowsAbove(buf, PENDING_TEXT_SCROLLBACK_ROWS))
      : parsedMenu;
  const status = extractStatusFromLines(lines);
  return {
    lines,
    dimRows,
    mutedRows,
    styled,
    menuFrame: menuFrameKey(lines),
    permissionMode: findPermissionMode(lines),
    usageLimit: parseUsageLimitBanner(lines),
    agents: parseAgentsStrip(lines),
    composer: composerContent(lines, dimRows),
    reply,
    survey: parseSessionSurvey(lines),
    ccQueue: parseCcQueue(lines),
    feedback,
    plugin,
    usage,
    menu,
    status,
    turnDone: status ? null : findScreenTurnDone(lines),
    reader: readScreenRows(src, cellBuf),
  };
}
