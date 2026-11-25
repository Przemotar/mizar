// B270 / B278 P3: Claude Code's own `/` list per version, kept from the probe's menu capture without
// the capturing user's plugin, user and project rows, and without account-dependent text - so a
// capture on another machine gives the same file.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ccOwnCommands, normalizeDescription, rustPointer, versionCmp } from "../cc-slash-commands.mjs";

const inBinary = new Set(["code-review", "simplify", "model", "debug", "docx", "ultrareview", "upgrade"]);
const hasString = (n) => inBinary.has(n);

describe("cc-slash-commands (B270)", () => {
  it("keeps Claude Code's rows and drops plugin, user and unknown ones", () => {
    const items = [
      { name: "/code-review", description: "3 free /ultrareview · Review the current diff", aliases: ["review"] },
      { name: "/boost:which", description: "(boost) Recommend", aliases: ["which"] },
      { name: "/my-own", description: "not in the binary" },
      { name: "/docx", description: "Use this skill whenever the user wants Word documents" },
      { name: "/simplify", description: "Clean up the changed code" },
      { name: "/debug", description: "Turn on debug logging", source: "plugin-or-user" },
    ];
    const disk = new Map([["docx", "Use this skill whenever the user wants Word documents, really"]]);
    expect(ccOwnCommands(items, { hasString, disk })).toEqual([
      { name: "code-review", description: "Review the current diff", aliases: ["review"] },
      { name: "simplify", description: "Clean up the changed code" },
    ]);
  });

  it("a user skill on disk named like a built-in does not hide the built-in when the menu shows Claude Code's text", () => {
    const disk = new Map([["debug", "My own debugging notes"]]);
    const out = ccOwnCommands([{ name: "/debug", description: "Turn on debug logging" }], { hasString, disk });
    expect(out.map((c) => c.name)).toEqual(["debug"]);
  });

  it("cuts the account's free-run counter and current model, nothing else", () => {
    expect(normalizeDescription("3 free left · Start a cloud agent")).toBe("Start a cloud agent");
    expect(normalizeDescription("Set the AI model for Claude Code (currently Haiku 5.5)")).toBe("Set the AI model for Claude Code");
    expect(normalizeDescription("Toggle fast mode (Opus 5.5)")).toBe("Toggle fast mode (Opus 5.5)");
  });

  it("a row that names the account's plan keeps its place with a plan-neutral text", () => {
    const out = ccOwnCommands([{ name: "/upgrade", description: "Upgrade to Max for higher rate limits and more Opus" }], { hasString });
    expect(out).toEqual([{ name: "upgrade", description: "Upgrade your plan for higher rate limits" }]);
  });

  it("orders versions numerically and points Rust at every list, oldest first", () => {
    expect(versionCmp("2.1.10", "2.1.9")).toBeGreaterThan(0);
    const rs = rustPointer(["2.1.310", "2.1.308"]);
    expect(rs.indexOf('"2.1.308"')).toBeLessThan(rs.indexOf('"2.1.310"'));
    expect(rs).toContain('include_str!("../../src/generated/cc-slash-commands.2.1.308.json")');
  });

  it("the committed 2.1.308 list holds the bundled skills and no plugin row", () => {
    const doc = JSON.parse(readFileSync(join(import.meta.dirname, "../../src/generated/cc-slash-commands.2.1.308.json"), "utf8"));
    const names = doc.commands.map((c) => c.name);
    for (const n of ["code-review", "simplify", "schedule", "batch", "loop", "debug", "security-review", "claude-api", "update-config", "verify", "run"]) {
      expect(names).toContain(n);
    }
    expect(names.some((n) => n.includes(":"))).toBe(false);
    expect(names).toEqual([...names].sort());
    expect(JSON.stringify(doc)).not.toMatch(/\d+ free|currently |Upgrade to (Max|Pro)/);
  });
});
