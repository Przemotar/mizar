// B765 (reports 2026-12-02-0041: after a restart a re-attached pane stopped showing new records while
// Claude Code wrote on): the page's half of the tail's tally (pty_io.rs `tail_tally_line`). The app
// log gets one line a minute per pane that received records, so a pane that shows nothing new says
// whether its records reached the page at all.

/** Counts the records one pane receives; writes a line at most once per `everyMs`, and at stop. */
export function createRecordTally(
  sessionId: string,
  write: (line: string) => void,
  { now = () => Date.now(), everyMs = 60_000 }: { now?: () => number; everyMs?: number } = {},
): { note: () => void; stop: () => void } {
  let count = 0;
  let since = now();
  const flush = () => {
    if (count > 0) write(`B765 pane ${sessionId}: ${count} record(s) reached the page in ${Math.round((now() - since) / 1000)} s`);
    count = 0;
    since = now();
  };
  return {
    note: () => {
      count++;
      if (now() - since >= everyMs) flush();
    },
    stop: flush,
  };
}
