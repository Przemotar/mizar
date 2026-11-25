#!/usr/bin/env node
// owners.mjs: one owner per concern, held by a ratchet. Model-free, no dependencies (Node 20+ and git).
//
// A concern is one thing many places may want to write (the chat's scroll position, the "turn ended" mark, a table,
// localStorage). The manifest names, per concern, the pattern of a write, where to look, and the files allowed to
// contain it (its owners). Every match outside the owners is counted per file; the baseline holds the counts allowed
// today. A count may fall, never rise: a new writer, or one more in an old file, fails the check.
//
//   node owners.mjs check    [--root <repo>] [--manifest <file>] [--baseline <file>] [--files a b ...]
//   node owners.mjs baseline [--root <repo>] ...    writes the baseline; refuses to raise any count
//   node owners.mjs report   [--root <repo>] ...    JSON for a fleet scan: per concern, size and 30-day growth
//
// Defaults: --root is the current directory, the manifest is <root>/owners.json, the baseline sits beside it as
// owners.baseline.json. Exit codes: 0 pass, 1 a count rose, 2 a manifest or usage error.
//
// Manifest (JSON):
//   { "format": 1,
//     "exclude": ["src/generated/**"],                   globs never counted beside the tests (fixtures, generated code)
//     "size": { "in": ["src/**"], "max_lines": 1000 },   optional, report only
//     "concerns": [ { "id": "chat-scroll",
//                     "what": "the chat stream's scroll position",
//                     "pattern": "\\.scrollTop\\s*=|\\.scrollTo\\(",   a JavaScript regex, tried on each line
//                     "in": ["pwa/src/**"],              globs searched
//                     "owners": ["pwa/src/lib/scroll-keeper.ts"],     globs allowed to match; [] = no owner yet
//                     "use": "keeper.toEnd / keeper.toElement" } ] }  what a writer calls instead
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isTestPath, repoFiles } from "./repo-files.mjs";

const fail = (code, text) => { console.error(`owners: ${text}`); process.exit(code); };

/** A glob (`**`, `*`, forward slashes) as an anchored RegExp. */
export function globToRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") { out += "(?:.*/)?"; i += 2; } else { out += ".*"; i += 1; }
    } else if (c === "*") out += "[^/]*";
    else out += c.replace(/[.+^${}()|[\]\\?]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}
const matcher = (globs = []) => {
  const res = globs.map(globToRegExp);
  return (path) => res.some((re) => re.test(path));
};

/** A line that is only a comment: it names the pattern without writing anything. */
function isComment(line, path) {
  const t = line.trimStart();
  if (path.endsWith(".py")) return t.startsWith("#");
  return t.startsWith("//") || t.startsWith("*") || t.startsWith("/*") || t.startsWith("<!--");
}

/** Every file git knows or would add (repo-files.mjs), tests never counted. */
function listFiles(root) {
  return (repoFiles(root) ?? fail(2, `git ls-files failed in ${root}`)).filter((f) => !isTestPath(f));
}

function loadManifest(path) {
  if (!existsSync(path)) fail(2, `no manifest at ${path}`);
  let m;
  try { m = JSON.parse(readFileSync(path, "utf8")); } catch (e) { fail(2, `${path} is not JSON: ${e.message}`); }
  if (!Array.isArray(m.concerns) || !m.concerns.length) fail(2, `${path} names no concerns`);
  const seen = new Set();
  for (const c of m.concerns) {
    for (const key of ["id", "what", "pattern", "in"]) if (!c[key]) fail(2, `a concern lacks "${key}": ${JSON.stringify(c).slice(0, 120)}`);
    if (seen.has(c.id)) fail(2, `two concerns are named ${c.id}`);
    seen.add(c.id);
    try { c.re = new RegExp(c.pattern, c.flags ?? ""); } catch (e) { fail(2, `${c.id}: bad pattern: ${e.message}`); }
  }
  return m;
}

/** Per concern: { owned: sites inside the owners, outside: { file: [{ line, text }] } }. */
export function scan(root, manifest, only) {
  const excluded = matcher(manifest.exclude);
  const files = listFiles(root).filter((f) => !excluded(f) && (!only || only.has(f)));
  const result = {};
  const jobs = manifest.concerns.map((c) => ({ c, inScope: matcher(c.in), isOwner: matcher(c.owners) }));
  for (const { c } of jobs) result[c.id] = { owned: 0, outside: {} };
  for (const file of files) {
    const mine = jobs.filter((j) => j.inScope(file));
    if (!mine.length) continue;
    let lines;
    try { lines = readFileSync(join(root, file), "utf8").split("\n"); } catch { continue; } // deleted, still indexed
    for (const { c, isOwner } of mine) {
      const owner = isOwner(file);
      lines.forEach((text, i) => {
        if (!c.re.test(text) || isComment(text, file)) return;
        if (owner) result[c.id].owned++;
        else (result[c.id].outside[file] ??= []).push({ line: i + 1, text: text.trim().slice(0, 140) });
      });
    }
  }
  return result;
}

const counts = (found) => Object.fromEntries(Object.entries(found).map(([id, r]) =>
  [id, Object.fromEntries(Object.entries(r.outside).map(([f, sites]) => [f, sites.length]).sort())]));
const total = (perFile = {}) => Object.values(perFile).reduce((a, b) => a + b, 0);

/** The counts that rose against the baseline: [{ concern, file, allowed, found, sites }]. */
export function rises(manifest, found, baseline) {
  const out = [];
  for (const c of manifest.concerns) {
    for (const [file, sites] of Object.entries(found[c.id].outside)) {
      const allowed = baseline[c.id]?.[file] ?? 0;
      if (sites.length > allowed) out.push({ concern: c, file, allowed, found: sites.length, sites });
    }
  }
  return out;
}

function sizeAndGrowth(root, manifest) {
  if (!manifest.size?.in) return {};
  const inScope = matcher(manifest.size.in), excluded = matcher(manifest.exclude);
  const max = manifest.size.max_lines ?? 1000;
  const over = [];
  for (const f of listFiles(root).filter((f) => inScope(f) && !excluded(f))) {
    try {
      const n = readFileSync(join(root, f), "utf8").split("\n").length;
      if (n > max) over.push({ file: f, lines: n });
    } catch { /* deleted, still indexed */ }
  }
  over.sort((a, b) => b.lines - a.lines);
  const log = spawnSync("git", ["-C", root, "log", "--since=30.days", "--no-merges", "--numstat", "--format="],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  let added = 0, removed = 0;
  for (const row of (log.stdout ?? "").split("\n")) {
    const [a, r, f] = row.split("\t");
    if (!f || a === "-" || !inScope(f) || excluded(f) || isTestPath(f)) continue;
    added += Number(a); removed += Number(r);
  }
  return { size: { max_lines: max, files_over: over.length, largest: over.slice(0, 5) }, growth_30d: { added, removed } };
}

function main(argv) {
  const [command, ...rest] = argv;
  const opt = { files: [] };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--files") { opt.files = rest.slice(i + 1).map((f) => f.replaceAll("\\", "/")); break; }
    else if (["--root", "--manifest", "--baseline"].includes(rest[i])) opt[rest[i].slice(2)] = rest[++i];
    else fail(2, `unknown argument ${rest[i]}`);
  }
  if (!["check", "baseline", "report"].includes(command)) fail(2, "usage: owners.mjs check|baseline|report [--root <repo>] [--manifest <file>] [--baseline <file>] [--files ...]");
  const root = resolve(opt.root ?? ".");
  const manifestPath = resolve(opt.manifest ?? join(root, "owners.json"));
  const baselinePath = resolve(opt.baseline ?? join(dirname(manifestPath), "owners.baseline.json"));
  const manifest = loadManifest(manifestPath);
  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : null;
  const only = opt.files.length ? new Set(opt.files) : null;
  const found = scan(root, manifest, only);

  if (command === "report") {
    const concerns = Object.fromEntries(manifest.concerns.map((c) => [c.id, {
      what: c.what, has_owner: Boolean(c.owners?.length), owned_sites: found[c.id].owned,
      outside_sites: total(counts(found)[c.id]), outside_files: Object.keys(found[c.id].outside).length,
      allowed: baseline ? total(baseline[c.id]) : null,
    }]));
    const outside = Object.values(concerns).reduce((a, c) => a + c.outside_sites, 0);
    console.log(JSON.stringify({ format: 1, root, outside_sites: outside, concerns, ...sizeAndGrowth(root, manifest) }, null, 2));
    return;
  }

  if (command === "baseline") {
    if (only) fail(2, "baseline covers the whole tree: drop --files");
    const up = baseline ? rises(manifest, found, baseline) : [];
    if (up.length) fail(1, `refusing to raise ${up.length} count(s), e.g. ${up[0].concern.id} in ${up[0].file} (${up[0].allowed} -> ${up[0].found}). Move the write to the owner; a count rises only by an edit of ${baselinePath} that the owner of the project sees.`);
    writeFileSync(baselinePath, JSON.stringify(counts(found), null, 2) + "\n");
    for (const c of manifest.concerns) console.log(`owners: ${c.id.padEnd(24)} ${String(total(counts(found)[c.id])).padStart(4)} outside its owner${baseline ? ` (was ${total(baseline[c.id])})` : ""}`);
    return;
  }

  if (!baseline) fail(2, `no baseline at ${baselinePath}: run "owners.mjs baseline" once`);
  const up = rises(manifest, found, baseline);
  for (const { concern: c, file, allowed, found: n, sites } of up) {
    console.log(`owners: FAIL ${c.id}: ${file} writes ${c.what} at ${n} place(s), ${allowed} allowed.`);
    console.log(`        ${c.owners?.length ? `Its owner is ${c.owners.join(", ")}` : "It has no owner yet: do not add a writer"}${c.use ? `; use ${c.use}` : ""}.`);
    for (const s of sites) console.log(`        ${file}:${s.line}  ${s.text}`);
  }
  if (up.length) process.exit(1);
  const left = manifest.concerns.map((c) => `${c.id} ${total(counts(found)[c.id])}`).join(", ");
  console.log(`owners: PASS${only ? ` (${only.size} file(s))` : ""}; writes still outside an owner: ${left}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))) main(process.argv.slice(2));
