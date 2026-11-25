import { describe, it, expect, beforeEach, beforeAll } from "vitest";
import {
  pushCommand,
  loadHistory,
  getHistoryAt,
  clearHistory,
  clearAllHistories,
} from "../command-history";

// Vitest's default env = node -- no window.localStorage. Polyfilled in memory.
// Decision: an in-test polyfill (vs adding a jsdom dep) because command-history needs
// only the localStorage API, not a full DOM. jsdom = a +30MB dep for 1 test file.
class MemoryStorage implements Storage {
  private store = new Map<string, string>();
  get length(): number { return this.store.size; }
  clear(): void { this.store.clear(); }
  getItem(key: string): string | null { return this.store.get(key) ?? null; }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string): void { this.store.delete(key); }
  setItem(key: string, value: string): void { this.store.set(key, value); }
}

beforeAll(() => {
  if (typeof globalThis.window === "undefined") {
    const fakeWindow = { localStorage: new MemoryStorage() } as unknown as Window & typeof globalThis;
    (globalThis as { window: Window & typeof globalThis }).window = fakeWindow;
  }
});

describe("command-history", () => {
  beforeEach(() => {
    // Clear the storage before every test.
    window.localStorage.clear();
  });

  describe("pushCommand + loadHistory", () => {
    it("appends commands to per-tab history", () => {
      pushCommand("tab1", "first");
      pushCommand("tab1", "second");
      expect(loadHistory("tab1")).toEqual(["first", "second"]);
    });

    it("isolates per-tab", () => {
      pushCommand("tab1", "for-tab1");
      pushCommand("tab2", "for-tab2");
      expect(loadHistory("tab1")).toEqual(["for-tab1"]);
      expect(loadHistory("tab2")).toEqual(["for-tab2"]);
    });

    it("skips empty + whitespace-only", () => {
      pushCommand("tab1", "");
      pushCommand("tab1", "   ");
      pushCommand("tab1", "\n\t ");
      expect(loadHistory("tab1")).toEqual([]);
    });

    it("trims pushed value", () => {
      pushCommand("tab1", "  hello  ");
      expect(loadHistory("tab1")).toEqual(["hello"]);
    });

    it("dedupes consecutive identical pushes (anti-arrow-cycle)", () => {
      pushCommand("tab1", "same");
      pushCommand("tab1", "same");
      pushCommand("tab1", "same");
      expect(loadHistory("tab1")).toEqual(["same"]);
    });

    it("allows non-consecutive duplicates", () => {
      pushCommand("tab1", "a");
      pushCommand("tab1", "b");
      pushCommand("tab1", "a");
      expect(loadHistory("tab1")).toEqual(["a", "b", "a"]);
    });

    it("caps at 50 entries (drops oldest)", () => {
      for (let i = 0; i < 55; i++) {
        pushCommand("tab1", `cmd-${i}`);
      }
      const history = loadHistory("tab1");
      expect(history.length).toBe(50);
      expect(history[0]).toBe("cmd-5"); // dropped 0-4
      expect(history[49]).toBe("cmd-54");
    });

    it("returns an empty array for an unknown tab", () => {
      expect(loadHistory("never-pushed")).toEqual([]);
    });
  });

  describe("getHistoryAt", () => {
    beforeEach(() => {
      pushCommand("tab1", "oldest");
      pushCommand("tab1", "middle");
      pushCommand("tab1", "newest");
    });

    it("offset 0 = newest", () => {
      expect(getHistoryAt("tab1", 0)).toBe("newest");
    });

    it("offset 1 = poprzedni przed newest", () => {
      expect(getHistoryAt("tab1", 1)).toBe("middle");
    });

    it("offset 2 = the oldest in the example", () => {
      expect(getHistoryAt("tab1", 2)).toBe("oldest");
    });

    it("returns null past history end", () => {
      expect(getHistoryAt("tab1", 3)).toBe(null);
      expect(getHistoryAt("tab1", 99)).toBe(null);
    });

    it("returns null for a negative offset", () => {
      expect(getHistoryAt("tab1", -1)).toBe(null);
    });

    it("returns null for an empty history", () => {
      expect(getHistoryAt("never-pushed", 0)).toBe(null);
    });
  });

  describe("clearHistory", () => {
    it("removes entries for a tabId", () => {
      pushCommand("tab1", "a");
      pushCommand("tab2", "b");
      clearHistory("tab1");
      expect(loadHistory("tab1")).toEqual([]);
      expect(loadHistory("tab2")).toEqual(["b"]);
    });

    it("idempotent for an unknown tabId", () => {
      expect(() => clearHistory("never-existed")).not.toThrow();
    });
  });

  describe("clearAllHistories", () => {
    it("removes all cl-cmd-history-v1: prefixed entries", () => {
      pushCommand("tab1", "a");
      pushCommand("tab2", "b");
      pushCommand("tab3", "c");
      clearAllHistories();
      expect(loadHistory("tab1")).toEqual([]);
      expect(loadHistory("tab2")).toEqual([]);
      expect(loadHistory("tab3")).toEqual([]);
    });

    it("does NOT touch unrelated localStorage keys", () => {
      window.localStorage.setItem("unrelated-key", "preserve me");
      pushCommand("tab1", "a");
      clearAllHistories();
      expect(window.localStorage.getItem("unrelated-key")).toBe("preserve me");
    });
  });
});

// Merged from the duplicate flat copy (s702, #30). The 18 tests in this file all assume WELL-FORMED
// storage; the one case they never covered is the one the real world produces — a corrupt blob (a
// half-written / hand-edited localStorage value). loadHistory must return [] there, not throw and
// take the pane's input down with it.
describe("loadHistory — corrupt storage", () => {
  it("returns an empty array for an unknown tab or a non-JSON blob", () => {
    expect(loadHistory("nope")).toEqual([]);
    window.localStorage.setItem("cl-cmd-history-v1:bad", "{not json");
    expect(loadHistory("bad")).toEqual([]);
  });
});
