// T1862 (s850): a project's identity colour and quick actions, read from the
// launcher's OWN project list (`list_agents`). They used to come from a repo-root `agents.toml`
// read on every mount; a legacy registry is now imported once into the launcher's config
// (`src-tauri/src/agents.rs`) and never read again.

import { listAgents, type AgentConfig } from "@/lib/tauri";

export interface AgentExtended {
  id: string;
  path: string;
  /** "red" | "blue" | "green" | "cyan" | "orange" | "purple" | "#hex" | "black" (= no color) */
  color?: string;
  /** Slash commands offered in the pane menu. */
  quick_actions?: string[];
}

/** Pure: the project list -> the extras each surface needs. Absent fields stay absent. */
export function extrasFromAgents(agents: AgentConfig[]): AgentExtended[] {
  return agents.map((a) => {
    const x: AgentExtended = { id: a.id, path: a.working_dir };
    if (a.color) x.color = a.color;
    if (a.quick_actions?.length) x.quick_actions = a.quick_actions;
    return x;
  });
}

let cached: AgentExtended[] | null = null;
let inflight: Promise<AgentExtended[]> | null = null;

/** The extras of every project (module cache; `force` re-reads). Never throws: [] on failure. */
export async function readAgentExtras(force = false): Promise<AgentExtended[]> {
  if (cached && !force) return cached;
  if (inflight && !force) return inflight;
  inflight = (async () => {
    try {
      cached = extrasFromAgents(await listAgents());
      return cached;
    } catch (err) {
      console.warn("readAgentExtras failed:", err);
      cached = [];
      return [];
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
