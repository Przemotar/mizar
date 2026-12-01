// T1856 row 1 (s850 pre-release gap list): the portability gate caught `/Users/<owner>` but not the
// Windows form (drive, backslash, the users folder, the owner), so five shipped files carried the author's home directory while
// `pnpm identity:check` said the tree was clean. The gate's self-test now plants both Windows forms
// (raw and as an escaped string literal); it exits 1 when either one is missed.
// FAILS BEFORE: the slash-only pattern missed both planted lines.

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");

describe("identity-check catches a Windows home directory (T1856 row 1)", () => {
  it("the self-test's planted positives, both slash forms, are all caught", () => {
    const r = spawnSync(process.execPath, [join(ROOT, "scripts", "identity-check.mjs"), "--self-test"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    const owner = r.stdout.split("\n").filter((l) => l.includes("planted private-roster"));
    expect(owner).toHaveLength(7); // + B279: an identifier on the line carries no path or name past the gate; since 2026-11-27 planted from a made-up roster
    for (const line of owner) expect(line).toContain("YES");
    expect(r.status, r.stdout).toBe(0);
  });
});
