// R13 (pre-release review 2026-09-29): a few controls are drawn as a span / img / table row with an
// onClick and nothing else, so a keyboard user could not reach or press them. These props make such
// an element a button to the keyboard and to screen readers without changing how it looks (a real
// <button> would bring its own box and font). Enter and Space press it, as on a button.
import type { KeyboardEvent } from "react";

export function keyActivate(
  onActivate: (e: KeyboardEvent<HTMLElement>) => void,
  label?: string,
  /** false for an image: it stays an `img` to assistive tech (its alt names it), and is focusable. */
  asButton = true,
) {
  return {
    ...(asButton ? { role: "button" as const } : {}),
    tabIndex: 0,
    ...(label ? { "aria-label": label } : {}),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      onActivate(e);
    },
  };
}
