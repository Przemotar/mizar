#!/usr/bin/env node
// s839 — the export root is a WHITELIST (publish-readiness gate item 10).
//
// Lists every path git tracks under the launcher and refuses any that `PUBLISH-WHITELIST.md`
// neither allows nor explicitly defers. Two failure modes, both loud:
//   UNLISTED  — a tracked file nobody decided about. The default for a new file is "does not ship".
//   STALE     — a `defer` line that matches nothing. A deferral list that has quietly stopped
//               applying is worse than no list: it reads like a decision and is a fossil.
//
// TWO MODES, because this check gates a tree it also travels with (s839 publishability re-run).
//   SOURCE — the launcher as a subdirectory of the private monorepo. A `defer` line is a promise
//            about a file that EXISTS here, so a defer matching nothing is stale, and fails.
//   EXPORT — the published copy, where a deferred file is supposed to be gone. There the same
//            stale deferral is the expected state and is NOT a failure; the defect inverts, and a
//            deferred path that is PRESENT means the export leaked it.
// The mode is printed on every run: a gate whose verdict depends on a mode must say which one it
// scored. `--exported` / `--source` force it (the workflow passes `--exported` in a published
// repo); with neither, it is inferred — a parent repository above this directory means SOURCE, and
// its absence together with no deferred path present means EXPORT.
//
// `--self-test` runs the planted positives (gate item 11): a gate that cannot fail manufactures
// confidence, so this asserts the check DOES fail on a planted stray file and on a stale deferral,
// and that the export mode inverts that second verdict rather than merely muting it.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WHITELIST = join(ROOT, "PUBLISH-WHITELIST.md");

/**
 * "no git" is a STATE this tool names, never an error it throws (the same sentinel the build stamp
 * uses — `vite.config.ts`, NO_GIT). A tarball download of the export has no `.git`, and the README
 * promises the suite works there; a raw `execFileSync` throw broke that promise for this script and
 * for `identity-check.mjs`, which lists its paths through here.
 */
export const NO_GIT = "nogit";

/** Every git call in this file and in identity-check.mjs goes through here. `null` = no answer. */
export function git(args) {
  try {
    return execFileSync("git", args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

/** One fenced ```text block of `allow <glob>` / `defer <glob> — <reason>` lines. */
export function parseWhitelist(markdown) {
  const block = markdown.match(/```text\n([\s\S]*?)```/);
  if (!block) throw new Error("PUBLISH-WHITELIST.md has no ```text block — nothing to enforce");
  // B555: two `defer` lines once sat AFTER the closing fence, the parser never saw them, and
  // `allow docs/**` shipped the launch plan and the market research while the check printed green.
  // A rule written outside the block is a rule nobody enforces, so it is an error, not prose.
  const stray = markdown
    .replace(block[0], "")
    .split("\n")
    .find((l) => /^\s*(allow|defer)\s+\S/.test(l));
  if (stray) throw new Error(`whitelist line outside the text block (never enforced): ${stray.trim()}`);
  const allow = [];
  const defer = [];
  for (const raw of block[1].split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(allow|defer)\s+(\S+)\s*(?:[—-]\s*(.*))?$/);
    if (!m) throw new Error(`unparsable whitelist line: ${line}`);
    const entry = { glob: m[2], reason: (m[3] ?? "").trim() };
    if (m[1] === "allow") allow.push(entry);
    else {
      if (!entry.reason) throw new Error(`a defer needs a reason: ${line}`);
      defer.push(entry);
    }
  }
  if (!allow.length) throw new Error("the whitelist allows nothing — that cannot be right");
  return { allow, defer };
}

/** `*` stays inside one segment; `**` crosses them. */
export function globToRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        out += ".*";
        i++;
        if (glob[i + 1] === "/") i++; // `dir/**` also matches `dir` itself
      } else out += "[^/]*";
    } else if ("\\^$.|?+()[]{}".includes(c)) out += "\\" + c;
    else out += c;
  }
  return new RegExp(`^${out}$`);
}

export function classify(paths, { allow, defer }) {
  const allowRe = allow.map((a) => ({ ...a, re: globToRegExp(a.glob), hits: 0 }));
  const deferRe = defer.map((d) => ({ ...d, re: globToRegExp(d.glob), hits: 0, roots: new Set() }));
  const shipped = [];
  const deferred = [];
  const unlisted = [];
  for (const p of paths) {
    const d = deferRe.find((x) => x.re.test(p));
    if (d) {
      d.hits++;
      d.roots.add(p.split("/")[0]);
      deferred.push({ path: p, reason: d.reason });
      continue;
    }
    const a = allowRe.find((x) => x.re.test(p));
    if (a) {
      a.hits++;
      shipped.push(p);
    } else unlisted.push(p);
  }
  const stale = deferRe.filter((d) => d.hits === 0).map((d) => d.glob);
  // s842 — the mirror of STALE, and the defect it was hiding. `allow screenshots/**` shipped ZERO
  // files for months: `.gitignore` excluded the directory, `git add -A` in a fresh export honoured
  // the ignore, and the README's hero image was a broken link on the published repo. Nothing in the
  // toolchain could say so, because the check only ever failed on paths that were PRESENT. A
  // whitelist entry that matches nothing is the same silent lie as a deferral that matches nothing:
  // it reads like a decision about files that are not there.
  const empty = allowRe.filter((a) => a.hits === 0).map((a) => a.glob);
  // A defer whose top folder is a wildcard (`.t*/**`, written so because the folder's name may not
  // appear in a shipped file) must keep matching ONE top folder: a second one would be dropped from the
  // export silently. Name the new folder in its own line instead.
  const wide = deferRe
    .filter((d) => d.glob.split("/")[0].includes("*") && d.roots.size > 1)
    .map((d) => `${d.glob} (${[...d.roots].sort().join(", ")})`);
  return { shipped, deferred, unlisted, stale, empty, wide };
}

/**
 * `.gitignore` for the walk below: one pattern per line, `#` comments dropped. A trailing `/` is a
 * directory, a pattern with no `/` matches a BASENAME at any depth, everything else is a path glob
 * from the tree root. Not the whole gitignore specification — the launcher's own file uses exactly
 * these three shapes, and a fallback that over-lists is caught by the check itself.
 */
function ignoreMatchers() {
  let text;
  try {
    text = readFileSync(join(ROOT, ".gitignore"), "utf8");
  } catch {
    text = "";
  }
  const pats = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("!"))
    .map((l) => l.replace(/\/$/, ""));
  return [".git", ...pats].map((p) => ({ re: globToRegExp(p), basename: !p.includes("/") }));
}

/** Every file under ROOT that `.gitignore` does not exclude, as tree-relative POSIX paths. */
function walkPaths() {
  const ignores = ignoreMatchers();
  // A path the whitelist ALLOWS is never ignored, whatever `.gitignore` says. Both lists are true
  // at once here: `screenshots/` is ignored (the gate writes there) and ten of its PNGs are tracked
  // and allowed, so an ignore-only walk silently dropped exactly the files most worth scoring. This
  // walk is a fallback, so it errs towards listing too much — an unknown extra fails loudly.
  const allowRe = parseWhitelist(readFileSync(WHITELIST, "utf8")).allow.map((a) =>
    globToRegExp(a.glob),
  );
  // `rel` for a file, `rel + "/anything"` for a directory — a directory survives the ignore list
  // when the whitelist allows anything UNDER it, which is the `screenshots/**` case above.
  const allowed = (rel, isDir) =>
    allowRe.some((re) => re.test(rel) || (isDir && re.test(`${rel}/x`)));
  // A BASENAME ignore (`screenshots`, `dist`) yields to the whitelist; a PATH ignore
  // (`src-tauri/target`) never does. Without that distinction `allow src-tauri/**` would re-open
  // the Rust build directory — the whitelist's globs are coarse on purpose, and one of them covers
  // a path `.gitignore` excludes for a completely different reason.
  const ignored = (rel, isDir) =>
    ignores.some((i) =>
      i.basename
        ? i.re.test(rel.split("/").pop()) && !allowed(rel, isDir)
        : i.re.test(rel),
    );
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      const rel = relative(ROOT, abs).split(sep).join("/");
      // A symlink is followed only far enough to know what it is; node_modules is already ignored.
      const isDir = entry.isDirectory() || (entry.isSymbolicLink() && safeIsDir(abs));
      if (ignored(rel, isDir)) continue;
      if (isDir) walk(abs);
      else out.push(rel);
    }
  };
  walk(ROOT);
  return out.sort();
}

function safeIsDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The paths to score. Git is the truth when there is a git tree; a copy without one falls back to a
 * `.gitignore`-aware walk and SAYS so, rather than dying on an unhandled `execFileSync` throw.
 */
export function listPaths() {
  const out = git(["ls-files"]);
  if (out !== null) {
    return {
      source: "git ls-files",
      paths: out
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
    };
  }
  return { source: `${NO_GIT}: filesystem walk, .gitignore-aware`, paths: walkPaths() };
}

/**
 * SOURCE or EXPORT (see the header). `deferredPresent` is what the classification actually found,
 * so the inference is made from this tree rather than from a guess about it.
 */
export function detectMode(argv, deferredPresent) {
  if (argv.includes("--exported")) return { mode: "export", why: "--exported was passed" };
  if (argv.includes("--source")) return { mode: "source", why: "--source was passed" };
  const top = git(["rev-parse", "--show-toplevel"]);
  if (top !== null && resolve(top.trim()) !== resolve(ROOT)) {
    return { mode: "source", why: "a parent repository owns this directory (git toplevel is above it)" };
  }
  if (deferredPresent) {
    // Ambiguous on purpose, and it resolves to the strict mode: either this is the source tree
    // detached from its parent, or an export that carried a deferred file out. Both fail here; only
    // the first is innocent. Pass `--exported` to have the deferred file named as a LEAK instead.
    return {
      mode: "source",
      why: "a deferred path is present — a source tree, or an export that leaked one (pass --exported to score it as a leak)",
    };
  }
  return {
    mode: "export",
    why:
      (top === null ? "no git repository" : "this directory is the repository root") +
      " and no deferred path is present",
  };
}

function report({ shipped, deferred, unlisted, stale, empty = [], wide = [] }, { mode, why }, pathSource, log = console.log) {
  log(`export-check: ${mode.toUpperCase()} mode (${why}); paths from ${pathSource}`);
  log(`export-check: ${shipped.length} path(s) on the whitelist, ${deferred.length} deferred`);
  const exported = mode === "export";
  for (const d of deferred) {
    log(
      exported
        ? `  LEAKED    ${d.path} is deferred and SHIPPED — the export carries a file the whitelist refuses\n            ${d.reason}`
        : `  DEFERRED  ${d.path}\n            ${d.reason}`,
    );
  }
  if (!exported) {
    for (const s of stale) {
      log(`  STALE     defer ${s} matches nothing — remove the line or restore the file`);
    }
  } else if (stale.length) {
    log(
      `  (${stale.length} defer line(s) match nothing, which is what an export looks like — the ` +
        "deferred files were left behind. In SOURCE mode that is a failure; here it is the point.)",
    );
  }
  for (const e of empty) {
    log(`  EMPTY     allow ${e} ships nothing — the pattern matches no path here (check .gitignore)`);
  }
  for (const u of unlisted) log(`  UNLISTED  ${u}`);
  for (const w of wide) log(`  WIDE      defer ${w} matches more than one top folder — give the new one its own line`);
  // EMPTY fails in BOTH modes: in the source tree it is a whitelist line about files that are not
  // there, and in the export it is the file the export forgot to carry — which is the version that
  // actually bit (`screenshots/**`, s842).
  const bad = unlisted.length + empty.length + (exported ? deferred.length : stale.length + wide.length);
  if (bad === 0) {
    log(
      exported
        ? "✓ export-check: every path in the export is whitelisted, and nothing deferred came with it"
        : "✓ export-check: every tracked path is either whitelisted or explicitly deferred",
    );
    return 0;
  }
  log(
    exported
      ? `✗ export-check: ${unlisted.length} unlisted path(s), ${deferred.length} deferred path(s) present, ` +
          `${empty.length} allow pattern(s) shipping nothing. ` +
          "Re-run the export from PUBLISH-WHITELIST.md — a deferred file must not leave the source tree, " +
          "and an allow that ships nothing means the export dropped files it promised to carry."
      : `✗ export-check: ${unlisted.length} unlisted path(s), ${stale.length} stale deferral(s), ` +
          `${empty.length} allow pattern(s) matching nothing, ${wide.length} wildcard deferral(s) over several folders. ` +
          "Add each to PUBLISH-WHITELIST.md (allow or defer with a reason), or move the file out of the tree.",
  );
  return 1;
}

function selfTest() {
  const text = readFileSync(WHITELIST, "utf8");
  const lists = parseWhitelist(text);
  let caughtOutside = false;
  try {
    parseWhitelist(`${text}\ndefer planted/** — a rule after the fence\n`);
  } catch {
    caughtOutside = true;
  }
  const real = listPaths().paths;

  const planted = classify([...real, "design/versions/owner-transcript.html"], lists);
  const caughtStray = planted.unlisted.includes("design/versions/owner-transcript.html");

  const staleLists = {
    allow: lists.allow,
    defer: [...lists.defer, { glob: "no/such/file.txt", reason: "planted" }],
  };
  const caughtStale = classify(real, staleLists).stale.includes("no/such/file.txt");
  const caughtWide = classify(["README.md", ".ta/a.md", ".tb/b.md"], { allow: [{ glob: "README.md" }], defer: [{ glob: ".t*/**", reason: "planted" }] }).wide.length === 1;

  // s842: the mirror positive. An `allow` line that matches nothing must be caught in BOTH modes —
  // this is the exact shape of the `screenshots/**` defect, where the whitelist promised 10 PNGs
  // and the export shipped none.
  const emptyLists = { allow: [...lists.allow, { glob: "no/such/allowed.txt", reason: "" }], defer: lists.defer };
  const caughtEmpty = classify(real, emptyLists).empty.includes("no/such/allowed.txt");
  const emptyFailsExport =
    report(
      classify(["README.md"], { allow: [{ glob: "README.md" }, { glob: "gone/**" }], defer: [] }),
      { mode: "export", why: "self-test" },
      "self-test",
      () => {},
    ) === 1;

  // The export mode is the half that could silently pass everything, so it gets both controls:
  // a stale deferral must stop being a failure, and a deferred path that SHIPPED must become one.
  // A MINIMAL allow list, not the real whitelist: these two controls score a two-path tree, and the
  // real whitelist's 40-odd globs would all be empty there — the s842 EMPTY rule would then fire on
  // the fixture rather than on what the control is testing.
  const exportedLists = { allow: [{ glob: "README.md" }], defer: [{ glob: "secret.yaml", reason: "planted" }] };
  const quiet = () => {};
  const quietStale = report(classify(["README.md"], exportedLists), { mode: "export", why: "self-test" }, "self-test", quiet);
  const caughtLeak = report(
    classify(["README.md", "secret.yaml"], exportedLists),
    { mode: "export", why: "self-test" },
    "self-test",
    quiet,
  );

  console.log(`self-test: planted stray file caught  → ${caughtStray ? "YES" : "NO"}`);
  console.log(`self-test: a rule outside the fence is refused → ${caughtOutside ? "YES" : "NO"}`);
  console.log(`self-test: planted stale deferral caught → ${caughtStale ? "YES" : "NO"}`);
  console.log(`self-test: a wildcard deferral over two top folders caught → ${caughtWide ? "YES" : "NO"}`);
  console.log(`self-test: export mode forgives a stale deferral → ${quietStale === 0 ? "YES" : "NO"}`);
  console.log(`self-test: export mode catches a deferred path that shipped → ${caughtLeak === 1 ? "YES" : "NO"}`);
  console.log(`self-test: planted allow-matches-nothing caught → ${caughtEmpty ? "YES" : "NO"}`);
  console.log(`self-test: an allow that ships nothing FAILS the export mode → ${emptyFailsExport ? "YES" : "NO"}`);
  if (caughtOutside && caughtStray && caughtStale && caughtWide && quietStale === 0 && caughtLeak === 1 && caughtEmpty && emptyFailsExport) {
    console.log("✓ export-check self-test: the gate fires on every planted positive, in both modes");
    return 0;
  }
  console.log("✗ export-check self-test: the gate did NOT fire — it cannot be trusted when it is silent");
  return 1;
}

// Run only when invoked directly. `identity-check.mjs` imports the whitelist parser and the glob
// compiler from here; without this guard that import would silently run the whole export check —
// and exit the importing process.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let code;
  if (process.argv.includes("--self-test")) {
    code = selfTest();
  } else {
    const listed = listPaths();
    const result = classify(listed.paths, parseWhitelist(readFileSync(WHITELIST, "utf8")));
    code = report(result, detectMode(process.argv, result.deferred.length > 0), listed.source);
  }
  process.exit(code);
}
