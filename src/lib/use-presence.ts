// B103 (3): keep a closing surface mounted for its exit motion, then let it go.
//
// The motion spec had exits instant (nothing kept mounted to animate out); the owner asked for
// side panels that open AND close smoothly (2026-10-09, B103). This is the one place that keeps
// something mounted after its caller closed it: `leaving` is true for `exitMs` after `open` turned
// false, and only while motion is on - with Motion Off or reduced motion the close stays instant.
// The switch to `leaving` happens during the render that closes (React's "adjust state while
// rendering"), so there is no frame where the surface is gone before its exit starts.

import { useEffect, useState } from "react";
import { motionEnabled } from "@/lib/motion";

export function usePresence(open: boolean, exitMs: number): { present: boolean; leaving: boolean } {
  const [prevOpen, setPrevOpen] = useState(open);
  const [leaving, setLeaving] = useState(false);
  if (prevOpen !== open) {
    setPrevOpen(open);
    setLeaving(!open && motionEnabled());
  }
  useEffect(() => {
    if (!leaving) return;
    const t = window.setTimeout(() => setLeaving(false), exitMs);
    return () => window.clearTimeout(t);
  }, [leaving, exitMs]);
  return { present: open || leaving, leaving: !open && leaving };
}
