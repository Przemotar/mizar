// B155 (A4, owner 2026-10-13): the Projects header's "+". One small popover: add a project (B144:
// a folder or a GitHub repository, one dialog), create a new empty project, and the launch-options line ("New sessions: …", LaunchOptionsToggle)
// that used to sit above the list. The two dashed add rows are gone.
//
// Portaled to <body> with a fixed position under the button: the sidebar scrolls, and a popover
// rendered inside a scroller is clipped (the s672 lesson in LaunchOptionsToggle). Its own CSP menu
// is a Radix menu in another portal, and a confirm can open over it - a press there is not "outside".

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FolderOpen, FolderPlus, Plus } from "lucide-react";
import { LaunchOptionsToggle } from "./LaunchOptionsToggle";

export function ProjectsAddButton({ onAddExisting, onNewEmpty }: { onAddExisting: () => void; onNewEmpty: () => void }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const width = 280;
    setPos({ left: Math.max(8, Math.min(r.right - 24, window.innerWidth - width - 8)), top: r.bottom + 4 });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      if (box.current?.contains(t) || btn.current?.contains(t)) return;
      // its own Radix menu (the system-prompt files) and any confirm opened from it
      if (t.closest("[data-radix-popper-content-wrapper], [role='dialog'], [role='alertdialog']")) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("[data-radix-popper-content-wrapper]")) {
        e.stopPropagation();
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  return (
    <>
      <button
        ref={btn}
        type="button"
        className="lc-icon-btn is-sm"
        data-testid="projects-add"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Add a project"
        title="Add a project: a folder, a GitHub repository, or a new empty one"
        onClick={() => setOpen((o) => !o)}
      >
        <Plus size={16} strokeWidth={1.8} aria-hidden />
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={box}
            className="lc-sb-popover is-wide lc-enter-fade"
            role="dialog"
            aria-label="Add a project"
            data-testid="projects-add-popover"
            data-sidebar-popover="1"
            style={{ left: pos.left, top: pos.top }}
          >
            {/* B144 (owner 2026-10-13, variant B): one entry for both ways in - a folder or GitHub. */}
            <button type="button" className="lc-sb-popover-item" data-testid="add-existing-project" onClick={pick(onAddExisting)} title="Add a folder, or clone a GitHub repository, as a project">
              <FolderOpen size={14} aria-hidden /> Add project…<span className="lc-sb-popover-k">folder or GitHub</span>
            </button>
            <button type="button" className="lc-sb-popover-item" data-testid="new-empty-project" onClick={pick(onNewEmpty)} title="Create an empty folder and open a session in it">
              <FolderPlus size={14} aria-hidden /> New empty project
            </button>
            <div className="lc-sb-popover-sep" />
            <LaunchOptionsToggle />
          </div>,
          document.body,
        )}
    </>
  );
}
