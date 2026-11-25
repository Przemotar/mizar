// T1832 (owner s849 09:42) — a question whose options carry 2-3 line descriptions is taller than a
// short pane's PTY grid. The screen the launcher reads (the xterm VIEWPORT, 30 rows here) then
// starts mid-description of option 1: the question header, option 1's label and the caret are in
// the scrollback. MEASURED in the code before the fix: `PtyLiveStatus` handed `parseAuqMenu` the
// viewport only (T1796 gave the scrollback to the /usage parser alone), the walk up from the footer
// never met option 1, the 1..N continuity gate returned null, and the pane fell to "The launcher
// cannot read this menu" (his screenshot `auq-long-options-unreadable-menu.png`).
//
// Reconstructed from that screenshot with the words replaced by a neutral question of the same
// shape (row widths as a ~70-column pane, three-line option descriptions).

import { describe, it, expect } from "vitest";
import { parseAuqMenu, parseAuqMenuWithScrollback } from "@/lib/pty-auq";

const SCROLLBACK = [
  "⏺ For Android the simplest route is a free app called HTTP Shortcuts.",
  "",
  "─".repeat(68),
  " ☐ Channel",
  "",
  "How should the assistant reach you on its own (weekend suggestions,",
  "reminders, \"how did it go?\")?",
  "",
  "❯ 1. ntfy (push notifications)",
  "     A free app; the assistant sends a short message to your phone, and",
];
const VIEWPORT = [
  "     you reply through the Claude app or a shortcut. The simplest, ready",
  "     in an hour.",
  "  2. Telegram",
  "     A bot you hold a normal two-way conversation with: you send links",
  "     and reports, it answers. Needs a small free relay in the cloud",
  "     (e.g. a Cloudflare Worker). More work, but a comfortable chat and a",
  "     good weekend project.",
  "  3. Google Calendar + Gmail",
  "     Already connected. Reminders as events with an alarm, suggestions",
  "     as e-mails. No new apps, but it feels less like a conversation",
  "     and the inbox fills up easily.",
  "  4. ntfy first, Telegram later",
  "     Start with ntfy to check quickly whether proactive messages suit",
  "     you at all. Add Telegram later if two-way conversation turns out",
  "     to be missing.",
  "  5. Type something.",
  "─".repeat(68),
  "  6. Chat about this",
  "",
  "Enter to select · ↑↓ navigate · Esc to cancel",
];

describe("T1832 a question taller than the pane", () => {
  it("THE CAUSE: the viewport alone cannot be parsed (option 1 and the caret scrolled away)", () => {
    expect(parseAuqMenu(VIEWPORT)).toBeNull();
  });

  it("THE FIX: read with the scrollback rows above it, the menu is complete and drivable", () => {
    const menu = parseAuqMenuWithScrollback(VIEWPORT, SCROLLBACK);
    expect(menu).not.toBeNull();
    expect(menu!.options.map((o) => o.index)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(menu!.options.map((o) => o.label).slice(0, 4)).toEqual([
      "ntfy (push notifications)",
      "Telegram",
      "Google Calendar + Gmail",
      "ntfy first, Telegram later",
    ]);
    expect(menu!.options[0]!.selected).toBe(true);
    expect(menu!.options[0]!.desc).toMatch(/^A free app.*ready in an hour\.$/);
    // The question wraps over two rows here; the parser keeps its long-standing split (last row =
    // header, the rows above = preamble) - what this fix owes is that BOTH are back on the card.
    expect(`${menu!.preamble} ${menu!.header}`).toMatch(/^How should the assistant reach you.*how did it go/);
  });

  it("a menu that fits the viewport is parsed from the viewport, exactly as before", () => {
    const fits = ["Pick one?", "", "❯ 1. Apple", "  2. Banana", "", "Enter to select · ↑↓ navigate · Esc to cancel"];
    const menu = parseAuqMenuWithScrollback(fits, ["Older question?", "❯ 1. from an older question"]);
    expect(menu).not.toBeNull();
    expect(menu).toEqual(parseAuqMenu(fits));
    expect(menu!.header).toBe("Pick one?");
  });

  it("no footer on the viewport = no menu, whatever the scrollback holds", () => {
    expect(parseAuqMenuWithScrollback(["just prose", "  2. a numbered line"], SCROLLBACK)).toBeNull();
  });
});
