// T1792 (s847) — ONE dialog shell. Before this, six overlays each had their own opinion about the
// three behaviours every modal owes the user, and s847 measured that they disagreed: two of them
// (AddProjectDialog, ProjectSettingsDialog) could not be closed with Esc at all, SettingsDialog
// had no `aria-modal`, and only ConfirmHost trapped focus — so in five of six, Tab walked out of
// the dialog into a page the user cannot see or click.
//
// The shell owns: backdrop (click closes, opt-out), Esc (closes, opt-out), role="dialog" +
// aria-modal="true", the focus trap and focus restore on close. B171 (the A4 look): it owns the look
// too - the centred scrim and the `.lc-dialog` panel unless the caller passes its own classes, or
// `bare` for an overlay that draws everything itself.
//
// Two nesting rules, both learned from the code this replaced:
//   * Only the TOPMOST open dialog handles Esc and traps focus (the module-level stack below).
//     ProjectSettingsDialog opens a confirm (ConfirmHost) on "Remove project"; without the stack,
//     one Esc would answer the confirm AND close the dialog behind it, and the parent's focus trap
//     would yank focus out of the confirm the moment it opened.
//   * T1861: the shell owns the z-order too. Each dialog claims the layer above every dialog still
//     open (`src/lib/z-layers.ts`) and is portalled to <body>; a caller's own zIndex is ignored.
//     The confirm used to render UNDER Project settings (z-[60] vs 1000).
//   * Esc is listened for on `window` in the BUBBLE phase, so an in-panel editor that treats Esc
//     as "cancel this field" can stop it (ProjectSettingsDialog's rename/flags inputs do).

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { claimDialogLayer, releaseDialogLayer } from "@/lib/z-layers";

/** Ids of the currently open dialogs, oldest first. The last one is the topmost. */
const openStack: string[] = [];

/** R10 (review 2026-09-29): is any modal layer open - a shell dialog or a `useModalLayer` overlay?
 *  The app's global shortcuts read it, so Ctrl+W no longer closes the pane behind a dialog. */
export function anyDialogOpen(): boolean {
  return openStack.length > 0;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface DialogProps {
  onClose: () => void;
  /** Accessible name for the dialog. */
  ariaLabel: string;
  /** Esc closes. Default true. */
  closeOnEsc?: boolean;
  /** A click on the backdrop closes. Default true — a confirm sets it false: it must be answered. */
  closeOnBackdrop?: boolean;
  /** Keep Tab inside the panel and restore focus on close. Default true. */
  trapFocus?: boolean;
  /** The shell's look (`.lc-scrim.is-centered` + `.lc-dialog`) is left out: the caller draws it all. */
  bare?: boolean;
  backdropClassName?: string;
  backdropStyle?: CSSProperties;
  backdropTestId?: string;
  panelClassName?: string;
  panelStyle?: CSSProperties;
  panelTestId?: string;
  /** Called for keys the shell does not own (the panel is focused, so it sees them). */
  onPanelKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  /** Where focus lands on open: the first control (default) or the panel itself. L004 finding 20:
   *  a nav-first dialog (Settings) drew its first nav item focused on open, which read as the
   *  selection; "panel" puts focus on the dialog and the ring appears on the first Tab. */
  initialFocus?: "first" | "panel";
  children: ReactNode;
}

export function Dialog({
  onClose,
  ariaLabel,
  closeOnEsc = true,
  closeOnBackdrop = true,
  trapFocus = true,
  bare = false,
  backdropClassName = bare ? undefined : "lc-scrim is-centered",
  backdropStyle,
  backdropTestId,
  panelClassName = bare ? undefined : "lc-dialog",
  panelStyle,
  panelTestId,
  onPanelKeyDown,
  initialFocus = "first",
  children,
}: DialogProps) {
  const id = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);

  // Stack membership: mount pushes, unmount pops. `isTopmost()` is read at EVENT time, not render
  // time, so a dialog opened above this one takes over without re-rendering anything.
  useEffect(() => {
    openStack.push(id);
    return () => {
      const i = openStack.indexOf(id);
      if (i >= 0) openStack.splice(i, 1);
    };
  }, [id]);
  const isTopmost = () => openStack[openStack.length - 1] === id;

  // Layout effect: the layer is set before the first paint, and StrictMode's mount/unmount/mount
  // claims and releases in pairs.
  const [layer, setLayer] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    setLayer(claimDialogLayer());
    return releaseDialogLayer;
  }, []);

  useEffect(() => {
    if (!closeOnEsc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !isTopmost()) return;
      // B367 review: a menu inside the dialog (Radix) closes itself on Esc and marks the key handled;
      // that Esc is the menu's, not the dialog's
      if (e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closeOnEsc, onClose]);

  useEffect(() => {
    if (!trapFocus) return;
    const previous = document.activeElement as HTMLElement | null;
    // Focus the first control, or the panel itself when it has none (a read-only preview).
    const focusFirst = () => {
      const panel = panelRef.current;
      (initialFocus === "panel" ? panel : (panel?.querySelector<HTMLElement>(FOCUSABLE) ?? panel))?.focus();
    };
    // A control that took focus on mount (autoFocus on the Report textarea) keeps it; the close
    // button of a DialogHeader must not steal it just by coming first in the DOM.
    if (!panelRef.current?.contains(document.activeElement)) focusFirst();

    const onFocusIn = (e: FocusEvent) => {
      if (!isTopmost()) return;
      const root = panelRef.current;
      if (!root) return;
      // B367: a menu the dialog opens (a Radix dropdown, portalled to <body>) may hold focus; pulling
      // it back made the menu and the trap hand focus to each other until the stack overflowed.
      if (e.target instanceof Element && e.target.closest("[data-radix-popper-content-wrapper]")) return;
      if (e.target instanceof Node && !root.contains(e.target)) {
        focusFirst();
      }
    };
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
      if (previous && document.contains(previous)) previous.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trapFocus]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (trapFocus && e.key === "Tab") {
      const nodes = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
      if (nodes.length > 0) {
        e.preventDefault();
        const i = nodes.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey ? (i <= 0 ? nodes.length - 1 : i - 1) : (i + 1) % nodes.length;
        nodes[next]?.focus();
      }
    }
    onPanelKeyDown?.(e);
  };

  return createPortal(
    <div
      // T1851: the shell owns the enter motion too - backdrop fade + panel rise, 120 ms each, once for
      // every dialog. Close is instant: the shell unmounts with its caller, nothing lingers.
      className={backdropClassName ? `lc-enter-fade ${backdropClassName}` : "lc-enter-fade"}
      style={{ ...backdropStyle, zIndex: layer }}
      data-testid={backdropTestId ?? "dialog-backdrop"}
      onClick={closeOnBackdrop ? onClose : undefined}
    >
      <div
        ref={panelRef}
        // ARIA lives on the PANEL, which is the dialog; the div above it is the backdrop. Two of
        // the six merged dialogs had it on the backdrop instead — that is why a test could "click
        // the dialog" to dismiss it.
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
        className={panelClassName ? `lc-enter-rise ${panelClassName}` : "lc-enter-rise"}
        style={{ outline: "none", ...panelStyle }}
        data-testid={panelTestId}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * R12 (review 2026-09-29): the modal half of the shell for an overlay that keeps its own markup and
 * keys (the model / effort pickers, palette, search, usage and diagnostics panels, the image viewer,
 * the reader). Eight of them had no focus trap and no focus restore; the pickers left focus in the
 * composer, so an arrow key reached the composer's history recall before the picker. This joins the
 * shell's stack (topmost rule, `anyDialogOpen`), moves focus into the overlay unless a control there
 * already took it, keeps Tab inside, and gives focus back on close. The root needs `tabIndex={-1}`.
 */
export function useModalLayer(rootRef: RefObject<HTMLElement | null>, active = true): void {
  const id = useId();
  useEffect(() => {
    if (!active) return;
    openStack.push(id);
    const previous = document.activeElement as HTMLElement | null;
    const isTop = () => openStack[openStack.length - 1] === id;
    if (rootRef.current && !rootRef.current.contains(document.activeElement)) {
      rootRef.current.focus({ preventScroll: true });
    }
    const onFocusIn = (e: FocusEvent) => {
      const root = rootRef.current;
      if (!isTop() || !root) return;
      if (e.target instanceof Node && !root.contains(e.target)) root.focus({ preventScroll: true });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const root = rootRef.current;
      if (e.key !== "Tab" || !isTop() || !root) return;
      e.preventDefault();
      const nodes = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (nodes.length === 0) {
        root.focus({ preventScroll: true });
        return;
      }
      const i = nodes.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? nodes.length - 1 : i - 1) : (i + 1) % nodes.length;
      nodes[next]?.focus();
    };
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("keydown", onKeyDown, true);
      const i = openStack.indexOf(id);
      if (i >= 0) openStack.splice(i, 1);
      if (previous && document.contains(previous)) previous.focus({ preventScroll: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, id]);
}
