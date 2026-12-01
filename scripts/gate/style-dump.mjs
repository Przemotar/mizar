// B654: a page's computed styles as hashes per element path (and its ::before / ::after), for proving
// a stylesheet reorganisation changes no style. Two hashes per element: the declared look (every
// property but the box geometry) and the geometry (sizes and offsets, which also move with text that
// differs between two runs - a clock, an age). Used by the gate when GATE_STYLE_DUMP is set; compared
// by scripts/style-dump-diff.mjs. Animations and transitions are stopped first.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export async function dumpStyles(page, file, raw = Boolean(process.env.GATE_STYLE_DUMP_RAW)) {
  await page.addStyleTag({ content: "*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }" });
  const out = await page.evaluate((raw) => {
    const hash = (s) => {
      let h = 2166136261;
      for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
      return (h >>> 0).toString(36);
    };
    const skip = /^(transition|animation|caret-color)/;
    const geometry = /^(width|height|inline-size|block-size|left|right|top|bottom|inset|perspective-origin|transform-origin|d|x|y|r|cx|cy)$|^inset-/;
    const styleOf = (el, pseudo) => {
      const cs = getComputedStyle(el, pseudo);
      if (pseudo && (cs.content === "none" || cs.content === "normal")) return ["", ""];
      // sorted: the engine lists custom properties in no fixed order
      const props = [];
      for (let i = 0; i < cs.length; i++) if (!skip.test(cs[i])) props.push(cs[i]);
      props.sort();
      const look = props.filter((p) => !geometry.test(p)).map((p) => p + ":" + cs.getPropertyValue(p)).join(";");
      const geo = props.filter((p) => geometry.test(p)).map((p) => p + ":" + cs.getPropertyValue(p)).join(";");
      return [look, geo];
    };
    const res = {};
    const walk = (el, path) => {
      const [a, b, c] = [styleOf(el), styleOf(el, "::before"), styleOf(el, "::after")];
      const look = a[0] + "|" + b[0] + "|" + c[0];
      const geo = a[1] + "|" + b[1] + "|" + c[1];
      res[path] = raw ? look + "#" + geo : hash(look) + "#" + hash(geo);
      const counts = {};
      for (const ch of el.children) {
        const tag = ch.tagName.toLowerCase();
        counts[tag] = (counts[tag] ?? 0) + 1;
        walk(ch, `${path}>${tag}${counts[tag]}`);
      }
    };
    walk(document.documentElement, "html");
    return res;
  }, raw);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(out));
}
