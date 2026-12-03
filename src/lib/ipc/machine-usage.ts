// B452: every Claude Code session's API-call usage on the machine (src-tauri/src/machine_usage.rs):
// the window's records at the first load, then each new batch as transcripts grow. Import through
// `@/lib/tauri`, the barrel tests mock.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** Mirrors `UsageRecord` in Rust: one API call. */
export interface MachineUsageRecord {
  /** The session (a subagent's calls count under its parent). */
  session_id: string;
  /** The project folder's name, "" when unknown. */
  project: string;
  /** B651: the session's whole folder, "" when unknown (absent from an older backend). */
  cwd?: string;
  api_call_id: string;
  at_ms: number;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  cache_creation_1h: number;
  subagent: boolean;
}

export const MACHINE_USAGE_EVENT = "lc-machine-usage";

const isRecord = (r: unknown): r is MachineUsageRecord =>
  !!r && typeof r === "object" && typeof (r as MachineUsageRecord).session_id === "string" && typeof (r as MachineUsageRecord).api_call_id === "string";

/** The records of the rate's window (the last 75 minutes); null when the answer is not a list (no
 *  such command: an older backend, a mock). */
export async function readMachineUsage(): Promise<MachineUsageRecord[] | null> {
  const r = await invoke<unknown>("machine_usage_recent");
  return Array.isArray(r) ? r.filter(isRecord) : null;
}

/** Each new batch as it lands. */
export function onMachineUsage(cb: (records: MachineUsageRecord[]) => void): Promise<UnlistenFn> {
  return listen<unknown>(MACHINE_USAGE_EVENT, (e) => {
    if (Array.isArray(e.payload)) {
      const rs = e.payload.filter(isRecord);
      if (rs.length) cb(rs);
    }
  });
}
