// T1856 row 2 (s850 pre-release gap list): the package metadata a stranger reads first said
// `license = ""` and "T205 Phase 4A" (an internal task id). One licence - the LICENSE file's - and
// one plain description, the same in every manifest.
// FAILS BEFORE: Cargo.toml had an empty licence and the task-id description, and the capability
// file carried "(T205 Phase 4A)".

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const DESCRIPTION = "Desktop app that runs several Claude Code sessions side by side";

describe("package metadata is real and consistent (T1856 row 2)", () => {
  const licenseLine = read("LICENSE").split("\n")[0]!.trim();
  const spdx = /^MIT License$/.test(licenseLine) ? "MIT" : null;

  it("the LICENSE file names a licence the manifests can state", () => {
    expect(spdx).toBe("MIT");
  });

  it("Cargo.toml: the LICENSE's licence and the plain description", () => {
    const cargo = read("src-tauri/Cargo.toml");
    expect(cargo).toMatch(new RegExp(`^license = "${spdx}"$`, "m"));
    expect(cargo).toMatch(new RegExp(`^description = "${DESCRIPTION}"$`, "m"));
  });

  it("package.json: the same licence and description", () => {
    const pkg = JSON.parse(read("package.json")) as { license: string; description: string };
    expect(pkg.license).toBe(spdx);
    expect(pkg.description).toBe(DESCRIPTION);
  });

  it("the capability file describes what it grants, with no internal task id", () => {
    const cap = JSON.parse(read("src-tauri/capabilities/default.json")) as { description: string };
    expect(cap.description).not.toMatch(/T\d{3,}|Phase/);
    expect(cap.description.length).toBeGreaterThan(10);
  });
});
