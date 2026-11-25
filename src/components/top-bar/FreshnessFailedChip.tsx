// B236 (F19): a freshness check that could not answer used to be a lone "?" beside the account,
// its meaning only in a tooltip. It says so in words now, as the footer's other update states do
// (a chip that opens a popover): the reason, when it asks again, and Retry.

import { useRef, useState } from "react";
import { RotateCw, TriangleAlert } from "lucide-react";
import { FooterPopover } from "@/components/updates/UpdatePrompt";
import type { BuildFreshness } from "@/lib/use-build-freshness";

/** The chip's word for the two kinds of "unknown": a check that failed, or nothing to measure. The
 *  footer row leaves ~80 px beside the account ("Update check failed" was cut), so the chip says
 *  "Check failed"; the popover's title and the tooltip name the update check in full. */
export function freshnessUnknownLabel(f: Pick<BuildFreshness, "error">): string {
  return f.error ? "Check failed" : "Build unknown";
}

/** The IPC error as a clause (no doubled period when it ends a sentence of its own). */
const clause = (error: string) => error.trim().replace(/[.\s]+$/, "");
/** ...and as the start of a sentence (the popover's line opens with it). */
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The sentence behind the chip (also its tooltip). */
export function freshnessUnknownReason(f: Pick<BuildFreshness, "error">): string {
  return f.error
    ? `Unknown whether this build is current - the check failed: ${clause(f.error)}. It is asked again in 30 s. This does NOT mean 'current'.`
    : "Unknown whether this build is current - its commit is not in this checkout's history (a build from an unmerged worktree?) or git did not answer. This does NOT mean 'current'.";
}

export function FreshnessFailedChip({ freshness, onRetry }: { freshness: BuildFreshness; onRetry: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const label = freshnessUnknownLabel(freshness);
  return (
    <>
      <button
        ref={ref}
        type="button"
        className="lc-sb-update lc-sb-fresh-failed"
        data-testid="build-unknown"
        aria-expanded={open}
        title={freshnessUnknownReason(freshness)}
        onClick={() => setOpen((o) => !o)}
      >
        {label}
      </button>
      {open && (
        <FooterPopover anchor={ref.current} onClose={() => setOpen(false)} label={label} testId="freshness-popover">
          <div className="lc-upd-head">
            <span className="lc-upd-icon" aria-hidden>
              <TriangleAlert size={14} />
            </span>
            <div className="lc-upd-titles">
              <h3 className="lc-upd-title">{freshness.error ? "The update check failed" : "Unknown whether this build is current"}</h3>
            </div>
          </div>
          <p className="lc-upd-status is-error" data-testid="freshness-reason">
            {freshness.error
              ? `${sentence(clause(freshness.error))}. It is asked again in 30 s; until then this build may or may not be current.`
              : "Its commit is not in this checkout's history (a build from an unmerged worktree?) or git did not answer."}
          </p>
          <div className="lc-upd-foot">
            <div className="lc-upd-actions">
              <button
                type="button"
                className="btn-ghost"
                data-testid="freshness-retry"
                onClick={() => {
                  setOpen(false);
                  onRetry();
                }}
              >
                <RotateCw size={12} aria-hidden /> Retry
              </button>
            </div>
          </div>
        </FooterPopover>
      )}
    </>
  );
}
