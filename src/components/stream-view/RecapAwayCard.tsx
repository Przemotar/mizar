// Claude Code's latest recap, for the user who comes back: over the message box until something is sent or it is closed.
import { useState } from "react";
import { History, X } from "lucide-react";
import type { OpenRecap } from "@/lib/recap";
import { formatStamp } from "@/lib/turn-duration";
import { Note } from "../ui/Note";

export function RecapAwayCard({ recap }: { recap: OpenRecap | null }) {
  const [closedId, setClosedId] = useState<string | null>(null);
  if (!recap || recap.id === closedId) return null;
  const when = formatStamp(recap.ts);
  return (
    <Note
      key={recap.id}
      className="is-tall"
      icon={<History size={14} aria-hidden />}
      data-testid="recap-away-card"
      title="Claude Code writes a recap 3 minutes after a turn ends when nothing new came in. To turn recaps off: /config, or awaySummaryEnabled: false in its settings."
    >
      <span className="head">
        While you were away{when ? ` · ${when}` : ""}
        <button type="button" className="ui-ib" style={{ float: "right" }} aria-label="Close the recap" title="Close" onClick={() => setClosedId(recap.id)} data-testid="recap-away-close">
          <X size={13} aria-hidden />
        </button>
      </span>
      <span className="text">{recap.text}</span>
    </Note>
  );
}
