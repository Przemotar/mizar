// @vitest-environment jsdom
//
// T1857 (owner s850 21:25): the 5h / 7d reading stopped refreshing at 20:56 with the app running,
// and the badge said only "(23 min)". Every failure class must leave the next attempt scheduled
// (backoff capped at 5 min), a hidden window must keep polling, a call that never returns must not
// block the next one, and the stale badge must say why and retry on click.
// FAILS BEFORE: there was no poller with a backoff / hang guard (`usage-poller.ts` did not exist),
// the old fixed interval skipped every tick while hidden, and the badge had no reason and no click.

import { describe, it, expect, afterEach } from "vitest";
import { cleanup } from "@testing-library/react";
import {
  BACKOFF_MAX_MS,
  HUNG_MS,
  POLL_MS,
  createUsagePoller,
  nextDelayMs,
  type UsagePollerDeps,
} from "@/lib/usage-poller";
import { shortFailure } from "@/lib/app-quota";
import { staleAfterError } from "@/lib/use-usage-quota";

type R = { ok: boolean };

function harness(fetch: () => Promise<R>, opts: { hidden?: boolean } = {}) {
  let clock = 0;
  const timers: { fn: () => void; at: number; id: number }[] = [];
  let seq = 0;
  const values: R[] = [];
  const errors: string[] = [];
  const deps: UsagePollerDeps<R> = {
    fetch,
    isFailure: (v) => !v.ok,
    onValue: (v) => values.push(v),
    onError: (e) => errors.push(e),
    isHidden: () => opts.hidden ?? false,
    enabled: () => true,
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = ++seq;
      timers.push({ fn, at: clock + ms, id });
      return id;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
  };
  const poller = createUsagePoller(deps);
  /** Run the next timer; returns the delay it was armed with. */
  const advance = async () => {
    await Promise.resolve();
    await Promise.resolve();
    expect(timers.length, "a next attempt is always scheduled").toBe(1);
    const t = timers.shift()!;
    const delay = t.at - clock;
    clock = t.at;
    t.fn();
    await Promise.resolve();
    await Promise.resolve();
    return delay;
  };
  return { poller, advance, values, errors, pending: () => timers.length, setClock: (c: number) => (clock = c), clock: () => clock };
}

afterEach(cleanup);

describe("the usage poller never stops (T1857)", () => {
  it("backs off 1, 2, 4, 5, 5 min through failures and returns to 1 min on success", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(nextDelayMs)).toEqual([
      POLL_MS,
      POLL_MS,
      2 * POLL_MS,
      4 * POLL_MS,
      BACKOFF_MAX_MS,
      BACKOFF_MAX_MS,
      BACKOFF_MAX_MS,
    ]);
  });

  it("a rejected call, a thrown call and a 429-stale answer all keep the chain going", async () => {
    const answers: (() => Promise<R>)[] = [
      () => Promise.reject(new Error("curl died")),
      () => {
        throw new Error("sync throw");
      },
      () => Promise.resolve({ ok: false }), // stale: the endpoint answered 429
      () => Promise.resolve({ ok: true }),
    ];
    let i = 0;
    const h = harness(() => answers[Math.min(i++, answers.length - 1)]!());
    h.poller.start();
    const delays = [await h.advance(), await h.advance(), await h.advance(), await h.advance()];
    expect(delays).toEqual([POLL_MS, 2 * POLL_MS, 4 * POLL_MS, POLL_MS]);
    expect(h.errors).toEqual(["curl died", "Error: sync throw"]);
    expect(h.pending()).toBe(1);
  });

  it("a call that never comes back does not block the next one", async () => {
    let calls = 0;
    const h = harness(() => {
      calls += 1;
      return calls === 1 ? new Promise<R>(() => {}) : Promise.resolve({ ok: true });
    });
    h.poller.start(); // call 1 hangs
    h.setClock(HUNG_MS + 1);
    h.poller.pollNow(); // the badge click
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toBe(2);
    expect(h.errors[0]).toMatch(/did not answer/);
    expect(h.values).toEqual([{ ok: true }]);
  });

  it("a hidden window keeps polling, at the 5-minute cap", async () => {
    const h = harness(() => Promise.resolve({ ok: true }), { hidden: true });
    h.poller.start();
    expect(await h.advance()).toBe(BACKOFF_MAX_MS);
    expect(h.values.length).toBe(2);
  });
});

describe("the stale badge says why and retries on click (T1857)", () => {
  it("short reasons", () => {
    expect(shortFailure("the last refresh failed (the usage endpoint answered 429)")).toBe("rate-limited");
    expect(shortFailure("the last refresh failed (the usage endpoint answered 503)")).toBe("server error");
    expect(shortFailure("the last refresh failed (the usage endpoint answered 404)")).toBe("HTTP 404");
    expect(shortFailure("refused by the usage endpoint (401/403) - sign in again")).toBe("signed out");
    expect(shortFailure("the usage request failed: Could not resolve host")).toBe("network");
    expect(shortFailure("the launcher's usage reader failed (the usage reader did not answer for 31 s)")).toBe("no answer");
    expect(shortFailure(null)).toBeNull();
  });

  it("a failed call keeps the last figures, marked stale with the reason and their age", () => {
    const prev = {
      available: true,
      reason: null,
      five_hour_pct: 51,
      five_hour_resets_at: null,
      seven_day_pct: 73,
      seven_day_resets_at: null,
      age_seconds: 0,
    };
    const s = staleAfterError(prev, "curl died", 1380);
    expect(s).toMatchObject({ stale: true, five_hour_pct: 51, age_seconds: 1380 });
    expect(s.reason).toContain("curl died");
    expect(staleAfterError(null, "x", null).available).toBe(false);
  });

  // B155 (A4, owner 2026-10-13): the "rate-limited" badge left with the top bar's gauge - it meant
  // the usage ENDPOINT answered 429, not that he is limited. A stale reading dims the footer meters
  // and their tooltip says when they were read (AppBar.quota.test.tsx).
});
