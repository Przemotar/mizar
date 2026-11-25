// s837 point 6 (owner, screenshot 1) — "Deleted" has to be a MEASUREMENT, not a claim repeated.
//
// What he saw: after a `state-refresh` command the launcher printed "Deleted .sync-state-seen
// / .sync-state-turns / sync-state.json −1". All three files exist.
//
// MEASURED in his own transcript: Claude Code's `bashEditDiff` really did mark those three files
// `"deleted": true` - the command removes them and writes them again, and CC reported the moment it
// saw rather than the outcome. The launcher's defect is repeating that claim as a standing fact
// about the file system (the "instrument that lies" class, build.md s829).
//
// So the word is now earned: the row asks the disk whether the file is there. Until the answer is
// back, and whenever it cannot be obtained, the row says "Updated" - what is certainly true, since
// the diff carries removed lines. When the file IS there, the row says "Rewritten", which is what
// actually happened, with CC's claim in the tooltip.

import { useEffect, useState } from "react";
import { pathExists } from "./tauri";
import { PRODUCT } from "@/lib/product";

export type ExistenceVerdict = "unknown" | "present" | "gone";

/** One answer per path, so a row that re-renders (or re-expands) does not re-hit the disk. */
const cache = new Map<string, Promise<boolean>>();

/** Exported for the test that proves a second render does not re-ask. */
export function _clearExistenceCache() {
  cache.clear();
}

function ask(path: string, cwd?: string): Promise<boolean> {
  const key = `${cwd ?? ""}::${path}`;
  const hit = cache.get(key);
  if (hit) return hit;
  // A failure is NOT "the file is gone": it is "we do not know", and the caller renders the
  // cautious word. Resolving to `true` here would be a guess in the other direction, so the
  // rejection is mapped to a separate state by the hook below.
  // The call itself can throw synchronously (no Tauri backend at all), which is still "we do not
  // know" rather than an error worth crashing a row over.
  const p = Promise.resolve()
    .then(() => pathExists(path, cwd))
    .catch(() => {
      throw new Error("unknown");
    });
  cache.set(key, p);
  return p;
}

/**
 * The verdict for a file CC marked deleted. `claimedDeleted === false` short-circuits: there is
 * nothing to verify, the row says "Updated".
 */
export function useExistenceVerdict(path: string, claimedDeleted: boolean, cwd?: string): ExistenceVerdict {
  const [verdict, setVerdict] = useState<ExistenceVerdict>("unknown");
  useEffect(() => {
    if (!claimedDeleted || !path) {
      setVerdict("unknown");
      return;
    }
    let alive = true;
    void ask(path, cwd).then(
      (exists) => alive && setVerdict(exists ? "present" : "gone"),
      () => alive && setVerdict("unknown"),
    );
    return () => {
      alive = false;
    };
  }, [path, claimedDeleted, cwd]);
  return claimedDeleted ? verdict : "unknown";
}

/**
 * The word the row prints. "Deleted" only on a measured disappearance; "Rewritten" when CC said
 * deleted and the file is there; "Updated" whenever nothing was claimed or nothing is known.
 */
export function changeVerb(claimedDeleted: boolean, verdict: ExistenceVerdict): string {
  if (!claimedDeleted) return "Updated";
  if (verdict === "gone") return "Deleted";
  if (verdict === "present") return "Rewritten";
  return "Updated";
}

/** What the row's tooltip says about where the word came from. */
export function changeVerbTitle(claimedDeleted: boolean, verdict: ExistenceVerdict): string | undefined {
  if (!claimedDeleted) return undefined;
  if (verdict === "gone") return "The file is not on disk now — checked after the command ran.";
  if (verdict === "present") {
    return "Claude Code reported this file as deleted during the command; it is on disk now.";
  }
  return `Claude Code reported this file as deleted; ${PRODUCT} has not confirmed that on disk.`;
}
