// B425 (owner 2026-11-02): on a Claude Code newer than the tested one, a prompt no reader recognised
// leaves the pane with nothing to answer. One quiet row says so and opens the session's terminal,
// which always shows Claude Code's own screen (the pane menu's Terminal, B124: its own window).
// When it shows is `PtyLiveStatus` + `lib/unread-screen.ts`; this only draws the store's note.

import { SquareTerminal } from "lucide-react";
import { useUnreadScreenStore } from "@/stores/unreadScreenStore";
import { openSessionTerminal } from "@/lib/open-session-terminal";

export function UnreadScreenNote({ sessionId }: { sessionId: string | undefined }) {
  const note = useUnreadScreenStore((s) => (sessionId ? s.bySession[sessionId] : undefined));
  if (!sessionId || !note) return null;
  return (
    <div className="lc-unread-screen" role="status" data-testid="unread-screen-note">
      <span className="lc-unread-screen-text">
        Claude Code may be asking something this view cannot show yet (version {note.installed}, newer
        than the tested {note.tested}).
      </span>
      <button
        type="button"
        className="lc-unread-screen-btn"
        data-testid="unread-screen-show-terminal"
        onClick={() => void openSessionTerminal(sessionId).catch((e) => console.warn("open terminal window failed", e))}
      >
        <SquareTerminal size={12} aria-hidden />
        Show terminal
      </button>
    </div>
  );
}
