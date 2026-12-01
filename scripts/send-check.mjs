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

/** A long conversation of mock words: enough history that a resume repaints past the 2 MB ring. */
function longTranscript(path) {
  const id = "00000000-0000-4000-8000-0000000000aa";
  const words = "the panes come back after a restart and every row of the history is drawn again ".repeat(30);
  const lines = [];
  let parent = null;
  for (let i = 0; i < 400; i++) {
    const at = new Date(Date.UTC(2026, 10, 20, 10, 0, i)).toISOString();
    const u = { type: "user", uuid: `u-${i}`, parentUuid: parent, sessionId: id, cwd: "/mock/alpha", timestamp: at, message: { role: "user", content: `Step ${i}: say what you find.` } };
    const a = { type: "assistant", uuid: `a-${i}`, parentUuid: u.uuid, sessionId: id, cwd: "/mock/alpha", timestamp: at, message: { role: "assistant", model: "claude-haiku-4-5", content: [{ type: "text", text: `Found it in step ${i}. ${words}` }] } };
    lines.push(JSON.stringify(u), JSON.stringify(a));
    parent = a.uuid;
  }
  writeFileSync(path, lines.join("\n") + "\n");
}

const long = join(work, "00000000-0000-4000-8000-0000000000aa.jsonl");
longTranscript(long);
const catalog = readFileSync(join(ROOT, "docs/qa/send/CATALOG.json"), "utf8").split("$LONG_TRANSCRIPT").join(long.replace(/\\/g, "\\\\"));
const catalogPath = join(work, "catalog.json");
writeFileSync(catalogPath, catalog);

const only = argv.includes("--only") ? ["--only", argv[argv.indexOf("--only") + 1]] : [];
const r = spawnSync(process.execPath, [join(ROOT, "e2e/qa-run.mjs"), "--catalog", catalogPath, "--count-sends", "--port", "1447", "--cdp", "9334", "--out", join(work, "out"), ...only], { cwd: ROOT, stdio: "inherit" });
console.log(`send-check: results in ${join(work, "out")}`);
process.exit(r.status ?? 1);
