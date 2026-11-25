// s827 batch 3 (A) — `/model <alias>` and `/effort <level>` are NOT session-local.
//
// Measured on CC 2.1.263, live: `/model haiku` answers "Set model to Haiku 4.5 and saved as your
// default for new sessions" and rewrites `~/.claude/settings.json`; `/effort high` answers "Set
// effort level to high (saved as your default for new sessions)" and adds a per-model
// `modelSettings` entry. There is no session-scoped form of the in-TUI slash command.
//
// B255 (owner 2026-10-19: "it changes, but at once restores it globally and breaks nothing"): s827
// asked first and offered a manual restore in the picker; a QA run's `/model haiku` still left the
// owner's default on Haiku and two sessions of other agents started on it. Now every launcher
// `/model` / `/effort` goes out through `sendSessionOnly`: the Rust guard (`cc_default_guard.rs`)
// snapshots the settings before the write and puts the guarded keys back the moment Claude Code
// saves them. MEASURED on 2.1.303: the switched session keeps the new model, other running
// sessions keep theirs. No consent step, no restore button.

import { listen } from "@tauri-apps/api/event";
import { guardCcGlobalDefault, writeSession } from "@/lib/tauri";

/** Rust emits this when the restore could not be written (never a silent failure). */
const FAILED_EVENT = "cc-global-default:failed";
/** A little longer than the Rust guard's watch window. */
const LISTEN_MS = 95_000;

/** The s827 restore memory's key: a leftover entry would offer a stale "restore" value. */
const LEGACY_KEY_PREFIX = "lc-cc-prev-default:";

/**
 * Send a `/model …` or `/effort …` to a live session so it changes THIS session only.
 * Throws when the guard cannot be armed: then nothing is sent (the caller falls back to a restart
 * with `--model`, which is session-scoped, or reports the error).
 */
export async function sendSessionOnly(sessionId: string, command: string): Promise<void> {
  await guardCcGlobalDefault();
  let unlisten: (() => void) | null = null;
  try {
    unlisten = await listen<string>(FAILED_EVENT, (e) => {
      window.dispatchEvent(new CustomEvent("lc-system-msg", {
        detail: {
          sessionId,
          text: `Could not put Claude Code's own default back after ${command.split(" ")[0]} (${e.payload}) - check "model" / "effortLevel" in ~/.claude/settings.json.`,
        },
      }));
    });
  } catch (err) {
    console.debug("cc-global-default listen:", err);
  }
  if (unlisten) {
    const stop = unlisten;
    setTimeout(stop, LISTEN_MS);
  }
  await writeSession(sessionId, command);
}

/** Drop the s827 picker's restore memory (B255 made it obsolete; its value could be stale). */
export function clearLegacyRestoreMemory(): void {
  try {
    window.localStorage.removeItem(LEGACY_KEY_PREFIX + "model");
    window.localStorage.removeItem(LEGACY_KEY_PREFIX + "effort");
  } catch {
    // storage can be unavailable; nothing to clear then
  }
}
