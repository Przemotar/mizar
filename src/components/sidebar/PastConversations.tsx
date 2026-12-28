// The way to every saved conversation, with their number; the glass searches what was said in them.
import { useState } from "react";
import { Clock, TextSearch } from "lucide-react";
import { formatShortcut } from "@/lib/platform-keys";
import { useSavedSessions } from "@/lib/saved-sessions";
import { RecentAllDialog } from "../session/RecentAllDialog";

export function PastConversations({ onSearch }: { onSearch?: () => void }) {
  const total = useSavedSessions().sessions?.length ?? 0;
  const [open, setOpen] = useState(false);
  if (total === 0) return null;
  return (
    <section className="lc-side-block lc-past" aria-label="Past conversations" data-testid="sidebar-recent">
      <button type="button" className="lc-past-open" data-testid="recent-all" onClick={() => setOpen(true)} title="Every saved session of every project">
        <Clock size={14} aria-hidden />
        <span className="words">Past conversations</span>
        <span className="n">{total.toLocaleString("en")}</span>
      </button>
      {onSearch && (
        <button type="button" className="ui-ib" data-testid="app-bar-history-search" onClick={onSearch} title={`Search what was said (${formatShortcut("Mod+Shift+F")})`} aria-label="Search session history">
          <TextSearch size={14} aria-hidden />
        </button>
      )}
      {open && <RecentAllDialog onClose={() => setOpen(false)} />}
    </section>
  );
}
