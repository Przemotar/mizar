// B933 (D0100): a newer copy of Mizar is on the disk and waits for a restart: a small chip in the
// sidebar's footer, in the place of Update. Its click restarts Mizar; sessions in a session host keep
// running, and where a restart would interrupt one that works it asks first (T1818).

import { useEffect, useState } from "react";
import { askBeforeInterrupting } from "@/lib/interrupt-guard";
import { newerCopyWaits, restartLauncher, sessionsSurvive } from "@/lib/ipc/newer-copy";
import { pollWhileVisible } from "@/lib/visible-poll";
import { useIdleWaitStore } from "@/stores/idleWaitStore";
import { PRODUCT } from "@/lib/product";

const ASK_EVERY_MS = 60_000;

export function useNewerCopy(): boolean {
  const [waits, setWaits] = useState(false);
  useEffect(() => {
    let gone = false;
    const ask = () => void newerCopyWaits().then((w) => !gone && setWaits(w === true)).catch(() => {});
    const stop = pollWhileVisible(ask, ASK_EVERY_MS);
    return () => {
      gone = true;
      stop();
    };
  }, []);
  return waits;
}

export function NewerCopyChip() {
  const restart = async () => {
    const survives = await sessionsSurvive().catch(() => false);
    const choice = survives ? "none" : await askBeforeInterrupting("restart");
    if (choice === "cancel") return;
    if (choice === "wait" && !(await useIdleWaitStore.getState().waitForIdle("restart"))) return;
    await restartLauncher().catch((e) => console.error("restart failed", e));
  };
  return (
    <button type="button" className="lc-foot-chip" data-testid="newer-copy-chip" title={`A newer ${PRODUCT} is ready. Click to restart into it.`} onClick={() => void restart()}>
      Restart
    </button>
  );
}
