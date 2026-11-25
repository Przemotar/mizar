// B494 (review of B493, 2026-11-08): "Load full history" and the export re-read the WHOLE transcript -
// the turns that ran live after the resume included - and then appended the pane's live copies of the
// same turns, so each of them was drawn twice. The re-read stops where the resume's own read stopped.

import type { TranscriptMessage } from "@/lib/ipc/resume";

/**
 * Where the resume's history ended: the newest stamp it read. `null` = it read nothing (everything in
 * the file since is live); `undefined` = it cannot say (no stamps), the re-read is kept whole.
 */
export function resumeBoundary(read: readonly TranscriptMessage[]): string | null | undefined {
  if (read.length === 0) return null;
  for (let i = read.length - 1; i >= 0; i--) {
    const ts = read[i]!.timestamp;
    if (ts) return ts;
  }
  return undefined;
}

/** The full transcript cut after the last record at or before the boundary (ISO stamps compare as text). */
export function cutAtResume(full: readonly TranscriptMessage[], boundary: string | null | undefined): TranscriptMessage[] {
  if (boundary === undefined) return [...full];
  if (boundary === null) return [];
  let cut = -1;
  for (let i = 0; i < full.length; i++) {
    const ts = full[i]!.timestamp;
    if (ts && ts <= boundary) cut = i;
  }
  return full.slice(0, cut + 1);
}
