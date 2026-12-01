// B745 (D0076, the user 2026-12-01: UI, UX and performance work should find and fix these too):
// a gate state looks at still screens, so a transient in-between state - B744's bare pane for
// 0.7-1.3 s before 'Starting the session' - passes it. This records a flow frame by frame (every
// animation frame) and finds the frames that show none of the states the flow may show.
//
//   await startFrames(page, { probe: { pane: ".lc-pane", starting: "[data-testid='spawning-overlay']" } });
//   ... the click ...
//   const frames = await stopFrames(page);
//   const bad = bareFrames(frames, { from: (f) => f.pane, until: (f) => f.ready, ok: (f) => f.starting });

/** Start sampling in the page: every animation frame, for `ms`, each probe's selector present or
 *  not (or, for a `text:` probe, the first `.lc-pane`'s text containing it). */
export async function startFrames(page, { probe, ms = 3000 }) {
  await page.evaluate(
    ([probe, ms]) => {
      window.__lcFrames = [];
      const t0 = performance.now();
      const snap = () => {
        const f = { t: Math.round(performance.now() - t0) };
        for (const [k, sel] of Object.entries(probe)) {
          if (sel.startsWith("text:")) {
            const pane = document.querySelector(".lc-pane");
            f[k] = !!pane && pane.innerText.includes(sel.slice(5));
          } else f[k] = !!document.querySelector(sel);
        }
        window.__lcFrames.push(f);
        if (performance.now() - t0 < ms) requestAnimationFrame(snap);
      };
      requestAnimationFrame(snap);
    },
    [probe, ms],
  );
}

/** The recorded frames. */
export async function stopFrames(page) {
  return page.evaluate(() => window.__lcFrames ?? []);
}

/** Pure. The frames between the first one `from` holds and the first one `until` holds (that one
 *  excluded; the whole tail when it never holds) for which `ok` does not hold. */
export function bareFrames(frames, { from, until, ok }) {
  const start = frames.findIndex(from);
  if (start < 0) return [];
  const rel = frames.slice(start).findIndex(until);
  const end = rel < 0 ? frames.length : start + rel;
  return frames.slice(start, end).filter((f) => !ok(f));
}

/** One line for the gate's log. Pure. */
export function framesSummary(frames, bad) {
  return `${frames.length} frames over ${frames.length ? frames[frames.length - 1].t : 0} ms, ${bad.length} bare${bad.length ? ` (first at +${bad[0].t} ms)` : ""}`;
}
