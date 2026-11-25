// B159 (7): `pnpm gate --changed [ref]` runs only the state areas a change can reach, picked from
// the change itself: the names its changed lines carry (`lc-*` classes, `data-testid` values, the
// component's own name) looked up in the area files. A look while working, never the release
// verdict - the full gate still runs once before a release (CLAUDE.md rule 7).
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join, basename, extname } from "node:path";

// a literal test id only (`data-testid="clone-row"`, `={"clone-row"}`), never an expression
const TESTID = /data-testid=(?:\{\s*)?["'`]([a-z0-9][a-z0-9-]{2,})["'`]/g;

/** Every literal test id a file carries - the fallback when a component's changed lines name none. */
export function testIdsIn(text) {
  return new Set([...text.matchAll(TESTID)].map((m) => m[1]));
}

const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** The changed files against `ref` (default HEAD: the working tree), untracked ones included. */
export function changedFiles(cwd, ref = "HEAD") {
  const tracked = git(cwd, ["diff", "--name-only", ref]).split("\n");
  const untracked = git(cwd, ["ls-files", "--others", "--exclude-standard"]).split("\n");
  return [...new Set([...tracked, ...untracked])].filter(Boolean);
}

/** The names a change carries: from the diff's own lines (a big stylesheet is not read whole), and
 *  for a component its file name. Pure, so it is a unit test. */
export function namesIn(diffText, file) {
  const names = new Set();
  // B490: in code (not a stylesheet) a class or test id written as a SELECTOR - `closest(".lc-pane")`,
  // `[data-testid='transcript']` - is read, not drawn; counted, two such names pulled 78 of 103 areas.
  const selectorUse = !/\.css$/.test(file);
  for (const line of diffText.split("\n")) {
    if (!/^[+-]/.test(line) || /^(\+\+\+|---)/.test(line)) continue;
    for (const m of line.matchAll(/\blc-[a-z0-9]+(?:-[a-z0-9]+)*/g)) {
      if (selectorUse && line[m.index - 1] === ".") continue;
      names.add(m[0]);
    }
    for (const m of line.matchAll(TESTID)) {
      if (selectorUse && line[m.index - 1] === "[") continue;
      names.add(m[1]);
    }
    for (const m of line.matchAll(/getByTestId\(["']([a-z0-9-]+)/g)) names.add(m[1]);
  }
  const ext = extname(file);
  if (ext === ".tsx") names.add(basename(file, ext));
  return names;
}

/** B490: the logic modules that decide where the transcript scrolls, and the areas that measure it. */
export const SCROLL_LOGIC = /transcript-scroll.ts$/; // the transcript scroll's one owner (2026-11-25)
const SCROLL_AREA = /scrollTop|scrollHeight|jump-to-end|distanceFromEnd/;

/** Which areas to run: an area whose own file changed, or whose text names something the change
 *  touches. A name found in more than `broad` of the areas says little on its own and is set aside
 *  (reported), unless it is the only name a drawing file has. B490: 0.6 -> 0.3; a .ts module (logic,
 *  its unit tests cover it) with only broad names pulls no area, except the scroll logic, which runs
 *  the areas that measure scrolling. */
export function pickAreas({ files, diffs, areaTexts, fileTexts = {}, broad = 0.3 }) {
  const areas = Object.keys(areaTexts);
  const picked = new Map(); // area -> reasons
  const why = (area, reason) => picked.set(area, [...(picked.get(area) ?? []), reason]);
  const uncovered = [];
  const tooBroad = new Set();
  for (const file of files) {
    const own = /scripts\/gate\/states\/(.+)\.mjs$/.exec(file);
    if (own && areas.includes(own[1])) {
      why(own[1], file);
      continue;
    }
    if (!/^src\/.+\.(tsx?|css)$/.test(file) || /__tests__|\.test\./.test(file)) continue;
    let names = [...namesIn(diffs[file] ?? "", file)];
    const named = (ns) => ns.some((n) => areas.some((a) => areaTexts[a].includes(n)));
    if (!named(names) && fileTexts[file]) names = [...names, ...testIdsIn(fileTexts[file])];
    const hits = names.map((n) => [n, areas.filter((a) => areaTexts[a].includes(n))]).filter(([, as]) => as.length);
    const narrow = hits.filter(([, as]) => as.length <= Math.max(1, Math.floor(areas.length * broad)));
    for (const [n] of hits) if (!narrow.some(([m]) => m === n)) tooBroad.add(n);
    if (SCROLL_LOGIC.test(file)) {
      for (const a of areas) if (SCROLL_AREA.test(areaTexts[a])) why(a, `${basename(file)}: scroll logic`);
    }
    const use = narrow.length ? narrow : /\.ts$/.test(file) ? [] : hits;
    // a .ts module is logic its unit tests cover; only what draws is reported uncovered
    if (!use.length && /\.(tsx|css)$/.test(file)) uncovered.push(file);
    for (const [n, as] of use) for (const a of as) why(a, `${basename(file)}: ${n}`);
  }
  return { areas: areas.filter((a) => picked.has(a)), reasons: picked, uncovered, tooBroad: [...tooBroad] };
}

/** The whole pick for this checkout: reads git and the area files, prints why each area runs. */
export function areasForChange(root, allAreas, ref) {
  const files = changedFiles(root, ref);
  const diffs = {};
  const fileTexts = {};
  for (const f of files) {
    if (!/^src\/.+\.(tsx?|css)$/.test(f)) continue;
    let d = "";
    try {
      d = git(root, ["diff", ref ?? "HEAD", "--", f]);
    } catch {
      /* a file git does not know */
    }
    if (!d && existsSync(join(root, f))) d = readFileSync(join(root, f), "utf8").split("\n").map((l) => `+${l}`).join("\n");
    diffs[f] = d;
    if (f.endsWith(".tsx") && existsSync(join(root, f))) fileTexts[f] = readFileSync(join(root, f), "utf8");
  }
  const areaTexts = Object.fromEntries(allAreas.map((a) => [a, readFileSync(join(root, "scripts", "gate", "states", `${a}.mjs`), "utf8")]));
  const r = pickAreas({ files, diffs, areaTexts, fileTexts });
  console.log(`render-audit --changed (${ref ?? "HEAD"}): ${files.length} changed file(s) -> ${r.areas.length} of ${allAreas.length} area(s)`);
  for (const a of r.areas) console.log(`  ${a}  <- ${[...new Set(r.reasons.get(a))].slice(0, 4).join(", ")}`);
  if (r.tooBroad.length) console.log(`  names in most areas, set aside: ${r.tooBroad.slice(0, 12).join(", ")}`);
  if (r.uncovered.length) console.log(`  ⚠ no area names anything these change - add a state or run the full gate: ${r.uncovered.join(", ")}`);
  return r.areas;
}
