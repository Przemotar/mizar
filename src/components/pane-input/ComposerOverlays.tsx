// T1825: the overlay drawn above the composer - the 3-second broadcast confirmation banner. Moved
// out of PaneInput.tsx unchanged. A plain function, not a component: PaneInput calls it every
// render, so the element tree is the one it rendered before. (B255 removed the s827 consent step
// for a /model or /effort: the launcher now puts Claude Code's global default back by itself.)

import { RadioTower } from "lucide-react";

/** Session 185 - the broadcast confirmation, shown for 3 s after `lc-broadcast-confirm`. */
export function renderBroadcastBanner(broadcastBanner: { count: number; total: number; skipped?: number } | null) {
  if (!broadcastBanner) return null;
  return (
    // B171: the same popover surface, neutral and in Inter (it is a sentence, not data).
    <div role="status" className="lc-composer-toast">
      <RadioTower size={13} aria-hidden />
      <span>
        Broadcast: prompt sent to {broadcastBanner.count}/{broadcastBanner.total} sessions
        {broadcastBanner.skipped ? ` · ${broadcastBanner.skipped} skipped (a question open or a turn running)` : ""}
      </span>
    </div>
  );
}
