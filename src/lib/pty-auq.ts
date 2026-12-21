// T617 M3: parse claude's AskUserQuestion TUI menu from the hidden-xterm.js buffer.
//
// Interactive claude renders AUQ as a TUI menu (0 tool_use in the transcript), so the custom UI
// is blind to it → "looks hung". We read the menu from the buffer (captured shape, s256):
//
//   ←  [ ] Session start  [ ] Outreach  [ ] Training  √ Submit  →  ← multi-question tab bar
//   Where do we actually start this session? (…)                 ← question header
//   > 1. Quick fix: two lint warnings (Recommended)              ← '>' = highlighted option
//        2 messages, ~2 min together. …                          ← indented description
//     2. Project retro checkpoint
//     …
//   Enter to select · Tab/Arrow keys to navigate · Esc to cancel ← footer (required marker)
//
// B83: the parser lives in lib/pty-auq/ (screen-text, types, menu-screen, permission, dialogs, driving,
// tool-use); this file re-exports what its importers use (B269: the rest is reached through lib/pty-auq/*).
export type { AuqMenu } from "./pty-auq/types";
export { STARTUP_DIALOG_SOURCES } from "./pty-auq/types";
export { heldQuestionFromScreen, unreadableMenuFromScreen, optionRow, splitPreviewPanel, menuFrameKey, parsePendingAssistantText, parseAuqMenu, parseReviewAnswers, AUQ_SCROLLBACK_ROWS, parseAuqMenuWithScrollback, PENDING_TEXT_SCROLLBACK_ROWS, withPendingTextFromScrollback } from "./pty-auq/menu-screen";
export { excerptAbove, isFileExcerpt, stripQuoteBar } from "./pty-auq/screen-text";
export { parseResumeDialog, parseTrustDialog, parseMcpServerDialog, parseSubagentScopeConfirm } from "./pty-auq/dialogs";
export { auqSelectKeys, isFreeTextOption, withChatExitRow, isChatExitOption, runAuqPlan, MENU_REFRESH_MS, menuScreenKey, shouldHandOnMenu } from "./pty-auq/driving";
export type { AuqKeyStep } from "./pty-auq/driving";
export { auqMenuFromToolUse, auqToolUsePayloadError, auqMenusFromToolUse, sameOptionLabel, mergeAuqMenus } from "./pty-auq/tool-use";
