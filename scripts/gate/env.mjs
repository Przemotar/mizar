// The gate's paths and command-line flags (`--out`, `--baseline`, `--only`, `--chrome`, ...).
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { waitForStableFile } from "./dist-wait.mjs";
import { distIsStale } from "./dist-fresh.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

export const LAUNCHER = resolve(__dirname, "..", "..");

// B277: an unknown flag is refused, never ignored. Builders ran `--list` (which did not exist) four
// times on 2026-10-21/22, and an ignored flag meant a FULL gate - 8-15 minutes and a loaded machine.
export const KNOWN_FLAGS = ["out", "baseline", "only", "changed", "states", "dark-only", "smoke", "jobs", "chrome", "css", "dsf", "self-test", "list"];
{
  const unknown = process.argv.slice(2).filter((a) => a.startsWith("--") && !KNOWN_FLAGS.includes(a.slice(2)));
  if (unknown.length) {
    console.error(`render-audit: unknown flag ${unknown.join(", ")} - known: ${KNOWN_FLAGS.map((f) => "--" + f).join(" ")}. Nothing was run.`);
    process.exit(2);
  }
}
/** B277: `--list` prints the state names the run would render (with `--only` / `--changed` applied) and renders nothing. */
export const LIST = process.argv.includes("--list");

/** GATE_DIST: a kept copy of an older build, so the pictures "before" can be taken while the next one is built. */
export const DIST = process.env.GATE_DIST ? resolve(process.env.GATE_DIST) : join(LAUNCHER, "dist");

// s839 — the gate used to die 150 lines later with an unhandled `ENOENT … dist/index.html` from the
// static server's SPA fallback, which names the missing file and not the command that makes it.
// A gate that crashes instead of refusing reads as broken rather than unsatisfied.
// B223: a `vite build --watch` rewriting dist is waited out (up to a minute) instead of refused.
{
  const index = join(DIST, "index.html");
  const settled = await waitForStableFile(index, {
    stableMs: existsSync(index) ? 600 : 1_500,
    onWait: () => console.log("render-audit: dist/index.html is being rebuilt - waiting for it (up to 60 s)"),
  });
  if (!settled && !existsSync(index)) {
    console.error("render-audit: run `pnpm build` first (dist/index.html missing)");
    process.exit(1);
  }
  // B818: a source newer than the build means the gate would judge the previous build - build first
  // (`GATE_NO_BUILD=1` keeps dist as it is, for a run that means to look at an older build)
  if (process.env.GATE_NO_BUILD !== "1" && !process.argv.includes("--self-test") && !process.argv.includes("--list") && distIsStale(LAUNCHER, index)) {
    console.log("render-audit: dist/ is older than the sources - building it first (pnpm build)");
    const r = spawnSync("pnpm -s build", { cwd: LAUNCHER, stdio: "inherit", shell: true });
    if (r.status !== 0) {
      console.error("render-audit: `pnpm build` failed - the gate does not judge an older build");
      process.exit(1);
    }
  }
}

// s829 (D5) — RUNNING A GATE MUST NOT DIRTY THE REPO. The output defaulted to
// a COMMITTED audit-baseline directory outside this tool: one `pnpm gate`
// modified 14 tracked PNGs and created 6 more, so the artefact a reviewer diffs against was
// overwritten by the very run under review, and any `git add -A` in a worktree committed the
// rewrite. The default is now an ignored directory inside the tool; writing anywhere else takes
// an explicit `--out`, and comparing against a baseline takes an explicit `--baseline`.
const outFlag = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : null;
};

export const OUT = resolve(
  outFlag("out") ?? process.env.RENDER_AUDIT_OUT ?? join(LAUNCHER, "screenshots", "render-audit"),
);

mkdirSync(OUT, { recursive: true });

/** `--baseline <dir>` — opt-in comparison against a committed baseline. Read-only, never written. */
export const BASELINE = outFlag("baseline") ? resolve(outFlag("baseline")) : null;

console.log(`render-audit: shots → ${OUT}${BASELINE ? ` · baseline → ${BASELINE}` : ""}`);

// s829 (D3) — PORTABILITY. `playwright-core` ships no browser, so this gate used to demand a ~94 MB
// `npx playwright install chromium` before it could run at all, while its sibling `e2e/state-shots-
// s829.mjs` had long accepted `--chrome` / `LC_CHROME` and reused the Chrome already on the machine.
// Same repo, two contracts, and the stricter one broke the publish-readiness criterion ("would a new
// user run this without modifications?"). The gate now resolves a LOCAL browser first and never
// downloads anything; when it finds none it fails loudly with the one command that fixes it.
export const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};

/** s845: run a SUBSET while iterating on one state - `--only 41` (or `RENDER_AUDIT_ONLY=41`) - never
 *  in the gate: a subset run says so at the end, and zero matching states is a failure, not a pass. */
export const ONLY = arg("only", null) ?? process.env.RENDER_AUDIT_ONLY ?? null;

/** B159 (7): `--changed [ref]` - only the state areas the change against `ref` (default HEAD, the
 *  working tree) can reach (gate/changed.mjs). A look while working, like `--only`. */
export const CHANGED = (() => {
  const i = process.argv.indexOf("--changed");
  if (i < 0) return null;
  const next = process.argv[i + 1];
  return next && !next.startsWith("--") ? next : "HEAD";
})();

/** B217: `--states <file>` - run the states of ONE module outside `gate/states/` instead of the gate's
 *  areas (the mockup states of a design comparison in `docs/redesign/<id>/`); a look, never the gate. */
export const STATES_FILE = arg("states", null);

/** Owner 2026-10-21 (the quick release suite): `--dark-only` runs no light state; a light state on
 *  the Mac runs in the dark theme instead (as `<name>~dark`), so the platform stays covered. */
export const DARK_ONLY = process.argv.includes("--dark-only");

/** Owner 2026-10-21: `--smoke` adds the fixed smoke areas to a `--changed` run (render-audit.mjs). */
export const SMOKE = process.argv.includes("--smoke");

/** B159: `--jobs N` - how many states run at once, each in its own page of the one browser. Default
 *  3 (the 2026-10-13 release runs, 387 s for 298 states), at most 4: a full gate once froze the machine it ran on, so more is not better. */
export const JOBS = Math.min(4, Math.max(1, Math.floor(Number(arg("jobs", "3"))) || 3));
