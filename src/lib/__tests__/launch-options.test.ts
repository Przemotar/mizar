// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  LAUNCH_OPTIONS_DEFAULTS,
  LAUNCH_OPTIONS_STORAGE_KEY,
  readFromStorage,
  writeToStorage,
  type LaunchOptions,
} from "../launch-options";

beforeEach(() => {
  window.localStorage.clear();
});

describe("readFromStorage", () => {
  it("returns defaults when storage is empty", () => {
    expect(readFromStorage()).toEqual(LAUNCH_OPTIONS_DEFAULTS);
  });

  it("returns defaults on invalid JSON (catch branch)", () => {
    window.localStorage.setItem(LAUNCH_OPTIONS_STORAGE_KEY, "{ not json");
    expect(readFromStorage()).toEqual(LAUNCH_OPTIONS_DEFAULTS);
  });

  it("fills missing fields from defaults (partial object)", () => {
    window.localStorage.setItem(
      LAUNCH_OPTIONS_STORAGE_KEY,
      JSON.stringify({ customSystemPrompt: true }),
    );
    const opts = readFromStorage();
    expect(opts.customSystemPrompt).toBe(true);
    expect(opts.dangerouslySkipPermissions).toBe(
      LAUNCH_OPTIONS_DEFAULTS.dangerouslySkipPermissions,
    );
    expect(opts.customSystemPromptPath).toBe(LAUNCH_OPTIONS_DEFAULTS.customSystemPromptPath);
  });

  it("rejects non-boolean toggles, falling back to defaults", () => {
    window.localStorage.setItem(
      LAUNCH_OPTIONS_STORAGE_KEY,
      JSON.stringify({ dangerouslySkipPermissions: "yes", customSystemPrompt: 1 }),
    );
    const opts = readFromStorage();
    expect(opts.dangerouslySkipPermissions).toBe(
      LAUNCH_OPTIONS_DEFAULTS.dangerouslySkipPermissions,
    );
    expect(opts.customSystemPrompt).toBe(LAUNCH_OPTIONS_DEFAULTS.customSystemPrompt);
  });

  it("rejects an empty customSystemPromptPath (length check)", () => {
    window.localStorage.setItem(
      LAUNCH_OPTIONS_STORAGE_KEY,
      JSON.stringify({ customSystemPromptPath: "" }),
    );
    expect(readFromStorage().customSystemPromptPath).toBe(
      LAUNCH_OPTIONS_DEFAULTS.customSystemPromptPath,
    );
  });

  it("keeps a non-empty customSystemPromptPath", () => {
    window.localStorage.setItem(
      LAUNCH_OPTIONS_STORAGE_KEY,
      JSON.stringify({ customSystemPromptPath: "some/other/prompt.md" }),
    );
    expect(readFromStorage().customSystemPromptPath).toBe("some/other/prompt.md");
  });

  // B264: the `-p` transport is gone; a `transport` stored before that is not read back.
  it("ignores a stored transport", () => {
    window.localStorage.setItem(LAUNCH_OPTIONS_STORAGE_KEY, JSON.stringify({ transport: "stream-json" }));
    expect("transport" in readFromStorage()).toBe(false);
  });
});

describe("writeToStorage", () => {
  it("round-trips through readFromStorage", () => {
    const custom: LaunchOptions = {
      dangerouslySkipPermissions: false,
      customSystemPrompt: true,
      customSystemPromptPath: "x/y/z.md",
      customSystemPromptMode: "append", // T1902
      startInWorktree: true, // T1367 D2
    };
    writeToStorage(custom);
    expect(readFromStorage()).toEqual(custom);
  });

  it("persists under the documented storage key", () => {
    writeToStorage(LAUNCH_OPTIONS_DEFAULTS);
    expect(window.localStorage.getItem(LAUNCH_OPTIONS_STORAGE_KEY)).not.toBeNull();
  });
});

describe("constants", () => {
  it("defaults have the expected shape", () => {
    // T1843 (stranger test, SAFETY): a fresh install does NOT skip permissions.
    expect(LAUNCH_OPTIONS_DEFAULTS.dangerouslySkipPermissions).toBe(false);
    expect(LAUNCH_OPTIONS_DEFAULTS.customSystemPrompt).toBe(false);
    // s842 (owner ruling): EMPTY on a fresh install. It used to be a path that exists in one
    // monorepo and in no clone, so the shipped default was a lie everywhere else.
    expect(LAUNCH_OPTIONS_DEFAULTS.customSystemPromptPath).toBe("");
  });

  // L12 point 4 / observation 30 (owner ruling s842 11:26): the shipped list carries NO paths from
  // one person's monorepo. Whatever a build ships must be reachable on a stranger's disk; the
  // owner's own choice lives in localStorage, not in the code.
  // Owner 2026-10-01: the presets are read from disk (system-prompt-presets.ts); the code carries
  // no list at all.
  it("ships no preset list in the code", async () => {
    const mod = await import("../launch-options");
    expect("CSP_PRESETS" in mod).toBe(false);
  });
});
