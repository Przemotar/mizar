// s842 — the one-time explainer behind the custom-system-prompt chip.
//
// Turning that chip on replaces Claude Code's OWN system prompt with a file, which changes how the
// CLI behaves in ways nothing else in the UI announces. The chip is two words wide, so the warning
// cannot live in its label: it is shown once, on first use, and dismissed for good.
//
// Per-window storage, like every other launcher preference: a fresh install sees it again, which is
// the correct reading of "first use" for a machine that has never been told.

const KEY = "cl.cspExplainer.v1";

/** True once the operator has read and dismissed the note. A storage failure reads as NOT seen. */
export function cspExplainerSeen(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "dismissed";
  } catch {
    return false;
  }
}

export function markCspExplainerSeen(): void {
  try {
    window.localStorage.setItem(KEY, "dismissed");
  } catch {
    /* a window that cannot store it shows the note again — the safe direction */
  }
}

export const CSP_EXPLAINER_STORAGE_KEY = KEY;

/** The Claude Code page that documents the system-prompt flags. */
export const CSP_DOCS_URL = "https://docs.claude.com/en/docs/claude-code/cli-reference";
