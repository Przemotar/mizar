// Every saved conversation of the projects (and of folders background sessions run in), newest first: one read for the
// count in the left panel and for the list behind it. The last answer is shown at once while a new one is read.
import { useEffect } from "react";
import { create } from "zustand";
import { folderName, foldersOutsideProjects } from "@/lib/background-sessions";
import { listActiveSessions, listBackgroundSessions, listResumableSessions, type AgentConfig, type ResumeSession } from "@/lib/tauri";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore } from "@/stores/tabsStore";

/** The id of a folder that is no project, listed beside the projects. */
export const OUTSIDE_FOLDER = "folder:";

export interface SavedSession extends ResumeSession {
  agentId: string;
  agentLabel: string;
  /** Its number in its project: the newest has the highest. */
  sessionNumber: number;
}

interface SavedState {
  /** null = not read yet. */
  sessions: SavedSession[] | null;
  /** The sessions this window runs now: nothing to open again. */
  live: ReadonlySet<string>;
}

export const useSavedStore = create<SavedState>(() => ({ sessions: null, live: new Set() }));

let round = 0;

/** An answer that is no list (a refused read) counts as an empty one. */
const list = <T,>(read: Promise<T[]>): Promise<T[]> => read.then((l) => (Array.isArray(l) ? l : []), () => []);

async function readSaved(agents: readonly AgentConfig[]): Promise<void> {
  const mine = ++round;
  const current = () => mine === round;
  void list(listActiveSessions()).then((l) => current() && useSavedStore.setState({ live: new Set(l.map((s) => s.session_id)) }));
  const outside = foldersOutsideProjects(agents, (await list(listBackgroundSessions())).map((h) => h.cwd)).map((cwd) => ({ id: OUTSIDE_FOLDER + cwd, label: folderName(cwd), working_dir: cwd }));
  const lists = await Promise.all([...agents, ...outside].map(async ({ id, label, working_dir }) => {
    const saved = await list(listResumableSessions(working_dir));
    return [...saved].sort((a, b) => b.mtime - a.mtime).map((s, i): SavedSession => ({ ...s, agentId: id, agentLabel: label ?? id, sessionNumber: saved.length - i }));
  }));
  if (current()) useSavedStore.setState({ sessions: lists.flat().sort((a, b) => b.mtime - a.mtime) });
}

/** Keeps the list read while mounted: again when the projects change, and when a session opens or closes. */
export function useSavedSessions(): SavedState {
  const agents = useAgentsStore((s) => s.agents);
  const panes = useTabsStore((s) => s.tabs.length);
  useEffect(() => {
    if (agents.length) void readSaved(agents);
    else useSavedStore.setState({ sessions: [] });
  }, [agents, panes]);
  return useSavedStore();
}
