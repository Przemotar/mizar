// B323 review: the /usage report is read-only, but the poller returns as soon as it recognises it
// (PtyLiveStatus), before the question parsers. A permission prompt drawn on the same screen as
// the report must still read as a question, so the report is flagged read-only only when the
// viewport has no menu-like rows.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ownScreenAsks as usageScreenAsks } from "@/components/terminal/PtyLiveStatus";

const screen = (file: string) =>
  readFileSync(join(__dirname, "..", "tui-fixtures", file), "utf8").split("\n---\n")[1]!.replace(/\n$/, "").split("\n");

const USAGE = ["usage-tui.txt", "cost-tui.txt", "usage-tui-full-2.1.308.txt", "usage-tui-ratelimited-2.1.303.txt", "usage-tui-wrapped-row-2.1.309.txt"];
const PERMISSION = screen("permission-bash-2.1.303.txt");
const prompt = PERMISSION.slice(PERMISSION.findIndex((l) => /^ Bash command/.test(l)) - 1);

describe("B323 review - a report asks nothing unless a menu is drawn with it", () => {
  it.each(USAGE)("Claude Code's report alone (%s) asks nothing", (f) => {
    expect(usageScreenAsks(screen(f))).toBe(false);
  });
  it("a permission prompt drawn above the report asks", () => {
    expect(usageScreenAsks([...prompt.slice(0, -2), ...screen("usage-tui.txt")])).toBe(true);
  });
  it("a numbered menu with its caret anywhere on screen asks", () => {
    expect(usageScreenAsks([...screen("usage-tui-full-2.1.308.txt"), " ❯ 1. Yes", "   2. No"])).toBe(true);
  });
});
