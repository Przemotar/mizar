// B55 (owner report 2026-10-05 06:56): a subagent's permission prompt stood in the terminal for
// minutes ("Bash command · from the general-purpose agent", Yes / No) and the pane showed only the
// spinner. A permission prompt carries no question id, so a `turn-result` clears its card; the
// screen poller handed a menu on only when its key CHANGED, so the same prompt, still waiting,
// never came back. And the key held header + options only: the countdown froze, and a second
// prompt with the same Yes / No looked like the first.
//
// FAILS BEFORE: menuScreenKey / shouldHandOnMenu did not exist; the poller's inline key ignored the
// permission and a cleared card was never handed on again.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MENU_REFRESH_MS, menuScreenKey, parseAuqMenu, shouldHandOnMenu } from "../pty-auq";
import { auqReduce, AUQ_INITIAL } from "../auq-lifecycle";

function fixture(name: string): string[] {
  const raw = readFileSync(join(__dirname, "..", "tui-fixtures", name), "utf8");
  return raw.slice(raw.indexOf("\n---\n") + 5).replace(/\n$/, "").split("\n");
}

const SUB = parseAuqMenu(fixture("permission-subagent-rm-2.1.289.txt"))!;
const MAIN = fixture("permission-dangerous-rm-2.1.289.txt");

describe("B55 - a permission prompt that stays on screen stays on the pane", () => {
  it("THE CASE: cleared by a turn result while still waiting, the card comes back on the next hand-on", () => {
    let s = auqReduce(AUQ_INITIAL, { kind: "buffer-menu", menu: SUB });
    s = auqReduce(s, { kind: "hold-release" });
    expect(s.menu?.source).toBe("permission");
    s = auqReduce(s, { kind: "turn-result" });
    expect(s.menu).toBeNull();
    // the poller: same key, a second later -> handed on again
    const key = menuScreenKey(SUB);
    expect(shouldHandOnMenu(key, key, 10_000 + MENU_REFRESH_MS, 10_000)).toBe(true);
    s = auqReduce(s, { kind: "buffer-menu", menu: SUB });
    s = auqReduce(s, { kind: "hold-release" });
    expect(s.menu?.permission?.agent).toBe("general-purpose");
  });

  it("an unchanged menu is not handed on ten times a second", () => {
    const key = menuScreenKey(SUB);
    expect(shouldHandOnMenu(key, key, 10_100, 10_000)).toBe(false);
  });

  it("the countdown ticking is a change", () => {
    const at = (t: string) => parseAuqMenu(MAIN.map((l) => l.replace("1:58", t)))!;
    expect(menuScreenKey(at("1:57"))).not.toBe(menuScreenKey(at("1:58")));
  });

  it("Claude's message above the prompt ends before Claude Code's spinner row", () => {
    expect(SUB.pendingText).toBe("The agent is running that command in the background. You'll be notified when it\ncompletes.");
  });

  it("two prompts with the same Yes / No are two keys", () => {
    const other = parseAuqMenu(MAIN)!;
    expect(other.options.map((o) => o.label)).toEqual(SUB.options.map((o) => o.label));
    expect(menuScreenKey(other)).not.toBe(menuScreenKey(SUB));
  });
});
