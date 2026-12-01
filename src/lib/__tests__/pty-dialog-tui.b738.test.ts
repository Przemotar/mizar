// B738 (run task 18; measured on Claude Code 2.1.332, B732's probe - the titles neutral here): /artifacts
// opens a browser of the account's artifacts - tabs, a search box, one row per artifact ("⧉ <title>
// <meta>", "↳" for a public copy), "↓ N more", and a key line that wraps. The card lists them with
// Attach (Enter) and Copy URL (c); delete and rename stay in Claude Code's screen.
import { describe, expect, it } from "vitest";
import { dialogKeyAtPlan, dialogSelectPlan, parseDialogTui } from "@/lib/pty-dialog-tui";

const RULE = "─".repeat(118);
const BOX = "─".repeat(114);
const ARTIFACTS = [
  "❯ /artifacts", RULE, RULE,
  "  Artifacts  All   Mine   Shared   Pinned",
  `  ╭${BOX}╮`, `  │ ⌕ Search artifacts…${" ".repeat(95)}│`, `  ╰${BOX}╯`,
  "  ❯ ⧉ Alpha phrasebook                                  ★ · private · 1w ago",
  "    ⧉ Beta trip plan                                    private · 3h ago",
  "    ↳ Gamma essay                                       public · 1d ago",
  "    ⧉ Brand mark variants                               private · 7h ago",
  "    ↓ 380 more",
  "  c to copy url · d to delete · p to unpin · / to search · r to refresh · Enter to attach · Ctrl+R to rename · Esc to",
  "  close",
];

describe("B738: /artifacts' browser as a card", () => {
  it("one row per artifact with its meta, the caret's selected, the count of the rest", () => {
    const s = parseDialogTui(ARTIFACTS);
    expect(s).toMatchObject({ title: "Artifacts", artifacts: true, after: ["↓ 380 more"] });
    expect(s?.options).toEqual([
      { pos: 0, label: "Alpha phrasebook", selected: true, value: "★ · private · 1w ago" },
      { pos: 1, label: "Beta trip plan", selected: false, value: "private · 3h ago" },
      { pos: 2, label: "Gamma essay", selected: false, value: "public · 1d ago" },
      { pos: 3, label: "Brand mark variants", selected: false, value: "private · 7h ago" },
    ]);
  });

  it("Attach is Enter on the row, Copy URL is Claude Code's c on it", () => {
    expect(dialogSelectPlan(2)).toEqual([{ keys: "\x1b[B\x1b[B", delayMs: 0 }, { keys: "\r", delayMs: 150 }]);
    expect(dialogKeyAtPlan(1, "c")).toEqual([{ keys: "\x1b[B", delayMs: 0 }, { keys: "c", delayMs: 150 }]);
    expect(dialogKeyAtPlan(0, "c")).toEqual([{ keys: "c", delayMs: 0 }]);
  });

  it("without the browser's key line it is not the browser", () => {
    expect(parseDialogTui(ARTIFACTS.slice(0, -2))).toBeNull();
  });
});
