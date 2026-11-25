// The pane's "View settings" popover (pane ⋯ > Conversation > View settings…).
//
// B72 (owner 2026-10-06): it carries the pane's own sounds and desktop alerts. B264 (owner
// 2026-10-21): the Normal / Debug usage mode it was born with (T1759), the mode's feature
// checkboxes and the per-mode ⚙ are gone; the popover keeps only what is still a choice.
//
// It is mounted in the header row as an anchor with no visible control of its own: the ⋯ menu
// opens it.

import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface ViewSettingsProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** B72: the pane's own sounds and desktop alerts. */
  paneSounds: { on: boolean; toggle: () => void };
}

export function ViewSettings({ open, onOpenChange, paneSounds }: ViewSettingsProps) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  // B72 (gate state 127): the anchor is a point near the header's right edge, and a popover
  // anchored to it ran out of a narrow pane on the left (the pane clips it). It moves right until
  // it fits inside the pane.
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    if (!open) {
      setShift(0);
      return;
    }
    const el = popRef.current;
    if (!el) return;
    const pane = el.closest(".lc-pane");
    const minLeft = (pane ? pane.getBoundingClientRect().left : 0) + 8;
    const left = el.getBoundingClientRect().left + shift;
    setShift(left < minLeft ? minLeft - left : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Escape and an outside click both close it.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) onOpenChange(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onOpenChange(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onOpenChange]);

  return (
    <div ref={boxRef} data-testid="view-settings" style={{ position: "relative", display: "flex", alignItems: "center" }}>
      {open && (
        <div
          ref={popRef}
          data-testid="view-settings-popover"
          style={{
            position: "absolute",
            right: -shift,
            top: 24,
            zIndex: 40,
            width: 320,
            background: "var(--bg-elevated)",
            border: "1px solid var(--border)",
            borderRadius: 8,
            padding: "8px 10px",
            boxShadow: "var(--shadow-popover)",
            fontSize: 12,
            color: "var(--fg-secondary)",
            textAlign: "left",
          }}
        >
          <div
            style={{
              textTransform: "uppercase",
              fontSize: 11,
              letterSpacing: "0.06em",
              color: "var(--fg-muted)",
              marginBottom: 4,
            }}
          >
            This pane
          </div>
          <label
            title="A sound and a desktop alert when this pane's turn ends, when Claude waits for you (a question, a permission, a plan) and when the session stops with an error. Settings > Attention sets them for every pane."
            style={{ display: "flex", gap: 6, alignItems: "baseline", padding: "2px 0", cursor: "pointer" }}
          >
            <input type="checkbox" data-testid="pane-sounds" checked={paneSounds.on} onChange={paneSounds.toggle} />
            <span>Sounds and alerts</span>
          </label>
        </div>
      )}
    </div>
  );
}
