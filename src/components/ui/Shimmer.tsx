// B231 (owner 2026-10-18: "9 panes open and it feels sluggish at times"): the gloss that sweeps the
// spinner's verb and a running tool group's header. It used to animate `background-position` on
// text clipped to its background - a style recalc and a repaint every frame, per pane; measured with
// nine panes, five of them mid-turn: ~640 of ~735 ms of main-thread work per second. Same look now
// by moving layers only: the text is drawn as itself, and a narrow window slides across it holding
// a copy of the text in the highlight colour, the copy sliding the other way so it stays in place.
// Both moves are `transform`, which the compositor runs without repainting.
import type { CSSProperties, ReactNode } from "react";

export function Shimmer({ children, className = "", style, highlight }: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** the highlight's colour (CSS); default: the shared shimmer highlight */
  highlight?: string;
}) {
  return (
    <span className={`lc-shim ${className}`} style={highlight ? ({ ...style, ["--lc-shim-hl" as string]: highlight } as CSSProperties) : style}>
      {children}
      <span className="lc-shim-win" aria-hidden>
        <span className="lc-shim-copy">{children}</span>
      </span>
    </span>
  );
}
