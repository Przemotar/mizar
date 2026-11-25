// B616: what the shell's CSS needs to know about the page, held as attributes on `.lc-shell`. It was
// 13 `.lc-shell:has(...)` rules (a version banner shows, the corner usage shows and with its rate, a
// pane sits in the top-right corner, that pane is the active one): the browser re-checked them over
// the document on every class change of any pane (a turn starting or ending, a pane made active), and
// without them the style time of the window actions about halved (MEASURED, scripts/perf/window.mjs:
// maximize 140-158 -> 93-102 ms, a pane's Full window 205 -> 128-134 ms, at rest 68-72 -> 43-45 ms).
// Each element that is the condition holds its flag while it is mounted; several may hold one.

import { useLayoutEffect, type RefObject } from "react";

export type ShellFlag = "data-has-banner" | "data-corner-usage" | "data-corner-rate" | "data-tr-pane" | "data-tr-active";

const held = new WeakMap<Element, Map<ShellFlag, number>>();

/** Hold `flag` on the shell around `el` until the returned release is called. */
function holdShellFlag(el: Element | null, flag: ShellFlag): () => void {
  const shell = el?.closest(".lc-shell");
  if (!shell) return () => {};
  const counts = held.get(shell) ?? new Map<ShellFlag, number>();
  held.set(shell, counts);
  counts.set(flag, (counts.get(flag) ?? 0) + 1);
  shell.setAttribute(flag, "");
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const n = (counts.get(flag) ?? 1) - 1;
    counts.set(flag, n);
    if (n <= 0) shell.removeAttribute(flag);
  };
}

/** The element in `ref` holds each of `flags` while mounted (before its first paint). */
export function useShellFlags(ref: RefObject<Element | null>, ...flags: Array<ShellFlag | false | null | undefined>): void {
  const key = flags.filter(Boolean).join(" ");
  useLayoutEffect(() => {
    const releases = (key ? (key.split(" ") as ShellFlag[]) : []).map((f) => holdShellFlag(ref.current, f));
    return () => releases.forEach((r) => r());
  }, [ref, key]);
}

/** A pane's `data-corner` names the top-right corner. */
const inTopRight = (corner: string | undefined): boolean => (corner ?? "").split(/\s+/).includes("tr");

const flagRefs = new Map<string, (el: Element | null) => (() => void) | undefined>();

/** A callback ref holding `flags` while its element is mounted; the same function for the same flags. */
export function shellFlagRef(...flags: Array<ShellFlag | false | null | undefined>): (el: Element | null) => (() => void) | undefined {
  const list = flags.filter(Boolean) as ShellFlag[];
  const key = list.join(" ");
  let ref = flagRefs.get(key);
  if (!ref) {
    ref = (el) => {
      if (!el) return undefined;
      const releases = list.map((f) => holdShellFlag(el, f));
      return () => releases.forEach((r) => r());
    };
    flagRefs.set(key, ref);
  }
  return ref;
}

/** The flags a grid pane holds: in the top-right corner, and the active one there. */
export function paneCornerFlags(corner: string | undefined, active: boolean): ShellFlag[] {
  if (!inTopRight(corner)) return [];
  return active ? ["data-tr-pane", "data-tr-active"] : ["data-tr-pane"];
}
