// B273 (run task 5, 2026-12-01): the Rust dependencies' known vulnerabilities, re-checked against what
// ships. Every RustSec vulnerability `cargo audit` reports must be argued in src-tauri/audit-accepted.json
// (why it does not reach the shipped app); a new one fails here until it is fixed or argued. The
// Windows build compiles no zip crate (the updater's zip feature is off there).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TAURI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src-tauri");
const shell = process.platform === "win32";
const run = (cmd, args) => spawnSync(cmd, args, { cwd: TAURI, encoding: "utf8", shell, maxBuffer: 64 * 1024 * 1024 });
const hasAudit = run("cargo", ["audit", "--version"]).status === 0;

describe("B273: cargo audit's findings, each argued or gone", () => {
  it.skipIf(!hasAudit)("every reported vulnerability is in audit-accepted.json with its reason", { timeout: 300_000 }, () => {
    const accepted = JSON.parse(readFileSync(join(TAURI, "audit-accepted.json"), "utf8")).accepted;
    const r = run("cargo", ["audit", "--json"]);
    const report = JSON.parse(r.stdout);
    const ids = [...new Set(report.vulnerabilities.list.map((v) => v.advisory.id))];
    const unargued = ids.filter((id) => !accepted[id] || accepted[id].length < 40);
    expect(unargued, `argue these in src-tauri/audit-accepted.json or fix them: ${unargued.join(", ")}`).toEqual([]);
    // the ones the 1.12 patch bumps removed stay removed
    for (const gone of ["RUSTSEC-2026-0594", "RUSTSEC-2026-0592"]) expect(ids).not.toContain(gone);
  });

  it("the Windows build compiles no zip crate", { timeout: 300_000 }, () => {
    const r = run("cargo", ["tree", "-i", "zip", "--target", "x86_64-pc-windows-msvc"]);
    expect(`${r.stdout}${r.stderr}`).toMatch(/nothing to print/);
  });
});
