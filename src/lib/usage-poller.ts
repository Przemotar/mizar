// T1857 (owner s850 21:25, "usage refresh can still get stuck"): the 5h / 7d reading stopped at
// 20:56 while the app kept running, and nothing said why.
//
// The old poll was a fixed 60 s interval that skipped every tick while the window counted as
// hidden (WebView2 reports a covered window as hidden), never backed off after a failure (a 429
// answered with the next request 60 s later, which keeps the limit hit), and trusted every call to
// come back. This poller:
//   * always has the next attempt scheduled - it is armed BEFORE the call, so a call that throws,
//     is refused or never returns cannot end the chain;
//   * backs off after a failure (60 s, 2 min, 4 min, then 5 min at most) and returns to 60 s on
//     the first good reading;
//   * keeps polling while hidden, at the 5-min cap, so readings keep flowing behind other windows;
//   * treats a call still pending after `HUNG_MS` as lost, so the next one may start;
//   * polls now on demand (the badge's click, window focus).

export const POLL_MS = 60_000;
export const BACKOFF_MAX_MS = 5 * 60_000;
export const HUNG_MS = 30_000;

/** Delay before the next attempt after `failures` consecutive failures (0 = the last one worked). */
export function nextDelayMs(failures: number): number {
  if (failures <= 0) return POLL_MS;
  return Math.min(POLL_MS * 2 ** (failures - 1), BACKOFF_MAX_MS);
}

export interface UsagePollerDeps<T> {
  /** One reading. Resolves with the payload; a rejection is a failure. */
  fetch: () => Promise<T>;
  /** Is this payload a failed refresh (unavailable, or stale because the refresh failed)? */
  isFailure: (value: T) => boolean;
  onValue: (value: T) => void;
  /** The call itself failed (threw / rejected / never came back). */
  onError: (reason: string) => void;
  isHidden: () => boolean;
  enabled: () => boolean;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (id: unknown) => void;
}

export interface UsagePoller {
  start: () => void;
  stop: () => void;
  /** Poll right now (a click on the badge, window focus) and re-arm the schedule from here. */
  pollNow: () => void;
  /** Consecutive failures so far (for tests and the badge). */
  failures: () => number;
}

export function createUsagePoller<T>(deps: UsagePollerDeps<T>): UsagePoller {
  let timer: unknown = null;
  let running = false;
  let failures = 0;
  let inFlightSince: number | null = null;

  const arm = () => {
    if (!running) return;
    if (timer !== null) deps.clearTimer(timer);
    const delay = deps.isHidden() ? BACKOFF_MAX_MS : nextDelayMs(failures);
    timer = deps.setTimer(tick, delay);
  };

  const fail = (reason: string) => {
    failures += 1;
    deps.onError(reason);
  };

  function tick(): void {
    timer = null;
    // The next attempt is scheduled first: nothing below can end the chain.
    arm();
    if (!deps.enabled()) return;
    if (inFlightSince !== null) {
      if (deps.now() - inFlightSince < HUNG_MS) return;
      fail(`the usage reader did not answer for ${Math.round((deps.now() - inFlightSince) / 1000)} s`);
    }
    const started = deps.now();
    inFlightSince = started;
    let call: Promise<T>;
    try {
      call = deps.fetch();
    } catch (e) {
      inFlightSince = null;
      fail(String(e));
      arm();
      return;
    }
    call.then(
      (v) => {
        if (inFlightSince !== started) return; // this call was already given up on
        inFlightSince = null;
        if (deps.isFailure(v)) failures += 1;
        else failures = 0;
        deps.onValue(v);
        arm(); // re-armed with the delay this outcome earned
      },
      (e) => {
        if (inFlightSince !== started) return;
        inFlightSince = null;
        fail(e instanceof Error ? e.message : String(e));
        arm();
      },
    );
  }

  return {
    start() {
      if (running) return;
      running = true;
      tick();
    },
    stop() {
      running = false;
      if (timer !== null) deps.clearTimer(timer);
      timer = null;
    },
    pollNow() {
      if (!running) return;
      if (timer !== null) deps.clearTimer(timer);
      timer = null;
      tick();
    },
    failures: () => failures,
  };
}
