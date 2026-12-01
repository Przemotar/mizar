// B373 (c) (owner 2026-10-26, "as you recommend"): A - only the active pane's gloss moves; B - the
// stream's overscan below the view is halved (above it stays: halving it broke gate b183-13-keep).
// Both cut the main-thread work of several busy panes.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appCss } from "@/__tests__/helpers/app-css";

const css = appCss();
const messages = readFileSync(join(__dirname, "..", "claude", "Messages.tsx"), "utf8");

describe("B373 (c)", () => {
  it("A: a pane that is not active stops both moving layers of the gloss", () => {
    // B654: an ending gloss keeps its fade (the rule moved after it and names the ending one out)
    const rule = css.split(/\r?\n/).find((l) => l.startsWith(".lc-pane:not(.active) .lc-shim:not(.is-ending) > .lc-shim-win")) ?? "";
    expect(rule).toMatch(/\.lc-pane:not\(\.active\) \.lc-shim-copy/);
    expect(rule).toMatch(/animation:\s*none/);
  });
  it("A: the rule comes after the gloss's own animation, so it wins", () => {
    expect(css.indexOf(".lc-pane:not(.active) .lc-shim:not(.is-ending) > .lc-shim-win")).toBeGreaterThan(css.indexOf("animation: lc-shim-copy"));
  });
  it("B: the stream renders 3000 px above and 1000 px below the view", () => {
    expect(messages).toMatch(/increaseViewportBy=\{\{ top: 3000, bottom: 1000 \}\}/);
  });
});
