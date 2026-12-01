import { create } from "zustand";
import { listAgents, type AgentConfig } from "@/lib/tauri";

interface AgentsState {
  agents: AgentConfig[];
  loading: boolean;
  /** B762: the list was read at least once (an empty list before that is not "no projects"). */
  loaded: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

export const useAgentsStore = create<AgentsState>((set, get) => ({
  agents: [],
  loading: false,
  loaded: false,
  error: null,
  refresh: async () => {
    set({ loading: true, error: null });
    try {
      const agents = await listAgents();
      // B688 (his RAM question 28.11): the list is re-read on every return to the window (B216),
      // and a new array with the same projects re-ran every reader of it - the resume list swept
      // all ~25 projects' transcripts (24 calls a minute measured). Same content, same array.
      const same = JSON.stringify(agents) === JSON.stringify(get().agents);
      set(same ? { loading: false, loaded: true } : { agents, loading: false, loaded: true });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err), loading: false, loaded: true });
    }
  },
}));
