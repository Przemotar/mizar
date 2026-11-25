// B183 (12): the "Copied" chip a pane shows after a copy from a surface that closed (the palette, a
// menu) - lib/copied-chip.ts. It pops in (120 ms) at the top of the pane's conversation, where no
// asking card or composer sits, stays ~1.2 s and leaves by itself. It takes no focus and no clicks
// (role="status", pointer-events: none). Motion Off: the same word, without the pop.

import { memo, useEffect, useState } from "react";
import { Check } from "lucide-react";
import { COPIED_CHIP_MS, COPIED_EVENT, type CopiedDetail } from "@/lib/copied-chip";

function CopiedChipImpl({ sessionId, isActive }: { sessionId?: string; isActive: boolean }) {
  const [seq, setSeq] = useState(0);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<CopiedDetail>).detail ?? {};
      const mine = d.sessionId ? d.sessionId === sessionId : isActive;
      if (!mine) return;
      setSeq((s) => s + 1);
      setShown(true);
    };
    window.addEventListener(COPIED_EVENT, on);
    return () => window.removeEventListener(COPIED_EVENT, on);
  }, [sessionId, isActive]);

  useEffect(() => {
    if (!shown) return;
    const t = window.setTimeout(() => setShown(false), COPIED_CHIP_MS);
    return () => window.clearTimeout(t);
  }, [shown, seq]);

  if (!shown) return null;
  return (
    <div key={seq} role="status" className="lc-copied-chip" data-testid="copied-chip">
      <Check size={13} aria-hidden className="lc-copy-check" />
      <span>Copied</span>
    </div>
  );
}

// B406: off the pane shell's clock ticks.
export const CopiedChip = memo(CopiedChipImpl);
