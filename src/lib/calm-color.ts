// A project's colour as Mizar draws it: the picked hue at one lightness and one strength, so no project shouts over
// another and amber stays the one strong colour ("needs you"). The palette has a light and a deep row of the same hues
// (project-prefs.ts), so two lightnesses are kept apart. Counted here, not by CSS `oklch(from ...)`: WebKit on macOS 13 lacks it.

const LIGHT = { l: 0.76, c: 0.085 };
const DEEP = { l: 0.64, c: 0.095 };
/** Between the palette's two rows: the light one starts at 0.78, the deep one ends at 0.63. */
const DEEP_BELOW = 0.7;
/** Under this a colour is a grey and gets no hue. */
const GREY_CHROMA = 0.04;

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toSrgb = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/** OKLab of a hex colour (Björn Ottosson's matrices). */
export function oklab(hex: string): [l: number, a: number, b: number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => toLinear(v / 255)) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const q = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * q - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * q + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * q - 0.808675766 * s,
  ];
}

function hexOf(l: number, a: number, b: number): string {
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ];
  return `#${rgb.map((v) => Math.round(toSrgb(Math.min(1, Math.max(0, v))) * 255).toString(16).padStart(2, "0")).join("")}`;
}

const known = new Map<string, string>();

/** The colour drawn for a picked one; what is no hex colour goes through as it is. */
export function calmColor(hex: string): string {
  const hit = known.get(hex);
  if (hit) return hit;
  const lab = oklab(hex);
  if (!lab) return hex;
  const { l, c } = lab[0] < DEEP_BELOW ? DEEP : LIGHT;
  const chroma = Math.hypot(lab[1], lab[2]);
  const k = chroma < GREY_CHROMA ? 0 : c / chroma;
  const out = hexOf(l, lab[1] * k, lab[2] * k);
  known.set(hex, out);
  return out;
}
