// B143 (owner 2026-10-13: "polish the user's update path, make it look professional"): the pieces
// every update view shares - the version line, what is new, the download bar, the actions - so the
// three prompt variants and Settings > Updates say the same thing in the same words.

import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { useMemo } from "react";
import { useLiveChange, type LiveChange } from "@/lib/use-live-change";
import {
  countNotes,
  parseReleaseNotes,
  releaseDate,
  type ReleaseNoteSection,
} from "@/lib/release-notes";
import {
  useReleaseUpdateStore,
  type ReleasePhase,
} from "@/stores/releaseUpdateStore";
import { PRODUCT } from "@/lib/product";

// B236 (F12): the name lives in one constant; re-exported for the update views that import it here.
export { PRODUCT };

/** B183 (20): the update LANDS - a download turns "ready" while this view shows it. The ready view's
 *  check pops and its words cross-fade; a view opened on "ready" plays nothing. */
export function useUpdateLanded(phase: ReleasePhase): LiveChange {
  return useLiveChange(
    phase,
    (prev, next) => prev === "downloading" && next === "ready",
  );
}

export function useReleaseNotes(): ReleaseNoteSection[] {
  const notes = useReleaseUpdateStore((s) => s.notes);
  return useMemo(() => parseReleaseNotes(notes), [notes]);
}

/** "0.1.52 → 0.2.0 · 13 Oct 2026" */
export function VersionLine({
  current,
  version,
  date,
}: {
  current: string | null;
  version: string | null;
  date?: string | null;
}) {
  const when = releaseDate(date);
  return (
    <div className="lc-upd-versions" data-testid="update-versions">
      {current && <span className="from">{current}</span>}
      {current && version && <ArrowRight size={12} aria-hidden />}
      {version && <span className="to">{version}</span>}
      {when && <span className="when">· {when}</span>}
    </div>
  );
}

/** What is new: sections of headlines; `max` cuts the list (the rest is counted), `detail` adds the
 *  line under each headline. */
export function ReleaseNotesList({
  sections,
  max,
  detail = false,
}: {
  sections: ReleaseNoteSection[];
  max?: number;
  detail?: boolean;
}) {
  if (sections.length === 0) return null;
  let left = max ?? Infinity;
  const shown = sections
    .map((s) => {
      const items = s.items.slice(0, Math.max(0, left));
      left -= items.length;
      return { ...s, items };
    })
    .filter((s) => s.items.length > 0);
  const hidden = countNotes(sections) - countNotes(shown);
  return (
    <div className="lc-upd-notes" data-testid="update-notes">
      {shown.map((s) => (
        <section key={s.title || "_"}>
          {s.title && <h4>{s.title}</h4>}
          <ul>
            {s.items.map((i) => (
              <li key={i.headline}>
                {/* The changelog writes one sentence: the bold start, then the rest of it. */}
                <span className="headline">
                  {detail && i.detail ? (
                    <strong>{i.headline}</strong>
                  ) : (
                    i.headline
                  )}
                  {detail && i.detail && (
                    <span className="detail">{i.joiner + i.detail}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {hidden > 0 && (
        <p className="more">
          and {hidden} more {hidden === 1 ? "change" : "changes"}
        </p>
      )}
    </div>
  );
}

function size(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.round(bytes / 1024)} KB`;
}

export function UpdateProgress() {
  const downloaded = useReleaseUpdateStore((s) => s.downloaded);
  const total = useReleaseUpdateStore((s) => s.total);
  const pct = total
    ? Math.min(100, Math.round((downloaded / total) * 100))
    : null;
  return (
    <div className="lc-upd-progress" data-testid="update-progress">
      <div
        className="bar"
        role="progressbar"
        aria-label="Download"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
      >
        {/* B183 (20): the fill is full width and scaled from the left (transform only, 180 ms in
            CSS). The two states are separate elements, so the switch from the indeterminate loop
            to the first reading mounts the fill at its value instead of gliding from full. */}
        {pct === null ? (
          <span key="loop" className="fill is-indeterminate" />
        ) : (
          <span
            key="fill"
            className="fill is-determinate"
            data-testid="update-progress-fill"
            style={{ transform: `scaleX(${pct / 100})` }}
          />
        )}
      </div>
      <span className="meta">
        {pct === null
          ? size(downloaded)
          : `${size(downloaded)} of ${size(total ?? 0)}`}
      </span>
    </div>
  );
}

/** One line under the actions: where the update stands, with the reassurance that matters. */
export function UpdateStatusLine({
  phase,
  error,
}: {
  phase: ReleasePhase;
  error: string | null;
}) {
  const landed = useUpdateLanded(phase);
  switch (phase) {
    case "downloading":
      return (
        <p className="lc-upd-status">
          <Loader2 size={12} className="lc-spin" aria-hidden /> Downloading. You
          can keep working.
        </p>
      );
    case "ready":
      return (
        <p
          key={landed.stamp}
          className={`lc-upd-status is-ok${landed.live ? " lc-b183-landed" : ""}`}
          data-testid="update-status-ready"
        >
          <ShieldCheck size={12} aria-hidden /> Downloaded and verified. Restart
          to finish.
        </p>
      );
    case "installing":
      return (
        <p className="lc-upd-status">
          <Loader2 size={12} className="lc-spin" aria-hidden /> Installing.{" "}
          {PRODUCT} restarts by itself.
        </p>
      );
    case "failed":
      return (
        <p className="lc-upd-status is-error" role="alert">
          <TriangleAlert size={12} aria-hidden />{" "}
          {error ?? "The update failed."} Your current version keeps running.
        </p>
      );
    case "current":
      return (
        <p className="lc-upd-status is-ok">
          <CheckCircle2 size={12} aria-hidden /> You are on the newest version.
        </p>
      );
    default:
      return (
        <p className="lc-upd-status">
          <ShieldCheck size={12} aria-hidden /> Every download is checked
          against {PRODUCT}&apos;s signing key before it installs.
        </p>
      );
  }
}

/** The one primary action for the phase. B143 (the maintainer's pick "Background"): download and verify first,
 *  then offer the restart. B171: neutral - an update does not wait on him (DESIGN.md 3b: "not a
 *  Restart button"). */
export function UpdateActions() {
  const phase = useReleaseUpdateStore((s) => s.phase);
  const { download, apply, check } = useReleaseUpdateStore.getState();
  return (
    <div className="lc-upd-actions">
      {phase === "available" && (
        <button
          type="button"
          className="btn-primary"
          data-testid="update-primary"
          onClick={() => void download()}
        >
          Download update
        </button>
      )}
      {phase === "ready" && (
        <button
          type="button"
          className="btn-primary"
          data-testid="update-primary"
          onClick={() => void apply()}
        >
          Restart to update
        </button>
      )}
      {phase === "failed" && (
        <button
          type="button"
          className="btn-ghost"
          onClick={() => void check()}
        >
          Try again
        </button>
      )}
    </div>
  );
}
