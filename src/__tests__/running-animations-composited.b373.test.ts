// B373 (owner 2026-10-26: "squeeze out everything so it runs smoothly and fast, but not at the cost
// of quality and UX"): a mark that loops while a session works moves by transform / opacity only, so
// the compositor draws it and the main thread does not repaint every frame. The subagent row's sweep
// animated background-position: ~280 of ~546 ms/s of main-thread work with five busy panes
// (scripts/perf/busy-run.mjs). B220 and B231 had already moved the header band and the text gloss.
//
// A source scan of every stylesheet under src/: (1) no @keyframes animates background-position;
// (2) every animation that runs `infinite` names keyframes that animate transform / opacity only.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(__dirname, "..");

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return d.name === "node_modules" || d.name === "__tests__" ? [] : cssFiles(p);
    return d.name.endsWith(".css") ? [p] : [];
  });
}

const files = cssFiles(SRC).map((p) => ({
  file: relative(SRC, p).replace(/\\/g, "/"),
  css: readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""),
}));

/** the body of the brace block that opens at `open` (the index of its "{") */
function block(css: string, open: number): string {
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  return css.slice(open + 1);
}

/** every @keyframes name -> the properties its frames set */
const keyframes = new Map<string, { file: string; props: Set<string> }>();
for (const { file, css } of files) {
  for (const m of css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
    const body = block(css, m.index! + m[0].length - 1);
    // animation-* inside a frame (its timing function) animates nothing.
    const props = new Set([...body.matchAll(/([\w-]+)\s*:/g)].map((p) => p[1]).filter((n) => !n.startsWith("animation")));
    keyframes.set(m[1], { file, props });
  }
}

/** split on top-level commas (a var() fallback carries one) */
function splitTop(v: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of v) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  return [...out, cur];
}

/** every animation that loops forever: [file, keyframes name] */
const looping: Array<[string, string]> = [];
for (const { file, css } of files) {
  for (const m of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const decls = m[2];
    const iterInfinite = /animation-iteration-count\s*:\s*infinite/.test(decls);
    for (const a of decls.matchAll(/animation(?:-name)?\s*:\s*([^;]+)/g)) {
      for (const part of splitTop(a[1])) {
        if (!/\binfinite\b/.test(part) && !iterInfinite) continue;
        const name = part.trim().split(/\s+/).find((w) => keyframes.has(w));
        if (name) looping.push([file, name]);
      }
    }
  }
}

describe("B373: a mark that runs while a session works is compositor-only", () => {
  it("the scan sees the stylesheets and the looping marks (the sweep among them)", () => {
    expect(files.map((f) => f.file)).toEqual(expect.arrayContaining(["shell.css", "styles.css"]));
    expect(looping.map(([, n]) => n)).toEqual(expect.arrayContaining(["lc-sig-sweep", "lc-b217-sweep", "lc-shim-win"]));
  });

  it("no @keyframes animates background-position (a main-thread repaint every frame)", () => {
    const bad = [...keyframes].filter(([, k]) => k.props.has("background-position")).map(([n, k]) => `${k.file}: ${n}`);
    expect(bad).toEqual([]);
  });

  it("every infinite animation moves transform / opacity only", () => {
    const ok = new Set(["transform", "opacity", "translate", "scale", "rotate"]);
    const bad = looping
      .map(([file, name]) => [file, name, [...keyframes.get(name)!.props].filter((p) => !ok.has(p))] as const)
      .filter(([, , props]) => props.length > 0)
      .map(([file, name, props]) => `${file}: ${name} animates ${props.join(", ")}`);
    expect(bad).toEqual([]);
  });

  it("the subagent sweep is a transform on its band", () => {
    expect([...keyframes.get("lc-sig-sweep")!.props]).toEqual(["transform"]);
  });
});

describe("B373: the subagent sweep's band and its travel stay one pair", () => {
  it("a 35 % band travels -65 % .. 250.7143 % of its width (the old -35 % .. 135 % background-position)", () => {
    const shell = files.find((f) => f.file === "shell.css")!.css;
    const band = shell.match(/\.lc-subagent-sweep::after\s*\{([^}]*)\}/)![1];
    const width = Number(band.match(/width:\s*([\d.]+)%/)![1]) / 100;
    const kf = block(shell, shell.indexOf("{", shell.indexOf("@keyframes lc-sig-sweep")));
    const xs = [...kf.matchAll(/translateX\((-?[\d.]+)%\)/g)].map((m) => Number(m[1]) / 100);
    // the band's left edge as a share of the row, at each end, against the old layer's travel
    const free = 1 - width;
    expect(xs[0]! * width).toBeCloseTo(-0.35 * free, 4);
    expect(xs[xs.length - 1]! * width).toBeCloseTo(1.35 * free, 4);
  });
});
