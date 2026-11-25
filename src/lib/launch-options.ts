import { useCallback, useEffect, useState } from "react";

// Launch options -- global toggles for the Mizar.
// Persisted in localStorage, shared across every view and pane in this window.
// Independent of Control Center (a separate storage key) -- though the defaults match
// so the first impression is consistent with CC. T480 session 194.
//
// s691 (T1367 D2, user-ratified spec s668 pkt 4): `startInWorktree` joins DSP+CSP as the
// third launch chip — a GLOBAL default routing every sidebar spawn through the existing
// ⎇ flow (createWorktreeForAgent → working_dir_override). This supersedes the older
// "worktree only per-spawn" note (session 122): the per-spawn ⎇ button STAYS; the chip just
// makes it the default when on.

/** T1902: how the file reaches Claude Code — "replace" = `--system-prompt-file` (its own prompt
 *  is swapped out), "append" = `--append-system-prompt-file` (the file is added to it). */
export type SystemPromptMode = "replace" | "append";

export type LaunchOptions = {
  dangerouslySkipPermissions: boolean;
  customSystemPrompt: boolean;
  /** Absolute path to the system-prompt file used when CSP=true. */
  customSystemPromptPath: string;
  /** T1902: absent in a config saved before the mode existed — read as "replace". */
  customSystemPromptMode: SystemPromptMode;
  /** T1367 D2: when true, a plain sidebar spawn goes through the worktree flow (⎇). */
  startInWorktree: boolean;
};

const STORAGE_KEY = "cl.launchOptions.v1";

// s842 (owner ruling) — a fresh install has NO system-prompt file selected.
//
// This used to default to `projects/claude-code-system-prompts/v2.1.138/custom-claudemd-only.md`,
// a path that exists in one monorepo and in no clone of this tool: anyone else turning the chip on
// would spawn against a file that is not there. A default that is true on one machine is not a
// default. An operator who HAS chosen a file keeps it — the choice lives in localStorage, and this
// constant is only what an install with nothing stored starts from.
const DEFAULT_PROMPT_PATH = "";

export const LAUNCH_OPTIONS_STORAGE_KEY = STORAGE_KEY;

// T1843 (stranger test, SAFETY): the skip-permissions chip starts OFF. It used to start ON, so a
// fresh install with an empty profile ran every session with --dangerously-skip-permissions - the
// opposite of what the README promised. An operator who turned it on keeps it (localStorage).
export const LAUNCH_OPTIONS_DEFAULTS: LaunchOptions = {
  dangerouslySkipPermissions: false,
  customSystemPrompt: false,
  customSystemPromptPath: DEFAULT_PROMPT_PATH,
  customSystemPromptMode: "replace",
  startInWorktree: false,
};

// L12 point 4 / observation 30 (owner ruling, s842 11:26) — the preset list is EMPTY in the
// shipped code.
//
// It used to hold three entries pointing at `projects/claude-code-system-prompts/v2.1.138/*.md`:
// paths that exist in ONE monorepo and in no clone of this tool, so a stranger's dropdown offered
// three files that are not on his disk (the same defect `DEFAULT_PROMPT_PATH` was already fixed
// for, above). His own value is not lost by this: the chosen path lives in localStorage, under
// `customSystemPromptPath`, and the picker below adds any file he wants.
//
// Owner request 2026-10-01: the presets come from DISK now - the `*.md` files under
// `prompts/system-prompts/**` in the launcher's checkout plus the prompts saved from the chip
// (`src/lib/system-prompt-presets.ts`, `src-tauri/src/system_prompts.rs`). Still nothing in the
// code: a fresh install without that folder gets an empty list.

const DEFAULTS: LaunchOptions = LAUNCH_OPTIONS_DEFAULTS;

export function readFromStorage(): LaunchOptions {
  if (typeof window === "undefined") return DEFAULTS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<LaunchOptions>;
    return {
      dangerouslySkipPermissions:
        typeof parsed.dangerouslySkipPermissions === "boolean"
          ? parsed.dangerouslySkipPermissions
          : DEFAULTS.dangerouslySkipPermissions,
      customSystemPrompt:
        typeof parsed.customSystemPrompt === "boolean"
          ? parsed.customSystemPrompt
          : DEFAULTS.customSystemPrompt,
      customSystemPromptPath:
        typeof parsed.customSystemPromptPath === "string" &&
        parsed.customSystemPromptPath.length > 0
          ? parsed.customSystemPromptPath
          : DEFAULTS.customSystemPromptPath,
      customSystemPromptMode:
        parsed.customSystemPromptMode === "append" ? "append" : DEFAULTS.customSystemPromptMode,
      // B264: a stored `transport` (from before the `-p` transport was removed) is not read; the
      // next write drops it.
      startInWorktree:
        typeof parsed.startInWorktree === "boolean"
          ? parsed.startInWorktree
          : DEFAULTS.startInWorktree,
    };
  } catch {
    return DEFAULTS;
  }
}

// Module-level subscription -- syncs all useLaunchOptions instances in the same window.
// The localStorage 'storage' event does NOT fire in the same tab/window (MDN spec) -- without
// this, LaunchOptionsToggle updates its own state but the spawn flow reads a stale value.
const listeners = new Set<(opts: LaunchOptions) => void>();

export function writeToStorage(opts: LaunchOptions): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(opts));
  } catch {
    /* ignore */
  }
  listeners.forEach((fn) => fn(opts));
}

export function useLaunchOptions(): {
  options: LaunchOptions;
  toggleDSP: () => void;
  toggleCSP: () => void;
  setCSPPath: (path: string) => void;
  enableCSP: (path: string) => void;
  setCSPMode: (mode: SystemPromptMode) => void;
  toggleWorktree: () => void;
  setOptions: (next: LaunchOptions) => void;
} {
  const [options, setOptionsState] = useState<LaunchOptions>(() => readFromStorage());

  // Same-window sync (subscription) + cross-tab sync (storage event)
  useEffect(() => {
    listeners.add(setOptionsState);
    const storageHandler = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        setOptionsState(readFromStorage());
      }
    };
    window.addEventListener("storage", storageHandler);
    return () => {
      listeners.delete(setOptionsState);
      window.removeEventListener("storage", storageHandler);
    };
  }, []);

  const setOptions = useCallback((next: LaunchOptions) => {
    writeToStorage(next);
  }, []);

  const toggleDSP = useCallback(() => {
    const current = readFromStorage();
    writeToStorage({
      ...current,
      dangerouslySkipPermissions: !current.dangerouslySkipPermissions,
    });
  }, []);

  const toggleCSP = useCallback(() => {
    const current = readFromStorage();
    writeToStorage({
      ...current,
      customSystemPrompt: !current.customSystemPrompt,
    });
  }, []);

  const setCSPPath = useCallback((path: string) => {
    const current = readFromStorage();
    writeToStorage({ ...current, customSystemPromptPath: path });
  }, []);

  // T617 BUG#5: pick a file AND enable CSP atomically. The smart-click flow ("CSP off →
  // open popover to pick a file") could never turn CSP ON because picking only set the path.
  const enableCSP = useCallback((path: string) => {
    const current = readFromStorage();
    writeToStorage({ ...current, customSystemPromptPath: path, customSystemPrompt: true });
  }, []);

  const setCSPMode = useCallback((mode: SystemPromptMode) => {
    const current = readFromStorage();
    writeToStorage({ ...current, customSystemPromptMode: mode });
  }, []);

  // T1367 D2: third launch chip.
  const toggleWorktree = useCallback(() => {
    const current = readFromStorage();
    writeToStorage({ ...current, startInWorktree: !current.startInWorktree });
  }, []);

  return { options, toggleDSP, toggleCSP, setCSPPath, enableCSP, setCSPMode, toggleWorktree, setOptions };
}
