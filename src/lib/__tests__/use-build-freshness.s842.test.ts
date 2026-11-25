// @vitest-environment jsdom
//
// obs 29 (s842) — the badge that never appeared. `useBuildFreshness` checked ONCE per mount, so a
// window opened at 23:19 still showed ✓ after ~70 commits had landed; the only way to learn was to
// restart the launcher, which is the thing the badge exists to tell you to do.
//
// What is pinned here is the re-check, not the rendering: a second `build_freshness` invoke after
// the interval, after a window focus and after the page becomes visible again — and the s830
// semantics that survive all of it (a build with no hash says `unknown`, an invoke that throws
// says `unknown` with its reason - B142 - never a ✓).

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const stamp = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("../build-stamp", () => ({ buildStamp: () => stamp() }));

import { FRESHNESS_POLL_MS, FRESHNESS_RETRY_MS, useBuildFreshness } from "../use-build-freshness";

const FRESH = { status: "fresh" as const, commits_behind: 0, recent: [] };
const STALE = { status: "stale" as const, commits_behind: 1, recent: ["a new commit"] };

beforeEach(() => {
  invoke.mockReset();
  stamp.mockReset();
  stamp.mockReturnValue({ date: "2026-09-16 09:00", hash: "abc1234", branch: "master" });
});

// This suite has no global auto-cleanup (no `globals: true`), and a hook left mounted keeps
// listening for `focus` — one stray mount would answer every later test's event and the counts
// would be someone else's.
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Let the mocked invoke's promise settle inside act(), so React applies the state. */
async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useBuildFreshness — the check re-runs while the window stays open (obs 29)", () => {
  it("invokes again after the poll interval, and the answer moves fresh -> stale", async () => {
    vi.useFakeTimers();
    invoke.mockResolvedValueOnce(FRESH).mockResolvedValueOnce(STALE);

    const { result } = renderHook(() => useBuildFreshness());
    await settle();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(result.current?.status).toBe("fresh");

    await act(async () => {
      vi.advanceTimersByTime(FRESHNESS_POLL_MS);
    });
    await settle();

    expect(invoke).toHaveBeenCalledTimes(2);
    // The badge moves without a restart — that is the whole defect.
    expect(result.current?.status).toBe("stale");
    expect(result.current?.commits_behind).toBe(1);
  });

  it("passes the build's own hash and branch on every check, not just the first", async () => {
    vi.useFakeTimers();
    invoke.mockResolvedValue(FRESH);

    renderHook(() => useBuildFreshness());
    await settle();
    await act(async () => {
      vi.advanceTimersByTime(FRESHNESS_POLL_MS);
    });
    await settle();

    for (const call of invoke.mock.calls) {
      expect(call[0]).toBe("build_freshness");
      expect(call[1]).toEqual({ buildHash: "abc1234", buildBranch: "master" });
    }
  });

  it("re-checks when the window regains focus", async () => {
    invoke.mockResolvedValue(FRESH);
    renderHook(() => useBuildFreshness());
    await settle();
    expect(invoke).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await settle();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("re-checks when the page becomes visible, and does NOT when it is hidden", async () => {
    invoke.mockResolvedValue(FRESH);
    renderHook(() => useBuildFreshness());
    await settle();

    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settle();
    expect(invoke).toHaveBeenCalledTimes(1);

    visibility.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settle();
    expect(invoke).toHaveBeenCalledTimes(2);
    visibility.mockRestore();
  });

  it("does not stack invokes while one is still in flight (a focus storm)", async () => {
    let release: ((value: typeof FRESH) => void) | undefined;
    invoke.mockReturnValue(
      new Promise<typeof FRESH>((resolve) => {
        release = resolve;
      }),
    );

    renderHook(() => useBuildFreshness());
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(invoke).toHaveBeenCalledTimes(1);

    await act(async () => {
      release?.(FRESH);
      await Promise.resolve();
    });
    await settle();

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("stops checking once the hook unmounts", async () => {
    vi.useFakeTimers();
    invoke.mockResolvedValue(FRESH);
    const { unmount } = renderHook(() => useBuildFreshness());
    await settle();
    unmount();

    await act(async () => {
      vi.advanceTimersByTime(FRESHNESS_POLL_MS * 3);
      window.dispatchEvent(new Event("focus"));
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe("useBuildFreshness — the s830 semantics survive the re-check", () => {
  it("a build with no hash says unknown, and asks the backend nothing", async () => {
    stamp.mockReturnValue({ date: null, hash: null, branch: null });
    const { result } = renderHook(() => useBuildFreshness());
    await settle();
    expect(result.current?.status).toBe("unknown");
    expect(invoke).not.toHaveBeenCalled();

    // Still unknown after a focus — silence next to a ✓ is what the rule forbids.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await settle();
    expect(result.current?.status).toBe("unknown");
    expect(invoke).not.toHaveBeenCalled();
  });

  // B142 (owner 2026-10-13: the corner showed nothing after start until a later poll): a failing
  // invoke used to leave NO badge (null) with the next try 10 minutes away. It says `unknown` with
  // the reason now, and asks again after FRESHNESS_RETRY_MS. Before the first answer: `checking`.
  it("says checking before the first answer, unknown with the reason on a failure, and retries in 30 s (B142)", async () => {
    vi.useFakeTimers();
    let answer: (v: unknown) => void = () => {};
    invoke
      .mockReturnValueOnce(new Promise((_, reject) => { answer = reject; }))
      .mockResolvedValueOnce(STALE);
    const { result } = renderHook(() => useBuildFreshness());
    expect(result.current?.status).toBe("checking");

    answer(new Error("launcher source dir is not inside a git checkout"));
    await settle();
    expect(result.current?.status).toBe("unknown");
    expect(result.current?.error).toBe("launcher source dir is not inside a git checkout");
    expect(invoke).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(FRESHNESS_RETRY_MS);
    });
    await settle();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(result.current?.status).toBe("stale");
  });
});
