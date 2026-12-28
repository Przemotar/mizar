// What stands under the status line when a turn cannot be followed. When each one shows is StreamView's decision.
import { SquareTerminal, TriangleAlert } from "lucide-react";
import { Note, NoteButton } from "../ui/Note";

/** No transcript is written, so nothing can be drawn. */
export function TranscriptBlindBanner() {
  return (
    <Note tone="warn" icon={<TriangleAlert size={13} aria-hidden />} role="status" data-testid="transcript-blind-banner">
      Claude Code writes no transcript for this session, so its replies cannot be drawn here. The terminal shows them.
    </Note>
  );
}

/** A turn that runs with no sign of life for a long time. */
export function StuckTurnBanner({ sessionId, onInterrupt }: { sessionId: string | undefined; onInterrupt: () => void }) {
  return (
    <Note
      tone="warn"
      icon={<TriangleAlert size={13} aria-hidden />}
      role="status"
      data-testid="stuck-turn"
      acts={
        <>
          <NoteButton onClick={() => window.dispatchEvent(new CustomEvent("lc-open-debug-terminal", { detail: { sessionId } }))}>
            <SquareTerminal size={13} aria-hidden /> Terminal
          </NoteButton>
          <NoteButton onClick={onInterrupt}>Interrupt</NoteButton>
        </>
      }
    >
      Nothing came for a long time. Claude Code may be waiting for an answer this view cannot show: the terminal does.
    </Note>
  );
}
