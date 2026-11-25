// B452: the spend rate's source - every Claude Code session's API calls on the machine (Rust
// `machine_usage.rs` reads the transcripts). Started with the rate's driver (`lib/use-spend-rate.ts`):
// the window's records at once, then each pushed batch. A build or a mock without the command keeps
// the statusline path (Mizar's own sessions) - the store switches only when this feed answers.

import { onMachineUsage, readMachineUsage, type MachineUsageRecord } from "@/lib/tauri";

export interface MachineUsageFeedDeps {
  ingest: (records: readonly MachineUsageRecord[]) => void;
  read?: () => Promise<MachineUsageRecord[] | null>;
  listen?: (cb: (records: MachineUsageRecord[]) => void) => Promise<() => void>;
}

/** Starts the feed; returns the stop. */
export function startMachineUsageFeed(deps: MachineUsageFeedDeps): () => void {
  const read = deps.read ?? readMachineUsage;
  const listen = deps.listen ?? onMachineUsage;
  let stopped = false;
  let unlisten: (() => void) | null = null;
  try {
    listen((rs) => {
      if (!stopped) deps.ingest(rs);
    })
      .then((un) => {
        if (stopped) un();
        else unlisten = un;
      })
      .catch(() => {
        /* no event plugin (a test, the gate's mock): the statusline path carries the rate */
      });
    read()
      .then((rs) => {
        // an empty window still switches the source: the feed is there, nothing ran lately; no list
        // (no such command) leaves the statusline path in charge
        if (!stopped && rs) deps.ingest(rs);
      })
      .catch(() => {
        /* no command: the statusline path carries the rate */
      });
  } catch {
    /* a partial mock of the IPC barrel */
  }
  return () => {
    stopped = true;
    if (unlisten) unlisten();
    unlisten = null;
  };
}
