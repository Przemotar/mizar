// B169 (owner 2026-10-13, a shot of OPEN SESSIONS with a horizontal scrollbar): a row with a long
// project name and a subagent state ("claude-launcher" + "◌ subagent · 1:23") was wider than the
// 288 px sidebar, because the name and the state were both `flex: none`. The name now gives way
// with an ellipsis, the state stays whole, and the list never scrolls sideways.
//
// FAILS BEFORE: the name rule was `flex: none` and the list had no `overflow-x`.
// B236 (F1, 2026-10-19): the order of giving way is reversed - a long state ("subagent 0:04 · you
// can write") took the whole row and left only the badge, so now the name stays whole (up to 60 % of
// the row) and the state gives way with an ellipsis. The layout itself is checked by the gate
// (177-b155-2-sidebar-*); this pins the rules.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(__dirname, "..", "..", "shell.css"), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, `rule ${selector}`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};

describe("B169 - an open-session row fits the sidebar", () => {
  it("the list never scrolls sideways", () => {
    expect(rule(".lc-sb-open-list")).toMatch(/overflow-x:\s*hidden/);
  });

  it("the project name stays whole up to 60 % of the row, then an ellipsis", () => {
    const name = rule(".lc-sidebar .lc-sb-session-agent");
    expect(name).toMatch(/flex:\s*0 0 auto/);
    expect(name).toMatch(/max-width:\s*60%/);
    expect(name).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("the state gives way with an ellipsis", () => {
    const state = rule(".lc-sidebar .lc-sb-session-state");
    expect(state).toMatch(/flex:\s*0 1 auto/);
    expect(state).toMatch(/min-width:\s*0/);
    expect(state).toMatch(/text-overflow:\s*ellipsis/);
    expect(state).toMatch(/display:\s*block/);
  });
});
