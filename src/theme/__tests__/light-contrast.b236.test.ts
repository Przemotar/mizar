// B236 (F13): the light theme's quiet text and status dots stay legible on the grounds they sit on -
// 4.5:1 for text (the muted step: status line labels, subagent rows, a locked project's name), 3:1
// for a dot (a locked project's ring is drawn in the muted colour), and the green "ready" text. The
// ratios are computed from the tokens themselves (src/theme/tokens.css, the Tailwind palette it
// names), so a token that drifts lighter fails here. The rendered check is the gate state
// 236-f13-light-faint-light (it found the faint items: opacity dimming, not the tokens).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appCss } from "@/__tests__/helpers/app-css";

const ROOT = join(__dirname, "..", "..", "..");
const tokens = readFileSync(join(ROOT, "src", "theme", "tokens.css"), "utf8");
const palette = readFileSync(join(ROOT, "node_modules", "tailwindcss", "theme.css"), "utf8");

/** The light block: `html:not(.dark), :root:not(.dark) { ... }`. */
const light = (() => {
  const at = tokens.indexOf(":root:not(.dark) {");
  return tokens.slice(at, tokens.indexOf("\n}", at));
})();

function decl(block: string, name: string): string | null {
  const m = new RegExp(`${name.replace(/[-]/g, "\\-")}\\s*:\\s*([^;]+);`).exec(block);
  return m ? m[1].trim() : null;
}

function resolve(name: string): string {
  const v = decl(light, name) ?? decl(palette, name);
  if (!v) throw new Error(`no value for ${name}`);
  const ref = /^var\((--[\w-]+)\)$/.exec(v);
  return ref ? resolve(ref[1]) : v;
}

type Rgb = [number, number, number];

function oklchToRgb(l: number, c: number, h: number): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
  return lin.map((v) => {
    const x = Math.min(1, Math.max(0, v));
    return 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
  }) as Rgb;
}

function toRgb(css: string): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(css);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as Rgb;
  const ok = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(css);
  if (ok) return oklchToRgb(Number(ok[1]) / (ok[2] ? 100 : 1), Number(ok[3]), Number(ok[4]));
  throw new Error(`unparsed colour ${css}`);
}

const lum = (rgb: Rgb) => {
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
};
const ratio = (fg: string, bg: string) => {
  const [a, b] = [lum(toRgb(resolve(fg))), lum(toRgb(resolve(bg)))].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
};

const GROUNDS = ["--bg-base", "--bg-surface", "--bg-elevated"];

describe("B236 F13: the light theme's quiet text and dots, from the tokens", () => {
  it.each(GROUNDS)("the muted text reaches 4.5:1 on %s", (bg) => {
    expect(ratio("--fg-muted", bg)).toBeGreaterThanOrEqual(4.5);
  });
  it.each(GROUNDS)("the green 'ready' text reaches 4.5:1 on %s", (bg) => {
    expect(ratio("--fg-ok", bg)).toBeGreaterThanOrEqual(4.5);
  });
  it.each(GROUNDS)("a dot drawn in the muted colour (a locked project's ring) reaches 3:1 on %s", (bg) => {
    expect(ratio("--fg-muted", bg)).toBeGreaterThanOrEqual(3);
  });
  it("the converter is right on a known pair (black on white is 21:1)", () => {
    const [a, b] = [lum([255, 255, 255]), lum([0, 0, 0])];
    expect((a + 0.05) / (b + 0.05)).toBeCloseTo(21, 5);
  });
});

describe("B236 F13: quiet is a colour, not an opacity", () => {
  const read = (p: string) => readFileSync(join(ROOT, "src", ...p.split("/")), "utf8");
  it("an unconfirmed model in the status line takes the muted colour (65 % opacity was 3.8:1)", () => {
    const src = read("components/pane/PaneStatusline.tsx");
    expect(src).toMatch(/data-observed=/);
    const r = appCss().match(/\.lc-pane-status \.model-label\[data-observed="0"\] \{([^}]*)\}/)?.[1];
    expect(r).toBeTruthy();
    expect(r).not.toMatch(/opacity|color/); // the line's own colour stays
    expect(appCss()).toMatch(/\.lc-pane-status \{[^}]*color: var\(--fg-muted\)/);
  });
  it("a locked project's row is not dimmed by opacity, its dot is a ring", () => {
    expect(read("components/sidebar/AgentSidebar.tsx")).not.toMatch(/opacity: agent\.locked/);
    const shell = appCss();
    expect(shell).toMatch(/\.lc-sidebar \.lc-sb-prow:disabled \{ opacity: 1; color: var\(--fg-muted\); \}/);
    expect(shell).toMatch(/\.dot\.is-hold \{[^}]*inset 0 0 0 1\.5px var\(--fg-muted\)/);
  });
});
