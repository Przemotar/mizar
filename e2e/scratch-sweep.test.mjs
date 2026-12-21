// The audit instance's scratch folder kept the project folders of runs that ended while a session still
// held them (EPERM, 2026-12-12): nothing removed them later. The next run does.

import { afterEach, beforeEach, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweepScratch } from "./audit-instance.mjs";

let root;
const old = (name, days) => {
  const dir = join(root, name);
  mkdirSync(join(dir, "C01"), { recursive: true });
  writeFileSync(join(dir, "C01", "a.txt"), "x");
  const t = Date.now() / 1000 - days * 86_400;
  utimesSync(dir, t, t);
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "scratch-sweep-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("removes only old folders of runs that are gone", () => {
  old("qa-run-111", 9);
  old("accept-project-222", 9);
  old("qa-run-333", 1); // yesterday's, maybe kept to look at
  old("qa-run-444", 9); // its run is still going
  old("mod-probe", 9); // not named after a run
  expect(sweepScratch(root, { alive: (pid) => pid === 444 }).sort()).toEqual(["accept-project-222", "qa-run-111"]);
  expect(readdirSync(root).sort()).toEqual(["mod-probe", "qa-run-333", "qa-run-444"]);
  expect(existsSync(join(root, "qa-run-333", "C01", "a.txt"))).toBe(true);
});

it("a scratch folder no run has made yet is no error", () => {
  expect(sweepScratch(join(root, "none"))).toEqual([]);
});
