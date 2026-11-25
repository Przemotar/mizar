// B607 (report 2026-11-24-1107, his pick 2026-11-24: variant A, the thumbnail strip): the report
// dialog's screenshots. The picked shot is drawn large as
// before; under it a strip of numbered thumbnails (click to look, x to remove) and an Add tile whose
// menu captures the window again or chooses images. A paste (Ctrl+V) or a drop anywhere in the
// dialog adds one too (ReportDialog). With every shot removed the report is saved without one, and
// the window capture can be put back.

import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { formatShortcut } from "@/lib/platform-keys";
import "./report-shots.css";

export interface ReportShot {
  /** The backend's id for its bytes (0 = the window capture taken when the dialog opened). */
  id: number;
  url: string;
  /** The user's own image (pasted, dropped, chosen), not a capture of the window. */
  own: boolean;
  label: string;
}

interface Props {
  shots: ReportShot[];
  sel: number;
  onSelect: (k: number) => void;
  onRemove: (k: number) => void;
  onCaptureAgain: () => void;
  onChoose: () => void;
  /** Shown when the window capture taken at open is no longer in the list. */
  onRestoreCapture: (() => void) | null;
  /** Why the capture failed at open (no shot at all then). */
  emptyText: string;
}

export function ReportShots({ shots, sel, onSelect, onRemove, onCaptureAgain, onChoose, onRestoreCapture, emptyText }: Props) {
  const [menu, setMenu] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setMenu(false);
    };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [menu]);
  const cur = shots[sel] ?? null;
  const n = shots.length;
  return (
    <div className="lc-dialog-group">
      <div className="lc-rs-head">
        <div className="label-eyebrow">Screenshots</div>
        <span className="lc-rs-count" data-testid="report-shot-count">
          {n ? `${n} attached` : "none attached"}
        </span>
      </div>
      {cur ? (
        <>
          <img
            data-testid="report-preview"
            src={cur.url}
            alt={cur.own ? "Your attached image" : "The window when the report was opened"}
            className="lc-dialog-shot"
          />
          <div className="lc-rs-cap">
            {sel + 1} · {cur.label}
          </div>
        </>
      ) : (
        <p data-testid="report-capture-error" className="lc-dialog-text is-sm">
          {emptyText}
        </p>
      )}
      <div className="lc-rs-strip" data-testid="report-shots">
        {shots.map((s, k) => (
          <div
            key={s.id}
            className="lc-rs-thumb"
            data-testid="report-shot"
            data-selected={k === sel ? "1" : undefined}
            title={s.label}
          >
            <button type="button" className="lc-rs-pick" aria-label={`Screenshot ${k + 1}: ${s.label}`} onClick={() => onSelect(k)}>
              <img src={s.url} alt="" />
              <span className="lc-rs-num">{k + 1}</span>
            </button>
            <button
              type="button"
              className="lc-rs-x"
              data-testid="report-shot-remove"
              aria-label={`Remove screenshot ${k + 1}`}
              title="Remove this screenshot"
              onClick={() => onRemove(k)}
            >
              <X size={10} strokeWidth={2} aria-hidden />
            </button>
          </div>
        ))}
        <div className="lc-rs-add-wrap" ref={wrap}>
          <button
            type="button"
            className="lc-rs-add"
            data-testid="report-shot-add"
            aria-expanded={menu}
            title={`Add a screenshot (or paste ${formatShortcut("Mod+V")})`}
            onClick={() => setMenu((v) => !v)}
          >
            <Plus size={14} aria-hidden />
            <span>Add</span>
          </button>
          {menu && (
            <div
              className="lc-rs-menu"
              role="menu"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setMenu(false);
                }
              }}
            >
              <button
                type="button"
                role="menuitem"
                data-testid="report-capture-again"
                autoFocus
                onClick={() => {
                  setMenu(false);
                  onCaptureAgain();
                }}
              >
                Capture the window again
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="report-choose-image"
                onClick={() => {
                  setMenu(false);
                  onChoose();
                }}
              >
                Choose images…
              </button>
              <div className="lc-rs-sep" />
              <div className="lc-rs-hint">
                Or paste <span className="lc-kbd">{formatShortcut("Mod+V")}</span> or drop an image anywhere in this dialog.
              </div>
            </div>
          )}
        </div>
      </div>
      {onRestoreCapture && (
        <div className="lc-dialog-row">
          <button type="button" className="btn-ghost" data-testid="report-use-capture" onClick={onRestoreCapture}>
            Use the window capture
          </button>
        </div>
      )}
    </div>
  );
}
