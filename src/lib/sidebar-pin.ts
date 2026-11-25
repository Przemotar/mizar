// B155 (A4, owner 2026-10-13): the sidebar is pinned (a column) or hidden (the grid takes the whole
// window; a 6 px edge zone slides it in over the panes). Below 1200 px the sidebar unpins itself;
// pinning it by hand there is allowed and remembered until the window grows past 1200 px.
//
// `userHidden` is his persisted choice (Cmd/Ctrl+B, the toggle). `narrowPin` is the by-hand pin
// made while the window is narrow - in memory only, cleared when the window grows past the line.
// Pure, so the rule is a unit test.

/** Below this window width the sidebar unpins itself. */
export const AUTO_UNPIN_PX = 1200;

export interface PinState {
  userHidden: boolean;
  narrowPin: boolean;
}

export function isNarrow(width: number): boolean {
  return width > 0 && width < AUTO_UNPIN_PX;
}

/** Is the sidebar drawn as a column? */
export function sidebarPinned(s: PinState, width: number): boolean {
  if (isNarrow(width)) return s.narrowPin;
  return !s.userHidden;
}

/** The toggle / Cmd+B: flips what is on screen. Narrow, it pins or unpins by hand for this stretch. */
export function togglePin(s: PinState, width: number): PinState {
  if (isNarrow(width)) {
    // Pinning by hand while narrow also clears a stored "hidden", so the sidebar stays when the
    // window grows past the line; unpinning by hand leaves the stored choice alone.
    return s.narrowPin ? { ...s, narrowPin: false } : { userHidden: false, narrowPin: true };
  }
  return { userHidden: !s.userHidden, narrowPin: false };
}

/** A window resize: growing past the line forgets the by-hand narrow pin. */
export function resizePin(s: PinState, width: number): PinState {
  if (!isNarrow(width) && s.narrowPin) return { ...s, narrowPin: false };
  return s;
}
