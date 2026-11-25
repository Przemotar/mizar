// B527 (owner 2026-11-18, the maintainer's pick R2 on the mockup page): Claude Code's latest recap, where he looks
// when he comes back - above the input, "While you were away · 11:49". It goes when he sends (the
// recap is no longer the latest thing) or closes it (×, remembered for that recap in this pane).

import { useState } from "react";
import { X } from "lucide-react";
import type { OpenRecap } from "@/lib/recap";
import { formatStamp } from "@/lib/turn-duration";

export function RecapAwayCard({ recap }: { recap: OpenRecap | null }) {
  const [closedId, setClosedId] = useState<string | null>(null);
  if (!recap || recap.id === closedId) return null;
  const when = formatStamp(recap.ts);
  return (
    <div
      key={recap.id}
      data-testid="recap-away-card"
      className="lc-recap-away"
      title="Claude Code writes a recap 3 minutes after a turn ends when nothing new came in. To turn recaps off: /config, or awaySummaryEnabled: false in its settings."
    >
      <div className="lc-recap-away-head">
        <span>While you were away{when ? ` · ${when}` : ""}</span>
        <button type="button" aria-label="Close the recap" title="Close" onClick={() => setClosedId(recap.id)} data-testid="recap-away-close">
          <X size={13} aria-hidden />
        </button>
      </div>
      <div className="lc-recap-away-text">{recap.text}</div>
    </div>
  );
}
