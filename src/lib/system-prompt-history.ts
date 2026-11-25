// B21 (owner request 2026-09-29): a history of the system prompt files, so picking a new one does
// not lose the previous one. Kept next to the launch options in localStorage (the assumption: it
// is a convenience of this machine's launcher, like the chips themselves - a profile reset may
// clear it); the newest first, at most HISTORY_MAX entries.

import { useSyncExternalStore } from "react";

export type SystemPromptMode = "replace" | "append";

export interface SystemPromptEntry {
  path: string;
  /** The file name, for the menu row. */
  name: string;
  lastUsed: number;
  /** The mode it was last used in - picking it again restores that mode. */
  mode: SystemPromptMode;
}

export const HISTORY_KEY = "cl.systemPromptHistory.v1";
export const HISTORY_MAX = 10;
const CHANGED = "cl-system-prompt-history";

export const fileName = (path: string): string => path.split(/[/\\]/).pop() || path;

export function readHistory(): SystemPromptEntry[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(HISTORY_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((e) => e && typeof e.path === "string" && e.path.length > 0)
      .map((e) => ({
        path: e.path,
        name: typeof e.name === "string" && e.name ? e.name : fileName(e.path),
        lastUsed: typeof e.lastUsed === "number" ? e.lastUsed : 0,
        mode: (e.mode === "append" ? "append" : "replace") as SystemPromptMode,
      }))
      .sort((a, b) => b.lastUsed - a.lastUsed);
  } catch {
    return [];
  }
}

function write(entries: SystemPromptEntry[]): void {
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, HISTORY_MAX)));
  } catch {
    // storage full or blocked: the history is a convenience, the chip still works
  }
  cached = null;
  window.dispatchEvent(new Event(CHANGED));
}

/** Put `path` at the top with `mode`, keeping at most HISTORY_MAX files. */
export function rememberPromptFile(path: string, mode: SystemPromptMode, now = Date.now()): void {
  if (!path) return;
  const rest = readHistory().filter((e) => e.path !== path);
  write([{ path, name: fileName(path), lastUsed: now, mode }, ...rest]);
}

/** Drop `path` from the list (the file itself is untouched). */
export function forgetPromptFile(path: string): void {
  write(readHistory().filter((e) => e.path !== path));
}

let cached: SystemPromptEntry[] | null = null;
const snapshot = () => (cached ??= readHistory());
const subscribe = (cb: () => void) => {
  const onChange = () => {
    cached = null;
    cb();
  };
  window.addEventListener(CHANGED, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener("storage", onChange);
  };
};

/** The history, newest first, re-rendered when it changes. */
export function useSystemPromptHistory(): SystemPromptEntry[] {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
