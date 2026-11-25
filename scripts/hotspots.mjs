#!/usr/bin/env node
// B643 part 2: where the fixes land. A hotspot is a source file many fix commits touched and that is
// big: its score is fix commits x lines. A fix commit names a backlog line (B123, T1234, R12, s845) or
// says "fix" in its subject; checkpoint and release commits are not fixes.
//
//   node scripts/hotspots.mjs [--since 2026-09-24] [--top 20] [--json]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};

/** A commit subject that fixes something (pure: tested). */
export function isFix(subject) {
  if (/^[\w-]+: checkpoint\b/.test(subject) || /^(release|Release|v\d|chore\(release\))/.test(subject)) return false;
  return /^(B|T|R|s)\d+\b/.test(subject) || /\bfix(es|ed)?\b/i.test(subject);
}

/** Source files only: TS / TSX / CSS / Rust, no tests, no generated code (pure: tested). */
export const isSource = (f) => /^(src|src-tauri\/src)\/.*\.(tsx?|css|rs)$/.test(f) && !/(__tests__|\.test\.|\/tests?\/|generated|fixtures)/.test(f);

/** `git log --name-only` text -> fix commits per file. */
export function fixCounts(log) {
  const counts = new Map();
  for (const block of log.split("\u0001").slice(1)) {
    const [subject, ...files] = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!subject || !isFix(subject)) continue;
    for (const f of new Set(files)) if (isSource(f)) counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  return counts;
}

function main() {
  const since = arg("since", "2026-09-24");
  const top = Number(arg("top", 20));
  const log = execFileSync("git", ["log", `--since=${since}`, "--name-only", "--format=%x01%s"], { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const rows = [...fixCounts(log)]
    .filter(([f]) => existsSync(path.join(ROOT, f)))
    .map(([file, fixes]) => {
      const lines = readFileSync(path.join(ROOT, file), "utf8").split("\n").length;
      return { file, fixes, lines, score: fixes * lines };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, top);
  if (process.argv.includes("--json")) return console.log(JSON.stringify(rows, null, 2));
  console.log(`hotspots since ${since} (fix commits x lines):`);
  for (const r of rows) console.log(`  ${String(r.score).padStart(7)}  ${String(r.fixes).padStart(4)} fixes  ${String(r.lines).padStart(5)} lines  ${r.file}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
