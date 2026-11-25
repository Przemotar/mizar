import { flightRecorderOn } from "./scripts/flight-recorder-flag.mjs";
import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// s700 (user): a visible build stamp — "am I running the current version?" Baked in at BUILD time.
//
// s839: the fallback used to be `"?"`, which is also the glyph the freshness chip shows for
// "this instrument could not answer". On a checkout that is not a git repo (a tarball download, a
// plain copy) the two collided: the build strip carried a `?` that no test could tell apart from
// the chip's, and six AppBar tests went red on a fresh copy while being green here. The sentinel is
// now a WORD, so "no git" is a thing the strip says rather than a thing it is mistaken for.
const NO_GIT = "nogit";

function gitShortHash(): string {
  try {
    return execSync("git rev-parse --short HEAD", { cwd: __dirname }).toString().trim();
  } catch {
    return NO_GIT;
  }
}

// T1751 item 7 (s832): the hash alone made the freshness check lie. It was measured as
// `<hash>..HEAD` in whatever checkout the launcher's SOURCE resolves to (master) - so a build made
// on a worktree branch showed a green tick while that branch carried newer launcher commits. The
// branch the build came FROM is the only ref the measurement can be honest against, so it is baked
// in with the hash.
function gitBranch(): string {
  try {
    return execSync("git rev-parse --abbrev-ref HEAD", { cwd: __dirname }).toString().trim();
  } catch {
    return NO_GIT;
  }
}
// T1856 row 9: the version shown in the sidebar build stamp; package.json is the source (a test
// keeps Cargo.toml and tauri.conf.json equal to it).
const APP_VERSION: string = JSON.parse(readFileSync(path.join(__dirname, "package.json"), "utf8")).version;
const BUILD_DATE = new Date().toISOString().slice(0, 16).replace("T", " ");

// Port 1435 — next free after daily-brief (1434), CC (1433), AM (1431).
export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  define: {
    // B642: the flight recorder's web view half - on in dev (`vite`, `pnpm tauri dev`) and in a build
    // with MIZAR_FLIGHT_RECORDER=1 (his `pnpm build:exe`); a public installer's build has none.
    __FLIGHT_RECORDER__: JSON.stringify(flightRecorderOn(command)),
    __BUILD_DATE__: JSON.stringify(BUILD_DATE),
    __GIT_HASH__: JSON.stringify(gitShortHash()),
    __GIT_BRANCH__: JSON.stringify(gitBranch()),
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    port: 1435,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  test: {
    // Agent worktrees live under `.claude/worktrees/` inside this checkout; without this a full run
    // collected their copies of every test too (a second, stale suite that fails on its own paths).
    exclude: [...configDefaults.exclude, ".claude/**"],
    // Faithful in-memory localStorage/sessionStorage polyfill — works around Node 25's broken
    // experimental global Storage that shadows jsdom's (see src/test-setup.ts).
    setupFiles: ["./src/test-setup.ts"],
    // s842: the pool the README already told everyone to use, now the DEFAULT rather than a note
    // somebody has to read. The forks pool can hit worker-spawn timeouts on long paths (a deep git
    // worktree is the usual one) — measured in the s842 publishability re-run as a `pnpm verify`
    // that sat at 0 % CPU for ~17 minutes before it was killed, then passed in 25 s on four
    // retries. A headline command whose failure mode is "hangs silently" is not a gate.
    pool: "vmThreads",
    // B7: `pnpm test` went red when other sessions were building or testing on the same machine,
    // green in isolation. Two causes, both in the defaults:
    // - Workers. Vitest runs `available cores - 1` workers; every one of them builds a jsdom and
    //   imports the component tree, so on a loaded machine they starve each other (and the other
    //   sessions) and a cold heavy import stretched past 7 s. Half the cores keeps the suite fast
    //   when the machine is idle and leaves headroom when it is not.
    //   2026-10-07: on a 32-thread machine "50%" was 16 workers, each holding a jsdom in the
    //   vmThreads pool - several GB at once; with a browser holding ~35 GB the full suite was stopped
    //   for low memory twice (2026-10-06, 2026-10-07). A fixed cap, and a worker that grows past
    //   `vmMemoryLimit` is recycled (vmThreads keeps every module it imported).
    //   2026-10-19: the release suite was stopped for low memory again (0.1.62), with ~6 GB held by
    //   other Claude Code sessions and the launcher's own WebView2 at ~2 GB; 4 workers at 512MB.
    maxWorkers: 4,
    vmMemoryLimit: "512MB", // B82: measured peak 9.3 GB at 1536MB, 5.7 GB at 768MB (51 s), 4.3 GB at 512MB (59 s)
    // - Timeouts. What timed out was always the FIRST test of a heavy component file: it pays the
    //   cold first render (lazy chunks loaded on first use, unoptimized code, jsdom's first style
    //   pass) on top of the ~7 s module import, and the default 5 s per test / hook is not sized for
    //   that on a starved CPU. 30 s covers it and still catches a test that genuinely hangs.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // "[vitest-pool]: Timeout terminating vmThreads worker" is printed once a worker takes longer
    // than `teardownTimeout` (default 10 s) to stop, which a loaded machine reaches; the worker
    // does stop, the message was noise with a load-dependent trigger.
    teardownTimeout: 30_000,
  },
}));
