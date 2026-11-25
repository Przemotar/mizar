#!/usr/bin/env node
/**
 * readme-shots.mjs - redraw the README's pictures from today's app (B442).
 *
 *   npx vite build            # once, the gate draws dist/
 *   pnpm readme:shots         # -> screenshots/state-{1,2,3}-{dark,light}.png, screenshots/readme-hero-{dark,light}.png
 *
 * Runs only the gate's README states (scripts/gate/states/88-readme-shots.mjs: mock projects, Mac,
 * /mock/projects/... folders) one at a time into a scratch folder, then copies each shot over the
 * file the README links. Nothing is copied unless every state rendered green. GATE_PORT and
 * LC_CHROME pass through to the gate.
 */
import { mkdtempSync, copyFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { LAUNCHER } from "./gate/env.mjs";

const OUT = mkdtempSync(join(tmpdir(), "mizar-readme-shots-"));
const SHOTS = {
  "88-readme-state-1-dark": "state-1-dark.png",
  "88-readme-state-1-light": "state-1-light.png",
  "88-readme-state-2-dark": "state-2-dark.png",
  "88-readme-state-2-light": "state-2-light.png",
  "88-readme-state-3-dark": "state-3-dark.png",
  "88-readme-state-3-light": "state-3-light.png",
  "88-readme-hero-dark": "readme-hero-dark.png",
  "88-readme-hero-light": "readme-hero-light.png",
};

const run = spawnSync(process.execPath, [join(LAUNCHER, "scripts", "render-audit.mjs"), "--only", "88-readme-", "--jobs", "1", "--out", OUT], { stdio: "inherit", cwd: LAUNCHER });
if (run.status !== 0) {
  console.error(`readme-shots: the gate states failed (exit ${run.status}); screenshots/ left as it was. Shots: ${OUT}`);
  process.exit(1);
}
for (const [state, file] of Object.entries(SHOTS)) {
  const to = join(LAUNCHER, "screenshots", file);
  copyFileSync(join(OUT, `${state}.png`), to);
  console.log(`readme-shots: screenshots/${file}  ${(statSync(to).size / 1024).toFixed(0)} kB`);
}
rmSync(OUT, { recursive: true, force: true });
