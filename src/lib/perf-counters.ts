// s839 observation 14 — the counters the debug perf HUD reads, and the maths it reads them with.
//
// They live outside React and outside any store ON PURPOSE. PTY bytes arrive up to hundreds of
// times a second per pane; routing that through Zustand would wake subscribers at exactly the rate
// the HUD exists to diagnose. Incrementing a number in a Map is what a counter may cost when
// nobody is looking at it — the HUD drains the counters once a second and computes rates itself.

interface PaneCounters {
  /** PTY bytes handed to the pane's hidden emulator since this pane was first seen. */
  bytes: number;
  /** Screen scans the pane's parser actually ran (the ones that passed the dirty gate). */
  ticks: number;
  /** Values at the previous drain, so a rate is a delta and never a lifetime average. */
  lastBytes: number;
  lastTicks: number;
  lastAtMs: number;
}

const counters = new Map<string, PaneCounters>();

function entry(sessionId: string): PaneCounters {
  let c = counters.get(sessionId);
  if (!c) {
    c = { bytes: 0, ticks: 0, lastBytes: 0, lastTicks: 0, lastAtMs: Date.now() };
    counters.set(sessionId, c);
  }
  return c;
}

export function notePtyBytes(sessionId: string, byteCount: number): void {
  entry(sessionId).bytes += byteCount;
}

export function noteParserTick(sessionId: string): void {
  entry(sessionId).ticks += 1;
}

/** Drop a pane's counters when its session closes (every per-session cache clears at birth). */
export function clearPaneCounters(sessionId: string): void {
  counters.delete(sessionId);
}

export interface PaneRate {
  sessionId: string;
  bytesPerSec: number;
  ticksPerSec: number;
}

/**
 * Rates since the previous call, per pane. `nowMs` is injected so the tests are deterministic.
 * A drain shorter than 50 ms reports zeros rather than dividing by a near-zero window.
 */
export function drainPaneRates(nowMs: number = Date.now()): PaneRate[] {
  const out: PaneRate[] = [];
  for (const [sessionId, c] of counters) {
    const elapsed = nowMs - c.lastAtMs;
    const bytes = c.bytes - c.lastBytes;
    const ticks = c.ticks - c.lastTicks;
    c.lastBytes = c.bytes;
    c.lastTicks = c.ticks;
    c.lastAtMs = nowMs;
    if (elapsed < 50) {
      out.push({ sessionId, bytesPerSec: 0, ticksPerSec: 0 });
      continue;
    }
    out.push({
      sessionId,
      bytesPerSec: Math.round((bytes * 1000) / elapsed),
      ticksPerSec: Math.round((ticks * 1000 * 10) / elapsed) / 10,
    });
  }
  return out;
}

/** Test seam — the counters are module state, so a suite has to be able to reset them. */
export function resetPaneCounters(): void {
  counters.clear();
}

/**
 * Live CPU percentage of ONE core, from two readings of accumulated CPU time.
 *
 * `ps pcpu` is a decayed average and moves for seconds after the load is gone, which is useless for
 * "did that scroll cost anything". Differentiating `time=` gives the real figure for the window.
 * Returns null when the window is too short to say anything (ps resolution is 10 ms).
 */
export function cpuPercentFromDelta(
  prevCpuMs: number,
  cpuMs: number,
  prevAtMs: number,
  atMs: number,
): number | null {
  const window = atMs - prevAtMs;
  if (window < 200) return null;
  const used = cpuMs - prevCpuMs;
  if (used < 0) return null; // pid reused, or the sample went backwards
  return Math.round((used / window) * 1000) / 10;
}

/** A fixed-capacity history of numbers — the HUD's 60 s sparklines and frame-time windows. */
export interface Ring {
  push: (value: number) => void;
  values: () => number[];
  last: () => number | null;
}

export function createRing(capacity: number): Ring {
  const buf: number[] = [];
  return {
    push(value: number) {
      buf.push(value);
      if (buf.length > capacity) buf.splice(0, buf.length - capacity);
    },
    values: () => buf.slice(),
    last: () => (buf.length ? buf[buf.length - 1]! : null),
  };
}

/** Nearest-rank percentile (p in 0..1). Returns null for an empty sample. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[rank]!;
}

/** "1.4 MB" / "812 kB" / "96 B" — RSS and byte rates in the same dense idiom. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1_000) return `${Math.round(bytes / 1_000)} kB`;
  return `${Math.round(bytes)} B`;
}
