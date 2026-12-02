// B798 (cc-update 2.1.334, D0082: /plugin walked tab by tab, row by row, page by page first): Claude
// Code 2.1.333+ draws /plugin anew - a Built-in tab, `Esc to close` on its lists, `✔` / `[ ]` / `→` /
// `+` marks, sections, pages with `Label:  value` rows and actions, an options screen. The reader of
// 2.1.278 wanted `Esc to go back` and the old marks: no card for any tab, and the generic dialog card
// read the screens as nonsense (the tab row as its title, section headings as choices).
// Fixtures plugin-*-2.1.334 (the capturing account's own names replaced, the columns kept).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { parsePluginTui, pluginKeyAtPlan, pluginArrowPlan, pluginSearchPlan } from "@/lib/pty-plugin-tui";
import { parseDialogTui } from "@/lib/pty-dialog-tui";

const screen = (n: string) => parseFixtureFile(readFileSync(join(__dirname, "..", "tui-fixtures", `plugin-${n}-2.1.334.txt`), "utf8"), n).lines;
const read = (n: string) => parsePluginTui(screen(n))!;
const drawn = (n: string) => read(n).tabs.filter((t) => t.current).map((t) => t.title);
const rows = (n: string) => read(n).rows.map((r) => `${r.selected ? ">" : " "}${r.mark ?? "-"} ${r.label}${r.note ? ` (${r.note})` : ""}${r.value ? ` = ${r.value}` : ""}`);

describe("B798 - /plugin's lists on 2.1.334", () => {
  it("Discover: picks ([ ]) with their meta and description, the tab told by its search box", () => {
    const s = read("discover-list");
    expect(s.view).toBe("list");
    expect(drawn("discover-list")).toEqual(["Discover"]);
    expect(s.tabs.map((t) => t.title)).toEqual(["Discover", "Installed", "Built-in", "Marketplaces", "Errors", "Stats"]);
    expect(s.rows[0]).toMatchObject({ label: "frontend-design", mark: "off", selected: true, meta: "Anthropic Directory · 1.3M installs", desc: "Frontend design skill for UI/UX implementation" });
    expect(s.keys).toMatchObject({ toggle: true, search: true, favorite: null, back: "Close" });
    expect(s.notes).toEqual(["↓ 3878 more"]);
  });

  it("Installed: sections and kinds", () => {
    const s = read("installed-list");
    expect(drawn("installed-list")).toEqual(["Installed"]);
    expect(s.rows.slice(0, 4).map((r) => `${r.section}/${r.label}/${r.meta}`)).toEqual([
      "Not used recently/alpha-tool/Plugin · team-skills · 1 skill · not used in 40 days",
      "Not used recently/bravo/Plugin · team-skills · 6 skills · not used in 40 days",
      "Not used recently/lang-server-lsp/Plugin · claude-plugins-official · not used in 139 days",
      "Built-in/claude-artifacts/MCP",
    ]);
    expect(s.keys).toMatchObject({ toggle: true, favorite: "favorite" });
  });

  it("Built-in: the rows, a Space'd one about to turn off, and favorite / unfavorite", () => {
    expect(drawn("builtin-list")).toEqual(["Built-in"]);
    expect(rows("builtin-list").slice(0, 5)).toEqual([" on Easel", " on └ easel", " on Example prompts", " on Spinner tips", ">on Spinner verbs"]);
    expect(rows("builtin-toggled")[4]).toBe(">changing Spinner verbs (will turn off)");
    expect(read("builtin-toggled").notes).toContain("Changes apply when you close this menu");
    expect(read("builtin-list").keys?.favorite).toBe("favorite");
    expect(read("builtin-favorite").keys?.favorite).toBe("unfavorite");
  });

  it("Marketplaces: Add marketplace and the marketplaces with their source", () => {
    const s = read("marketplaces");
    expect(drawn("marketplaces")).toEqual(["Marketplaces"]);
    expect(s.rows[0]).toMatchObject({ label: "Add marketplace", mark: "add", selected: true });
    expect(s.rows[1]).toMatchObject({ label: "Anthropic Directory", mark: "on", desc: "Built in" });
    expect(s.keys?.toggle).toBe(false);
  });

  it("Errors: a tab of text", () => {
    expect(read("errors-empty")).toMatchObject({ view: "text", text: ["No plugin errors"] });
    expect(drawn("errors-empty")).toEqual(["Errors"]);
  });

  it("Stats, taller than the pane: read with its tab row from the scrollback", () => {
    const lines = screen("stats");
    expect(parsePluginTui(lines)).toBeNull();
    const back = ["", "─".repeat(60), "  Plugins  Discover   Installed   Built-in   Marketplaces   Errors   Stats", ""];
    const s = parsePluginTui(lines, () => back)!;
    expect(s.view).toBe("text");
    expect(s.tabs.find((t) => t.current)?.title).toBe("Stats");
  });
});

describe("B798 - /plugin's pages on 2.1.334", () => {
  it("a Discover plugin: its rows, the warning, the install scopes", () => {
    const s = read("discover-details");
    expect(s).toMatchObject({ view: "details", heading: "frontend-design", scopeMenu: true });
    expect(s.info?.map((i) => i.label)).toEqual(["Marketplace", "Version", "Author", "Repository"]);
    expect(rows("discover-details")).toEqual([">- Install for you (user scope)", " - Install for all collaborators on this repository (project scope)", " - Install for you, in this repo only (local scope)", " - Open homepage", " - View repository", " - Not now"]);
    expect(s.keys?.back).toBe("Back");
  });

  it("an installed plugin and a built-in one: their actions", () => {
    expect(read("installed-details").rows.map((r) => r.label)).toEqual(["Disable plugin", "Add to favorites", "Mark for update", "Update now", "Uninstall", "Usage", "Back to plugin list"]);
    expect(read("builtin-details")).toMatchObject({ heading: "Easel" });
    expect(read("builtin-details").rows.map((r) => r.label)).toEqual(["Disable plugin", "Add to favorites", "Configure options", "Usage", "Back to plugin list"]);
    expect(read("builtin-details").info?.find((i) => i.label === "ID")?.value).toBe("cc-plugin-easel@builtin");
  });

  it("a marketplace: its actions", () => {
    expect(read("marketplace-details").rows.map((r) => r.label)).toEqual(["Browse plugins (3794)", "Update marketplace (last updated 12/2/2026)", "Turn off (plugins installed from it stay installed)"]);
  });

  it("Configure options: values changed with ←/→, Save, Esc cancels", () => {
    const s = read("builtin-configure");
    expect(s).toMatchObject({ view: "options", heading: "Configure Easel" });
    expect(rows("builtin-configure")).toEqual([">- Auto charts = true", " - Auto charts: servers to skip", " - Save"]);
    expect(s.keys).toMatchObject({ change: true, back: "Cancel" });
  });
});

describe("B798 - Add marketplace", () => {
  it("is the dialog card's field, with the source shapes under it", () => {
    const d = parseDialogTui(screen("add-marketplace"));
    expect(d).toMatchObject({ title: "Add marketplace", enterLabel: "Add", input: { label: "Marketplace source", placeholder: "anthropics/claude-plugins-official" } });
    expect(d?.after.map((l) => l.split(/\s+/)[0])).toEqual(["GitHub:", "SSH:", "URL:", "Folder:"]);
  });
});

describe("B798 - Discover searched (qa-run C58, a pane)", () => {
  it("the words in the box, the filtered rows, Clear, the keys in the box", () => {
    const s = read("discover-search");
    expect(s.view).toBe("list");
    expect(s.search).toBe("diff");
    expect(s.rows[0]).toMatchObject({ label: "Security Guidance", mark: "off", selected: true });
    expect(s.keys).toMatchObject({ back: "Clear", inSearch: true, toggle: false });
  });
});

describe("B798 - a footer's own keys", () => {
  it("Marketplaces with a marketplace under the caret offers u (update) and d (turn off) for it", () => {
    const lines = screen("marketplaces").map((l) => (/Enter to select · Esc to close/.test(l) ? "  ↑/↓ to navigate · ←/→ to switch · u to update · d to turn off · Enter to select · Esc to close" : l));
    expect(parsePluginTui(lines)?.keys?.extra).toEqual([{ key: "u", label: "Update" }, { key: "d", label: "Turn off" }]);
  });
  it("f stays the favorite key, not an extra", () => {
    expect(read("builtin-list").keys?.extra).toEqual([]);
  });
});

describe("B798 - the keys", () => {
  it("Space / f on a row: the move, then the key, as separate writes", () => {
    expect(pluginKeyAtPlan(-2, " ")).toEqual([{ keys: "\x1b[A\x1b[A", delayMs: 0 }, { keys: " ", delayMs: 150 }]);
    expect(pluginKeyAtPlan(0, "f")).toEqual([{ keys: "f", delayMs: 0 }]);
  });
  it("a tab by its distance; an option's value after its row", () => {
    expect(pluginArrowPlan(2)).toEqual([{ keys: "\x1b[C\x1b[C", delayMs: 0 }]);
    expect(pluginArrowPlan(-1, 1)).toEqual([{ keys: "\x1b[B", delayMs: 0 }, { keys: "\x1b[D", delayMs: 150 }]);
  });
  it("search: `/`, then the words", () => {
    expect(pluginSearchPlan("diff")).toEqual([{ keys: "/", delayMs: 0 }, { keys: "diff", delayMs: 150 }]);
  });
});
