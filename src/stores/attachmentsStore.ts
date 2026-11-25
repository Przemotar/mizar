import { create } from "zustand";

export interface Attachment {
  id: string;
  path: string;
  name: string;
  droppedAt: string;
  /** s827 (C8): what the chip SAYS, when that differs from the file name. A pasted image is saved
   *  under a timestamped temp name, but Claude Code's own terminal calls it `[Image #N]` — and the
   *  operator recognises his paste by the counter, not by `clipboard-1757238…png`. */
  label?: string;
  /** B183 (18): put back into the composer (a parked or queued message, a carried draft), not
   *  pasted or dropped now - its chip does not pop in. */
  restored?: boolean;
}

// s836 point 20 (owner, live) — attachments were GLOBAL. An image pasted into pane A's composer
// appeared in pane B's composer too, and the chip's "x" removed it from both; whichever pane sent
// first took everyone's attachments with it. A composer belongs to ONE pane, so its queue is keyed
// by tabId: a paste lands only where it was made, "x" removes only there, and sending clears only
// that pane.
//
// Zustand v5 note (house rule): never select a freshly built array. Consumers select the map and
// read from it, or select `byTab[tabId] ?? EMPTY` with this shared constant.
export const NO_ATTACHMENTS: Attachment[] = [];

interface AttachmentsState {
  byTab: Record<string, Attachment[]>;
  add: (tabId: string, paths: string[], opts?: { restored?: boolean }) => void;
  /** s827 (C8): queue a pasted image; the chip is numbered `[Image #N]` per Claude Code's own
   *  wording, counting the images already queued in THIS pane's composer. */
  addImage: (tabId: string, path: string) => void;
  /** L16 point 1: put attachments BACK into a composer — the Edit button of the waiting room.
   *  `add` cannot do it: it derives the name from the path and drops the `[Image #N]` label, so an
   *  unparked screenshot would come back as `clipboard-1757238….png`. Fresh ids, everything the
   *  chip renders kept verbatim. */
  restore: (tabId: string, items: { path: string; name: string; label?: string }[]) => void;
  remove: (tabId: string, id: string) => void;
  clear: (tabId: string) => void;
  /** The pane's queue, or the shared empty array. */
  forTab: (tabId: string) => Attachment[];
}

let attSeq = 0;

export const useAttachmentsStore = create<AttachmentsState>((set, get) => ({
  byTab: {},
  add: (tabId, paths, opts) => {
    const now = new Date().toISOString();
    const items: Attachment[] = paths.map((path) => {
      const name = path.split(/[\\/]/).pop() ?? path;
      return { id: `att-${++attSeq}`, path, name, droppedAt: now, ...(opts?.restored ? { restored: true } : {}) };
    });
    set((state) => ({
      byTab: { ...state.byTab, [tabId]: [...(state.byTab[tabId] ?? []), ...items] },
    }));
  },
  addImage: (tabId, path) =>
    set((state) => {
      const queue = state.byTab[tabId] ?? [];
      const n = queue.filter((a) => a.label?.startsWith("[Image #")).length + 1;
      const name = path.split(/[\\/]/).pop() ?? path;
      return {
        byTab: {
          ...state.byTab,
          [tabId]: [
            ...queue,
            {
              id: `att-${++attSeq}`,
              path,
              name,
              droppedAt: new Date().toISOString(),
              label: `[Image #${n}]`,
            },
          ],
        },
      };
    }),
  restore: (tabId, items) =>
    set((state) => {
      if (!items.length) return state;
      const now = new Date().toISOString();
      return {
        byTab: {
          ...state.byTab,
          [tabId]: [
            ...(state.byTab[tabId] ?? []),
            ...items.map((i) => ({ id: `att-${++attSeq}`, path: i.path, name: i.name, droppedAt: now, label: i.label, restored: true })),
          ],
        },
      };
    }),
  remove: (tabId, id) =>
    set((state) => ({
      byTab: {
        ...state.byTab,
        [tabId]: (state.byTab[tabId] ?? []).filter((a) => a.id !== id),
      },
    })),
  clear: (tabId) =>
    set((state) => {
      if (!state.byTab[tabId]) return state;
      const next = { ...state.byTab };
      delete next[tabId];
      return { byTab: next };
    }),
  forTab: (tabId) => get().byTab[tabId] ?? NO_ATTACHMENTS,
}));
