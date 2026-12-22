// The one way a small floating thing (a menu, a popover) closes: Esc or a press outside it. The Esc is
// the floating thing's own: taken first and marked handled, so it never also reaches the pane under it,
// where it would ask to interrupt a working turn.
import { useEffect, useRef, type RefObject } from "react";

/** While `open`: Esc, and a press outside `root`, call `onClose` - and nothing else hears that Esc. */
export function useDismiss(open: boolean, root: RefObject<Element | null>, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) close.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close.current();
    };
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, root]);
}
