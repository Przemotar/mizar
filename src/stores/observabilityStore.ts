// T501 Track C / T542 session 213: observability state — skills + files trace per session.
// The Rust backend persists the events; the frontend caches them + updates in real time via Tauri events.
//
// Architecture:
//   - Initial state empty
//   - a listen("claude:observability-event") subscription for live updates (mounted in App)
//   - manual refresh via refreshFromBackend(sessionId) (e.g. post-spawn or a user trigger)
//
// Sister: viewModeStore + renderModeStore (the Zustand pattern used across the Launcher).

import { create } from "zustand";
import {
  getObservabilityLog,
  type ObservabilityEvent,
} from "@/lib/tauri";

// Per-session live cap, FIFO-drop oldest — mirrors the backend's
// DEFAULT_MAX_EVENTS_PER_SESSION (observability.rs). Without it the live `appendEvent`
// listener grew unbounded between backend refreshes during a long autonomous run (s545
// dogfood: thousands of tool calls → an ever-growing array re-sorted on every event).
export const MAX_EVENTS_PER_SESSION = 1000;

interface ObservabilityStore {
  /** Per-session events cached. Sorted by timestamp ascending. */
  eventsBySession: Record<string, ObservabilityEvent[]>;
  /** Active filter: "active" → shows the focused session's events, "all" → everything, string → a specific session_id */
  activeFilter: "active" | "all" | string;
  /** Currently focused session_id (from paneActivityStore / tabsStore) -- set by App.tsx */
  activeSessionId: string | null;
  /** Set active filter (toggle UI). */
  setActiveFilter: (filter: "active" | "all" | string) => void;
  /** Set the active session id (called from App.tsx based on activeTabId). */
  setActiveSessionId: (id: string | null) => void;
  /** Append an event from the real-time listener. */
  appendEvent: (event: ObservabilityEvent) => void;
  /** Refresh from the backend for a specific session (or all). */
  refreshFromBackend: (sessionId?: string) => Promise<void>;
  /** T1888: replace one key's events wholesale - a view that re-reads its whole transcript
   *  (the subagent viewer) owns its key and must not accumulate duplicates. */
  replaceSession: (sessionId: string, events: ObservabilityEvent[]) => void;
  /** Clear cached events for a session (e.g. the session ended). */
  clearSession: (sessionId: string) => void;
  /** Get filtered events do display per current filter + activeSessionId. */
  getDisplayEvents: () => ObservabilityEvent[];
}

export const useObservabilityStore = create<ObservabilityStore>((set, get) => ({
  eventsBySession: {},
  activeFilter: "active",
  activeSessionId: null,
  setActiveFilter: (filter) => set({ activeFilter: filter }),
  setActiveSessionId: (id) => set({ activeSessionId: id }),
  appendEvent: (event) => {
    set((state) => {
      const existing = state.eventsBySession[event.session_id] || [];
      // s811 (user-caught): TURN-major order, timestamp as tiebreak. Pure-timestamp sorting put
      // the "before turn 1" preload group at the BOTTOM after a resume — the preload re-emits at
      // spawn time (NOW), while the backfilled history carries its original timestamps. The panel
      // groups by turn anyway, so turn is the honest primary key within one session.
      const sorted = [...existing, event].sort((a, b) => a.turn - b.turn || a.timestamp - b.timestamp);
      // FIFO-cap: keep the newest MAX_EVENTS_PER_SESSION (drop oldest), matching the backend.
      // s811: turn-0 preload is EXEMPT — with turn-major order it sits at the FRONT, so a plain
      // front-slice would silently delete "what the session was born with" on any long session.
      let next = sorted;
      if (sorted.length > MAX_EVENTS_PER_SESSION) {
        const preload = sorted.filter((e) => e.turn === 0);
        const rest = sorted.filter((e) => e.turn !== 0);
        const keep = Math.max(0, MAX_EVENTS_PER_SESSION - preload.length);
        next = [...preload, ...rest.slice(rest.length - keep)];
      }
      return {
        eventsBySession: { ...state.eventsBySession, [event.session_id]: next },
      };
    });
  },
  replaceSession: (sessionId, events) =>
    set((state) => ({
      eventsBySession: {
        ...state.eventsBySession,
        // R38: the same FIFO cap appendEvent keeps - a replaced key held its whole transcript.
        [sessionId]: [...events].sort((a, b) => a.turn - b.turn || a.timestamp - b.timestamp).slice(-MAX_EVENTS_PER_SESSION),
      },
    })),
  refreshFromBackend: async (sessionId) => {
    try {
      const events = await getObservabilityLog(sessionId);
      // s811: same turn-major order as appendEvent — one ordering rule per session array.
      const byTurn = (a: ObservabilityEvent, b: ObservabilityEvent) =>
        a.turn - b.turn || a.timestamp - b.timestamp;
      if (sessionId) {
        set((state) => ({
          eventsBySession: { ...state.eventsBySession, [sessionId]: [...events].sort(byTurn) },
        }));
      } else {
        // Group by session_id
        const grouped: Record<string, ObservabilityEvent[]> = {};
        events.forEach((e) => {
          if (!grouped[e.session_id]) grouped[e.session_id] = [];
          grouped[e.session_id]!.push(e);
        });
        Object.values(grouped).forEach((arr) => arr.sort(byTurn));
        set({ eventsBySession: grouped });
      }
    } catch (err) {
      console.error("[observabilityStore] refresh failed:", err);
    }
  },
  clearSession: (sessionId) => {
    set((state) => {
      const next = { ...state.eventsBySession };
      delete next[sessionId];
      return { eventsBySession: next };
    });
  },
  getDisplayEvents: () => {
    const { eventsBySession, activeFilter, activeSessionId } = get();
    if (activeFilter === "all") {
      // Flatten all sessions, sort by timestamp
      const all: ObservabilityEvent[] = [];
      Object.values(eventsBySession).forEach((arr) => all.push(...arr));
      return all.sort((a, b) => a.timestamp - b.timestamp);
    }
    if (activeFilter === "active") {
      if (!activeSessionId) return [];
      return eventsBySession[activeSessionId] || [];
    }
    // Specific session_id filter
    return eventsBySession[activeFilter] || [];
  },
}));
