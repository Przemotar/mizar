#!/usr/bin/env node
// B626 send set (his pick 2026-11-26, D0024): the check after any change to the send path
// (src-tauri/src/sessions/write.rs, src/components/pane-input/send-message.ts and what they call)
// and a step of every release-check. Real Claude Code in the audit instance: the cases of
// docs/qa/send/CATALOG.json, each message counted - in Claude Code's transcript once, one bubble.
//
//   pnpm send-check [--no-build] [--only S1,S2]
//
// It builds the audit instance (incremental) unless --no-build, writes a synthetic long transcript
// (mock words, ~2.5 MB) for S3, and runs e2e/qa-run.mjs --count-sends. Exit 0 = every message once.
// Spends a few Haiku turns (about $0.10).
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { auditBuildCommand } from "../e2e/audit-instance.mjs";
import { withLongTranscript, writeLongTranscript } from "../e2e/long-transcript.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const work = join(tmpdir(), `mizar-send-check-${Date.now()}`);
mkdirSync(work, { recursive: true });

if (!argv.includes("--no-build")) {
  const b = auditBuildCommand(ROOT);
  console.log("send-check: building the audit instance ...");
  const r = spawnSync(b.cmd, b.args, { cwd: ROOT, env: { ...process.env, ...b.env }, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) {
    console.error("send-check: the audit build failed");
    process.exit(1);
  }
}

const catalog = withLongTranscript(readFileSync(join(ROOT, "docs/qa/send/CATALOG.json"), "utf8"), writeLongTranscript(work));
const catalogPath = join(work, "catalog.json");
writeFileSync(catalogPath, catalog);

const only = argv.includes("--only") ? ["--only", argv[argv.indexOf("--only") + 1]] : [];
const r = spawnSync(process.execPath, [join(ROOT, "e2e/qa-run.mjs"), "--catalog", catalogPath, "--count-sends", "--port", "1447", "--cdp", "9334", "--out", join(work, "out"), ...only], { cwd: ROOT, stdio: "inherit" });
console.log(`send-check: results in ${join(work, "out")}`);
process.exit(r.status ?? 1);
