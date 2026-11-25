#!/usr/bin/env node
/**
 * cc-drift-gate.mjs — the one obvious name for "has Claude Code moved under us?".
 *
 * Exit 0 = the committed manifest still matches a fresh extraction from the installed binary (or
 * no binary is installed, which is reported and not failed — a fresh clone must not fail a build).
 * Exit 1 = drift, with the diff printed. Exit 2 = extraction failed against a binary that IS there.
 *
 * It is a RUNNER, not a second implementation: the extraction and the comparison live in
 * `cc-capabilities.mjs`, which is also what regenerates the manifest, so the gate can never check
 * something different from what the generator writes. Running it as a child process rather than
 * importing `main()` keeps the exit codes exact and the ~200 MB bundle read out of this process.
 */
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

try {
  execFileSync(process.execPath, [join(here, "cc-capabilities.mjs"), "--check"], {
    stdio: "inherit",
    timeout: 300_000,
  });
} catch (err) {
  process.exit(/** @type {{ status?: number }} */ (err).status ?? 1);
}
