// The mark of a self-update: written before the app is swapped, cleared by the first start that comes up. One still there at
// a start says the swapped app never got that far, and the version before it is on the disk to go back to.
import { invoke } from "@tauri-apps/api/core";

export interface PendingUpdate {
  backup: string;
  git_ref: string;
}

/** Reads the mark, then clears it: the caller is on the screen, so this start came up. */
export async function takePendingUpdate(): Promise<PendingUpdate | null> {
  const mark = await invoke<PendingUpdate | null>("pending_update");
  await invoke("confirm_launch_ok");
  return mark;
}

export const rollbackUpdate = (): Promise<string> => invoke<string>("rollback_update");
