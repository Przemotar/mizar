// B530 (his screenshot 2026-11-18: a reply with a numbered list read as "WAITING FOR YOUR ANSWER /
// Mizar cannot read this menu"): Claude Code draws a named session's name INTO the prompt box's
// top rule (MEASURED on 2.1.327, a --bg session started with --name):
//
//   ──────────────────────────────────────────── greeting bash session ─
//   ❯ <typed or suggested text>
//   ──────────────────────────────────────────────────────────────────────
//
// Every reader that wanted a rule of nothing but `─` missed the box: the composer was "not found",
// the menu sensor read the whole screen, and a numbered list plus a quoted "Enter to select" in the
// conversation became an unreadable menu. One definition of the rule for every reader.

const LABEL_MAX = 80;

/** A prompt box rule: `─` from edge to edge, or with one short label in it (a session's name). */
export function isPromptRule(line: string, minDashes = 10): boolean {
  const t = line.trim();
  if (!t.startsWith("─") || !t.endsWith("─")) return false;
  const dashes = t.match(/─/g)?.length ?? 0;
  if (dashes < minDashes) return false;
  const labels = t.split(/─+/).filter((s) => s.trim());
  if (labels.length === 0) return true;
  // one label, set off by a space on each side, short (a name, not a row of text between rules)
  return labels.length === 1 && labels[0]!.trim().length <= LABEL_MAX && /^\s.*\S\s$/.test(labels[0]!);
}
