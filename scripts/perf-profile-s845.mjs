#!/usr/bin/env node
/**
 * perf-profile-s845.mjs — T1758: the launcher's long-session perf profile, in ONE command.
 *
 * It exists so that the BEFORE numbers of the stream rebuild (T1759) and the AFTER numbers of the
 * windowing work (T1761) are produced by the same instrument on the same cases, instead of two
 * hand-run measurements nobody can line up.
 *
 * WHAT IT DOES
 *   1. FRESH BUNDLE SIZE — runs `vite build` (unless --no-build) and reports the entry chunk raw +
 *      gzip, next to the s421 baseline (1 579 kB / 460 kB).
 *   2. FACTOR SLICES — cuts a REAL transcript into four fixtures so a number can be attributed:
 *        markdown : assistant/user TEXT and thinking only (no tool traffic at all)
 *        diffs    : markdown + Edit/Write/MultiEdit tool pairs, rendered with diffs EXPANDED
 *        images   : markdown + every record carrying an image block
 *        full     : the slice as it really is
 *      Each runs at 1 and 2 panes through `perf-harness.mjs` (the existing engine — this script
 *      drives it, it does not re-implement it), giving per case: scroll latency (median/p95/long
 *      frames), main-thread ms/s idle and scrolled-up, mounted DOM nodes and rows, JS heap.
 *   3. THE REAL WEBVIEW (optional, --audit-port N) — with the audit instance running and armed
 *      (`--audit-driver`), it drives a scroll through `/ui/scroll` and samples the WKWebView's own
 *      process (`ps -o %cpu,rss`) before/during/after. Chromium cannot answer this and does not
 *      pretend to; without the flag this section prints SKIPPED and why.
 *
 * Usage:
 *   node scripts/perf-profile-s845.mjs --label before [--fixture <jsonl>] [--events 1200]
 *                                      [--audit-port 1446] [--no-build] [--out <file.json>]
 *
 * Read-only w.r.t. the transcripts. Prints markdown; writes JSON with --out.
 * Exit 0 = every case ran. Exit 1 = a case failed. Exit 3 = nothing could run (no bundle/browser).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { gzipSync } from "node:zlib";
import { homedir, tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LAUNCHER = resolve(HERE, "..");
const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i > -1 && argv[i + 1] ? argv[i + 1] : d;
};
const LABEL = arg("label", "before");
const EVENTS = parseInt(arg("events", "1200"), 10);
const AUDIT_PORT = arg("audit-port", null);
const OUT = arg("out", null);
const NO_BUILD = argv.includes("--no-build");
/**
 * T1761: how many times each case runs.
 *
 * The BEFORE report's own warning (T1758 § 2.2): main-thread numbers move by tens of percent between
 * identical runs - `full 1p` p95 measured 77.6 / 75.9 / 92.8 ms on ONE build. A before/after verdict
 * from one sample each is therefore not a verdict. With `--repeats N` every case runs N times and the
 * table prints the MEDIAN, with the spread (min-max) of the two volatile columns beside it.
 */
const REPEATS = Math.max(1, parseInt(arg("repeats", "1"), 10) || 1);

/** s421's measurement, the only earlier bundle figure on record. */
const BASELINE = { rawKB: 1579, gzipKB: 460, source: "s421" };

// ---------------------------------------------------------------- 1. the bundle
function bundleSizes() {
  if (!NO_BUILD) {
    execFileSync("npx", ["vite", "build"], { cwd: LAUNCHER, stdio: "pipe" });
  }
  const assets = join(LAUNCHER, "dist", "assets");
  if (!existsSync(assets)) return null;
  const js = readdirSync(assets)
    .filter((f) => f.endsWith(".js"))
    .map((f) => ({ file: f, bytes: statSync(join(assets, f)).size }))
    .sort((a, b) => b.bytes - a.bytes);
  const css = readdirSync(assets)
    .filter((f) => f.endsWith(".css"))
    .map((f) => ({ file: f, bytes: statSync(join(assets, f)).size }))
    .sort((a, b) => b.bytes - a.bytes);
  const gz = (p) => gzipSync(readFileSync(p)).length;
  const entry = js[0];
  return {
    entry: { file: entry.file, rawKB: +(entry.bytes / 1024).toFixed(0), gzipKB: +(gz(join(assets, entry.file)) / 1024).toFixed(0) },
    jsTotalKB: +(js.reduce((n, f) => n + f.bytes, 0) / 1024).toFixed(0),
    jsChunks: js.length,
    css: css[0] ? { file: css[0].file, rawKB: +(css[0].bytes / 1024).toFixed(0), gzipKB: +(gz(join(assets, css[0].file)) / 1024).toFixed(0) } : null,
    baseline: BASELINE,
  };
}

// ---------------------------------------------------------------- 2. the factor slices
const EDIT_TOOLS_PICK = ["Edit", "Write", "MultiEdit"];

/**
 * The default fixture has to CONTAIN the three factors, or the slices that need them come back
 * empty and the profile reports a zero it never measured. MEASURED across this machine's twelve
 * largest transcripts (2026-09-17): the biggest file has 7 edit calls and 2 image blocks, so
 * "largest" is the wrong rule. This walks largest-first and takes the first transcript with at
 * least 300 records, 10 image blocks and 10 edit calls, printing which file it chose and why.
 */
function defaultFixture() {
  const root = join(homedir(), ".claude", "projects");
  if (!existsSync(root)) return null;
  const files = [];
  for (const d of readdirSync(root)) {
    const dir = join(root, d);
    if (!statSync(dir).isDirectory()) continue;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".jsonl")) continue;
      const fp = join(dir, f);
      files.push({ p: fp, size: statSync(fp).size });
    }
  }
  files.sort((a, b) => b.size - a.size);
  let best = null;
  for (const { p: fp, size } of files.slice(0, 12)) {
    let records = 0, images = 0, edits = 0;
    for (const line of readFileSync(fp, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      if (r.type !== "assistant" && r.type !== "user") continue;
      const c = r.message?.content;
      if (!Array.isArray(c)) continue;
      records++;
      for (const b of c) {
        if (!b || typeof b !== "object") continue;
        if (b.type === "image") images++;
        if (b.type === "tool_use" && EDIT_TOOLS_PICK.includes(b.name)) edits++;
        if (b.type === "tool_result" && Array.isArray(b.content) && b.content.some((x) => x?.type === "image")) images++;
      }
    }
    const score = Math.min(images, edits);
    if (!best || score > best.score) best = { p: fp, size, records, images, edits, score };
    if (records >= 300 && images >= 10 && edits >= 10) break;
  }
  if (best) {
    console.log(`perf-profile: fixture chosen by CONTENT - ${best.p.split("/").pop()} (${best.records} records, ${best.images} images, ${best.edits} edit calls, ${(best.size / 1024 / 1024).toFixed(1)} MB)`);
  }
  return best?.p ?? null;
}

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/**
 * Cut the transcript into the four fixtures. The tool_use/tool_result PAIRS are kept together —
 * a result whose call was filtered out renders as an orphan row and would be measuring a shape the
 * app never shows.
 */
async function sliceFixtures(path, cap) {
  const recs = [];
  const rl = createInterface({ input: createReadStream(path, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec.type !== "assistant" && rec.type !== "user") continue;
    if (!rec.message?.content) continue;
    recs.push(rec);
    if (recs.length >= cap) break;
  }

  /**
   * Per factor, each record is REWRITTEN to the blocks that factor is about; a record left with
   * nothing is dropped, and a tool_result is kept only when its call survived - an orphan result
   * renders as a shape the app never shows.
   */
  // MEASURED on this machine's corpus: most pictures arrive as a `tool_result` of a Read, not as a
  // bare `image` block, so an images slice that only keeps calls it has already seen keeps none of
  // them. The call ids whose RESULT carries a picture are collected first, and the call is then
  // kept because of what comes back - the row the operator sees is the pair.
  const imageResultCallIds = new Set();
  for (const rec of recs) {
    for (const b of Array.isArray(rec.message.content) ? rec.message.content : []) {
      if (b?.type !== "tool_result") continue;
      const c = b.content;
      if (Array.isArray(c) && c.some((x) => x?.type === "image")) imageResultCallIds.add(b.tool_use_id);
    }
  }

  const blocksFor = (rec, wanted, keptCallIds) => {
    const content = Array.isArray(rec.message.content) ? rec.message.content : [];
    if (wanted === "full") return content;
    const out = [];
    for (const b of content) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "text" || b.type === "thinking") { out.push(b); continue; }
      if (wanted === "images" && b.type === "image") { out.push(b); continue; }
      if (wanted === "images" && b.type === "tool_use" && imageResultCallIds.has(b.id)) { out.push(b); continue; }
      if (wanted === "diffs" && b.type === "tool_use" && EDIT_TOOLS.has(b.name)) { out.push(b); continue; }
      if (b.type === "tool_result" && keptCallIds.has(b.tool_use_id)) {
        if (wanted === "diffs") { out.push(b); continue; }
        const c = b.content;
        if (wanted === "images" && Array.isArray(c) && c.some((x) => x?.type === "image")) { out.push(b); continue; }
      }
    }
    return out;
  };

  const keepFor = (wanted) => {
    const keptCallIds = new Set();
    const out = [];
    for (const rec of recs) {
      const blocks = blocksFor(rec, wanted, keptCallIds);
      if (!blocks.length) continue;
      for (const b of blocks) if (b.type === "tool_use") keptCallIds.add(b.id);
      out.push(blocks === rec.message.content ? rec : { ...rec, message: { ...rec.message, content: blocks } });
    }
    return out;
  };

  const dir = join(tmpdir(), `lc-perf-profile-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  const made = {};
  for (const factor of ["markdown", "diffs", "images", "full"]) {
    const kept = keepFor(factor);
    const file = join(dir, `${factor}.jsonl`);
    writeFileSync(file, kept.map((r) => JSON.stringify(r)).join("\n") + "\n");
    made[factor] = { file, records: kept.length };
  }
  return { dir, made, scanned: recs.length };
}

function runHarness(fixture, panes, expandDiffs) {
  const out = join(tmpdir(), `lc-perf-${process.pid}-${Math.random().toString(36).slice(2, 8)}.json`);
  const args = ["scripts/perf-harness.mjs", "--fixture", fixture, "--panes", String(panes), "--label", LABEL, "--out", out];
  if (expandDiffs) args.push("--expand-diffs");
  const r = spawnSync("node", args, { cwd: LAUNCHER, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 || !existsSync(out)) {
    return { error: (r.stderr || r.stdout || `exit ${r.status}`).split("\n").slice(-6).join(" | ") };
  }
  return JSON.parse(readFileSync(out, "utf8")).results[0];
}

const median = (xs) => {
  const ok = xs.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (ok.length === 0) return null;
  const mid = Math.floor(ok.length / 2);
  return ok.length % 2 ? ok[mid] : Math.round(((ok[mid - 1] + ok[mid]) / 2) * 10) / 10;
};
const spread = (xs) => {
  const ok = xs.filter((x) => typeof x === "number" && Number.isFinite(x));
  return ok.length ? { min: Math.min(...ok), max: Math.max(...ok) } : { min: null, max: null };
};

/**
 * N runs of one case, folded into one row: the median of every number the table prints, plus the
 * spread of the two that move (`scroll p95`, `long frames %`). The runs themselves stay in the JSON.
 */
function runCaseRepeated(fixture, panes, expandDiffs, repeats) {
  const runs = [];
  for (let i = 0; i < repeats; i++) {
    const r = runHarness(fixture, panes, expandDiffs);
    if (r.error) return r;
    runs.push(r);
  }
  const first = runs[0];
  return {
    ...first,
    runs: runs.length,
    documentNodes: median(runs.map((r) => r.documentNodes)),
    scroll: {
      ...first.scroll,
      medianMs: median(runs.map((r) => r.scroll?.medianMs)),
      p95Ms: median(runs.map((r) => r.scroll?.p95Ms)),
      p95Spread: spread(runs.map((r) => r.scroll?.p95Ms)),
      longFramePct: median(runs.map((r) => r.scroll?.longFramePct)),
      longFrameSpread: spread(runs.map((r) => r.scroll?.longFramePct)),
    },
    idle: { ...first.idle, taskMsPerSec: median(runs.map((r) => r.idle?.taskMsPerSec)) },
    idleScrolledUp: {
      ...first.idleScrolledUp,
      TaskMsPerSec: median(runs.map((r) => r.idleScrolledUp?.TaskMsPerSec)),
    },
    memory: { ...first.memory, jsHeapUsedMB: median(runs.map((r) => r.memory?.jsHeapUsedMB)) },
    allRuns: runs,
  };
}

// ---------------------------------------------------------------- 3. the real webview (optional)
/**
 * The WKWebView half, and what it can and cannot answer.
 *
 * It CAN say that the driver channel is armed and that a scroll really moved the transcript in the
 * real engine. It CANNOT, on this machine, give a per-app memory figure: WebKit renders in shared
 * `com.apple.WebKit.WebContent` XPC processes that are children of launchd, not of the app, and
 * MEASURED here on 2026-09-17 there are FOUR of them running at once (this instance, the owner's
 * own launcher and two others). Picking the biggest one and calling it "the launcher" would be a
 * fabricated attribution, so this refuses to attribute unless exactly one exists, and says why.
 * WKWebView also exposes no `performance.memory`, so the heap numbers above stay Chromium's.
 */
function auditWebviewSample(port) {
  const tokenPath = join(homedir(), "Library", "Application Support", "com.ptarkowski.mizar-audit", `control-token-${port}`);
  if (!existsSync(tokenPath)) {
    return { skipped: `no control token at ${tokenPath} - the audit instance is not running on port ${port}` };
  }
  const token = readFileSync(tokenPath, "utf8").trim();
  const ui = (verb, body) => {
    const r = spawnSync("curl", ["-s", "-m", "10", "-H", `X-Launcher-Token: ${token}`, "-H", "Content-Type: application/json",
      "-d", JSON.stringify(body ?? {}), `http://127.0.0.1:${port}/ui/${verb}`], { encoding: "utf8" });
    try { return JSON.parse(r.stdout ?? "{}"); } catch { return { raw: (r.stdout ?? "").trim() }; }
  };
  const health = ui("health");
  if (health.driver !== "armed") {
    return { skipped: `the instance answered ${JSON.stringify(health).slice(0, 160)} - start it with --audit-driver` };
  }

  const ps = () => {
    const r = spawnSync("bash", ["-lc", "ps -Ao pid,%cpu,rss,comm | grep 'WebKit.WebContent' | grep -v grep"], { encoding: "utf8" });
    return (r.stdout || "").trim().split("\n").filter(Boolean).map((l) => {
      const [pid, cpu, rss] = l.trim().split(/\s+/);
      return { pid: +pid, cpuPct: +cpu, rssMB: +(+rss / 1024).toFixed(1) };
    });
  };

  const before = ps();
  const scrolls = [];
  for (let i = 0; i < 12; i++) scrolls.push(ui("scroll", { selector: "[data-testid='transcript']", dy: 600 }));
  const during = ps();
  const moved = scrolls.filter((s) => typeof s.scrollTop === "number" && s.scrollTop > 0).length;
  const last = scrolls[scrolls.length - 1] ?? {};
  const attribution =
    before.length === 1
      ? { rssMB: before[0].rssMB, rssDuringMB: during[0]?.rssMB ?? null, note: "exactly one WebContent process on the box, so it is this instance's" }
      : { rssMB: null, note: `${before.length} WebContent processes are running - no per-app attribution is possible from ps, so no memory figure is claimed` };
  return {
    armed: true,
    screenRecording: health.screen_recording ?? null,
    scrollsThatMoved: moved,
    transcriptGeometry: { scrollTop: last.scrollTop ?? null, scrollHeight: last.scrollHeight ?? null, clientHeight: last.clientHeight ?? null, error: last.error ?? null },
    webContentProcesses: before,
    attribution,
  };
}

// ---------------------------------------------------------------- run
const fixturePath = arg("fixture", null) ?? defaultFixture();
if (!fixturePath || !existsSync(fixturePath)) {
  console.error("perf-profile: no transcript to profile (pass --fixture <jsonl>).");
  process.exit(3);
}

console.log(`perf-profile-s845 [${LABEL}] — fixture ${fixturePath.split("/").pop()} (cap ${EVENTS} records, ${REPEATS} run(s) per case)\n`);

const bundle = bundleSizes();
if (!bundle) {
  console.error("perf-profile: no built bundle in dist/assets — drop --no-build or run `npx vite build`.");
  process.exit(3);
}

const { made, scanned } = await sliceFixtures(fixturePath, EVENTS);
console.log(`slices from ${scanned} scanned records: ` + Object.entries(made).map(([k, v]) => `${k} ${v.records}`).join(" · ") + "\n");

const cases = [];
let failed = false;
for (const factor of ["markdown", "diffs", "images", "full"]) {
  for (const panes of [1, 2]) {
    const r = runCaseRepeated(made[factor].file, panes, factor === "diffs" || factor === "full", REPEATS);
    if (r.error) { console.error(`  ${factor} ${panes}p FAILED: ${r.error}`); failed = true; continue; }
    cases.push({ factor, panes, records: made[factor].records, ...r });
    console.log(`  ${factor.padEnd(9)} ${panes}p: scroll med ${r.scroll?.medianMs}ms p95 ${r.scroll?.p95Ms}ms long ${r.scroll?.longFramePct}% · nodes ${r.documentNodes} · rows ${r.paneRows.join("/")} · heap ${r.memory?.jsHeapUsedMB}MB · idle task ${r.idle.taskMsPerSec}ms/s`);
  }
}

const webview = AUDIT_PORT ? auditWebviewSample(AUDIT_PORT) : { skipped: "no --audit-port given: the WKWebView numbers need the audit instance running with --audit-driver" };

console.log(`\n### perf profile — ${LABEL}\n`);
console.log(`Bundle (fresh \`vite build\`): entry \`${bundle.entry.file}\` **${bundle.entry.rawKB} kB raw / ${bundle.entry.gzipKB} kB gzip** · ${bundle.jsChunks} JS chunks, ${bundle.jsTotalKB} kB total · CSS ${bundle.css?.rawKB} kB (${bundle.css?.gzipKB} gzip) · baseline ${BASELINE.source}: ${BASELINE.rawKB} kB / ${BASELINE.gzipKB} kB\n`);
console.log("| factor | panes | records | DOM nodes | rows | diff cards | imgs | scroll med/p95 ms | p95 spread | long frames % | idle task ms/s | scrolled-up task ms/s | JS heap MB |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const c of cases) {
  const sp = c.scroll?.p95Spread;
  const spreadCell = sp && sp.min !== null && REPEATS > 1 ? `${sp.min}-${sp.max}` : "-";
  console.log(`| ${c.factor} | ${c.panes} | ${c.records} | ${c.documentNodes} | ${c.paneRows.join("/")} | ${c.paneDiffCards.join("/")} | ${c.paneImgs.join("/")} | ${c.scroll?.medianMs}/${c.scroll?.p95Ms} | ${spreadCell} | ${c.scroll?.longFramePct} | ${c.idle.taskMsPerSec} | ${c.idleScrolledUp.TaskMsPerSec} | ${c.memory?.jsHeapUsedMB} |`);
}
console.log("");
if (webview.skipped) {
  console.log(`WKWebView (real audit instance): SKIPPED - ${webview.skipped}`);
} else {
  console.log(
    `WKWebView (real audit instance): driver armed · screen recording ${webview.screenRecording} · ` +
      `${webview.scrollsThatMoved}/12 driver scrolls moved the transcript ` +
      `(scrollTop ${webview.transcriptGeometry.scrollTop} of ${webview.transcriptGeometry.scrollHeight}` +
      `${webview.transcriptGeometry.error ? `, ${webview.transcriptGeometry.error}` : ""}) · ` +
      `memory: ${webview.attribution.rssMB !== null ? webview.attribution.rssMB + " MB RSS" : "NOT CLAIMED"} - ${webview.attribution.note}`,
  );
}

if (OUT) writeFileSync(OUT, JSON.stringify({ label: LABEL, fixture: fixturePath, bundle, cases, webview }, null, 2));
process.exit(failed ? 1 : 0);
