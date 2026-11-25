// T328 Phase 1: 1:1 port of claude-code/constants/figures.ts
// Unicode characters used in the UI for TUI parity.

const isMac = (() => {
  if (typeof navigator !== "undefined" && navigator.platform) {
    return /Mac|iPhone|iPad/i.test(navigator.platform);
  }
  return false;
})();

// macOS: ⏺ (better aligned), Windows/Linux: ●
export const BLACK_CIRCLE = isMac ? "⏺" : "●";
export const TEARDROP_ASTERISK = "✻";

// Tool result indicator (the claude TUI uses these glyphs in UserToolResultMessage)
export const TOOL_RESULT_ARROW = "⎿"; // ⎿ - bottom-left curve, used as result prefix
