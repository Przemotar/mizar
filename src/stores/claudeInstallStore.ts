// B563 (the stranger test, 2026-11-19): with no Claude Code on the machine three surfaces stacked -
// the version banner printing the raw spawn error, the "Claude Code not found" screen, and the
// sign-in check failing on top of it with the same error. One probe, read by all three: the
// not-found screen speaks, the other two wait until Claude Code is there.

import { create } from "zustand";
import { claudeInstallStatus, type ClaudeInstallStatus } from "@/lib/tauri";
import { refreshModelCatalog } from "@/lib/model-catalog";

/** B599: Claude Code just appeared (an install from the not-found screen): the version and catalog
 *  read at start still say "not found", so read them again now, not at the next window focus. */
function onAppeared(before: ClaudeInstallStatus | null, after: ClaudeInstallStatus | null): void {
  if (before && !before.found && after?.found) void refreshModelCatalog();
}

type State = {
  /** The last probe's answer; null while unknown (not run yet, running, or the probe itself failed). */
  status: ClaudeInstallStatus | null;
  checking: boolean;
  started: boolean;
  /** Probe now (the not-found screen's Re-check). */
  check: () => Promise<void>;
  /** Probe once per window, whoever asks first. */
  ensure: () => void;
  /** B599: probe without `checking` (which hides the not-found screen), while an install runs. */
  poll: () => Promise<void>;
};

export const useClaudeInstallStore = create<State>((set, get) => ({
  status: null,
  checking: false,
  started: false,
  check: async () => {
    set({ checking: true, started: true });
    try {
      const s = await claudeInstallStatus();
      // A malformed answer is "we do not know", never "missing".
      const next = s && typeof s.found === "boolean" ? s : null;
      onAppeared(get().status, next);
      set({ status: next });
    } catch (err: unknown) {
      // The check ITSELF failing is not evidence that Claude Code is missing.
      console.warn("claude_install_status failed:", err);
      set({ status: null });
    } finally {
      set({ checking: false });
    }
  },
  ensure: () => {
    if (!get().started) void get().check();
  },
  poll: async () => {
    if (get().checking) return;
    try {
      const s = await claudeInstallStatus();
      // Only a clear answer moves it; an unknown keeps the screen as it is.
      if (s && typeof s.found === "boolean") {
        onAppeared(get().status, s);
        set({ status: s });
      }
    } catch (err: unknown) {
      console.warn("claude_install_status (poll) failed:", err);
    }
  },
}));

/** True only when the probe answered that Claude Code is not installed (unknown is not missing). */
export function useClaudeMissing(): boolean {
  return useClaudeInstallStore((s) => s.status !== null && !s.status.found);
}
