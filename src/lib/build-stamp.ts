// s839 — the build stamp, read in ONE place.
//
// `__APP_VERSION__` / `__BUILD_DATE__` / `__GIT_HASH__` / `__GIT_BRANCH__` are baked in by vite (`vite.config.ts`).
// They are textual substitutions, not variables, so a test cannot stub them: reading them directly
// inside a component couples that component's tests to how the CHECKOUT they run in was made. On a
// copy that is not a git repo the hash bakes to a sentinel, the freshness read bailed on it, and
// six AppBar tests went red for a reason that had nothing to do with the app
// (found by the s839 publishability gate, item 2: every documented command runs green on a fresh
// clone — including one that has never been a git repository).
//
// Everything that wants the stamp reads it through here, and a test mocks this module.

/** What vite bakes when git could not answer (no repo, no git binary, a bare copy). */
export const NO_GIT = "nogit";

export interface BuildStamp {
  /** The app version (package.json, equal to Cargo.toml and tauri.conf.json), or null outside a vite build. */
  version: string | null;
  /** UTC "YYYY-MM-DD HH:MM" of the build, or null outside a vite build. */
  date: string | null;
  /** The short commit, or null when this build has no git identity to measure against. */
  hash: string | null;
  /** The branch the build came FROM (freshness is measured against it), or null. */
  branch: string | null;
}

function defined(value: string | undefined): string | null {
  if (typeof value === "undefined") return null;
  // "?" is the pre-s839 sentinel; a build made by an older vite.config still carries it.
  if (value === NO_GIT || value === "?" || value === "") return null;
  return value;
}

export function buildStamp(): BuildStamp {
  return {
    version: typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : null,
    date: typeof __BUILD_DATE__ !== "undefined" ? __BUILD_DATE__ : null,
    hash: defined(typeof __GIT_HASH__ !== "undefined" ? __GIT_HASH__ : undefined),
    branch: defined(typeof __GIT_BRANCH__ !== "undefined" ? __GIT_BRANCH__ : undefined),
  };
}
