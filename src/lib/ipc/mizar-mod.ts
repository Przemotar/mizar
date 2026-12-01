// B618: the lines Mizar's own Claude Code mod writes (src-tauri/mod), as Rust's mizar_mod watcher
// emits them - one event per line, with the session it came from. Import from `@/lib/tauri`.
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** The event Rust's mizar_mod watcher emits per new line. */
export const MOD_EVENT = "mizar-mod";

/** One line of the mod: its event, its few fields, and the session it came from. */
export interface ModLine {
  sessionId: string;
  t: number;
  ev: string;
  tool?: string;
  input?: unknown;
  useId?: string;
  reason?: string;
  agent?: string | null;
}

/** Every new line the mod writes, any session. */
export function onModLine(cb: (line: ModLine) => void): Promise<UnlistenFn> {
  return listen<ModLine>(MOD_EVENT, (e) => {
    if (e.payload && typeof e.payload === "object" && typeof e.payload.sessionId === "string") cb(e.payload);
  });
}
