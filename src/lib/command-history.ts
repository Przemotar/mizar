// T355 ROUND 2 (proactive): per-pane command history (session 185).
// Bash-style: ArrowUp in an empty textarea cycles through the last commands.
// Persisted in localStorage per tab -- recovered after a launcher restart.

const STORAGE_PREFIX = "cl-cmd-history-v1:";
const MAX_HISTORY = 50;

/**
 * Push a command to the history for a tabId. Skip empty + duplicate-of-last.
 * Persists do localStorage. Cap MAX_HISTORY entries (FIFO drop najstarszy).
 */
export function pushCommand(tabId: string, command: string): void {
  if (typeof window === "undefined") return;
  const trimmed = command.trim();
  if (!trimmed) return;
  const existing = loadHistory(tabId);
  // Skip if identical to the last entry (anti-duplicate in the cycle).
  if (existing[existing.length - 1] === trimmed) return;
  existing.push(trimmed);
  // Cap the size -- drop the oldest.
  while (existing.length > MAX_HISTORY) existing.shift();
  try {
    window.localStorage.setItem(STORAGE_PREFIX + tabId, JSON.stringify(existing));
  } catch {
    /* localStorage quota / private mode — silently skip */
  }
}

/**
 * Load the full history for a tabId. Empty array when missing / parse fail.
 */
export function loadHistory(tabId: string): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + tabId);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string");
  } catch {
    return [];
  }
}

/**
 * Get a command from the history at an offset (0 = newest, 1 = previous, ...).
 * Returns null when offset >= history.length.
 */
export function getHistoryAt(tabId: string, offset: number): string | null {
  const history = loadHistory(tabId);
  if (offset < 0 || offset >= history.length) return null;
  return history[history.length - 1 - offset] ?? null;
}

/**
 * Full history clear for a tabId -- e.g. on an explicit user clear / new session.
 */
export function clearHistory(tabId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_PREFIX + tabId);
  } catch {
    /* silent */
  }
}

/**
 * Global clear of every tab history -- the settings nuke option.
 */
export function clearAllHistories(): void {
  if (typeof window === "undefined") return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
    }
    keys.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    /* silent */
  }
}
