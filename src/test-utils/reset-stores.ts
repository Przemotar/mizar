// A zustand store is a module singleton: every test in a file shares one instance, so a test that
// sends a message (or flips a setting) leaves that state behind for whatever runs next. With the
// default file order the survivors happened to be harmless; under `--sequence.shuffle` the same
// suite went red at random (s837 point 26 — measured on PaneInput + DiffFoldDefault).
//
// Snapshot each store at IMPORT time (before any test body has run) and put it back before each
// test, so order stops being load-bearing.
import { beforeEach } from "vitest";

// Structural shape of a zustand bound store. Typed loosely on purpose: the caller passes the hook
// itself (`useQueueStore`), whose generic state type differs per store.
type AnyStore = { getState: () => object; setState: (state: never, replace: true) => void };

export function resetStoresBetweenTests(...stores: unknown[]): void {
  const pristine = (stores as AnyStore[]).map((store) => [store, { ...store.getState() }] as const);
  beforeEach(() => {
    for (const [store, state] of pristine) store.setState({ ...state } as never, true);
  });
}
