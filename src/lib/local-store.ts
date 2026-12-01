// The one wrapper over this machine's local storage (the ratchet's `local-storage` owner, B643):
// a value read or written as JSON, with a private window or blocked storage answered by the fallback
// instead of an exception. New code persists through here; older callers move in over time.

/** The stored JSON value under `key`, or `fallback` when there is none or it cannot be read. */
export function readLocalJson<T>(key: string, fallback: T): T {
  try {
    const raw = globalThis.localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

/** Forget `key`; a blocked storage is left as it is. */
export function removeLocal(key: string): void {
  try {
    globalThis.localStorage.removeItem(key);
  } catch {
    /* blocked storage: nothing to forget */
  }
}

/** Store `value` as JSON under `key`; false when storage refused it (a private window, a full disk). */
export function writeLocalJson(key: string, value: unknown): boolean {
  try {
    globalThis.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
