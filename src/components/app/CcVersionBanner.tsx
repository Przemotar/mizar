// T1856 row 4 - the installed Claude Code vs the version the TUI parser was tested on.
//
// Question and permission cards are read out of Claude Code's terminal UI, and that parser was
// verified against one Claude Code version: the capability manifest's (`CC_MANIFEST_VERSION`).
// The installed version arrives with the live model catalog read at startup (`claude --version`,
// main.tsx -> refreshModelCatalog). A difference is said in a thin row under the top bar,
// dismissed per version; an installed version that could not be read is said as unknown, never
// assumed equal. B425: a NEWER installed version says plainly what the user will meet - some screens
// only in the terminal view - and the pane notes each prompt it cannot read (`UnreadScreenNote`).

import { useState } from "react";
import { shellFlagRef } from "@/lib/shell-flags";
import { CC_MANIFEST_VERSION, type LiveModelCatalog } from "@/generated/cc-capabilities";
import { useLiveModelCatalog } from "@/lib/model-catalog";
import { compareCcVersions } from "@/lib/tui-drift";
import { useClaudeMissing } from "@/stores/claudeInstallStore";

const DISMISS_KEY = "lc.ccVersionBanner.dismissed";
const FALLBACK = "Some screens may show only in the terminal view.";
const NEWER = "A newer Claude Code may show some screens only in the terminal view.";
/** Claude Code ships several releases a week, so everybody runs a newer one most of the time: a row under
 *  the title bar on each of them said nothing to act on (the stranger test of 2026-12-21). It comes from
 *  about a month's distance; a prompt Mizar cannot read is said in its pane at any distance. */
const FAR = 15;

/** Newer by another minor version, or by `FAR` releases and more. Pure. */
function farNewer(installed: string, tested: string): boolean {
  const [a, b] = [installed, tested].map((v) => v.split(".").map((n) => Number.parseInt(n, 10) || 0));
  return a![0] !== b![0] || a![1] !== b![1] || (a![2] ?? 0) - (b![2] ?? 0) >= FAR;
}

/** What to say, keyed by the installed version (or `unknown`), or null when there is nothing to say. */
export function ccVersionNotice(
  live: Pick<LiveModelCatalog, "ccVersion" | "error"> | null,
  tested: string,
  dismissed: string | null,
): { key: string; text: string } | null {
  // Not read yet: no claim either way.
  if (!live) return null;
  const installed = live.ccVersion?.trim() || null;
  if (installed === tested) return null;
  const key = installed ?? "unknown";
  if (dismissed === key) return null;
  if (installed && compareCcVersions(installed, tested) > 0 && !farNewer(installed, tested)) return null;
  const text = installed
    ? `Tested with Claude Code ${tested}; you have ${installed}. ${compareCcVersions(installed, tested) > 0 ? NEWER : FALLBACK}`
    : `Tested with Claude Code ${tested}; your version is unknown` +
      `${live.error ? ` (${live.error})` : ""}. ${FALLBACK}`;
  return { key, text };
}

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

export function CcVersionBanner() {
  const live = useLiveModelCatalog();
  const [dismissed, setDismissed] = useState<string | null>(readDismissed);
  // B563: with Claude Code missing the not-found screen speaks; a banner quoting the spawn error
  // above it said the same thing twice, in raw words.
  const missing = useClaudeMissing();
  const notice = ccVersionNotice(live, CC_MANIFEST_VERSION, dismissed);
  if (!notice || missing) return null;

  const dismiss = () => {
    try {
      window.localStorage.setItem(DISMISS_KEY, notice.key);
    } catch {
      // Storage refused: the dismissal still holds for this run.
    }
    setDismissed(notice.key);
  };

  return (
    <div className="lc-cc-version-banner" ref={shellFlagRef("data-has-banner")} role="status" data-testid="cc-version-banner">
      <span>{notice.text}</span>
      <button type="button" className="lc-app-bar-btn" onClick={dismiss}>
        Dismiss
      </button>
    </div>
  );
}

// B690: the deps-folder warning shares this row's look and place.
export { LaunchWarningBanner } from "./LaunchWarningBanner";
