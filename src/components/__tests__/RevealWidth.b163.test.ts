// B163 (owner 2026-10-13, a shot of an open "Ran a command" group): a long command in a row inside
// an open group ran past the pane's right edge, with no ellipsis and its chevron pushed out of view;
// the same row outside a group truncated fine. The group's body sits in `Reveal`, a one-column grid
// whose implicit `auto` column grew to the command's one-line width.
//
// FAILS BEFORE: `.lc-reveal` had no column template and its inner box no `min-width: 0`.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(__dirname, "..", "..", "shell.css"), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, `rule ${selector}`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};

describe("B163 - an open group never widens past its pane", () => {
  it("the reveal grid's column may shrink below its content", () => {
    expect(rule(".lc-reveal")).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });
  it("and so may its inner box", () => {
    expect(rule(".lc-reveal > .lc-reveal-inner")).toMatch(/min-width:\s*0/);
  });
});
