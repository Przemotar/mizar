// @vitest-environment jsdom
//
// B231 (owner 2026-10-18: nine panes felt sluggish): the gloss on the spinner's verb and a running
// group's header moves layers by transform only. Animating background-position on clipped text cost
// ~640 of ~735 ms of main-thread work per second with five panes mid-turn (scripts/perf/nine-panes.mjs).
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Shimmer } from "../ui/Shimmer";

const css = readFileSync(join(__dirname, "..", "..", "styles.css"), "utf8");
/** the body of one `@keyframes` block (they are written on one line) */
const keyframes = (name: string) => css.split(/\r?\n/).find((l) => l.startsWith(`@keyframes ${name} `)) ?? "";

describe("B231: the gloss moves by transform", () => {
  it("draws the text once for readers: the moving copy is aria-hidden", () => {
    const { container } = render(<Shimmer>Forging…</Shimmer>);
    expect(container.querySelector(".lc-shim-win")?.getAttribute("aria-hidden")).toBe("true");
    expect(container.textContent).toBe("Forging…Forging…");
  });
  it("its keyframes animate transform and nothing else", () => {
    for (const k of ["lc-shim-win", "lc-shim-copy"]) {
      const body = keyframes(k);
      expect(body, k).toMatch(/transform/);
      expect(body, k).not.toMatch(/background|width|left|color/);
    }
  });
  it("no rule animates a text gloss by background-position any more", () => {
    expect(css).not.toMatch(/\.lc-spinner-verb\s*\{[^}]*animation/);
    expect(css).not.toMatch(/\.lc-action-shimmer/);
  });
});
