// B277: `pnpm check:changed` picks the checks a set of changed paths needs.
import { describe, it, expect } from "vitest";
import { checksFor, rustTestsFor } from "../check-changed.mjs";

describe("rustTestsFor (B464)", () => {
  it("a changed file names its top-level module", () => {
    expect(rustTestsFor(["src-tauri/src/session_changes.rs", "src-tauri/src/sessions/spawn_plan.rs", "src/lib/a.ts"])).toEqual({
      all: false,
      modules: ["session_changes", "sessions"],
    });
  });
  it("what reaches past modules runs every test", () => {
    for (const p of ["src-tauri/src/lib.rs", "src-tauri/src/main.rs", "src-tauri/src/bin/host.rs", "src-tauri/Cargo.toml", "src-tauri/build.rs", "src-tauri/tests/session_host.rs"]) {
      expect(rustTestsFor([p, "src-tauri/src/pty.rs"])).toEqual({ all: true, modules: [] });
    }
  });
});

describe("checksFor", () => {
  it("a TS source change gets lint, the typechecks and its related tests", () => {
    const c = checksFor(["src/lib/a.ts", "src/components/B.tsx"]);
    expect(c.lintable).toEqual(["src/lib/a.ts", "src/components/B.tsx"]);
    expect(c.ts).toBe(true);
    expect(c.rust).toBe(false);
    expect(c.related).toEqual(["src/lib/a.ts", "src/components/B.tsx"]);
  });
  it("a Rust change gets fmt and clippy, not eslint", () => {
    const c = checksFor(["src-tauri/src/lib.rs"]);
    expect(c.rust).toBe(true);
    expect(c.lintable).toEqual([]);
    expect(c.ts).toBe(false);
  });
  it("a changed test runs itself, and a script change runs the guard tests", () => {
    const c = checksFor(["src/lib/__tests__/a.test.ts", "scripts/release-check.mjs"]);
    expect(c.tests).toEqual(["src/lib/__tests__/a.test.ts"]);
    expect(c.related).toEqual([]);
    expect(c.scripts).toBe(true);
  });
  it("docs and Markdown need nothing but the identity check", () => {
    const c = checksFor(["docs/x.md", "KNOWN_ISSUES.md"]);
    expect(c).toEqual({ lintable: [], ts: false, rust: false, scripts: false, related: [], tests: [] });
  });
});
