// B183 (12): every copy confirms where it was asked.
//
// A copy made from a surface that closes as it acts (the Ctrl+K palette, a menu) has no button left
// to say "Copied". It calls `confirmCopied` after the clipboard took the text, and the pane it was
// about shows the "Copied" chip for ~1.2 s (components/pane/CopiedChip.tsx). With no pane in the
// copy (an agent's path), the active pane shows it - where his eyes go back to. Inline copy buttons
// keep their own B103 morph (lib/use-copied.ts) and never call this.

export const COPIED_EVENT = "lc-copied";
/** How long the chip stays (it leaves by itself). */
export const COPIED_CHIP_MS = 1200;

export interface CopiedDetail {
  /** The session the copy was about; absent: the active pane. */
  sessionId?: string;
}

export function confirmCopied(sessionId?: string): void {
  window.dispatchEvent(new CustomEvent<CopiedDetail>(COPIED_EVENT, { detail: { sessionId } }));
}
