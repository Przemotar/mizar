import { useEffect, useState } from "react";

// T328 Phase 1: claude logical color names → CSS variable references.
// Maps claude theme tokens (used in Ink Text components) to CSS vars.

export type ClaudeColor =
  | "error"
  | "success"
  | "warning"
  | "text"
  | "dim"
  | "secondaryText"
  | "suggestion"
  | "messageActionsBackground"
  | "diffAdded"
  | "diffRemoved"
  | "diffAddedDimmed"
  | "diffRemovedDimmed"
  | "permission"
  | "remember"
  | "claude";

export function colorFor(name: ClaudeColor | undefined): string | undefined {
  if (!name) return undefined;
  switch (name) {
    case "error":
      return "var(--lc-error)";
    case "success":
      return "var(--lc-success)";
    case "warning":
      return "var(--lc-warning)";
    case "text":
      return "var(--fg-primary)";
    case "dim":
      return "var(--fg-muted)";
    case "secondaryText":
      return "var(--fg-secondary)";
    case "suggestion":
      return "var(--accent-amber)";
    case "messageActionsBackground":
      return "var(--bg-elevated)";
    case "diffAdded":
      return "var(--lc-diff-added)";
    case "diffRemoved":
      return "var(--lc-diff-removed)";
    case "diffAddedDimmed":
      return "var(--lc-diff-added-dim)";
    case "diffRemovedDimmed":
      return "var(--lc-diff-removed-dim)";
    case "permission":
      return "var(--lc-permission)";
    case "remember":
      return "var(--lc-remember)";
    case "claude":
      return "var(--accent-amber)";
  }
}

export function bgColorFor(name: ClaudeColor | undefined): string | undefined {
  if (!name) return undefined;
  switch (name) {
    case "diffAdded":
      return "var(--lc-diff-added-bg)";
    case "diffRemoved":
      return "var(--lc-diff-removed-bg)";
    case "messageActionsBackground":
      return "var(--bg-elevated)";
    default:
      return colorFor(name);
  }
}

export function isDark(): boolean {
  return document.documentElement.classList.contains("dark");
}

/**
 * O19 (s845) — the same answer, but LIVE.
 *
 * `isDark()` is read once per render, and the theme lives in a class on `<html>`, not in a store.
 * A `memo`ised component whose props do not change (DiffView is one) therefore keeps the palette it
 * was born with when the theme is switched under it. MEASURED by the render gate's contrast scan,
 * which flips the class and re-scans without re-rendering: the diff kept its light-theme text on the
 * dark-theme background and scored 1.14:1 (`25-diffs-expanded-light`). The scan found a real defect -
 * the same thing happens to a user who toggles the theme with a diff open.
 *
 * So: one MutationObserver on the class attribute, and the component re-renders with the theme.
 */
export function useIsDark(): boolean {
  const [dark, setDark] = useState<boolean>(() => isDark());
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setDark(root.classList.contains("dark"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}
