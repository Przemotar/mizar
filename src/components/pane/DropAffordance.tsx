import type { RefObject } from "react";
import { usePaneDragStore } from "@/stores/paneDragStore";
import { dropAffordanceBox } from "@/lib/use-pane-drag";

/**
 * B224 (owner pick C): what a drop at the pointer would do, drawn in the grid - a slim ghost card
 * standing in the gap (insert) or the target pane dimmed with "Swap". It is the only reader of the
 * drag's live store, so a pointer move re-renders this and nothing else (not the grid, not a pane).
 */
export function DropAffordance({ gridRef }: { gridRef: RefObject<HTMLDivElement | null> }) {
  const target = usePaneDragStore((s) => s.target);
  if (!target) return null;
  const box = dropAffordanceBox(target, gridRef.current);
  if (!box) return null;
  // keyed on the place, so moving to another gap or pane fades the new one in
  if (target.kind === "insert") {
    return (
      <div
        key={`gap-${target.index}-${Math.round(target.gap.x)}-${Math.round(target.gap.top)}`}
        className="lc-drop-ghost"
        data-testid="drop-ghost"
        data-index={target.index}
        style={box}
        aria-hidden
      />
    );
  }
  return (
    <div key={`swap-${target.tabId}`} className="lc-drop-swap" data-testid="drop-swap" data-target={target.tabId} style={box} aria-hidden>
      <span className="lc-drop-swap__label">⇄ Swap</span>
    </div>
  );
}
