// B627 (T3 plan, his word 2026-11-24): what Settings > Updates says about Claude Code - the
// installed version against the newest on its channel (cc_update.rs). A failed read is said as
// such, never as "up to date".

import type { CcUpdateInfo } from "@/lib/ipc/claude-code";
import { compareCcVersions } from "@/lib/tui-drift";

/** B627: what the Claude Code row says, from the check's answer. */
export function ccVersionHeadline(info: CcUpdateInfo | null): { text: string; offer: boolean } {
  if (!info) return { text: "Checking Claude Code…", offer: false };
  const { installed, available, error } = info;
  if (!installed) return { text: `Claude Code's version could not be read${error ? ` (${error})` : ""}`, offer: false };
  if (!available) return { text: `Could not read the newest Claude Code${error ? ` (${error})` : ""}`, offer: false };
  if (compareCcVersions(available, installed) > 0) return { text: `Claude Code ${available} is available`, offer: true };
  return { text: "Up to date", offer: false };
}
