// B691.3: the profiler window's side of the live IPC feed (src/lib/profiler-ipc-feed.ts): ask the
// main window once a second on the shared clock, keep the answers of the last FEED_KEEP seconds.

import { useEffect, useState } from "react";
import { subscribeClock } from "@/lib/shared-clock";
import { emitEvent } from "@/lib/tauri";
import { useTauriEvent } from "@/lib/app-shell/use-tauri-event";
import { IPC_FEED, IPC_FEED_WANT, type IpcFeedSummary } from "@/lib/profiler-ipc-feed";

/** The seconds of answers kept (the Timeline's 5 minutes). */
export const FEED_KEEP = 300;

export function useIpcFeed(): IpcFeedSummary[] {
  const [feed, setFeed] = useState<IpcFeedSummary[]>([]);
  useTauriEvent<IpcFeedSummary>(IPC_FEED, (s) => setFeed((prev) => [...prev, s].slice(-FEED_KEEP)));
  useEffect(() => {
    const ask = () => void emitEvent(IPC_FEED_WANT).catch(() => {});
    ask();
    return subscribeClock(ask);
  }, []);
  return feed;
}
