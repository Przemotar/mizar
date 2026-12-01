#!/usr/bin/env node
// One test file by its path, whatever its language (AGREEMENT.md's `Test command`, a run's
// acceptance check): a Rust source file runs its module's tests (`cargo test --lib <module>` in
// src-tauri), anything else runs in vitest. Exit code: the test runner's.
//
//   node scripts/run-test.mjs src-tauri/src/git_cmds.rs
//   node scripts/run-test.mjs src/lib/__tests__/draft-store.b724.test.ts
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** `src-tauri/src/files/clipboard_image_tests.rs` -> `files::clipboard_image_tests`; lib.rs / mod.rs name their folder. Pure. */
export function rustModuleOf(path) {
  const rel = path.replace(/\\/g, "/").replace(/^.*?src-tauri\/src\//, "").replace(/\.rs$/, "");
  const parts = rel.split("/").filter((p) => p !== "mod" && p !== "lib");
  return parts.join("::");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const path = process.argv[2];
  if (!path) {
    console.error("usage: node scripts/run-test.mjs <test file>");
    process.exit(2);
  }
  const shell = process.platform === "win32";
  const r = path.endsWith(".rs")
    ? spawnSync("cargo", ["test", "--lib", rustModuleOf(path)], { cwd: join(ROOT, "src-tauri"), stdio: "inherit", shell })
    : spawnSync("pnpm", ["exec", "vitest", "--run", path], { cwd: ROOT, stdio: "inherit", shell });
  process.exit(r.status ?? 1);
}
