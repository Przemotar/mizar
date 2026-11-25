// B143 (owner 2026-10-13: "polish the user's update path, make it look professional") - how a new
// release reaches the user. His pick of three variants: "Background" - the automatic check downloads
// and verifies the release by itself; the chip then says "Restart to update" and its popover holds
// what is new. The Card and Quiet variants and their switch are gone.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDownToLine, Loader2, RotateCw, Sparkles } from "lucide-react";
import { useReleaseUpdateStore } from "@/stores/releaseUpdateStore";
import {
  PRODUCT,
  ReleaseNotesList,
  UpdateActions,
  UpdateProgress,
  UpdateStatusLine,
  VersionLine,
  useReleaseNotes,
  useUpdateLanded,
} from "./UpdateParts";

const openUpdatesPage = () =>
  window.dispatchEvent(
    new CustomEvent("lc-open-settings", { detail: { tab: "updates" } }),
  );

/** The phases a release prompt has something to say in. */
const ON_OFFER = new Set(["available", "downloading", "ready", "installing"]);

function title(phase: string, version: string | null): string {
  if (phase === "ready") return `${PRODUCT} ${version ?? ""} is ready`;
  if (phase === "installing") return `Installing ${PRODUCT} ${version ?? ""}`;
  if (phase === "failed") return "The update did not install";
  return `${PRODUCT} ${version ?? ""} is available`;
}

/** The chip's popover body. */
function UpdateBody({ maxNotes }: { maxNotes: number }) {
  const { phase, current, version, date, error } = useReleaseUpdateStore();
  const sections = useReleaseNotes();
  // B183 (20): a download that lands while the popover is open cross-fades its head to "ready".
  const landed = useUpdateLanded(phase);
  return (
    <>
      <div className="lc-upd-head">
        <span className="lc-upd-icon" aria-hidden>
          {phase === "ready" ? <RotateCw size={14} /> : <Sparkles size={14} />}
        </span>
        <div
          key={landed.stamp}
          className={landed.live ? "lc-upd-titles lc-b183-fade" : "lc-upd-titles"}
        >
          <h3 className="lc-upd-title">{title(phase, version)}</h3>
          <VersionLine current={current} version={version} date={date} />
        </div>
      </div>
      {sections.length > 0 && phase !== "failed" && (
        <div className="lc-upd-section">
          <div className="lc-upd-eyebrow">What&apos;s new</div>
          <ReleaseNotesList sections={sections} max={maxNotes} />
        </div>
      )}
      {(phase === "downloading" || phase === "installing") && (
        <UpdateProgress />
      )}
      <UpdateStatusLine phase={phase} error={error} />
      <div className="lc-upd-foot">
        <button type="button" className="lc-upd-link" onClick={openUpdatesPage}>
          All changes
        </button>
        <UpdateActions />
      </div>
    </>
  );
}

/** The footer chip. Hidden unless a release is on offer (or failing to install). */
export function ReleaseUpdateChip({
  className = "lc-icon-btn",
}: {
  className?: string;
}) {
  const phase = useReleaseUpdateStore((s) => s.phase);
  const version = useReleaseUpdateStore((s) => s.version);
  const downloaded = useReleaseUpdateStore((s) => s.downloaded);
  const total = useReleaseUpdateStore((s) => s.total);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  if (!ON_OFFER.has(phase) && !(phase === "failed" && version)) return null;
  const pct = total
    ? Math.min(100, Math.round((downloaded / total) * 100))
    : null;
  const label =
    // B236 (F3): the footer chip has room for one word ("Restart to u" was cut mid-word); the
    // tooltip and the popover say "Restart to update" in full
    phase === "ready"
      ? "Restart"
      : phase === "downloading"
        ? pct === null
          ? "Downloading"
          : `${pct} %`
        : phase === "installing"
          ? "Installing"
          : `v${version}`;
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`${className} lc-upd-chip`}
        data-testid="release-update-chip"
        data-phase={phase}
        aria-expanded={open}
        title={
          phase === "ready"
            ? `${PRODUCT} ${version} is downloaded. Restart to update.`
            : `${PRODUCT} ${version} is available.`
        }
        onClick={() => setOpen((o) => !o)}
      >
        {phase === "downloading" || phase === "installing" ? (
          <Loader2 size={11} className="lc-spin" aria-hidden />
        ) : phase === "ready" ? (
          <span className="lc-upd-dot" aria-hidden />
        ) : (
          <ArrowDownToLine size={11} aria-hidden />
        )}
        {label}
      </button>
      {open && (
        <FooterPopover anchor={ref.current} onClose={() => setOpen(false)}>
          <UpdateBody maxNotes={5} />
        </FooterPopover>
      )}
    </>
  );
}

/** The popover a footer chip opens (the release update; B236 F19: the failed freshness check). */
export function FooterPopover({
  anchor,
  onClose,
  children,
  label = "Update",
  testId = "update-popover",
}: {
  anchor: HTMLElement | null;
  onClose: () => void;
  children: React.ReactNode;
  label?: string;
  testId?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!box.current?.contains(t) && !anchor?.contains(t)) onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [anchor, onClose]);
  const r = anchor?.getBoundingClientRect();
  const W = 340;
  const style: React.CSSProperties = { width: W };
  if (r) {
    style.left = Math.max(8, Math.min(window.innerWidth - W - 8, r.left));
    // The footer chip sits at the bottom of the window: open upwards there, downwards elsewhere.
    if (r.top > window.innerHeight / 2)
      style.bottom = window.innerHeight - r.top + 6;
    else style.top = r.bottom + 6;
  }
  return createPortal(
    <div
      ref={box}
      className="lc-upd-popover"
      role="dialog"
      aria-label={label}
      data-testid={testId}
      style={style}
    >
      {children}
    </div>,
    document.body,
  );
}
