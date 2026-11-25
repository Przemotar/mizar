// L004 finding 7 (audit s853; owner 2026-09-28: "one Chip, three variants"). The app drew six chip
// styles (scope badges, question headers, the session marker, "multi-select", count pills, the
// "needs you" badge). One shape now - 18 px high, 4 px radius, 11 px / 590 - and three meanings:
//   neutral    a label or a fact (THIS APP, a question's header, a session id, 1/12)
//   status     a live count with its state dot (● 2 running, ● 0 done)
//   attention  the one amber fill: something needs you
// The CSS is `.lc-tag` in styles.css; class-based chips elsewhere (the sidebar capacity pill)
// share the same values there.

import type { HTMLAttributes, ReactNode } from "react";

export type ChipVariant = "neutral" | "status" | "attention";
export type ChipDot = "working" | "idle" | "done" | "waiting";

export function Chip({
  variant = "neutral",
  caps = false,
  mono = false,
  dot,
  active = false,
  className,
  children,
  ...rest
}: {
  variant?: ChipVariant;
  /** Uppercase with tracking - for labels (THIS APP, a question's header). */
  caps?: boolean;
  /** Monospaced - for ids and paths (a session id). */
  mono?: boolean;
  /** status only: the state dot in front of the count. */
  dot?: ChipDot;
  /** status only: the count is live (running > 0) - drawn in the primary text colour. */
  active?: boolean;
  className?: string;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLSpanElement>, "children">) {
  const cls = [
    "lc-tag",
    variant !== "neutral" ? `lc-tag--${variant}` : "",
    caps ? "is-caps" : "",
    mono ? "is-mono" : "",
    active ? "is-active" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <span className={cls} {...rest}>
      {dot && <span className={`lc-dot lc-dot--${dot}`} aria-hidden />}
      {children}
    </span>
  );
}
