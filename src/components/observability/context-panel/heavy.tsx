// The Context panel's heaviest items across the session.
// B83: split out of `ContextPanel.tsx`.

import type { ContextLedger } from "@/lib/tauri";
import { ungroupedHeavy } from "@/lib/context-ledger";
import { useConversationStyleStore } from "@/stores/conversationStyleStore";
import { Est, KindIcon, Label, type Opener, InlineText } from "./format";

export function HeavyList({
  ledger,
  wide,
  threshold,
  openRecord,
  inline,
}: {
  ledger: ContextLedger;
  wide: boolean;
  threshold: number;
  openRecord: Opener;
  inline: Record<string, string>;
}) {
  // B84 (owner 2026-10-07): "114k bash, but that is 376x" - repeats of one item can be listed one
  // by one, so the single big load shows instead of the sum.
  const grouped = useConversationStyleStore((s) => s.heavyGrouped);
  const setGrouped = useConversationStyleStore((s) => s.setHeavyGrouped);
  const rows = grouped ? ledger.heavy.slice(0, 30) : ungroupedHeavy(ledger, 30);
  const max = Math.max(1, ...rows.map((h) => h.tokens));
  return (
    <div className="lc-ctx-heavy" data-testid="context-heavy">
      <div className="lc-ctx-tools">
        <label title="On: repeats of one item are one row with their sum. Off: every load is its own row.">
          <input
            type="checkbox"
            data-testid="context-heavy-grouped"
            checked={grouped}
            onChange={(e) => setGrouped(e.target.checked)}
          />
          Group repeats
        </label>
      </div>
      <div className="lc-ctx-items">
        {rows.map((h, i) => {
          const key = `h-${i}`;
          const reread = h.kind === "read" && h.loads > 1;
          return (
            <div key={key}>
              <button
                type="button"
                data-testid="context-heavy-row"
                className={`lc-ctx-it${h.max >= threshold ? " big" : ""}`}
                disabled={!h.record_uuid}
                title={
                  grouped
                    ? `${h.loads} load(s) · requests #${h.reqs.join(", #")}${h.loads > h.reqs.length ? "..." : ""}\nClick to read the first load`
                    : `request #${h.reqs[0]}\nClick to read it`
                }
                onClick={() => openRecord(key, h.label, h.record_uuid)}
              >
                <KindIcon kind={h.kind} />
                <span className="lc-ctx-lbw">
                  <Label item={h} />
                  {!grouped && (
                    <span className="lc-ctx-flag" data-testid="context-heavy-req">
                      #{h.reqs[0]}
                    </span>
                  )}
                  {h.loads > 1 && (
                    <span className={`lc-ctx-flag${reread ? " hot" : ""}`} data-testid={reread ? "context-reread" : undefined}>
                      {h.loads}x{reread ? " re-read" : ""}
                    </span>
                  )}
                </span>
                {wide && (
                  <span className="lc-ctx-bar">
                    <i style={{ width: `${(100 * h.tokens) / max}%` }} />
                  </span>
                )}
                <span className="lc-ctx-tk">
                  <Est n={h.tokens} />
                </span>
              </button>
              <InlineText text={inline[key]} />
            </div>
          );
        })}
      </div>
      <div className="lc-ctx-note">
        {grouped
          ? "Sum of the estimates over every load; 2x = loaded again."
          : "Every load on its own row, largest first; #N = the request it entered."}
      </div>
    </div>
  );
}
