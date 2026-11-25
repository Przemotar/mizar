// Vitest global setup.
//
// Node 25 ships an EXPERIMENTAL global `localStorage` that, without `--localstorage-file`, is a
// stub whose `setItem` / `clear` / etc. are NOT functions — and it shadows jsdom's implementation.
// Tests that touch `window.localStorage` then throw "localStorage.clear is not a function" (6 files
// / 36 tests on this machine). This was a pure environment defect, not a product regression.
//
// Fix: install a faithful in-memory Storage on globalThis + window so jsdom-env tests get a working
// localStorage / sessionStorage regardless of the Node version. Faithful (not a no-op mock) so the
// theme-variants / launch-options / notes persistence tests genuinely round-trip.

class MemoryStorage implements Storage {
  private store = new Map<string, string>();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

function installStorage(target: object | undefined): void {
  if (!target) return;
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      Object.defineProperty(target, name, {
        value: new MemoryStorage(),
        configurable: true,
        writable: true,
      });
    } catch {
      /* a non-configurable host binding — best-effort, ignore */
    }
  }
}

installStorage(globalThis as unknown as object);
if (typeof window !== "undefined") installStorage(window as unknown as object);

// s839 — jsdom implements no layout and therefore no scrolling: `Element.prototype.scrollTo` is not
// a stub, it is absent. The stream scrolls itself inside a `requestAnimationFrame`
// (`Messages.tsx`), which lands whenever it lands — after the assertions, sometimes after the test
// that caused it — so the missing method surfaced as an UNHANDLED error that failed the whole run
// while every one of the 2120 tests passed. MEASURED at one full-suite run in ten. A no-op is the
// faithful stand-in here: a DOM with no layout genuinely cannot scroll.
if (typeof Element !== "undefined" && typeof Element.prototype.scrollTo !== "function") {
  Element.prototype.scrollTo = function scrollTo() {};
}

// B7 (2026-09-29): `waitFor` / `findBy*` give up after Testing Library's default 1 s, whatever
// vitest's `testTimeout` says. On a loaded machine an async render (react-diff-viewer computes off
// the render path, lazy chunks load on first use) takes longer than that, so the wait expired and
// the assertion failed: `DiffsExpandedShowsDiffOnly.s837` red 1 run in 2 while other sessions were
// building, green alone. 10 s covers a starved CPU; a condition that is never met still fails.
import { configure } from "@testing-library/react";
configure({ asyncUtilTimeout: 10_000 });

// B547 (2026-11-19): jsdom has no canvas; xterm.js and the text measuring ask for a 2D context and
// jsdom printed "Not implemented: HTMLCanvasElement's getContext()" hundreds of times a run, burying
// real errors in the log. The answer stays what jsdom gives (null: no context), without the noise.
if (typeof HTMLCanvasElement !== "undefined") {
  HTMLCanvasElement.prototype.getContext = function getContext() {
    return null;
  } as typeof HTMLCanvasElement.prototype.getContext;
}
