// T1856 row 11 (s850): the e2e recipes clean the throwaway project dirs they create under
// `~/.claude-launcher/` (34 `accept-project-*` had piled up), and nothing else.
// s850 (accept run after T1865): the rm threw EPERM on Windows after every step had passed and
// crashed the run. The cleanup now retries a transient lock with a backoff, then reports the
// leftover as a warning line, and never throws.

import { describe, it, expect, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { scratchDirToRemove, removeScratchDir, scratchCleanupLine } from "../../../e2e/scratch-dir.mjs";

describe("scratchDirToRemove", () => {
  const def = join("/mock/u/.claude-launcher", "accept-project-42");

  it("removes the recipe's own default dir", () => {
    expect(scratchDirToRemove({ dir: def, defaultDir: def, keep: false })).toBe(resolve(def));
  });

  it("never a --dir the user passed, and never with --keep", () => {
    expect(scratchDirToRemove({ dir: "/work/mine", defaultDir: def, keep: false })).toBeNull();
    expect(scratchDirToRemove({ dir: def, defaultDir: def, keep: true })).toBeNull();
  });
});

describe("removeScratchDir", () => {
  it("removes a direct child of the root and refuses anything else", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-scratch-"));
    const child = join(root, "accept-project-1");
    mkdirSync(child);
    writeFileSync(join(child, "README.md"), "x");
    expect(removeScratchDir(child, root).removed).toBe(true);
    expect(existsSync(child)).toBe(false);

    const nested = join(root, "a", "b");
    mkdirSync(nested, { recursive: true });
    expect(removeScratchDir(nested, root)).toEqual({ removed: false, leftover: null });
    expect(existsSync(nested)).toBe(true);
    expect(removeScratchDir(root, root)).toEqual({ removed: false, leftover: null });
    expect(existsSync(root)).toBe(true);
  });

  const lock = (code: string) => Object.assign(new Error(`${code}: operation not permitted, rm`), { code });

  it("a lock that goes away: retried with a doubling backoff, then removed", () => {
    const rm = vi.fn().mockImplementationOnce(() => { throw lock("EPERM"); }).mockImplementationOnce(() => { throw lock("EBUSY"); }).mockImplementation(() => {});
    const sleep = vi.fn();
    const r = removeScratchDir("/root/x/p", "/root/x", { rm, sleep, baseDelayMs: 100 });
    expect(r).toEqual({ removed: true, leftover: null });
    expect(rm).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([100, 200]);
  });

  it("a lock that stays: gives up after the attempts, never throws, names the leftover", () => {
    const rm = vi.fn(() => { throw lock("EPERM"); });
    const sleep = vi.fn();
    const r = removeScratchDir("/root/x/p", "/root/x", { rm, sleep, attempts: 4, baseDelayMs: 50 });
    expect(r.removed).toBe(false);
    expect(r.leftover).toBe(resolve("/root/x/p"));
    expect(r.error).toMatch(/^EPERM/);
    expect(rm).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([50, 100, 200]);
    const line = scratchCleanupLine(r);
    expect(line).toContain("warning");
    expect(line).toContain(resolve("/root/x/p"));
  });

  it("a non-transient error is not retried, and is still only a warning", () => {
    const rm = vi.fn(() => { throw lock("EINVAL"); });
    const sleep = vi.fn();
    const r = removeScratchDir("/root/x/p", "/root/x", { rm, sleep });
    expect(r.removed).toBe(false);
    expect(rm).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("nothing to say when it was removed or was not ours", () => {
    expect(scratchCleanupLine({ removed: true, leftover: null })).toBeNull();
    expect(scratchCleanupLine({ removed: false, leftover: null })).toBeNull();
  });
});
