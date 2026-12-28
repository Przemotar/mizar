#!/usr/bin/env node
// The night cases (B936): Mizar on real Claude Code in the shapes where faults came back - a long
// conversation, a restart with a turn running, a woken session, six panes, a take over - each judged by
// its own checks, the shots left for a judge.
//
//   pnpm qa:night [--no-build] [--only N1,N3] [--out <dir>]
//
// It builds the audit instance (incremental) unless --no-build, writes a synthetic long transcript and
// runs e2e/qa-run.mjs over docs/qa/night/CATALOG.json, whose rows are cases of their own or borrowed
// (`{ from, id }`). Exit 0 = no case failed. About 15 minutes and 30 Haiku turns. From a background session
// of Claude Code on Windows start it outside that session's job (B925), or no session outlives a restart.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { auditBuildCommand } from "../e2e/audit-instance.mjs";
import { withLongTranscript, writeLongTranscript } from "../e2e/long-transcript.mjs";
import { composeCatalog } from "../e2e/qa-case-pane.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const value = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
const work = join(tmpdir(), `mizar-qa-night-${Date.now()}`);
const out = value("--out") ?? join(work, "out");
mkdirSync(work, { recursive: true });

if (!argv.includes("--no-build")) {
  const b = auditBuildCommand(ROOT);
  console.log("qa-night: building the audit instance ...");
  const r = spawnSync(b.cmd, b.args, { cwd: ROOT, env: { ...process.env, ...b.env }, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) {
    console.error("qa-night: the audit build failed");
    process.exit(1);
  }
}

const read = (file) => JSON.parse(readFileSync(join(ROOT, file), "utf8"));
const catalogue = join(work, "catalog.json");
writeFileSync(catalogue, withLongTranscript(JSON.stringify(composeCatalog(read("docs/qa/night/CATALOG.json"), read)), writeLongTranscript(work)));
const only = value("--only") ? ["--only", value("--only")] : [];
const run = spawnSync(process.execPath, [join(ROOT, "e2e/qa-run.mjs"), "--catalog", catalogue, "--port", "1447", "--cdp", "9334", "--out", out, ...only], { cwd: ROOT, stdio: "inherit" });

let results = [];
try {
  results = JSON.parse(readFileSync(join(out, "results.json"), "utf8"));
} catch {
  /* the run never reached a case: said below */
}
for (const r of results) console.log(`${r.error ? "RED " : "ok  "} ${r.id} ${r.title}${r.error ? ` - ${r.error}` : ""}`);
const red = results.filter((r) => r.error).length;
console.log(`qa-night: ${results.length} case(s), ${red} red; shots and screens in ${out}`);
process.exit(run.status === 0 && results.length > 0 && red === 0 ? 0 : 1);
