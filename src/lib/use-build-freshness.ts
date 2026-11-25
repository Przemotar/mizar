// s836 point C — the build-freshness read, shared.
//
// It used to live inside `AppBar` only, which is why collapsing the sidebar took the signal with
// it. The collapsed layout has no column of its own any more (the owner: "there should be nothing
// there at all"), so the four controls the audit wanted to save live in the TOP BAR - and both
// surfaces read freshness through this hook instead of keeping two copies of the same invoke.

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { buildStamp } from "./build-stamp";
import { useReleaseUpdateStore } from "@/stores/releaseUpdateStore";

/** s700: build-freshness answer from the Rust side (git log <build-hash>..HEAD -- launcher dir). */
export interface BuildFreshness {
  /** B142: `checking` until the first answer (a `git fetch` can take 20 s), never nothing. */
  status: "fresh" | "stale" | "unknown" | "checking";
  /** B142: why the check could not answer (the IPC error), for the `?`'s tooltip. */
  error?: string;
  commits_behind: number;
  recent: string[];
  /** T1751 item 7: the git ref the count was measured against ("worktree-x" / "HEAD"). */
  measured_ref?: string;
  /** s835: how far the local branch trails its own origin/<branch> (whole repo). */
  behind_origin?: number;
  /** s835: why the rebuild's `git pull --ff-only` would be refused, when it would be. */
  ff_blocked?: string | null;
}

/**
 * obs 29 (s842): how often the check re-runs while the window stays open. It used to run ONCE, at
 * mount — the owner's window mounted at 23:19, ~70 commits landed behind it, and the ⟳N badge never
 * appeared because nothing asked again. Ten minutes is the coarsest interval that still surfaces a
 * rebuild inside one working block; the check is a local `git log` over the launcher directory, not
 * a network call.
 */
export const FRESHNESS_POLL_MS = 10 * 60 * 1000;

/** B142: a check that FAILED is asked again this soon, not after the 10-minute poll. */
export const FRESHNESS_RETRY_MS = 30 * 1000;

const CHECKING: BuildFreshness = { status: "checking", commits_behind: 0, recent: [] };

/**
 * Re-checked on the interval above and whenever the window comes back to the foreground (focus /
 * visibilitychange): the rebuild happens in another window, so the gesture that returns here is the
 * moment the answer is most likely to have changed.
 *
 * A failure (browser stub, no git) degrades to null = no badge, never a guess; a build with no hash
 * to measure against says `unknown` rather than falling silent (s830: unknown is not fresh).
 */
export function useBuildFreshness(): BuildFreshness | null {
  return useBuildFreshnessCheck().freshness;
}

/**
 * B236 (F19): the same read plus `recheck`, for the footer's "Update check failed" chip - its
 * popover says why and offers Retry, which asks again now (showing "checking" until it answers)
 * instead of waiting for the 30 s retry.
 */
export function useBuildFreshnessCheck(): { freshness: BuildFreshness | null; recheck: () => void } {
  // B142 (owner 2026-10-13: "after the start the corner showed nothing until a later poll"): the
  // first answer can take a `git fetch` (20 s ceiling), and a failed check became `null` = no badge
  // with the next try 10 minutes away. Now: `checking` until it answers, `unknown` + the reason
  // when it fails (logged), and one retry after FRESHNESS_RETRY_MS.
  const [freshness, setFreshness] = useState<BuildFreshness | null>(CHECKING);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  // One check in flight at a time: a focus storm must not stack git calls on the Rust side.
  const inFlight = useRef(false);

  const check = useCallback(() => {
    const { hash, branch } = buildStamp();
    // s839: no hash to measure against (a browser stub, a checkout that is not a git repo) used to
    // return here, leaving the bar SILENT - the exact reading the s830 "unknown is not fresh" rule
    // exists to forbid, since silence sits next to a ✓ that means "you are current". Say unknown.
    if (!hash) {
      setFreshness({ status: "unknown", commits_behind: 0, recent: [] });
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    invoke<BuildFreshness>("build_freshness", {
      buildHash: hash,
      // T1751 item 7 (s832): measure against the branch this build came FROM. Without it the check
      // compared a worktree build to master's HEAD and reported the tick it had no basis for.
      buildBranch: branch,
    })
      .then(setFreshness)
      .catch((err) => {
        const error = err instanceof Error ? err.message : String(err);
        console.warn("[build-freshness] check failed:", error);
        setFreshness({ status: "unknown", commits_behind: 0, recent: [], error });
        if (retry.current === null) {
          retry.current = setTimeout(() => {
            retry.current = null;
            check();
          }, FRESHNESS_RETRY_MS);
        }
      })
      .finally(() => {
        inFlight.current = false;
      });
  }, []);

  useEffect(() => {
    check();
    const timer = setInterval(check, FRESHNESS_POLL_MS);
    const onFocus = () => check();
    const onVisibility = () => {
      if (document.visibilityState === "visible") check();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      if (retry.current !== null) clearTimeout(retry.current);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [check]);

  // T1843 card 3: a copy with no source checkout (a stranger's install) has no source channel, so
  // it shows no build-freshness signal at all - not even "?". Unknown channels keep today's view.
  const sourceOffered = useReleaseUpdateStore((s) => s.channels?.source !== false);
  const recheck = useCallback(() => {
    if (retry.current !== null) {
      clearTimeout(retry.current);
      retry.current = null;
    }
    if (inFlight.current) return;
    setFreshness(CHECKING);
    check();
  }, [check]);
  return { freshness: sourceOffered ? freshness : null, recheck };
}
