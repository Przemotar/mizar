// B845: an overlay in its own chunk (T1761) that opens at once. React holds back what follows a shown
// Suspense fallback for 300 ms, so the first click on Settings showed nothing for that long. The chunk
// is fetched once the start is over, and a fetched one is drawn without Suspense.

import { lazy, useState, type ComponentType } from "react";

/** After the start's own work (restored panes) has had the thread. */
const WARM_AFTER_MS = 4000;

export function overlay<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  let Ready: ComponentType<P> | null = null;
  const fetch = () =>
    load().then((C) => {
      Ready = C;
      return C;
    });
  const Lazy = lazy(() => fetch().then((C) => ({ default: C }))) as unknown as ComponentType<P>;
  if (typeof window !== "undefined") window.setTimeout(() => void fetch().catch(() => {}), WARM_AFTER_MS);
  return function Overlay(props: P) {
    // one choice per opening: a chunk that lands while the fallback shows does not remount it
    const [C] = useState(() => Ready ?? Lazy);
    return <C {...props} />;
  };
}
