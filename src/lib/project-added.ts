// B144 (owner 2026-10-13, SPEC "On success"): what happens after the Add project dialog has put a
// project on the list - through the paths the app already has. The list is reloaded (the agents
// store), the new row lands at the bottom (B238, owner 2026-10-18 - it was the top) and reads "new". B195 (owner 2026-10-14: "it should only be
// added to the list, not opened right away"): a clone opens no session, like an added folder.

import { addProject, type AgentConfig } from "./tauri";
import { useAgentsStore } from "@/stores/agentsStore";
import { useNewProjectsStore } from "@/stores/newProjectsStore";
import { useProjectPrefsStore } from "@/stores/projectPrefsStore";
import { seedProjectColour } from "./project-colours";

/** B659: a session runs in a folder no project holds - one click adds the folder as a project (at
 *  the bottom, "new", as the Add project dialog does) so the session can open in its pane. */
export async function addFolderAsProject(path: string): Promise<AgentConfig> {
  const project = await addProject({ path });
  await placeNewProject(project);
  return project;
}

export async function afterProjectAdded(project: AgentConfig): Promise<void> {
  await placeNewProject(project);
}

/** The list half: reload, the new row last, "new". B179: a clone's sidebar entry hands over to
 *  the row between this and the session opening, so the list never shows neither. */
export async function placeNewProject(project: AgentConfig): Promise<void> {
  await useAgentsStore.getState().refresh();
  // B238 (owner 2026-10-18: "it lands at the very top instead of the very bottom"): the new id stays
  // out of the saved order, and `orderProjects` puts ids it does not hold after the ordered ones -
  // the bottom. `add_project` appends to the config, so a never-reordered list ends with it too.
  const prefs = useProjectPrefsStore.getState();
  if (prefs.order.includes(project.id)) prefs.setOrder(prefs.order.filter((id) => id !== project.id));
  useNewProjectsStore.getState().mark(project.id);
  // B230: the project's own `.mizar.json`, with a colour no other project shows yet
  await seedProjectColour(project.id).catch((e) => console.warn("project colour file not written", e));
}
