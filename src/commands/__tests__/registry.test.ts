import { describe, it, expect } from "vitest";
import {
  SHORTCUTS,
  CATEGORY_ORDER,
  normalizeCombo,
  groupedShortcuts,
  comboFor,
  type CommandCategory,
} from "../registry";
import { formatShortcut } from "@/lib/platform-keys";

describe("shortcut registry invariants", () => {
  it("has unique, namespaced ids", () => {
    const ids = SHORTCUTS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id.length).toBeGreaterThan(0);
      expect(id).toContain("."); // namespaced (scope.action)
    }
  });

  it("has non-empty labels and combos", () => {
    for (const s of SHORTCUTS) {
      expect(s.label.trim().length).toBeGreaterThan(0);
      expect(s.combo.length).toBeGreaterThan(0);
      for (const key of [...s.combo, ...(s.winCombo ?? [])]) {
        expect(key.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("has no duplicate combo WITHIN a category (per-scope collision guard)", () => {
    const byCategory = new Map<CommandCategory, Set<string>>();
    for (const s of SHORTCUTS) {
      const seen = byCategory.get(s.category) ?? new Set<string>();
      const norm = normalizeCombo(s.combo);
      expect(seen.has(norm), `duplicate combo "${norm}" in category ${s.category}`).toBe(false);
      seen.add(norm);
      byCategory.set(s.category, seen);
    }
  });

  // B327: `Control` and `Ctrl` are two keys on a Mac (⌃ / ⌘) and one key elsewhere, so the guard
  // compares what each platform shows: Control+S beside Ctrl+S is a clash on Windows only.
  it.each([["mac", true], ["win", false]])("has no duplicate combo within a category as %s shows it", (_p, mac) => {
    const byCategory = new Map<CommandCategory, Set<string>>();
    for (const s of SHORTCUTS) {
      const seen = byCategory.get(s.category) ?? new Set<string>();
      const shown = formatShortcut(comboFor(s, mac), mac).toLowerCase();
      expect(seen.has(shown), `duplicate combo "${shown}" in category ${s.category}`).toBe(false);
      seen.add(shown);
      byCategory.set(s.category, seen);
    }
  });

  it("only uses categories declared in CATEGORY_ORDER", () => {
    for (const s of SHORTCUTS) {
      expect(CATEGORY_ORDER).toContain(s.category);
    }
  });

  it("allows the same combo across different scopes (e.g. Esc)", () => {
    // Esc is intentionally bound in several scopes — registry must permit that.
    const escEntries = SHORTCUTS.filter((s) => normalizeCombo(s.combo) === "esc");
    expect(escEntries.length).toBeGreaterThanOrEqual(2);
    // …but each must be in a distinct category.
    const cats = new Set(escEntries.map((s) => s.category));
    expect(cats.size).toBe(escEntries.length);
  });
});

describe("normalizeCombo", () => {
  it("is case-insensitive and order-sensitive", () => {
    expect(normalizeCombo(["Ctrl", "K"])).toBe("ctrl+k");
    expect(normalizeCombo(["ctrl", "k"])).toBe("ctrl+k");
    expect(normalizeCombo(["K", "Ctrl"])).not.toBe("ctrl+k");
  });
});

describe("groupedShortcuts", () => {
  it("returns every shortcut exactly once", () => {
    const grouped = groupedShortcuts();
    const total = grouped.reduce((n, g) => n + g.items.length, 0);
    expect(total).toBe(SHORTCUTS.length);
  });

  it("respects CATEGORY_ORDER and omits empty groups", () => {
    const grouped = groupedShortcuts();
    const order = grouped.map((g) => g.group);
    // Order is a subsequence of CATEGORY_ORDER.
    let idx = -1;
    for (const g of order) {
      const next = CATEGORY_ORDER.indexOf(g);
      expect(next).toBeGreaterThan(idx);
      idx = next;
    }
    for (const g of grouped) {
      expect(g.items.length).toBeGreaterThan(0);
    }
  });
});
