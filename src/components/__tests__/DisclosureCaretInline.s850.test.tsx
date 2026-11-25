// @vitest-environment jsdom
//
// s850 after-fix verification of the icon swap (HIGH regression): the disclosure chevrons rendered
// ABOVE their label - the subagent bar's "Show" / "Hide", "List N done", and the Classic subagent
// report's "Details". Tailwind's preflight sets every <svg> to `display: block`; the buttons held
// the SVG without a flex parent, so the caret took a line of its own. FAILS BEFORE: the caret had
// no inline display, the three buttons were not inline-flex.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("../claude/Markdown", () => ({ Markdown: ({ children }: { children: string }) => <div>{children}</div> }));

import { FoldCaret, ExpandCaret } from "../ui/icons";

afterEach(cleanup);

const css = readFileSync(join(__dirname, "..", "..", "styles.css"), "utf8");
function rule(selector: string): string {
  const i = css.indexOf(`${selector} {`);
  expect(i, selector).toBeGreaterThanOrEqual(0);
  return css.slice(i, css.indexOf("}", i));
}

describe("a disclosure caret shares one line with its label", () => {
  it("the caret svg is inline, whatever its parent", () => {
    const { container } = render(
      <button>
        <FoldCaret open={false} /> Show <ExpandCaret expanded={false} /> Details
      </button>,
    );
    const svgs = container.querySelectorAll("svg");
    expect(svgs).toHaveLength(2);
    for (const s of svgs) expect(getComputedStyle(s).display).toBe("inline-block");
  });

  it("the subagent bar toggle and the 'List N done' fold are inline-flex rows", () => {
    // B226: the "List N done" row became the "N done" chip's toggle in the header row
    for (const sel of [".lc-subagents-head-toggle", ".lc-subagents-done-toggle"]) {
      const r = rule(sel);
      expect(r, sel).toMatch(/display:\s*inline-flex/);
      expect(r, sel).toMatch(/align-items:\s*center/);
    }
  });

});
