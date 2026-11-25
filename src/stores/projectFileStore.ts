// B148: what each project's `.mizar.json` (or older `.coorbit.json`, B590) says (colour, name), read from its folder. The file is
// the project's own and wins over this machine's local pick; a project without one falls back to the
// local pick, then its config colour, then the stable auto colour (`resolveProjectColor`).

import { useMemo } from "react";
import { create } from "zustand";
import { useProjectPrefsStore } from "@/stores/projectPrefsStore";
import { readFile, writeFile } from "@/lib/tauri";
import { PROJECT_FILE, PROJECT_FILE_OLD, parseProjectFile, pickProjectFile, updateProjectFile, type ProjectFile } from "@/lib/project-file";

interface ProjectFileState {
  byId: Record<string, ProjectFile>;
  /** Read every project's file (missing / unreadable = nothing). */
  loadAll: (ids: string[]) => Promise<void>;
  /** B230: read one project's file (a project just added), the others kept. */
  loadOne: (id: string) => Promise<void>;
  /** Write a change into one project's file, keeping its other keys. Errors are returned, not thrown. */
  write: (id: string, patch: { color?: string | null; name?: string | null }) => Promise<string | null>;
}

const readOne = (id: string, name: string) => readFile(id, name).catch(() => null);
/** The project's file: `.mizar.json`, else the older `.coorbit.json` (B590). */
const readPicked = async (id: string) => pickProjectFile(await readOne(id, PROJECT_FILE), await readOne(id, PROJECT_FILE_OLD));
const readText = async (id: string) => (await readPicked(id)).text;

export const useProjectFileStore = create<ProjectFileState>((set, get) => ({
  byId: {},
  loadAll: async (ids) => {
    const entries = await Promise.all(ids.map(async (id) => [id, parseProjectFile(await readText(id))] as const));
    set({ byId: Object.fromEntries(entries.filter(([, f]) => f.color || f.name)) });
  },
  loadOne: async (id) => {
    const f = parseProjectFile(await readText(id));
    const byId = { ...get().byId };
    if (f.color || f.name) byId[id] = f;
    else delete byId[id];
    set({ byId });
  },
  write: async (id, patch) => {
    try {
      const picked = await readPicked(id);
      const next = updateProjectFile(picked.text, patch);
      await writeFile(id, picked.file, next);
      set({ byId: { ...get().byId, [id]: parseProjectFile(next) } });
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  },
}));

/** The colour overrides every colour resolver takes: this machine's picks, with each project's
 *  `.mizar.json` colour on top (the file is the project's, so it wins). */
export function useColorOverrides(): Record<string, string> {
  const local = useProjectPrefsStore((s) => s.colors);
  const files = useProjectFileStore((s) => s.byId);
  return useMemo(() => {
    const out = { ...local };
    for (const [id, f] of Object.entries(files)) if (f.color) out[id] = f.color;
    return out;
  }, [local, files]);
}
