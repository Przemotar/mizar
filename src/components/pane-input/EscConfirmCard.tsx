// B391 (the maintainer's pick 2026-11-01, variant 1 "Ask first", docs/redesign/b391/SPEC.md): the card an Esc opens
// over the prompt box while a turn runs. The turn keeps running behind it. Enter or a second Esc
// (the pane's own Esc listener) stops it; any other key, a click elsewhere or "Keep working" closes
// the card and the key goes on to where it was typed.

import { useEffect, useRef } from "react";
import { confirmEscStop, useEscConfirmStore } from "@/lib/esc-confirm";
import { Kbd } from "@/components/ui/Kbd";

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn"]);

export function EscConfirmCard({ tabId, agentName }: { tabId: string; agentName?: string }) {
  const open = useEscConfirmStore((s) => s.openTab === tabId);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = () => useEscConfirmStore.getState().close(tabId);
    // capture: Enter must not reach the composer (it would send the draft) while the card asks
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || MODIFIERS.has(e.key)) return;
      if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        confirmEscStop(tabId);
        return;
      }
      close();
    };
    const onDown = (e: MouseEvent) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      close();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
    };
  }, [open, tabId]);

  if (!open) return null;
  return (
    <div ref={ref} className="lc-esc-confirm" role="alertdialog" aria-labelledby={`esc-confirm-${tabId}`} data-testid="esc-confirm">
      <div className="lc-esc-confirm__title" id={`esc-confirm-${tabId}`}>
        Interrupt this turn?
      </div>
      <div className="lc-esc-confirm__desc">
        {agentName ? `${agentName} is working.` : "Claude is working."} What it did so far stays. Esc again interrupts too.
      </div>
      <div className="lc-esc-confirm__row">
        <button type="button" className="btn-ghost is-sm" data-testid="esc-confirm-keep" onClick={() => useEscConfirmStore.getState().close(tabId)}>
          Keep working
        </button>
        <button type="button" className="btn-primary is-sm is-danger" data-testid="esc-confirm-stop" onClick={() => confirmEscStop(tabId)}>
          Interrupt <Kbd keys="Enter" />
        </button>
      </div>
    </div>
  );
}
