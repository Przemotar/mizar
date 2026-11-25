// s698 #6: renders the in-app confirm (confirmStore) — the dialog-plugin-free replacement for
// window.confirm (whose ACL rejected close-guard confirms in dev). Mounted once at the App root
// (main shell AND detached windows — both close tabs).
//
// s836 point 7 / F3 (s835 audit, cost a live session): Enter was armed GLOBALLY, in the capture
// phase, on `window`. An Enter meant for something else - in the audit it was a keystroke sent to a
// pane's ⋯ menu - reached this listener, confirmed the destructive branch and killed a running
// session together with the app. Enter is handled INSIDE the dialog now, with the focus trapped in
// it, and the focused default is Cancel. Escape stays global: cancelling from anywhere is safe.
//
// T1792 (s847): the trap, the Escape handler, the backdrop and the ARIA attributes moved into the
// shared `Dialog` shell — the behaviours are identical, they are simply no longer this file's
// private copy. The shell focuses the first control (Cancel), so the safe default still holds.

import { useConfirmStore } from "@/stores/confirmStore";
import { Dialog } from "../ui/Dialog";

export function ConfirmHost() {
  const pending = useConfirmStore((s) => s.pending);
  const settle = useConfirmStore((s) => s.settle);
  const settleChoice = useConfirmStore((s) => s.settleChoice);
  const rememberChecked = useConfirmStore((s) => s.rememberChecked);
  const setRememberChecked = useConfirmStore((s) => s.setRememberChecked);

  const onDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter") return;
    // Enter activates the FOCUSED button (Cancel by default) - never "Confirm" by position.
    e.preventDefault();
    const active = document.activeElement as HTMLElement | null;
    const choice = active?.dataset.confirmChoice;
    if (choice && pending?.choices) settleChoice(choice);
    else settle(active?.dataset.confirmAction === "confirm");
  };

  if (!pending) return null;
  // B171: the shell's card (no head: a confirm has no close button, it is answered). The message is
  // the title; the "Confirm" eyebrow restated the obvious and is gone. The primary is neutral.
  return (
    <Dialog
      onClose={() => settle(false)}
      ariaLabel="Confirm"
      // A confirm must be ANSWERED: no backdrop dismiss. Esc stays: cancelling is the safe
      // direction. Both are the shell's props now, not a second implementation (T1792).
      closeOnBackdrop={false}
      onPanelKeyDown={onDialogKeyDown}
      backdropTestId="confirm-host"
      panelClassName="lc-dialog is-card"
      // B193: a choice ask carries three buttons with long labels ("Keep running in background"):
      // a wider card keeps them on one row on Windows' fonts too
      panelStyle={{ width: pending.choices ? 520 : 440 }}
    >
      {/* B236 (F37): an ask with a title shows it as the dialog's title (as every other dialog has),
          and the message as the body line under it; a plain ask stays one line. */}
      {pending.title ? (
        <>
          <h2 className="lc-dialog-title" data-testid="confirm-title">{pending.title}</h2>
          <p className="lc-dialog-text">{pending.message}</p>
        </>
      ) : (
        <p className="lc-dialog-text is-primary">{pending.message}</p>
      )}
      <div className="lc-dialog-actions">
        <button
          type="button"
          className="btn-ghost"
          onClick={() => settle(false)}
          data-confirm-action="cancel"
          data-testid="confirm-cancel"
          autoFocus={!pending.focusChoice}
        >
          {pending.cancelLabel ?? "Cancel"}
        </button>
        {pending.choices ? (
          // T1818: a multi-choice ask. Cancel stays first and focused; the primary choice is the
          // filled one, the rest are outlined like Cancel.
          pending.choices.map((c) => (
            <button
              key={c.value}
              type="button"
              className={c.primary ? "btn-primary" : "btn-ghost"}
              onClick={() => settleChoice(c.value)}
              data-confirm-choice={c.value}
              data-testid={`confirm-choice-${c.value}`}
              // B518: only a choice that loses nothing may hold the focus (Enter) instead of Cancel
              autoFocus={pending.focusChoice === c.value}
            >
              {c.label}
            </button>
          ))
        ) : (
          <button
            type="button"
            className={pending.danger ? "btn-primary is-danger" : "btn-primary"}
            onClick={() => settle(true)}
            data-confirm-action="confirm"
            data-testid="confirm-confirm"
          >
            {pending.confirmLabel ?? "Confirm"}
          </button>
        )}
      </div>
      {/* B518 (the maintainer's pick 2026-11-17): "remember my choice" - the next close does it without asking. */}
      {pending.rememberLabel && (
        <label className="lc-dialog-remember" data-testid="confirm-remember">
          <input type="checkbox" checked={rememberChecked} onChange={(e) => setRememberChecked(e.target.checked)} />
          {pending.rememberLabel}
        </label>
      )}
    </Dialog>
  );
}
