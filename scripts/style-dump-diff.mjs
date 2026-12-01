// B654: compare two GATE_STYLE_DUMP directories. A difference in an element's declared look (every
// computed property but the box geometry) is a style the change altered: listed, exit 1. A geometry
// difference alone is counted, not failed: text that differs between two runs (a clock, an age) moves
// sizes and offsets; read the states it names when the count is not small.
//   node scripts/style-dump-diff.mjs <before-dir> <after-dir>
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const [a, b] = process.argv.slice(2);
let states = 0;
let changed = 0;
const geoOnly = [];
const missing = [];
const look = (v) => (v ?? "").split("#")[0];
for (const f of readdirSync(a).filter((x) => x.endsWith(".json"))) {
  if (!existsSync(join(b, f))) {
    missing.push(f);
    continue;
  }
  states++;
  const x = JSON.parse(readFileSync(join(a, f), "utf8"));
  const y = JSON.parse(readFileSync(join(b, f), "utf8"));
  const keys = Object.keys({ ...x, ...y });
  const diff = keys.filter((k) => look(x[k]) !== look(y[k]));
  if (diff.length) {
    changed++;
    console.log(`${f}: ${diff.length} element(s) differ in look, e.g. ${diff.slice(0, 3).join("  ")}`);
    const k = diff[0];
    if (x[k]?.includes(":") && y[k]?.includes(":")) {
      const xs = new Set(look(x[k]).split(/[;|]/));
      const ys = new Set(look(y[k]).split(/[;|]/));
      console.log(`  ${k}: before ${[...xs].filter((p) => !ys.has(p)).slice(0, 6).join("; ")} | after ${[...ys].filter((p) => !xs.has(p)).slice(0, 6).join("; ")}`);
    }
  } else if (keys.some((k) => x[k] !== y[k])) geoOnly.push(f);
}
console.log(`style-dump-diff: ${states} states compared, ${changed} with a different look, ${geoOnly.length} with geometry only${missing.length ? `, ${missing.length} only before` : ""}`);
if (geoOnly.length) console.log(`  geometry only: ${geoOnly.slice(0, 12).join(", ")}${geoOnly.length > 12 ? " ..." : ""}`);
process.exit(changed ? 1 : 0);
