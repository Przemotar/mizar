// B179 (owner 2026-10-14, mockup A + B's finish sweep): a clone from GitHub as an entry at the bottom
// of Projects (the top until B238). Running: a turning ring for its dot, the percentage, a 2 px line under the row; a
// click opens its status under it with a visible Cancel. Done: the line fills and flashes green, a
// check stands in for the dot, one light sweep crosses the row, and the entry becomes the project
// row. Failed: a red dot, "failed", and the status open with the reason, Retry and Remove.

import { Fragment, useEffect } from "react";
import clsx from "clsx";
import { Check } from "lucide-react";
import { useClonesStore, type CloneJob } from "@/stores/clonesStore";
import { cloneFix, progressLabel } from "@/lib/add-project";

function lead(job: CloneJob) {
  if (job.state === "done") return <Check size={10} strokeWidth={3.2} className="lc-sb-clone-check" aria-hidden />;
  if (job.state === "failed") return <span className="dot lc-sb-clone-dot is-failed" aria-hidden />;
  return <span className="lc-sb-clone-spin" aria-hidden />;
}

/** B236 (F28): tool output in a narrow card breaks a path or URL only after a "/" ("alpha-" /
 *  "cli.git" read as two words): each segment of a token holding a "/" is kept whole (up to 28
 *  characters; a longer one may still break, rather than leave the card), with a break opportunity
 *  after each "/". Exported for test. */
export function breakAtSlashes(text: string): React.ReactNode[] {
  return text.split(/(\s+)/).map((tok, i) => {
    if (!tok.includes("/")) return tok;
    const parts = tok.split(/(?<=\/)/);
    return (
      <Fragment key={i}>
        {parts.map((part, j) => (
          <Fragment key={j}>
            {part.length <= 28 ? <span className="lc-nobr">{part}</span> : part}
            {j < parts.length - 1 && <wbr />}
          </Fragment>
        ))}
      </Fragment>
    );
  });
}

const rowId = (job: CloneJob) => `lc-clone-${job.key}`;
const statusId = (job: CloneJob) => `lc-clone-status-${job.key}`;

/** B179 review: the buttons inside the status go away on a press; focus goes back to the entry
 *  (or, once it is gone, stays where the browser puts it). */
const focusRow = (job: CloneJob) => requestAnimationFrame(() => document.getElementById(rowId(job))?.focus());

function Status({ job }: { job: CloneJob }) {
  const { cancel, retry, remove } = useClonesStore.getState();
  if (job.state === "failed" && job.error) {
    // signed in when the clone started: the account was refused (never "sign in"); not signed in: sign in
    const fix =
      job.error.reason === "auth" && job.login === undefined
        ? "Sign in to GitHub in Add project, then Retry."
        : cloneFix(job.error.reason, job.login !== undefined ? { login: job.login } : undefined);
    return (
      <div className="lc-sb-clone-status" id={statusId(job)} data-testid="clone-status" role="alert">
        <span>Could not clone {job.slug}</span>
        {/* B236 (F28): only the git output is mono; the advice is in the UI font */}
        <span className="is-mono" data-testid="clone-output">{breakAtSlashes(job.error.message)}</span>
        {fix && <span className="is-fix" data-testid="clone-fix">{fix}</span>}
        <span className="lc-sb-clone-acts">
          <button type="button" className="lc-addp-btn is-sm is-primary" data-testid="clone-retry" onClick={() => {
              retry(job.key);
              focusRow(job);
            }}>
            Retry
          </button>
          <button type="button" className="lc-addp-btn is-sm" data-testid="clone-remove" onClick={() => remove(job.key)}>
            Remove
          </button>
        </span>
      </div>
    );
  }
  const p = job.progress;
  return (
    <div className="lc-sb-clone-status" id={statusId(job)} data-testid="clone-status" role="status" aria-live="polite">
      {/* the phase on its own line, the sizes on theirs (progressLabel would say the size twice) */}
      <span data-testid="clone-phase">{p ? (p.percent == null ? p.phase : `${p.phase} · ${p.percent}%`) : progressLabel(null)}</span>
      <span className="is-mono">{job.slug}</span>
      {(p?.size || p?.speed) && <span className="is-mono">{[p.size, p.speed].filter(Boolean).join(" · ")}</span>}
      <span className="lc-sb-clone-acts">
        <button type="button" className="lc-addp-btn is-sm" data-testid="clone-cancel" onClick={() => {
            cancel(job.key);
            focusRow(job);
          }}>
          Cancel
        </button>
      </span>
    </div>
  );
}

export function CloneRows() {
  const jobs = useClonesStore((s) => s.jobs);
  const toggle = useClonesStore((s) => s.toggle);
  // B238: the entry sits at the bottom of a list that can scroll - bring a new one into view
  const lastJob = jobs[jobs.length - 1];
  const lastKey = lastJob?.key;
  useEffect(() => {
    if (lastJob) document.getElementById(rowId(lastJob))?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a newly started clone scrolls
  }, [lastKey]);
  if (jobs.length === 0) return null;
  return (
    <>
      {jobs.map((job) => {
        const pct = job.state === "done" ? 100 : (job.progress?.percent ?? 0);
        return (
          <Fragment key={job.key}>
            <button
              type="button"
              id={rowId(job)}
              aria-controls={job.open && job.state !== "done" ? statusId(job) : undefined}
              data-testid="clone-row"
              data-state={job.state}
              aria-expanded={job.state === "done" ? undefined : job.open}
              className={clsx("lc-agent-row lc-sb-prow lc-sb-clone", `is-${job.state}`, job.open && "is-sel")}
              title={job.state === "running" ? `Cloning ${job.slug}` : job.state === "failed" ? `Could not clone ${job.slug}` : `Cloned ${job.slug}`}
              onClick={() => toggle(job.key)}
            >
              {lead(job)}
              <span className="name">{job.name}</span>
              {job.state === "running" && job.progress?.percent != null && (
                <span className="status" data-testid="clone-percent">{job.progress.percent}%</span>
              )}
              {job.state === "failed" && <span className="status is-error">failed</span>}
              {job.state !== "failed" && (
                <span className="lc-sb-clone-line" aria-hidden>
                  <i style={{ transform: `scaleX(${pct / 100})` }} />
                </span>
              )}
              {job.state === "done" && <span className="lc-sb-clone-sweep" aria-hidden />}
            </button>
            {job.open && job.state !== "done" && <Status job={job} />}
          </Fragment>
        );
      })}
    </>
  );
}
