// B691.4: the profiler window's data - the snapshot (profiler.rs) every SNAPSHOT_EVERY_S seconds on
// the shared clock, and the flags the rules find in it and in the live IPC feed. Flags live for the
// window's run: the ring holds 10 minutes, so each detection is remembered (profiler-flags
// rememberFlags) and the list is folded from all of them.

import { useEffect, useMemo, useRef, useState } from "react";
import { subscribeClock } from "@/lib/shared-clock";
import { profilerSnapshot, type ProfilerProc, type ProfilerSnapshot } from "@/lib/tauri";
import { detectFlags, foldFlags, pageMemoryInput, rememberFlags, type Flag, type RawFlag } from "@/lib/profiler-flags";
import type { IpcFeedSummary } from "@/lib/profiler-ipc-feed";

export const SNAPSHOT_EVERY_S = 5;
/** The snapshots kept for the series (10 minutes). */
export const HISTORY_KEEP = 120;

export interface ProfilerData {
  snapshot: ProfilerSnapshot | null;
  history: Array<{ at: number; processes: ProfilerProc[] }>;
  flags: Flag[];
}

export function useProfilerData(feed: IpcFeedSummary[]): ProfilerData {
  const [snapshot, setSnapshot] = useState<ProfilerSnapshot | null>(null);
  const [history, setHistory] = useState<ProfilerData["history"]>([]);
  const [seen, setSeen] = useState<Map<string, RawFlag>>(() => new Map());
  const inFlight = useRef(false);

  useEffect(() => {
    let alive = true;
    let ticks = 0;
    const read = () => {
      if (inFlight.current) return;
      inFlight.current = true;
      profilerSnapshot()
        .then((s) => {
          if (!alive) return;
          setSnapshot(s);
          setHistory((h) => [...h, { at: s.sampled_at_ms, processes: s.processes }].slice(-HISTORY_KEEP));
        })
        .catch(() => {})
        .finally(() => {
          inFlight.current = false;
        });
    };
    read();
    const stop = subscribeClock(() => {
      // a second read after one tick, so CPU (a difference of two) shows at once
      if (++ticks === 1 || ticks % SNAPSHOT_EVERY_S === 0) read();
    });
    return () => {
      alive = false;
      stop();
    };
  }, []);

  useEffect(() => {
    const found = detectFlags({
      ring: snapshot?.ring ?? [],
      feed,
      // B691.9: the page's JS heap at its low points (the page after its own collections)
      memory: pageMemoryInput(snapshot?.page_samples),
      nativeWindows: snapshot?.native_windows ?? null,
      now: snapshot?.sampled_at_ms ?? Date.now(),
    });
    setSeen((prev) => rememberFlags(prev, found));
  }, [snapshot, feed]);

  const flags = useMemo(() => foldFlags([...seen.values()]), [seen]);
  return { snapshot, history, flags };
}
