// @vitest-environment jsdom
//
// B409: the user bubble's fill is 99 % opaque, never 100 %. At device scale factor 1 Chromium keeps
// LCD text for a paint chunk whose text sits on a known-opaque background and refuses to merge that
// row into the composited scroller's contents layer; the row got its own layer and every row after
// it (overlapping it through T1827's overflow-clip-margin) got one too - 291 of 310 layers at four
// busy panes (scripts/perf/window.mjs PERFW_LAYERS=1; the mechanism in scripts/perf/layer-bisect.mjs).
// A fill 1 % short of opaque has no LCD text to protect: 35 layers.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(process.cwd(), "src/components/claude/messages.css"), "utf8");
const rule = (sel: string) => css.slice(css.indexOf(`${sel} {`), css.indexOf("}", css.indexOf(`${sel} {`)));

describe("B409: the user bubble never paints a fully opaque fill", () => {
  it("the bubble, a strip nobody typed and a plugin's prompt are 1 % short of opaque", () => {
    expect(rule(".lc-user-msg")).toMatch(/background: color-mix\(in srgb, var\(--user-msg-bg, var\(--bg-elevated\)\) 99%, transparent\)/);
    for (const sel of [".lc-user-msg[data-injected]", ".lc-plugin-prompt"]) expect(rule(sel)).toMatch(/background: color-mix\(in srgb, var\(--bg-elevated\) 99%, transparent\)/);
  });
});
