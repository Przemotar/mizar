// Does a turn run in this pane? The answer turns on the session's signs and on time alone (a resumed pane gone
// quiet, a turn silent past its cap), so it is read at both and the box is drawn again only when it turns. Read at
// the signs only, an old conversation opened again kept its Stop button for good.

import { useCallback, useSyncExternalStore } from "react";
import { subscribeClock } from "@/lib/shared-clock";
import { derivePaneState, usePaneActivityStore } from "@/stores/paneActivityStore";

function subscribe(changed: () => void): () => void {
  const offStore = usePaneActivityStore.subscribe(changed);
  const offClock = subscribeClock(changed);
  return () => {
    offStore();
    offClock();
  };
}

export function useTurnRuns(tabId: string, status: Parameters<typeof derivePaneState>[0]): boolean {
  const read = useCallback(() => derivePaneState(status, usePaneActivityStore.getState().byTab[tabId], Date.now()) === "busy", [tabId, status]);
  return useSyncExternalStore(subscribe, read);
}
