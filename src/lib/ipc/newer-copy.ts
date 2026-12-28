// B933: the calls of the "newer copy waits" chip (components/top-bar/NewerCopyChip.tsx).
import { invoke } from "@tauri-apps/api/core";

/** A newer copy of the app stands on the disk; the next start runs it. */
export const newerCopyWaits = (): Promise<boolean> => invoke<boolean>("newer_copy_waits");
/** Whether the sessions live on through a restart (a session host holds them). */
export const sessionsSurvive = (): Promise<boolean> => invoke<{ detached: boolean }>("pty_host_status").then((h) => h.detached);
export const restartLauncher = (): Promise<void> => invoke("restart_launcher");
