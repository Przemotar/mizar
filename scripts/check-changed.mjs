// B277 (the retrospective of 2026-10-22: 19 of 33 release suites went red, 263 minutes, most of them
// on lint, format or guard tests a commit-time check would have caught): `pnpm check:changed` - the
// fast checks for what changed, in one command, before a commit or a push.
//   - eslint (errors only) on the changed .ts/.tsx/.mjs/.js files;
//   - `tsc -b` and `pnpm test:types` when a TS file changed;
//   - `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` and the changed modules' tests
//     when src-tauri/ changed (B464: every Rust test only when the change reaches past its modules);
//   - the gate's own guard tests (scripts/__tests__) when scripts/ changed;
//   - `vitest related` for the changed source files (the tests that import them);
//   - `pnpm identity:check`;
//   - and it prints `pnpm gate --changed` as the next look, without running it.
// "Changed" = the working tree and the index against `--base <ref>` (default HEAD), plus untracked
// files. Stops at the first failure and says which command failed.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Tests that read the whole source tree rather than import one module. */
export const SCAN_TESTS = [
  "src/components/__tests__/VisualAuditPolish.s850.test.tsx",
  "src/components/__tests__/GlyphIcons.m3.s850.test.ts",
  "src/theme/__tests__/no-literal-colours.test.ts",
  "src/lib/__tests__/hyphen-glyph.b236.test.ts",
  "src/lib/__tests__/product-name-copy.b236.test.ts",
  "src/lib/__tests__/motion.t1851.test.tsx",
  "src/__tests__/jsx-comment-text.b141.test.ts",
  "src/__tests__/ui-english-only.test.ts",
  "src/__tests__/cc-literals-gate.test.ts",
  "src/__tests__/security-surface.t1856.test.tsx",
  "src/__tests__/capabilities-contract.test.ts",
  "src/__tests__/no-duplicate-test-files.test.ts",
];

/**
 * B464 (owner 2026-11-05: "aren't these tests too complicated and too long?"): which Rust tests a set of
 * changed paths needs. A file under src-tauri/src/ names its top-level module, which `cargo test --lib`
 * takes as a filter; anything that reaches past modules (lib.rs, main.rs, a binary, build.rs, Cargo.toml,
 * an integration test) runs them all. The whole suite still runs before a push. Pure.
 */
export function rustTestsFor(paths) {
  const rust = paths.filter((p) => p.startsWith("src-tauri/") && /\.(rs|toml)$/.test(p));
  const modules = new Set();
  for (const p of rust) {
    const m = p.match(/^src-tauri\/src\/([a-z0-9_]+)(?:\.rs|\/.+\.rs)$/);
    if (!m || ["lib", "main", "bin"].includes(m[1])) return { all: true, modules: [] };
    modules.add(m[1]);
  }
  return { all: false, modules: [...modules].sort() };
}

/** Which checks a set of changed paths needs. Pure. */
export function checksFor(paths) {
  const lintable = paths.filter((p) => /\.(tsx?|mjs|js)$/.test(p) && !p.startsWith("src-tauri/") && !p.startsWith("docs/"));
  const ts = paths.some((p) => /\.tsx?$/.test(p) || /^tsconfig/.test(p));
  const rust = paths.some((p) => p.startsWith("src-tauri/") && /\.(rs|toml)$/.test(p));
  const scripts = paths.some((p) => p.startsWith("scripts/"));
  const related = paths.filter((p) => /^src\/.*\.(tsx?|mjs)$/.test(p) && !/\.test\.|__tests__/.test(p));
  const tests = paths.filter((p) => /\.test\.(tsx?|mjs)$/.test(p) && (p.startsWith("src/") || p.startsWith("scripts/") || p.startsWith("tests/")));
  return { lintable, ts, rust, scripts, related, tests };
}

/** B715: `git check-attr text eol` output -> the paths that must be LF in the working copy (eol=lf and
 *  not `-text`, which the byte-exact PTY captures are). Pure. */
export function lfPaths(checkAttrOut) {
  const attrs = new Map();
  for (const line of checkAttrOut.split(String.fromCharCode(10))) {
    const m = /^(.*): (text|eol): (.*)$/.exec(line.trim());
    if (!m) continue;
    const a = attrs.get(m[1]) ?? {};
    a[m[2]] = m[3];
    attrs.set(m[1], a);
  }
  return [...attrs].filter(([, a]) => a.eol === "lf" && a.text !== "unset").map(([p]) => p);
}

/** B715: the LF files whose working copy holds a CRLF (an editor or a tool wrote them on Windows):
 *  git would store them right, but every check that reads the file (fmt, eslint, a test reading its
 *  bytes) sees the CRs. Pure: `read(path)` gives the text, or null for a missing file. */
export function crlfFiles(paths, read) {
  return paths.filter((p) => read(p)?.includes(String.fromCharCode(13, 10)));
}

function run(label, cmd, args, cwd = ROOT) {
  const t0 = Date.now();
  process.stdout.write(`  ${label} ... `);
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const s = ((Date.now() - t0) / 1000).toFixed(1);
  if (r.status !== 0) {
    console.log(`FAILED (${s} s)`);
    process.stdout.write(`${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").slice(-40).join("\n"));
    console.log(`\ncheck:changed: stopped at "${label}"`);
    process.exit(1);
  }
  console.log(`ok (${s} s)`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const bi = process.argv.indexOf("--base");
  const base = bi > -1 ? process.argv[bi + 1] : "HEAD";
  const changed = [
    ...git("diff", "--name-only", "--diff-filter=ACMR", base).split("\n"),
    ...git("diff", "--name-only", "--diff-filter=ACMR", "--cached", base).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean);
  const paths = [...new Set(changed)];
  if (!paths.length) {
    console.log("check:changed: nothing changed against " + base);
    process.exit(0);
  }
  const c = checksFor(paths);
  console.log(`check:changed: ${paths.length} changed file(s) against ${base}`);
  // B715: a CRLF working copy of an LF file is refused first, by name, with the fix
  const readText = (p) => {
    try {
      return readFileSync(join(ROOT, p), "utf8");
    } catch {
      return null;
    }
  };
  const crlf = crlfFiles(lfPaths(git("check-attr", "text", "eol", "--", ...paths)), readText);
  if (crlf.length) {
    console.log(`check:changed: ${crlf.length} file(s) must be LF but have CRLF line endings:`);
    for (const p of crlf) console.log(`  ${p}`);
    console.log("check:changed: convert them to LF (your editor's line-ending setting, or `git add --renormalize` and a fresh checkout of the file) and run it again");
    process.exit(1);
  }
  // node runs each tool's own entry point: no shell, so nothing is concatenated into a command line
  const node = process.execPath;
  const bin = (rel) => join(ROOT, "node_modules", ...rel.split("/"));
  const eslint = bin("eslint/bin/eslint.js");
  const tsc = bin("typescript/bin/tsc");
  const vitest = bin("vitest/vitest.mjs");
  if (c.lintable.length) run("eslint (errors)", node, [eslint, "--quiet", ...c.lintable]);
  if (c.ts) {
    run("tsc -b", node, [tsc, "-b"]);
    run("test:types", node, [join(ROOT, "scripts", "test-types-check.mjs")]);
  }
  if (c.rust) {
    const tauri = join(ROOT, "src-tauri");
    run("cargo fmt --check", "cargo", ["fmt", "--check"], tauri);
    run("cargo clippy", "cargo", ["clippy", "--all-targets", "--", "-D", "warnings"], tauri);
    const rt = rustTestsFor(paths);
    if (rt.all) {
      run("cargo test --tests", "cargo", ["test", "--tests"], tauri);
    } else {
      run(`cargo test --lib (${rt.modules.join(", ")})`, "cargo", ["test", "--lib", "--", ...rt.modules], tauri);
      // builders ran only `cargo test --lib`, and a command made async left a stale allowlist entry in
      // tests/command_threading.rs (B277): a changed function line in a file holding a command runs it
      const fnLine = new RegExp('^[-+].*'+'\\bfn\\b', 'm');
      const commands = paths.some((p) => {
        if (!p.endsWith('.rs') || !readFileSync(join(ROOT, p), 'utf8').includes('tauri::command')) return false;
        const diff = git('diff', base, '--', p);
        return !diff || fnLine.test(diff); // no diff: a new file
      });
      if (commands) run("cargo test (command threading)", "cargo", ["test", "--test", "command_threading"], tauri);
    }
  }
  if (c.scripts) run("script guard tests", node, [vitest, "run", "scripts/__tests__"]);
  // the tests that scan the whole source tree (type floor, literal colours, English-only UI, JSX
  // comment text, glyphs, product name, security surface...) are not "related" to any one file by
  // import, so vitest related never runs them - a 10 px label passed every builder check (B277)
  if (c.lintable.length || paths.some((p) => /^src\/.*\.css$/.test(p))) run("source-scan guard tests", node, [vitest, "run", ...SCAN_TESTS]);
  if (c.related.length || c.tests.length) {
    const args = c.related.length ? [vitest, "related", "--run", ...c.related, ...c.tests] : [vitest, "run", ...c.tests];
    run(c.related.length ? "vitest related" : "vitest (changed tests)", node, args);
  }
  // B643: the ratchet (numbers that may only fall, the owners of scripts/owners.json), seconds
  run("ratchet", node, [join(ROOT, "scripts", "ratchet.mjs"), "--fast"]);
  run("identity:check", node, [join(ROOT, "scripts", "identity-check.mjs")]);
  console.log(`check:changed: green. Next look: pnpm gate --changed${base === "HEAD" ? "" : " " + base}`);
}
