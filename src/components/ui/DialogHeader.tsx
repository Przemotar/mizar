import type { ReactNode } from "react";
import { X } from "lucide-react";

// Audit M14 (s850): ONE dialog head. Settings, Shortcuts, Report and Welcome each had their own
// (eyebrow + 20 px title, 16/24 padding, a bordered 27 px close, a 34 px button ...). DESIGN.md
// section 2: the head is 44 px, the title 14 / 590, the close a 28 px ghost icon button. A lead
// sentence belongs to the body, not to the head.

interface Props {
  title: ReactNode;
  onClose: () => void;
  /** Accessible name of the close button. Default "Close". */
  closeLabel?: string;
  /** Optional leading icon, muted. */
  icon?: ReactNode;
  /** B171: one quiet line of data after the title (mono, muted, cut with an ellipsis). */
  meta?: ReactNode;
  /** Controls placed between the title and the close button. */
  actions?: ReactNode;
}

/** B171: a file path for one line of chrome - the folders give way to an ellipsis, the file name
 *  never does (the same rule as the file drawer's path). The full path is the tooltip. */
export function PathTail({ path }: { path: string }) {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return (
    <span className="lc-path-tail" title={path} data-testid="path-tail">
      {cut >= 0 && <span className="dir">{path.slice(0, cut + 1)}</span>}
      <span className="name">{cut >= 0 ? path.slice(cut + 1) : path}</span>
    </span>
  );
}

export function DialogHeader({ title, onClose, closeLabel = "Close", icon, meta, actions }: Props) {
  return (
    <header className="lc-dialog-head" data-testid="dialog-header">
      {icon && <span className="lc-dialog-head-icon">{icon}</span>}
      <h2 className="lc-dialog-title">{title}</h2>
      {meta && <span className="lc-dialog-head-meta">{meta}</span>}
      <span style={{ flex: 1 }} />
      {actions}
      <button type="button" className="lc-icon-btn" onClick={onClose} title="Close (Esc)" aria-label={closeLabel}>
        <X size={14} />
      </button>
    </header>
  );
}
