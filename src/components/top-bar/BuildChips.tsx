// What the left panel's foot says about this copy of the app: a newer release, a newer copy waiting for a restart, a build
// behind its source, a check that failed, an update that never came up. Nothing when all is well.
import { useEffect, useState } from "react";
import { RotateCcw, TriangleAlert } from "lucide-react";
import { rollbackUpdate, takePendingUpdate, type PendingUpdate } from "@/lib/ipc/pending-update";
import { PRODUCT } from "@/lib/product";
import type { BuildFreshness } from "@/lib/use-build-freshness";
import { rebuildInProgress, useRebuildStore } from "@/stores/rebuildStore";
import { ReleaseUpdateChip } from "@/components/updates/UpdatePrompt";
import { FreshnessFailedChip } from "./FreshnessFailedChip";
import { NewerCopyChip, useNewerCopy } from "./NewerCopyChip";
import { RebuildPanel } from "./RebuildPanel";

/** An update that never came up, read once: the foot on the screen is the healthy start. */
function usePendingUpdate(): PendingUpdate | null {
  const [pending, setPending] = useState<PendingUpdate | null>(null);
  useEffect(() => {
    void takePendingUpdate().then(setPending, () => {});
  }, []);
  return pending;
}

export function BuildChips({ freshness, recheck }: { freshness: BuildFreshness | null; recheck: () => void }) {
  const newer = useNewerCopy();
  const pending = usePendingUpdate();
  const [rebuild, setRebuild] = useState(false);
  const updating = useRebuildStore((s) => rebuildInProgress(s.phase));
  return (
    <>
      {freshness?.status === "unknown" && <FreshnessFailedChip freshness={freshness} onRetry={recheck} />}
      {freshness?.ff_blocked && (
        <span className="lc-foot-mark" data-testid="freshness-pull-blocked" title={`Rebuild would stop before building: ${freshness.ff_blocked}`}>
          <TriangleAlert size={12} aria-hidden />
        </span>
      )}
      <ReleaseUpdateChip className="lc-foot-chip" />
      {newer && <NewerCopyChip />}
      {freshness?.status === "stale" && !newer && (
        <span className="lc-rebuild-anchor">
          <button
            type="button"
            className="lc-foot-chip"
            data-testid="update-chip"
            title={`Build is ${freshness.commits_behind} commit(s) behind the ${PRODUCT} code:\n${freshness.recent.join("\n")}\n\nClick to rebuild and update ${PRODUCT}.`}
            aria-expanded={rebuild}
            onClick={() => setRebuild((v) => !v)}
          >
            {updating ? "Updating…" : "Update"}
          </button>
          {rebuild && <RebuildPanel commitsBehind={freshness.commits_behind} recent={freshness.recent} onClose={() => setRebuild(false)} />}
        </span>
      )}
      {pending && (
        <button
          type="button"
          className="lc-foot-chip is-warn"
          data-testid="rollback-pill"
          title={`The previous update (${pending.git_ref}) never confirmed a successful start. The version before it is still on disk (${pending.backup}). Click to go back to it.`}
          onClick={() => void rollbackUpdate().catch((e) => window.alert(`Rollback failed: ${String(e)}`))}
        >
          <RotateCcw size={11} aria-hidden /> Go back?
        </button>
      )}
    </>
  );
}
