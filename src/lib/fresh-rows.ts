// B103 (2): which conversation rows have just ARRIVED, so a new reply can fade in once.
//
// The list is virtualized (Virtuoso): a row scrolled away and back is mounted again, and a CSS
// enter animation would replay on every remount - motion while reading, which the motion spec
// forbids. So "fresh" is a fact about time, not about mounting: a row is fresh for FRESH_MS after
// it first appeared at the END of a list that was already showing something. The first non-empty
// list (a resume's history, a window reload) and rows that appear above known ones ("load older")
// never are, nor a list where no row is known any more (another conversation swapped in).

export const FRESH_MS = 700;

export class FreshRows {
  private known = new Set<string>();
  private seeded = false;
  private arrivedAt = new Map<string, number>();

  /** Record the current keys. `isReply(i)` says whether row `i` is a reply that may fade in. */
  observe(keys: readonly string[], isReply: (i: number) => boolean, now: number): void {
    if (!this.seeded) {
      if (keys.length === 0) return;
      for (const k of keys) this.known.add(k);
      this.seeded = true;
      return;
    }
    let lastKnown = -1;
    keys.forEach((k, i) => {
      if (this.known.has(k)) lastKnown = i;
    });
    // Nothing known in a non-empty list: another conversation was swapped in (a resume in the same
    // pane) - its rows are history like the first list's.
    const reseed = lastKnown === -1;
    keys.forEach((k, i) => {
      if (this.known.has(k)) return;
      this.known.add(k);
      if (reseed) return;
      if (i > lastKnown && isReply(i)) this.arrivedAt.set(k, now);
    });
    for (const [k, t] of this.arrivedAt) if (now - t > FRESH_MS) this.arrivedAt.delete(k);
  }

  isFresh(key: string, now: number): boolean {
    const t = this.arrivedAt.get(key);
    return t !== undefined && now - t <= FRESH_MS;
  }
}
