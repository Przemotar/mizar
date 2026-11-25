// s698 #6: in-app confirm — replaces the Tauri dialog-plugin `window.confirm` shim, which the
// runtime ACL rejected in dev ("dialog.confirm not allowed. Command not found") despite the
// compiled capabilities carrying dialog:allow-confirm (plugin-level defect; capabilities, ACL
// manifest and window label all verified correct). An in-app modal has no ACL surface, matches
// the app's styling, and is unit-testable. Safe default: unmounted host / double-ask → resolve
// false (never "confirmed by accident").

import { create } from "zustand";

/** T1818: one non-cancel button of a multi-choice ask. */
export interface ConfirmChoice {
  value: string;
  label: string;
  /** `primary` = the accent-filled button (the recommended, safe choice). */
  primary?: boolean;
}

interface PendingConfirm {
  message: string;
  /** B236 (F37): the question as the dialog's title; `message` is then the line under it. */
  title?: string;
  resolve: (ok: boolean) => void;
  /** s836 point I: the buttons' own words. A dialog that asks "update now or wait?" and answers
   *  with "Confirm / Cancel" makes the operator translate; the labels travel with the question. */
  confirmLabel?: string;
  cancelLabel?: string;
  /** B188 (owner 2026-10-14): the confirm ends or removes something - its button is red, not the
   *  honey commit colour. */
  danger?: boolean;
  /** T1818: set = a multi-choice ask. The host renders these instead of the single Confirm, and a
   *  click settles through `resolveChoice`; Cancel / Esc still go through `resolve(false)`. */
  choices?: ConfirmChoice[];
  resolveChoice?: (value: string, remember: boolean) => void;
  /** B518: a "remember my choice" box under the buttons, with this label. */
  rememberLabel?: string;
  /** B518: the choice that holds the focus (and Enter) instead of Cancel - only for a choice that
   *  loses nothing ("Keep running in background"). */
  focusChoice?: string;
}

/** B518: the extras of a choice ask. */
export interface ChooseOptions {
  title?: string;
  rememberLabel?: string;
  focusChoice?: string;
}

export interface ConfirmLabels {
  /** B236 (F37): a title (the question); the message becomes the body under it. */
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** B188: a destructive confirm (ends a session, removes a project, drops a safeguard) - red. */
  danger?: boolean;
}

interface ConfirmState {
  pending: PendingConfirm | null;
  /** Ask the user. Resolves false immediately when another ask is already pending
   *  (no confirm queue — the second destructive intent should be re-issued deliberately). */
  ask: (message: string, labels?: ConfirmLabels) => Promise<boolean>;
  /** T1818: ask with several actions. Resolves the chosen `value`, or null on Cancel / Esc /
   *  another ask already pending (same safe default as `ask`). */
  choose: (message: string, choices: ConfirmChoice[], cancelLabel?: string) => Promise<string | null>;
  /** B518: a choice ask with a "remember my choice" box; resolves the value and the box. */
  chooseRemember: (
    message: string,
    choices: ConfirmChoice[],
    cancelLabel: string | undefined,
    opts: ChooseOptions,
  ) => Promise<{ value: string; remember: boolean } | null>;
  /** B518: the "remember my choice" box of the pending ask. */
  rememberChecked: boolean;
  setRememberChecked: (on: boolean) => void;
  /** Settle the pending ask (button click / Esc / Enter). No-op without a pending ask. */
  settle: (ok: boolean) => void;
  /** Settle a multi-choice ask with one of its values. No-op without one. */
  settleChoice: (value: string) => void;
}

export const useConfirmStore = create<ConfirmState>((set, get) => ({
  pending: null,
  rememberChecked: false,
  setRememberChecked: (rememberChecked) => set({ rememberChecked }),
  chooseRemember: (message, choices, cancelLabel, opts) => {
    if (get().pending) return Promise.resolve(null);
    return new Promise((resolve) => {
      set({
        rememberChecked: false,
        pending: {
          message,
          cancelLabel,
          choices,
          title: opts.title,
          rememberLabel: opts.rememberLabel,
          focusChoice: opts.focusChoice,
          resolve: () => resolve(null),
          resolveChoice: (value, remember) => resolve({ value, remember }),
        },
      });
    });
  },
  ask: (message, labels) => {
    if (get().pending) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      set({ pending: { message, resolve, ...labels } });
    });
  },
  choose: (message, choices, cancelLabel) => {
    if (get().pending) return Promise.resolve(null);
    return new Promise<string | null>((resolve) => {
      set({
        pending: {
          message,
          cancelLabel,
          choices,
          // Cancel / Esc / an Enter on Cancel all land here, and none of them is a choice.
          resolve: () => resolve(null),
          resolveChoice: resolve,
        },
      });
    });
  },
  settle: (ok) => {
    const p = get().pending;
    if (!p) return;
    set({ pending: null });
    p.resolve(ok);
  },
  settleChoice: (value) => {
    const p = get().pending;
    if (!p?.resolveChoice) return;
    const remember = get().rememberChecked;
    set({ pending: null, rememberChecked: false });
    p.resolveChoice(value, remember);
  },
}));

/** Imperative helper for non-React call sites (close-guard). */
export function confirmInApp(message: string, labels?: ConfirmLabels): Promise<boolean> {
  return useConfirmStore.getState().ask(message, labels);
}

/** Imperative multi-choice helper (T1818: the update / window-close interrupt guard). */
export function chooseInApp(
  message: string,
  choices: ConfirmChoice[],
  cancelLabel?: string,
): Promise<string | null> {
  return useConfirmStore.getState().choose(message, choices, cancelLabel);
}
