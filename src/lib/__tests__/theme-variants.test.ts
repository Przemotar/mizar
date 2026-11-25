// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyVariant,
  followThemeAcrossWindows,
  getCurrentVariant,
  initThemeVariant,
  migrateStoredVariant,
  THEME_VARIANTS,
} from "../theme-variants";

const STORAGE_KEY = "cl-theme-variant-v1";

beforeEach(() => {
  window.localStorage.clear();
  const root = document.documentElement;
  root.removeAttribute("data-theme-variant");
  root.classList.remove("dark");
});

describe("getCurrentVariant", () => {
  it("defaults to dark-stone when nothing stored", () => {
    expect(getCurrentVariant()).toBe("dark-stone");
  });

  it("returns a valid stored variant", () => {
    window.localStorage.setItem(STORAGE_KEY, "light-stone");
    expect(getCurrentVariant()).toBe("light-stone");
  });

  it("falls back to dark-stone for an unknown stored value", () => {
    window.localStorage.setItem(STORAGE_KEY, "synthwave-99");
    expect(getCurrentVariant()).toBe("dark-stone");
  });
});

describe("applyVariant", () => {
  it("sets the data-theme-variant attribute", () => {
    applyVariant("light-stone");
    expect(document.documentElement.getAttribute("data-theme-variant")).toBe("light-stone");
  });

  it("syncs the .dark class and the theme key", () => {
    applyVariant("dark-stone");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(window.localStorage.getItem("theme")).toBe("dark");
    applyVariant("light-stone");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(window.localStorage.getItem("theme")).toBe("light");
  });

  it("does not persist when persist = false", () => {
    applyVariant("dark-stone");
    applyVariant("light-stone", false);
    expect(document.documentElement.getAttribute("data-theme-variant")).toBe("light-stone");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("dark-stone");
  });

  it("dispatches lc-theme-variant-changed with the variant", () => {
    const handler = vi.fn();
    window.addEventListener("lc-theme-variant-changed", handler);
    applyVariant("light-stone");
    window.removeEventListener("lc-theme-variant-changed", handler);
    expect((handler.mock.calls[0][0] as CustomEvent).detail).toEqual({ variant: "light-stone" });
  });
});

describe("THEME_VARIANTS data (B190: one look, two tones)", () => {
  it("is exactly dark-stone and light-stone", () => {
    expect(THEME_VARIANTS.map((v) => [v.id, v.isDark])).toEqual([
      ["dark-stone", true],
      ["light-stone", false],
    ]);
  });
});

// B190 (owner 2026-10-14): the named variants are gone. A copy that stored one of them must boot
// into dark (they were all dark), write the mapped id back once, and never throw.
// FAILS BEFORE: `migrateStoredVariant` did not exist; `getCurrentVariant` returned "nord" itself.
describe("old stored variant (B190)", () => {
  for (const old of ["solarized-dark", "nord", "dracula", "gruvbox-dark", "claude-code"]) {
    it(`${old} boots into dark-stone and is rewritten once`, () => {
      window.localStorage.setItem(STORAGE_KEY, old);
      window.localStorage.setItem("theme", "dark");
      expect(getCurrentVariant()).toBe("dark-stone");
      initThemeVariant();
      expect(window.localStorage.getItem(STORAGE_KEY)).toBe("dark-stone");
      expect(window.localStorage.getItem("theme")).toBe("dark");
      expect(document.documentElement.getAttribute("data-theme-variant")).toBe("dark-stone");
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      // recorded once: a second pass finds a valid id and writes nothing
      const setItem = vi.spyOn(Storage.prototype, "setItem");
      migrateStoredVariant();
      expect(setItem).not.toHaveBeenCalled();
      setItem.mockRestore();
    });
  }

  it("a stored light-stone stays light", () => {
    window.localStorage.setItem(STORAGE_KEY, "light-stone");
    initThemeVariant();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("light-stone");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("an unknown stored id is dropped and the default applies", () => {
    window.localStorage.setItem(STORAGE_KEY, "synthwave-99");
    initThemeVariant();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("dark-stone");
    expect(document.documentElement.getAttribute("data-theme-variant")).toBe("dark-stone");
  });

  it("does not throw without storage", () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => migrateStoredVariant()).not.toThrow();
    expect(getCurrentVariant()).toBe("dark-stone");
    getItem.mockRestore();
  });
});

// Audit M12 (s850): an open detached window stayed dark after the main window went light.
// FAILS BEFORE: `followThemeAcrossWindows` did not exist; a window applied the variant at boot only.
describe("followThemeAcrossWindows (M12)", () => {
  it("applies a variant another window stored, without persisting it again", () => {
    applyVariant("dark-stone");
    const stop = followThemeAcrossWindows();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEY, newValue: "light-stone" }));
    expect(document.documentElement.getAttribute("data-theme-variant")).toBe("light-stone");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    // an unknown value and another key are ignored; after cleanup nothing is followed
    window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEY, newValue: "bogus" }));
    window.dispatchEvent(new StorageEvent("storage", { key: "other", newValue: "dark-stone" }));
    expect(document.documentElement.getAttribute("data-theme-variant")).toBe("light-stone");
    stop();
    window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEY, newValue: "dark-stone" }));
    expect(document.documentElement.getAttribute("data-theme-variant")).toBe("light-stone");
    setItem.mockRestore();
  });
});
