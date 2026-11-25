import { create } from "zustand";
import { listAgents, type AgentConfig } from "@/lib/tauri";

interface AgentsState {
  agents: AgentConfig[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

export const useAgentsStore = create<AgentsState>((set) => ({
  agents: [],
  loading: false,
  error: null,
  refresh: async () => {
    set({ loading: true, error: null });
    try {
      const agents = await listAgents();
      set({ agents, loading: false });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err), loading: false });
    }
  },
}));
