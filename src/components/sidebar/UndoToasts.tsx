// The Undo of what was done to a row, 5 s each. Every close has its own (the store ends the session when its time is up),
// the other deeds share the newest. Ctrl+Z / Cmd+Z takes the newest back (app-shell/global-shortcuts.ts).
import { useEffect } from "react";
import { formatShortcut } from "@/lib/platform-keys";
import { UNDO_MS, useInboxStore, type InboxClose, type InboxUndo } from "@/stores/inboxStore";

const isClose = (u: InboxUndo): u is InboxClose => "commit" in u;

export function UndoToasts({ onDone }: { onDone: () => void }) {
  const { undo, closes, undoClose, dropUndo } = useInboxStore();
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => dropUndo(undo.id), UNDO_MS);
    return () => clearTimeout(t);
  }, [undo, dropUndo]);
  const shown = [...closes, ...(undo ? [undo] : [])].sort((a, b) => a.id - b.id).slice(-3);
  if (!shown.length) return null;
  const takeBack = (u: InboxUndo) => {
    if (isClose(u)) undoClose(u.id);
    else {
      dropUndo(u.id);
      u.revert();
    }
    onDone();
  };
  return (
    <div className="lc-undos">
      {shown.map((u) => (
        <div className="lc-undo" role="status" data-testid="inbox-undo" key={u.id}>
          <span className="what">
            {u.verb} <span className="name">{u.name}</span>
          </span>
          <button type="button" className="lc-undo-btn" data-testid="inbox-undo-button" onClick={() => takeBack(u)} title={`Undo (${formatShortcut("Mod+Z")})`}>
            Undo
          </button>
          <span className="lc-undo-drain" style={{ animationDuration: `${UNDO_MS}ms` }} aria-hidden />
        </div>
      ))}
    </div>
  );
}
