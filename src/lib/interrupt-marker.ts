// Claude Code's record that he stopped a turn, written as a `user` row: "[Request interrupted by
// user]" (an Esc between calls) or "[Request interrupted by user for tool use]" (written after a
// call he declined at the permission prompt, a question he declined, or a call stopped by Esc while
// it ran).

const INTERRUPT_MARKER_RE = /^\[Request interrupted by user( for tool use)?\]$/;

/** "tool" for the tool-use form, "plain" for the bare one, null when the text is not the marker. */
export function interruptMarkerOf(text: string): "tool" | "plain" | null {
  const m = INTERRUPT_MARKER_RE.exec(text.trim());
  if (!m) return null;
  return m[1] ? "tool" : "plain";
}
