// B159 (7): `pnpm gate --changed` picks the state areas from what a change names.
import { describe, expect, it } from "vitest";
import { namesIn, pickAreas } from "../gate/changed.mjs";

const diff = (...lines) => ["--- a/x", "+++ b/x", "@@ -1 +1 @@", ...lines].join("\n");

describe("namesIn", () => {
  it("reads lc- classes and test ids from the changed lines only, plus a component's name", () => {
    const d = diff(" .lc-untouched { }", "+  <b className=\"lc-sb-clone\" />", '-  <div data-testid="clone-row">', "+  <i className=\"lc-sb-new\" />");
    const n = namesIn(d, "src/components/sidebar/CloneRows.tsx");
    expect([...n].sort()).toEqual(["CloneRows", "clone-row", "lc-sb-clone", "lc-sb-new"]);
  });
  it("a .ts file gets no name of its own", () => {
    expect([...namesIn(diff("+const x = 1;"), "src/lib/project-added.ts")]).toEqual([]);
  });
});

describe("pickAreas", () => {
  const areaTexts = {
    "01-core": "lc-pane lc-grid",
    "11-b155-shell": "lc-pane sidebar-project-list lc-sb-new",
    "13-b144-add-project": "lc-pane clone-row project-row",
    "20-b224-pane-drop": "lc-pane lc-drop-ghost",
  };
  it("an area that names what the change touches runs; the rest do not", () => {
    const r = pickAreas({
      files: ["src/components/sidebar/CloneRows.tsx"],
      diffs: { "src/components/sidebar/CloneRows.tsx": diff('+ <div data-testid="clone-row" />') },
      areaTexts,
    });
    expect(r.areas).toEqual(["13-b144-add-project"]);
    expect(r.uncovered).toEqual([]);
  });
  it("a name in most areas is set aside when narrower names exist", () => {
    const r = pickAreas({
      files: ["src/shell.css"],
      diffs: { "src/shell.css": diff("+.lc-pane .lc-sb-new { }") },
      areaTexts,
    });
    expect(r.areas).toEqual(["11-b155-shell"]);
    expect(r.tooBroad).toEqual(["lc-pane"]);
  });
  it("a broad name alone still picks its areas (better too many than none)", () => {
    const r = pickAreas({ files: ["src/shell.css"], diffs: { "src/shell.css": diff("+.lc-pane { }") }, areaTexts });
    expect(r.areas).toHaveLength(4);
  });
  it("a changed area file runs itself; a drawing file nothing names is reported; .ts logic and tests are not", () => {
    const r = pickAreas({
      files: ["scripts/gate/states/20-b224-pane-drop.mjs", "src/lib/quiet.ts", "src/components/Quiet.tsx", "src/lib/__tests__/quiet.test.ts"],
      diffs: { "src/lib/quiet.ts": diff("+export const q = 1;"), "src/components/Quiet.tsx": diff("+  return null;") },
      areaTexts,
    });
    expect(r.areas).toEqual(["20-b224-pane-drop"]);
    expect(r.uncovered).toEqual(["src/components/Quiet.tsx"]);
  });
  it("a component whose changed lines name nothing falls back to the test ids in the whole file", () => {
    const f = "src/components/sidebar/AgentSidebar.tsx";
    const r = pickAreas({
      files: [f],
      diffs: { [f]: diff("+  <CloneRows />") },
      fileTexts: { [f]: '<div data-testid="sidebar-project-list"><b data-testid={"zz-none"} /></div>' },
      areaTexts,
    });
    expect(r.areas).toEqual(["11-b155-shell"]);
  });
  // B490 (owner 2026-11-08: the quick gate ran 78 of 103 areas for a change to two logic files)
  it("B490: a class or test id written as a selector in code is read, not drawn - no name", () => {
    const d = diff('-  const pane = el.closest(".lc-pane");', "-  const v = document.querySelector(\"[data-testid='transcript']\");", '+  <div className="lc-ch-row" data-testid="ch-row" />');
    expect([...namesIn(d, "src/components/changes/ChangesView.tsx")].sort()).toEqual(["ChangesView", "ch-row", "lc-ch-row"]);
    // a stylesheet's selectors ARE what it draws
    expect([...namesIn(diff("+.lc-pane .lc-x { }"), "src/shell.css")].sort()).toEqual(["lc-pane", "lc-x"]);
  });
  it("B490: a .ts logic module with only broad names pulls no area; a drawing file still falls back", () => {
    const wide = { a1: "lc-pane", a2: "lc-pane", a3: "lc-pane", a4: "lc-pane lc-only-here" };
    const logic = pickAreas({ files: ["src/lib/x.ts"], diffs: { "src/lib/x.ts": diff('+  const c = "lc-pane";') }, areaTexts: wide });
    expect(logic.areas).toEqual([]);
    const css = pickAreas({ files: ["src/shell.css"], diffs: { "src/shell.css": diff("+.lc-pane { }") }, areaTexts: wide });
    expect(css.areas).toHaveLength(4);
  });
  it("B490: the scroll logic runs the areas that measure scrolling, and only those", () => {
    const texts = { "09-layout": "el.scrollTop = 0; lc-pane", "31-send": "jump-to-end lc-pane", "02-chips": "lc-pane lc-chip" };
    const r = pickAreas({ files: ["src/components/claude/messages/transcript-scroll.ts"], diffs: { "src/components/claude/messages/transcript-scroll.ts": diff("+  const x = 1;") }, areaTexts: texts });
    expect(r.areas.sort()).toEqual(["09-layout", "31-send"]);
  });
  it("only a literal test id counts, never an expression", () => {
    expect([...namesIn(diff("+ <i data-testid={done ? \"a-b\" : \"c-d\"} />", '+ <i data-testid="row-x" />'), "src/x.ts")]).toEqual(["row-x"]);
  });
});
