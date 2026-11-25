// B585 (9) (readers audit 2026-11-20, QA case C36 on real Claude Code 2.1.329): /plugin never became
// a card. Claude Code had drawn its Plugins screen - the tab row, `✶ Loading plugins…` and
// `←/→ to switch · Esc to close` - but the parser waited for `Esc to go back` and a row, so the pane
// showed only "Opening /plugin…", and after Esc the "opens as a card here in a moment" note stayed.
// The loading frame is the card now; once it is up the pane takes the promise note back (B315).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePluginTui } from "../pty-plugin-tui";

function fixture(name: string): string[] {
  const raw = readFileSync(join(__dirname, "..", "tui-fixtures", name), "utf8");
  return raw.slice(raw.indexOf("\n---\n") + 5).replace(/\n$/, "").split("\n");
}

describe("B585 (9) - the /plugin loading frame is the card", () => {
  it("reads the tabs and Claude Code's loading line, with no rows", () => {
    const s = parsePluginTui(fixture("plugin-tui-loading-2.1.329.txt"));
    expect(s).not.toBeNull();
    expect(s!.tabs.map((t) => t.title)).toEqual(["Discover", "Installed", "Marketplaces", "Errors", "Stats"]);
    expect(s!.loading).toBe("Loading plugins…");
    expect(s!.rows).toEqual([]);
    // Prose that names the tabs and loading, without Claude Code's footer, is no screen.
    expect(parsePluginTui(["Plugins  Discover   Installed   Marketplaces", "✶ Loading plugins…"])).toBeNull();
  });
});
