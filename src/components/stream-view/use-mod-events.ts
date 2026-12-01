// B618 (his pick 2026-11-25, "before 0.2, two places"): what Mizar's own mod (src-tauri/mod, passed
// with --plugin-dir) says about this pane's session, as the `mizar-mod` event carries it:
//   - a turn of the main agent ended, and how (turn.complete) -> the pane's turn owner ends the turn
//     with that reason (the screen's readers stay: they end a turn the mod did not, e.g. a session
//     started before the mod or only attached to);
//   - a permission prompt was put to him, about which call (classic.PermissionRequest) -> the
//     permission card and the call's row show that call; it is settled when the call finishes or
//     the turn ends.
import { useEffect, useState } from "react";
import { turnSignal } from "./pane-machine";
import type { ModPermission } from "@/components/conversation/pending-approval";
import { onModLine } from "@/lib/tauri";
import { syncStop } from "@/lib/ipc/events";
import { modTurnEnd, nextModPermission } from "@/lib/mod-lines";

export function useModEvents(tabId: string, sessionId: string | undefined): ModPermission | null {
  const [permission, setPermission] = useState<ModPermission | null>(null);
  useEffect(() => {
    setPermission(null);
    if (!sessionId) return;
    return syncStop(
      onModLine((line) => {
        if (line.sessionId !== sessionId) return;
        const reason = modTurnEnd(line);
        if (reason) turnSignal(tabId, { kind: "modTurnEnd", reason, now: Date.now() });
        setPermission((cur) => nextModPermission(cur, line));
      }),
      () => {
        /* outside Tauri: the screen readers carry the pane */
      },
    );
  }, [tabId, sessionId]);
  return permission;
}
