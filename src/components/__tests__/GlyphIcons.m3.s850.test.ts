// Audit M1 + M3 remainders (s850): no text glyph stands in for an icon in the rendered UI (the
// copy/open marks, the collapse-steps chevron, the composer "+", arrows and check marks). A glyph
// that is the WHOLE content of an element, or a glyph literal rendered as a chevron/check, is the
// shape this gate catches. FAILS BEFORE: ActionGroup, PaneInput, StreamView, SubagentViewer,
// AssistantTextMessage, TerminalTile and six more drew them as text.
// Text that quotes a glyph (Claude Code's own status line, a checklist mirrored from the TUI, a
// system message prefix) is not an icon and is not matched.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..", "..");

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "__tests__") out.push(...files(p));
    } else if (name.endsWith(".tsx") && !name.includes(".test.")) {
      out.push(p);
    }
  }
  return out;
}

// The glyph alone on a JSX text line, or as a string literal of its own in an expression.
const GLYPHS = "⧉⌄⤒⤓⤢⤣✕▸▾▼▲›‹✓○↗";
// TaskToolUI mirrors Claude Code's own checklist marks (a checklist, not chrome); pinned by its test.
const EXEMPT = ["TaskToolUI.tsx"];
const ALONE = new RegExp(`^\\s*[${GLYPHS}]\\s*$`);
const LITERAL = new RegExp(`"(?:[${GLYPHS}]|\\\\u(?:29c9|2304|2922|25b8|25be|25bc|25b2|203a|2039|2713|25cb|2197|2192))(?: [A-Za-z]+)?"`);

describe("M3: icons are lucide, not text glyphs", () => {
  it("no component renders a glyph as an icon", () => {
    const hits: string[] = [];
    for (const f of files(root)) {
      if (EXEMPT.some((e) => f.endsWith(e))) continue;
      readFileSync(f, "utf8")
        .split(/\r?\n/)
        .forEach((line, i) => {
          const t = line.trim();
          if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*") || t.startsWith("{/*")) return;
          if (ALONE.test(line) || LITERAL.test(line)) hits.push(`${f.slice(root.length)}:${i + 1}: ${t}`);
        });
    }
    expect(hits).toEqual([]);
  });
});
