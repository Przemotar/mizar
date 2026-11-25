// B134: the two letters that stand for an agent on its pane and in the left panel - the first
// letters of its first two words ("delta-ops" -> DO, "sandbox" -> SA).
export function agentInitials(name: string): string {
  // Audit 2026-11-20: only letters and digits make a word - a worktree session's label ends in the
  // branch glyph, and "alpha ⎇" became "A⎇".
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const s = words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0] ?? name).slice(0, 2);
  return s.toUpperCase();
}

/**
 * B316 (Mac QA run 2026-10-23): the initials one session shows, on its pane header and on its row in
 * the left panel - from ONE source, the tab's label: the project's display name (what the project
 * row, its tooltips, the palette and the session row print; a rename changes it, the id never does).
 * The header read the agent id and the panel the label, so one session read "QC" and "C4".
 */
export function tabInitials(tab: { label: string; agentId: string }): string {
  return agentInitials(tabAgentName(tab));
}

/** B321: the name one session's project goes by on its pane header's crumb - the same label its
 *  initials come from (and the left panel's session row prints), the id only when it has none. */
export function tabAgentName(tab: { label: string; agentId: string }): string {
  return tab.label.trim() || tab.agentId;
}

// B191 exception: ink computed against a project identity colour, not a theme role.
/** Text that stays legible on the agent's colour: dark on a light colour, white on a dark one. */
export function inkOn(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "#ffffff";
  const n = parseInt(m[1]!, 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  // the ink with the higher WCAG contrast. The old cut at luminance 0.36 gave white at 2.6:1 on the
  // purple, pink, indigo and red swatches (found by the B230 renders); the two inks tie near 0.19.
  const DARK_LUM = 0.0069; // #141414
  const onWhite = 1.05 / (lum + 0.05);
  const onDark = (lum + 0.05) / (DARK_LUM + 0.05);
  return onDark > onWhite ? "#141414" : "#ffffff";
}
