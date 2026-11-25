// B640: restored panes draw their histories one at a time, and not under his typing. A restore
// places every pane at once and each reads its transcript at the same moment; drawn together, the
// six lists mounted and measured their rows in ONE frame (228 ms of main thread, then 156 ms of
// raster), and a key typed meanwhile waited for that frame. In turns, a frame carries at most one
// history; and a history is not urgent while he types (a list's mount is hundreds of small row
// measurements, 70-160 ms of frames at x1), so a turn waits for a pause in his typing, at most
// MAX_WAIT_MS. A lone resume with no typing draws at once.

type Job = { draw: () => void; live: boolean };

import { msSinceInput } from "@/lib/last-input";

const queue: Job[] = [];
let busy = false;

/** A pause in his input this long lets a history draw. */
const QUIET_MS = 300;
/** A turn never waits longer than this for a pause. */
const MAX_WAIT_MS = 2000;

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

function pump(turnStart = performance.now()): void {
  while (queue.length > 0 && !queue[0]!.live) queue.shift();
  const job = queue[0];
  if (!job) {
    busy = false;
    return;
  }
  busy = true;
  const now = performance.now();
  const sinceInput = msSinceInput();
  if (sinceInput < QUIET_MS && now - turnStart < MAX_WAIT_MS) {
    setTimeout(() => pump(turnStart), Math.min(QUIET_MS - sinceInput, MAX_WAIT_MS - (now - turnStart)) + 1);
    return;
  }
  queue.shift();
  job.live = false;
  try {
    job.draw();
  } finally {
    afterTwoFrames(() => pump());
  }
}

/** Draws `draw` in its turn; returns the cancel (a pane closed before its turn draws nothing). */
export function drawHistoryInTurn(draw: () => void): () => void {
  msSinceInput(); // starts listening for his typing
  const job: Job = { draw, live: true };
  queue.push(job);
  if (!busy) pump();
  return () => {
    job.live = false;
  };
}
