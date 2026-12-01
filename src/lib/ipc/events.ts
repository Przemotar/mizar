// I0016: the app's own window events (Tauri's listen / emit) for code outside lib/ipc. Callers used to
// import "@tauri-apps/api/event" dynamically, one by one, out of the raw-ipc ratchet's sight; the
// module is still loaded lazily here, on the first event. Import through `@/lib/tauri`, the barrel
// tests mock.

/** A stop that works at once; `ready` is true once the subscription is in place, false if it failed. */
export type EventStop = (() => void) & { ready: Promise<boolean> };

/**
 * O0101 (his pick 27.11: one listenEvent) / B83: an async subscription (`start` resolves to its
 * unsubscribe) with a stop that works at once. A stop called before `start` resolved unsubscribes the
 * moment it does, so no listener outlives its owner (KNOWN_ISSUES class #1) and no caller writes that
 * guard by hand. A failed subscription goes to `onError` (default: a warning).
 */
export function syncStop(start: Promise<() => void>, onError: (err: unknown) => void = (err) => console.warn("[events] could not subscribe:", err)): EventStop {
  let stopped = false;
  let un: (() => void) | null = null;
  const stop = (() => {
    stopped = true;
    un?.();
    un = null;
  }) as EventStop;
  stop.ready = start.then(
    (fn) => {
      if (stopped) fn();
      else un = fn;
      return true;
    },
    (err: unknown) => {
      onError(err);
      return false;
    },
  );
  return stop;
}

/** Listen to `name` until the returned stop is called; `handler` gets the payload. */
export function listenEvent<T>(name: string, handler: (payload: T) => void, onError?: (err: unknown) => void): EventStop {
  return syncStop(import("@tauri-apps/api/event").then(({ listen }) => listen<T>(name, (e) => handler(e.payload))), onError);
}

/** Emit `name` to every window. */
export function emitEvent(name: string, payload?: unknown): Promise<void> {
  return import("@tauri-apps/api/event").then(({ emit }) => emit(name, payload));
}
