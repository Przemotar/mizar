/**
 * T1718 (s829) — terminal-style inline autosuggest for the launcher composer.
 *
 * Claude Code's TUI (and every shell the user lives in) offers a greyed-out completion of what you
 * are typing, accepted with Tab. The launcher had a slash popover and an @-file popover but nothing
 * for ordinary prose, so re-sending a prompt you typed yesterday meant ArrowUp-ing through history
 * blind.
 *
 * The rules are deliberately narrow — a suggestion that fires when it should not is worse than none,
 * because it sits under the caret and invites a Tab that destroys what you were writing.
 */

/** Suggest only once there is something to go on; one character matches almost everything. */
export const MIN_PREFIX = 2;

export interface SuggestInput {
  /** Current composer text. */
  text: string;
  /** Caret offset in that text. */
  caret: number;
  /** Command history for this pane, OLDEST first (the store's own order). */
  history: readonly string[];
}

/**
 * The remainder to show after the caret, or null when nothing should be suggested.
 *
 * Fires only when every one of these holds:
 *  - the caret is at the very END of the text (a completion appended mid-string is nonsense);
 *  - the text is a single line and non-blank, at least MIN_PREFIX characters;
 *  - some history entry starts with the text (case-SENSITIVE — a case-insensitive match would
 *    complete `git` into `Git status` and change what the user typed) and is strictly longer;
 *  - that entry is itself single-line: a Tab that pastes a twelve-line prompt under the caret is
 *    not a completion, it is a surprise.
 *
 * The newest matching entry wins — the history store keeps oldest first, so the scan runs backwards.
 */
export function suggestCompletion({ text, caret, history }: SuggestInput): string | null {
  if (!text || caret !== text.length) return null;
  if (text.length < MIN_PREFIX) return null;
  if (text.includes("\n")) return null;
  if (!text.trim()) return null;

  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (!entry || entry.includes("\n")) continue;
    if (entry.length <= text.length) continue;
    if (entry.startsWith(text)) return entry.slice(text.length);
  }
  return null;
}

/**
 * Should the inline suggestion stand down? The two popovers own Tab while they are open, and the
 * ghost would render under their highlighted row. One place decides, so the composer cannot drift
 * into a state where both think they own the key.
 */
export function suggestionSuppressed(opts: {
  slashOpen: boolean;
  atOpen: boolean;
  historyNavigating: boolean;
}): boolean {
  return opts.slashOpen || opts.atOpen || opts.historyNavigating;
}
