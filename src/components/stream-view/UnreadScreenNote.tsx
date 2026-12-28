// On a Claude Code newer than the tested one, a prompt no reader knows leaves the pane with nothing to answer: this says so
// and opens the terminal, which always shows it. When it shows: PtyLiveStatus and lib/unread-screen.ts.
import { SquareTerminal } from "lucide-react";
import { openSessionTerminal } from "@/lib/open-session-terminal";
import { useUnreadScreenStore } from "@/stores/unreadScreenStore";
import { Note, NoteButton } from "../ui/Note";

export function UnreadScreenNote({ sessionId }: { sessionId: string | undefined }) {
  const note = useUnreadScreenStore((s) => (sessionId ? s.bySession[sessionId] : undefined));
  if (!sessionId || !note) return null;
  return (
    <Note
      tone="warn"
      icon={<SquareTerminal size={13} aria-hidden />}
      role="status"
      data-testid="unread-screen-note"
      acts={<NoteButton data-testid="unread-screen-show-terminal" onClick={() => void openSessionTerminal(sessionId).catch((e) => console.warn("open terminal window failed", e))}>Show terminal</NoteButton>}
    >
      Claude Code may be asking something this view cannot show yet (version {note.installed}, newer than the tested {note.tested}).
    </Note>
  );
}
