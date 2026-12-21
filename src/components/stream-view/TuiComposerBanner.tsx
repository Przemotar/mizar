// T1825: the pinned row that shows unsent text sitting in claude's OWN terminal input (s813,
// T1813), with its Send / To input / Copy / Clear actions. Moved out of StreamView.tsx unchanged.

import { moveInputLineToBox, ptyAutoWrite, ptyClearInputLine, stashInputLine, wholeOnScreen } from "@/lib/pty-auto-write";
import { useCopied } from "@/lib/use-copied";
import { CopySwap } from "../ui/CopySwap";
import { PRODUCT } from "@/lib/product";
import { formatShortcut } from "@/lib/platform-keys";

export function TuiComposerBanner({
  tuiComposer,
  cut,
  sessionId,
  unsentInInput,
  onDismiss,
}: {
  tuiComposer: string;
  /** B891: `tuiComposer` is only the first paragraph of what the line holds. */
  cut: boolean;
  sessionId: string | undefined;
  unsentInInput: boolean;
  /** The text left claude's input line (sent, moved or cleared). */
  onDismiss: () => void;
}) {
  const composerCopy = useCopied(); // B183 (12): its Copy says "Copied" (the B103 morph)
  const whole = wholeOnScreen(tuiComposer, cut);
  return (
    <div
      data-testid="tui-composer-banner"
      style={{
        margin: "6px 0",
        padding: "6px 10px",
        borderRadius: 6,
        border: "1px solid var(--notice-border-soft)",
        background: "var(--notice-bg)",
        fontSize: 12,
        color: "var(--fg-secondary)",
        display: "flex",
        alignItems: "center",
        gap: 8,
      }}
    >
      <span style={{ flexShrink: 0 }}>✎ Unsent text in Claude Code's input line:</span>
      <code
        style={{
          flex: 1,
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          fontFamily: "var(--font-mono)",
          color: "var(--fg-primary)",
        }}
        title={cut ? `${tuiComposer} … (more paragraphs in Claude Code's input line)` : tuiComposer}
      >
        {cut ? `${tuiComposer} …` : tuiComposer}
      </code>
      {/* T1813: the text is HIS message that never got submitted - one click sends it (one
          Enter; with the backslash gone the CR submits what is already in the line). */}
      {sessionId && unsentInInput && (
        <button
          type="button"
          data-testid="tui-composer-send"
          title="This is your message - it was typed into Claude Code's input line but not submitted. Send it now (one Enter)."
          onClick={() => {
            void ptyAutoWrite(sessionId, "\r", "composer-send").catch((err) =>
              console.warn("composer send failed", err),
            );
            onDismiss();
          }}
          style={{ flexShrink: 0, padding: "2px 8px", borderRadius: 4, border: "1px solid var(--accent-hover)", background: "transparent", color: "var(--fg-primary)", cursor: "pointer", fontSize: 11 }}
        >
          Send
        </button>
      )}
      {/* s813 (user: "shouldn't it move this into the input box?"): the primary action moves
          the stranded text INTO the launcher's own input box AND clears claude's TUI composer
          (one Ctrl+C) so the same text can't get typed twice. This is the seam that reconciles
          the two composers the user was hitting. */}
      {sessionId && whole && (
        <button
          type="button"
          data-testid="tui-composer-move"
          title={`Move this text into ${PRODUCT}'s input box and clear Claude Code's input line (${formatShortcut("Control+U")} - it never interrupts a turn)`}
          onClick={() => {
            if (moveInputLineToBox(sessionId, tuiComposer)) onDismiss();
          }}
          style={{ flexShrink: 0, padding: "2px 8px", borderRadius: 4, border: "1px solid var(--accent-hover)", background: "transparent", color: "var(--fg-primary)", cursor: "pointer", fontSize: 11 }}
        >
          To input →
        </button>
      )}
      {sessionId && !whole && (
        <button
          type="button"
          data-testid="tui-composer-stash"
          title="Claude Code keeps the whole text and puts it back in its input line after your next message"
          onClick={() => {
            void stashInputLine(sessionId).catch((err) => console.warn("input stash failed", err));
            onDismiss();
          }}
          style={{ flexShrink: 0, padding: "2px 8px", borderRadius: 4, border: "1px solid var(--accent-hover)", background: "transparent", color: "var(--fg-primary)", cursor: "pointer", fontSize: 11 }}
        >
          Set it aside for now
        </button>
      )}
      {!cut && <button
        type="button"
        data-testid="tui-composer-copy"
        onClick={() => {
          void navigator.clipboard
            .writeText(tuiComposer)
            .then(composerCopy.flash)
            .catch((err) => console.warn("composer copy failed", err));
        }}
        style={{ flexShrink: 0, padding: "2px 8px", borderRadius: 4, border: "1px solid var(--border)", background: "transparent", color: "var(--fg-primary)", cursor: "pointer", fontSize: 11 }}
      >
        <CopySwap copied={composerCopy.copied} swapClass={composerCopy.swapClass} />
      </button>}
      {sessionId && (
        <button
          type="button"
          data-testid="tui-composer-clear"
          title={`Clear Claude Code's input line (${formatShortcut("Control+U")} - clears the line, never interrupts a running turn)`}
          onClick={() => {
            void ptyClearInputLine(sessionId, "composer-clear", cut ? tuiComposer.padEnd(4096) : tuiComposer).catch((err) =>
              console.warn("composer clear failed", err),
            );
            onDismiss();
          }}
          style={{ flexShrink: 0, padding: "2px 8px", borderRadius: 4, border: "1px solid var(--border)", background: "transparent", color: "var(--fg-primary)", cursor: "pointer", fontSize: 11 }}
        >
          Clear
        </button>
      )}
    </div>
  );
}
