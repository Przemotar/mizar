// B183 (19): which Open sessions rows have just JOINED the list, so a new row can rise in once.
//
// "New" is a fact about the session list changing, not about a component mounting: the list is
// told every change of the tabs (a store subscription, whether the sidebar is on screen or not), and
// a key that is in the new list but was not in the old one joined at that moment. So the rows a
// list shows when it mounts (the app starting, the sidebar opened, its hover overlay) play nothing
// unless they joined in the last moment, a row re-rendered by a status tick is not new, and a
// restored pane's row never left (its tab only moved to the last slot).

export const JOINED_MS = 700;

export class JoinedRows {
  private joinedAt = new Map<string, number>();

  /** The list changed from `prev` to `next`: every key of `next` missing from `prev` joined now. */
  note(prev: readonly string[], next: readonly string[], now: number): void {
    const before = new Set(prev);
    for (const k of next) if (!before.has(k)) this.joinedAt.set(k, now);
    for (const [k, t] of this.joinedAt) if (now - t > JOINED_MS) this.joinedAt.delete(k);
  }

  isNew(key: string, now: number): boolean {
    const t = this.joinedAt.get(key);
    return t !== undefined && now - t <= JOINED_MS;
  }
}
