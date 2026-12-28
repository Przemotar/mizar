// Driving a menu from the card: the keys, own-text and chat-exit rows, the step plan, the refresh rule.
// B83: split out of `lib/pty-auq.ts`; import from `@/lib/pty-auq`.

import type { AuqMenu } from "./types";

/** Keystrokes to move the caret by `delta` rows then act (Enter). `delta` = target position −
 *  CURRENT caret position (the parsed `selected` option), so a click lands on the RIGHT option no
 *  matter where the focus frame currently sits (s256: clicks were toggling the focused row, not the
 *  clicked one). Positive → arrow-down, negative → arrow-up. Enter selects (single) / toggles (multi).
 *  s825 sweep: the toggle half is CORRECT — after two such clicks the TUI buffer showed `[✔]` on
 *  both Apple and Cherry. What lost the second selection was the CONFIRM write (`auqSubmitPlan`). */
export function auqSelectKeys(delta: number): string {
  const key = delta >= 0 ? "\x1b[B" : "\x1b[A"; // CSI cursor-down / cursor-up
  return key.repeat(Math.abs(delta)) + "\r";
}

/** A free-text AUQ option ("Type something." / "Other — …") opens a TUI text field rather than
 *  selecting a preset — the GUI must collect typed text instead of just sending Enter. */
export function isFreeTextOption(label: string): boolean {
  // identity-check: allow polish-word — Claude Code's TUI prints its own option labels in the
  // operator's locale, so this matches what the TERMINAL draws, not anything this app writes.
  // Its whole label, never an answer of Claude's that begins alike ("Other database").
  return /type something|^other\s*(?:[.:…]|[-–—].*)?$|^wpisz\b.{0,24}$/i.test(label.trim());
}

/** "Chat about this" is a special EXIT option — selecting it bails out of the AUQ entirely:
 *  claude resumes the turn in chat with NO Submit/Review confirmation screen. The GUI must
 *  recognize it so it (a) labels it as an exit rather than a normal choice, and (b) does NOT wait
 *  for a Submit confirmation that will never come — the menu simply clears as claude resumes
 *  (s256 #14c). Driving is the same caret-move + Enter as any option; only the GUI semantics differ. */
/** The exit row's label, as Claude Code writes it (T1777 appends it to a payload-built card). */
export const CHAT_EXIT_LABEL = "Chat about this";

/**
 * T1777 (owner s847 08:38) — the card that goes on screen always ends with the exit row.
 *
 * Claude Code offers `Chat about this` on every AskUserQuestion and no payload carries it, so a
 * card built from the payload had no exit at all — which is what his screenshot showed, because
 * the screen parse that used to supply that row broke on the preview panel. Appended LAST (where
 * the TUI draws it) and only when it is not already there: a merged card gets the row from the
 * buffer, in the operator's own locale, and a second one would mis-aim every index after it.
 *
 * Applied where the CARD is assembled, never inside the payload parser: `auqMenusFromToolUse` must
 * keep answering "what did the model ask", which is what its own callers and tests read.
 */
export function withChatExitRow(menu: AuqMenu): AuqMenu {
  if (menu.source) return menu; // not an AskUserQuestion at all (resume / trust dialog)
  if (menu.options.some((o) => isChatExitOption(o.label))) return menu;
  // 2.1.339+ has no such row (its own-text row reads "Type something else"): Esc is the way out
  if (menu.noChatRow || menu.buttonRow) return menu; // B883: his typed answer replaces that label
  if (menu.options.some((o) => /^type something else\b/i.test(o.label))) return menu;
  // B585 (2) (QA C09, 2.1.329): the review step offers Submit answers / Cancel and nothing else.
  if (menu.review?.length || menu.options.some((o) => /^submit answers\b/i.test(o.label))) return menu;
  return {
    ...menu,
    options: [
      ...menu.options,
      { index: menu.options.length + 1, label: CHAT_EXIT_LABEL, selected: false },
    ],
  };
}

export function isChatExitOption(label: string): boolean {
  // identity-check: allow polish-word — same reason as isFreeTextOption: a localised TUI label.
  return /chat about this|porozmawiaj|rozmawiaj o tym/i.test(label);
}

/** s825-fix2 C2 — one step of a driving plan: bytes to write, and how long to wait BEFORE writing
 *  them. A plan exists because the two broken AUQ paths both sent a navigation key and Enter in ONE
 *  write: the TUI reads those bytes in a single read and can act on the Enter before it has
 *  repainted on the new target, so the Enter lands back on the row the caret was on. Same class as
 *  the app-driver gotcha "the slash popover eats Enter — send it separately". */
export interface AuqKeyStep {
  keys: string;
  /** wait this long BEFORE writing `keys` (lets the TUI repaint). */
  delayMs: number;
}

/** s825-fix2 C2: drive an AUQ key PLAN - each step is its own PTY write, with a repaint gap before
 *  it. A navigation key and its Enter in ONE write reached the TUI as one read and the Enter acted
 *  on the pre-move screen (the s825 sweep lost a checked option and a whole free-text answer).
 *  s836: moved here from StreamView so the AskUserQuestion modal drives plans the same way. */
export async function runAuqPlan(
  sessionId: string,
  plan: AuqKeyStep[],
  send: (sessionId: string, keys: string) => Promise<unknown>,
): Promise<void> {
  for (const step of plan) {
    if (step.delayMs > 0) await new Promise((r) => setTimeout(r, step.delayMs));
    await send(sessionId, step.keys);
  }
}

/**
 * B55 (owner report 2026-10-05 06:56): a subagent's permission prompt stood in the terminal for
 * minutes and the pane showed no card. The screen poller handed a menu on only when its key
 * CHANGED, so a card the lifecycle had cleared (a `turn-result` clears a card with no question id,
 * and a permission prompt has none) never came back while the very same prompt kept waiting. A
 * menu still on screen is now handed on again once a second, and the key carries the permission's
 * command, reason and countdown - two prompts are two cards, and the countdown ticks.
 */
export const MENU_REFRESH_MS = 1000;

/** What makes two frames of a menu the same card. */
export function menuScreenKey(menu: AuqMenu): string {
  const rows = menu.options
    .map((o) => `${o.selected ? ">" : ""}${o.checked === true ? "x" : o.checked === false ? "o" : ""}${o.label}`)
    .join("|");
  const p = menu.permission;
  return `${menu.header}|${rows}|${p ? `${p.command}|${p.reason}|${p.autoDeny ?? ""}` : ""}`;
}

/** Hand the menu on screen to the pane: when it changed, or again once `MENU_REFRESH_MS` passed. */
export function shouldHandOnMenu(key: string, lastKey: string, now: number, lastSentAt: number): boolean {
  return key !== lastKey || now - lastSentAt >= MENU_REFRESH_MS;
}
