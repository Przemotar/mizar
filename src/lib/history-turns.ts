// B640: restored panes draw their histories one at a time, and not under his typing. A restore
// places every pane at once and each reads its transcript at the same moment; drawn together, the
// six lists mounted and measured their rows in ONE frame (228 ms of main thread, then 156 ms of
// raster), and a key typed meanwhile waited for that frame. In turns, a frame carries at most one
// history; and a history is not urgent while he types (a list's mount is hundreds of small row
// measurements, 70-160 ms of frames at x1), so a turn waits for a pause in his typing, at most
// MAX_WAIT_MS. A lone resume with no typing draws at once.
//
// B640 part 3 (2): a restored pane first draws its last screen as plain rows (cheap: a screen of
// rows, no list measuring them), and mounts its list LATER: a later turn runs only once every first
// paint is drawn, waits for a pause in his typing up to LATER_MAX_WAIT_MS, and is moved to the front
// by the pane itself when he reaches for it (a wheel, a press).

type Job = { draw: () => void; live: boolean; maxWaitMs: number; headSince: number | null };

import { msSinceInput } from "@/lib/last-input";

const first: Job[] = [];
const later: Job[] = [];
let busy = false;

/** A pause in his input this long lets a history draw. */
const QUIET_MS = 300;
/** A turn never waits longer than this for a pause. */
const MAX_WAIT_MS = 2000;
/** A later turn (a list mounted behind its first paint) waits this long at most. */
const LATER_MAX_WAIT_MS = 8000;

// The next history waits for the frame the last one drew, and one more: the list measures its rows
// in the frame after it mounts. A hidden window gives no frames; the timer moves the queue then.
function afterTwoFrames(next: () => void): void {
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    next();
  };
  const timer = setTimeout(go, 400);
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      clearTimeout(timer);
      setTimeout(go, 0);
    }),
  );
}

function head(): { job: Job; from: Job[] } | null {
  for (const q of [first, later]) {
    while (q.length > 0 && !q[0]!.live) q.shift();
    if (q[0]) return { job: q[0], from: q };
  }
  return null;
}

function pump(): void {
  const next = head();
  if (!next) {
    busy = false;
    return;
  }
  busy = true;
  const { job, from } = next;
  const now = performance.now();
  job.headSince ??= now;
  const waited = now - job.headSince;
  const sinceInput = msSinceInput();
  if (sinceInput < QUIET_MS && waited < job.maxWaitMs) {
    setTimeout(pump, Math.min(QUIET_MS - sinceInput, job.maxWaitMs - waited) + 1);
    return;
  }
  from.shift();
  job.live = false;
  try {
    job.draw();
  } finally {
    afterTwoFrames(pump);
  }
}

/** Draws `draw` in its turn; returns the cancel (a pane closed before its turn draws nothing).
 *  `later`: it waits behind every first paint, and longer for a pause in his typing. */
export function drawHistoryInTurn(draw: () => void, opts: { later?: boolean } = {}): () => void {
  msSinceInput(); // starts listening for his typing
  const job: Job = { draw, live: true, maxWaitMs: opts.later ? LATER_MAX_WAIT_MS : MAX_WAIT_MS, headSince: null };
  (opts.later ? later : first).push(job);
  if (!busy) pump();
  return () => {
    job.live = false;
  };
}
