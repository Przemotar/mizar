// Unsent text in Claude Code's own input line: a message sent from here would be glued to it. Send it, take it into the
// message box, copy it or clear it.
import { PencilLine } from "lucide-react";
import { moveInputLineToBox, ptyAutoWrite, ptyClearInputLine, stashInputLine, wholeOnScreen } from "@/lib/pty-auto-write";
import { formatShortcut } from "@/lib/platform-keys";
import { PRODUCT } from "@/lib/product";
import { useCopied } from "@/lib/use-copied";
import { CopySwap } from "../ui/CopySwap";
import { Note, NoteButton } from "../ui/Note";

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
  const copy = useCopied();
  const whole = wholeOnScreen(tuiComposer, cut);
  const clear = formatShortcut("Control+U");
  const failed = (what: string) => (e: unknown) => console.warn(`${what} failed`, e);
  return (
    <Note
      tone="warn"
      icon={<PencilLine size={13} aria-hidden />}
      data-testid="tui-composer-banner"
      acts={
        <>
          {sessionId && unsentInInput && (
            <NoteButton data-testid="tui-composer-send" title="Your message was typed into Claude Code's input line but not submitted. Send it now (one Enter)."
              onClick={() => {
                void ptyAutoWrite(sessionId, "\r", "composer-send").catch(failed("composer send"));
                onDismiss();
              }}>
              Send
            </NoteButton>
          )}
          {sessionId && whole && (
            <NoteButton data-testid="tui-composer-move" title={`Move this text into ${PRODUCT}'s input box and clear Claude Code's input line (${clear} - it never interrupts a turn)`}
              onClick={() => moveInputLineToBox(sessionId, tuiComposer) && onDismiss()}>
              Move to my box
            </NoteButton>
          )}
          {sessionId && !whole && (
            <NoteButton data-testid="tui-composer-stash" title="Claude Code keeps the whole text and puts it back in its input line after your next message"
              onClick={() => {
                void stashInputLine(sessionId).catch(failed("input stash"));
                onDismiss();
              }}>
              Set it aside for now
            </NoteButton>
          )}
          {!cut && (
            <NoteButton data-testid="tui-composer-copy" onClick={() => void navigator.clipboard.writeText(tuiComposer).then(copy.flash).catch(failed("composer copy"))}>
              <CopySwap copied={copy.copied} swapClass={copy.swapClass} />
            </NoteButton>
          )}
          {sessionId && (
            <NoteButton data-testid="tui-composer-clear" title={`Clear Claude Code's input line (${clear} - clears the line, never interrupts a running turn)`}
              onClick={() => {
                void ptyClearInputLine(sessionId, "composer-clear", cut ? tuiComposer.padEnd(4096) : tuiComposer).catch(failed("composer clear"));
                onDismiss();
              }}>
              Clear
            </NoteButton>
          )}
        </>
      }
    >
      <span className="cut" title={cut ? `${tuiComposer} … (more paragraphs in Claude Code's input line)` : tuiComposer}>
        Unsent text in Claude Code's input line: <code>{cut ? `${tuiComposer} …` : tuiComposer}</code>
      </span>
    </Note>
  );
}
