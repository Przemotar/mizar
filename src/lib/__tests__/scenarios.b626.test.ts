// @vitest-environment jsdom
//
// B626 (run task 21; E19 names B626): every scenario recording in src/lib/scenarios/ replays green -
// the PTY bytes through the pane's terminal emulator, what the PTY tail sends through the pane's
// handler and its turn owner, and each check asks what the pane would do (docs/scenarios/README.md).
// The Rust half (scenario_replay_tests.rs) holds the tail's output and the Rust screen model to the
// same files. B600 / B602 / B604's scenarios fail on the code before their fixes (measured when added:
// the commit of B626 names the run).
import { describe, it, expect } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { readScenario, replayScenario } from "@/__tests__/helpers/scenario-replay";

const DIR = join(__dirname, "..", "scenarios");
const files = readdirSync(DIR).filter((f) => f.endsWith(".scenario.jsonl")).sort();

describe("B626 (E19) - scenario recordings replay green", () => {
  it("there are scenarios, each with its provenance", () => {
    expect(files.length).toBeGreaterThanOrEqual(3);
    for (const f of files) {
      const { header, events } = readScenario(join(DIR, f));
      expect(["captured", "ported", "derived"], f).toContain(header.provenance.kind);
      expect(header.provenance.cc, f).toMatch(/^\d+\.\d+\.\d+$/);
      expect(events.some((e) => "check" in e), f).toBe(true);
    }
  });

  for (const f of files) {
    it(f, async () => {
      const results = await replayScenario(join(DIR, f));
      const failed = results.filter((r) => r.failures.length);
      expect(failed.map((r) => `t=${r.t} ${r.label}: ${r.failures.join("; ")}`)).toEqual([]);
    });
  }
});
