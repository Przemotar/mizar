// B691.3 (SPEC docs/redesign/b691-profiler/SPEC.md, Data and cost): the profiler's live IPC feed.
// The calls are made by the MAIN window, so only its page can time them (the engine's resource
// timing: every call is a request to Tauri's ipc.localhost, see flight-recorder.ts). The profiler
// window asks once a second (`IPC_FEED_WANT`, on the shared clock it already ticks on) and the main
// window answers with one event (`IPC_FEED`): per command the calls since the last answer with
// their p50, p95 and max. The observer runs only while it is asked: no ask for FEED_IDLE_MS and it
// stops - the profiler closed (or crashed, or its page went away), nothing is observed or sent.

import { emitEvent, listenEvent } from "@/lib/tauri";
import { subscribeIpcTimings } from "@/lib/flight-recorder";
import { percentile } from "@/lib/perf-counters";

export const IPC_FEED_WANT = "lc-profiler-ipc-want";
export const IPC_FEED = "lc-profiler-ipc";
/** No ask for this long: the feed stops observing. */
export const FEED_IDLE_MS = 3000;

export interface IpcCommandStat {
  cmd: string;
  count: number;
  p50: number;
  p95: number;
  max: number;
}

export interface IpcFeedSummary {
  /** When the summary was made (epoch ms). */
  at: number;
  /** The span it covers: since the previous answer (0 for the first one after a start). */
  ms: number;
  total: number;
  /** The busiest command first. */
  commands: IpcCommandStat[];
}

/** The summary of the call times (ms) per command. Pure. */
export function summarizeIpc(durations: Map<string, number[]>, at: number, ms: number): IpcFeedSummary {
  const commands: IpcCommandStat[] = [];
  let total = 0;
  for (const [cmd, times] of durations) {
    if (!times.length) continue;
    total += times.length;
    commands.push({
      cmd,
      count: times.length,
      p50: Math.round(percentile(times, 0.5)!),
      p95: Math.round(percentile(times, 0.95)!),
      max: Math.round(Math.max(...times)),
    });
  }
  commands.sort((a, b) => b.count - a.count || b.max - a.max || a.cmd.localeCompare(b.cmd));
  return { at, ms, total, commands };
}

/** The main window's side: answer each ask with the summary since the last one. Returns the stop. */
export function startIpcFeedResponder(): () => void {
  let times = new Map<string, number[]>();
  let unsubscribe: (() => void) | null = null;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let since = 0;

  const stopObserving = () => {
    unsubscribe?.();
    unsubscribe = null;
    times = new Map();
  };

  const listening = listenEvent<unknown>(IPC_FEED_WANT, () => {
    const now = Date.now();
    if (idle) clearTimeout(idle);
    idle = setTimeout(stopObserving, FEED_IDLE_MS);
    if (!unsubscribe) {
      try {
        unsubscribe = subscribeIpcTimings((cmd, ms) => times.set(cmd, [...(times.get(cmd) ?? []), ms]));
      } catch {
        return;
      }
      since = now;
      void emitEvent(IPC_FEED, summarizeIpc(new Map(), now, 0)).catch(() => {});
      return;
    }
    const summary = summarizeIpc(times, now, now - since);
    times = new Map();
    since = now;
    void emitEvent(IPC_FEED, summary).catch(() => {});
  });

  return () => {
    listening();
    if (idle) clearTimeout(idle);
    stopObserving();
  };
}
