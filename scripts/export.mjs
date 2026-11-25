#!/usr/bin/env node
// B555 (S1): build the PUBLIC repository's tree from this (private) one.
//
//   node scripts/export.mjs --out <dir> [--ref <tag|commit>] [--commit] [--tag]
//                           [--author "Name <email>"] [--co-author "Name <email>"]... [--report <file>]
//
// The product repository is never a copy of the working tree and never this repository's history:
//   1. the paths come from git at `--ref` (default HEAD), as BLOBS - the working tree may hold CRLF
//      copies, untracked files and edits that were never committed;
//   2. PUBLISH-WHITELIST.md at that ref decides what ships; an unlisted path stops the export;
//   3. `export-overlay/<path>` (deferred itself) replaces `<path>` in the product - the product's
//      own CI workflow, which must not run in this repository (owner rule 0);
//   4. `--out` is emptied except its `.git` (a clone of the product repository keeps its history:
//      one commit per release), then filled; a folder without `.git` gets `git init`;
//   5. export-check `--exported`, identity-check and both self-tests run INSIDE the export, and no
//      shipped script or source carries a CR;
//   6. `--commit` commits as `--author` (default: the first line of ../.launcher-export-author, a
//      private file beside the repo; his GitHub noreply address) with the message "Mizar <version>"
//      and one Co-authored-by trailer per `--co-author`; `--tag` adds `v<version>`.
// A report (shipped count, every deferred path with its reason, each check's result) is written to
// `--report` (default: <out>/../mizar-export-<version>.md). Nothing is pushed: publishing is the
// owner's button.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classify, parseWhitelist } from "./export-check.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OVERLAY = "export-overlay/";
const NO_CR = /\.(sh|mjs|cjs|js|jsx|ts|tsx|rs|yml|yaml|toml|json|css|html|md)$/i;

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
function args(name) {
  const out = [];
  process.argv.forEach((a, i) => a === `--${name}` && process.argv[i + 1] && out.push(process.argv[i + 1]));
  return out;
}
const flag = (name) => process.argv.includes(`--${name}`);
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
const fail = (msg) => {
  console.error(`export: ${msg}`);
  process.exit(1);
};

/** `git ls-tree -r` at ref: [{mode, sha, path}] for every blob. */
export function treeAt(cwd, ref) {
  return git(cwd, "ls-tree", "-r", "-z", ref)
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [meta, path] = line.split("\t");
      const [mode, type, sha] = meta.split(" ");
      return { mode, type, sha, path };
    })
    .filter((e) => e.type === "blob");
}

/** Every blob's bytes in one `git cat-file --batch` round trip. */
function readBlobs(cwd, shas) {
  const res = spawnSync("git", ["cat-file", "--batch"], {
    cwd,
    input: shas.join("\n") + "\n",
    maxBuffer: 1 << 30,
  });
  if (res.status !== 0) fail(`git cat-file failed: ${res.stderr}`);
  const buf = res.stdout;
  const out = new Map();
  let at = 0;
  for (const sha of shas) {
    const nl = buf.indexOf(10, at);
    const [got, , size] = buf.subarray(at, nl).toString().split(" ");
    if (got !== sha) fail(`cat-file out of step at ${sha}`);
    const start = nl + 1;
    out.set(sha, buf.subarray(start, start + Number(size)));
    at = start + Number(size) + 1;
  }
  return out;
}

/** Which overlay files replace which product paths: `export-overlay/x/y` -> `x/y`. */
export function overlayMap(entries) {
  return new Map(entries.filter((e) => e.path.startsWith(OVERLAY)).map((e) => [e.path.slice(OVERLAY.length), e]));
}

/** Text files that must not carry a CR (`.gitattributes` says LF; a CR here is an export defect). */
export function crFiles(files) {
  return files.filter(([path, bytes]) => NO_CR.test(path) && bytes.includes(13)).map(([path]) => path);
}

function run(cwd, env, cmd, a) {
  const r = spawnSync(cmd, a, { cwd, env: { ...process.env, ...env }, encoding: "utf8", shell: false });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  return { ok: r.status === 0, tail: out.split("\n").slice(-1)[0] ?? "" };
}

function main() {
  const out = arg("out");
  if (!out) fail("--out <dir> is required");
  const outDir = resolve(out);
  if (outDir.startsWith(resolve(ROOT))) fail("--out must be outside this repository");
  const ref = arg("ref") ?? "HEAD";
  const sha = git(ROOT, "rev-parse", "--verify", `${ref}^{commit}`).trim();
  const version = JSON.parse(git(ROOT, "show", `${sha}:package.json`)).version;

  const entries = treeAt(ROOT, sha);
  const lists = parseWhitelist(git(ROOT, "show", `${sha}:PUBLISH-WHITELIST.md`));
  const verdict = classify(
    entries.map((e) => e.path),
    lists,
  );
  if (verdict.unlisted.length) fail(`unlisted path(s) at ${ref}: ${verdict.unlisted.join(", ")}`);
  const overlay = overlayMap(entries);
  const shipped = new Set(verdict.shipped);
  for (const p of overlay.keys()) shipped.add(p);
  const byPath = new Map(entries.map((e) => [e.path, e]));
  const files = [...shipped].sort().map((p) => [p, overlay.get(p) ?? byPath.get(p)]);
  const blobs = readBlobs(ROOT, [...new Set(files.map(([, e]) => e.sha))]);

  const cr = crFiles(files.map(([p, e]) => [p, blobs.get(e.sha)]));
  if (cr.length) fail(`CR in shipped text file(s): ${cr.join(", ")}`);

  // Empty the target except its history, so a path dropped from the whitelist leaves the product.
  mkdirSync(outDir, { recursive: true });
  for (const name of readdirSync(outDir)) {
    if (name !== ".git") rmSync(join(outDir, name), { recursive: true, force: true });
  }
  if (!existsSync(join(outDir, ".git"))) git(outDir, "init", "-q", "-b", "main");
  for (const [p, e] of files) {
    const to = join(outDir, ...p.split("/"));
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, blobs.get(e.sha));
    if (e.mode === "100755") chmodSync(to, 0o755);
  }
  git(outDir, "add", "-A");
  // The executable bit survives on Windows only through the index.
  for (const [p, e] of files) if (e.mode === "100755") git(outDir, "update-index", "--chmod=+x", "--", p);

  const roster = join(ROOT, "..", ".launcher-roster");
  const env = existsSync(roster) ? { LAUNCHER_ROSTER: roster } : {};
  const checks = [
    ["export-check --self-test", ["scripts/export-check.mjs", "--self-test"]],
    ["export-check --exported", ["scripts/export-check.mjs", "--exported"]],
    ["identity-check --self-test", ["scripts/identity-check.mjs", "--self-test"]],
    ["identity-check", ["scripts/identity-check.mjs"]],
  ].map(([name, a]) => ({ name, ...run(outDir, env, process.execPath, a) }));

  const report = [
    `# Mizar ${version} export`,
    "",
    `- source: ${sha} (${ref})`,
    `- shipped: ${files.length} files (${overlay.size} from export-overlay/)`,
    `- deferred: ${verdict.deferred.length} files`,
    `- CR check: clean`,
    ...checks.map((c) => `- ${c.name}: ${c.ok ? "green" : "RED"} - ${c.tail}`),
    "",
    "## Deferred",
    "",
    ...verdict.deferred.map((d) => `- \`${d.path}\` - ${d.reason}`),
    "",
  ].join("\n");
  const reportPath = resolve(arg("report") ?? join(dirname(outDir), `mizar-export-${version}.md`));
  writeFileSync(reportPath, report);
  for (const c of checks) console.log(`export: ${c.ok ? "✓" : "✗"} ${c.name} - ${c.tail}`);
  console.log(`export: ${files.length} files of ${sha.slice(0, 8)} into ${outDir}; report ${reportPath}`);
  if (checks.some((c) => !c.ok)) fail("a check is red: nothing committed");

  if (flag("commit")) {
    let author = arg("author");
    const authorFile = join(ROOT, "..", ".launcher-export-author");
    if (!author && existsSync(authorFile)) author = readFileSync(authorFile, "utf8").split(/\r?\n/)[0].trim();
    const m = author?.match(/^(.+?)\s*<([^>]+)>$/);
    if (!m) fail('--commit needs --author "Name <email>" (or ../.launcher-export-author)');
    const trailers = args("co-author").map((c) => `Co-authored-by: ${c}`);
    const message = [`Mizar ${version}`, ...(trailers.length ? ["", ...trailers] : [])].join("\n");
    const status = git(outDir, "status", "--porcelain");
    if (!status.trim()) {
      console.log("export: the product already matches this release; nothing to commit");
    } else {
      execFileSync("git", ["-c", `user.name=${m[1]}`, "-c", `user.email=${m[2]}`, "commit", "-q", "-m", message], {
        cwd: outDir,
        stdio: "inherit",
      });
      console.log(`export: committed "Mizar ${version}" as ${m[1]}`);
    }
    if (flag("tag")) {
      git(outDir, "tag", `v${version}`);
      console.log(`export: tagged v${version}`);
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
