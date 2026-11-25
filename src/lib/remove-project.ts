// B152 (owner 2026-10-13: "right-click a project on the left and choose Delete to take it off the
// list"): the one remove path, shared by Project settings and the project row's menu. It takes the
// project OFF THE LIST only - the folder on disk stays, and the confirmation says so.

import { removeProject } from "@/lib/tauri";
import { confirmInApp } from "@/stores/confirmStore";
import { useAgentsStore } from "@/stores/agentsStore";

/** B236 (F37): the remove confirm's title - the one question, with the project's name. */
export function removeProjectTitle(label: string): string {
  return `Remove ${label} from the list?`;
}

/** Asks, then removes. `null` = removed or cancelled; a string = why it failed. */
export async function removeProjectAfterConfirm(project: { id: string; label: string }): Promise<string | null> {
  // B236 (F37): the question is the title; the body is only the reassurance.
  const ok = await confirmInApp("Its folder on disk stays untouched.", {
    title: removeProjectTitle(project.label),
    danger: true,
    confirmLabel: "Remove",
  });
  if (!ok) return null;
  try {
    await removeProject(project.id);
    await useAgentsStore.getState().refresh();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
