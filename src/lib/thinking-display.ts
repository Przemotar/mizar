// s835 — thinking blocks are SUMMARIES, and Claude Code's own setting decides how they show.
//
// THE FACTS this is built on (docs + measured, not assumed):
//  * For Claude 5 models the Messages API returns thinking blocks with an EMPTY `thinking` text by
//    default ("omitted"); only `display: "summarized"` returns text, and that text is a SUMMARY
//    written by a different model.
//    https://platform.claude.com/docs/en/build-with-claude/thinking § Controlling thinking display
//  * So every thinking block in a Claude Code transcript is a summary or empty. There is no
//    "full vs summary" pair and no block-level marker: the shape is always
//    `{type:"thinking", thinking, signature}` — measured on this session's jsonl, 42 blocks, all
//    that shape (2 in Polish, 40 in English: the summarizer's choice, not a setting).
//  * Claude Code's terminal honours `showThinkingSummaries` in settings.json at any level:
//    true = readable summary text inline, false/absent = a collapsed "Thought for Ns" fold that
//    Ctrl+O expands. https://code.claude.com/docs/en/settings-reference.md
//
// So the launcher reads THAT file rather than growing a toggle of its own: one source of truth, and
// the rich view cannot disagree with the terminal two pixels below it.

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export interface ThinkingDisplay {
  showSummaries: boolean;
  /** which settings file decided; null = none named the key, so this is Claude Code's default. */
  source: string | null;
}

/** Read once per app run — a settings file does not move under us, and this renders per message. */
let cached: Promise<ThinkingDisplay> | null = null;

export function readThinkingDisplay(): Promise<ThinkingDisplay> {
  if (!cached) {
    cached = invoke<{ show_summaries: boolean; source: string | null }>("cc_thinking_display", {})
      .then((r) => ({ showSummaries: r?.show_summaries === true, source: r?.source ?? null }))
      // No Tauri (browser stub, tests) or an unreadable settings file: Claude Code's own default.
      .catch(() => ({ showSummaries: false, source: null }));
  }
  return cached;
}

/** Test seam. */
export function __resetThinkingDisplayForTests(): void {
  cached = null;
}

export function useThinkingDisplay(): ThinkingDisplay {
  const [state, setState] = useState<ThinkingDisplay>({ showSummaries: false, source: null });
  useEffect(() => {
    let alive = true;
    void readThinkingDisplay().then((s) => {
      if (alive) setState(s);
    });
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

// L15 point 8c' (owner ruling s845 09:44): the L13 length rule is GONE. His words, translated:
// "drop the rule, fold it the way it used to be" - every thinking block folds to one line
// whatever its length, so there is no
// threshold here to tune and no second shape to branch on.

/** "Thought for 12 s" / "Thought" when no duration is known — never a fabricated number. */
export function thoughtLabel(durationMs: number | null | undefined): string {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) {
    return "Thought";
  }
  // B585 (16, readers audit): Claude Code rounds UP (2086 ms -> "Thought for 3s"); so do we.
  const s = Math.ceil(durationMs / 1000);
  if (s < 60) return `Thought for ${s} s`;
  const m = Math.floor(s / 60);
  return `Thought for ${m} min ${s % 60} s`;
}
