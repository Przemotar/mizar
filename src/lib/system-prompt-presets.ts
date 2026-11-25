// Owner request 2026-10-01 - the system prompt chip's presets are the `*.md` files under
// `prompts/system-prompts/**` in the launcher's checkout, plus the prompts saved from the chip.
//
// They come from DISK, never from the code: L12 point 4 (s842) emptied the shipped list because
// its paths existed in one monorepo only. An install without the folder gets an empty list and the
// menu says so. One module-level copy for the window: the chip, the editor and every pane read it,
// and `refreshCspPresets()` after a save updates them all.

import { useEffect, useState } from "react";
import { listSystemPrompts, type SystemPromptFile } from "@/lib/tauri";

export interface CspPreset {
  /** stable key: the absolute path */
  id: string;
  /** the file name */
  label: string;
  /** where it lives: the folder under prompts/system-prompts/, or "saved" */
  meta: string;
  path: string;
  source: SystemPromptFile["source"];
}

export function toPreset(f: SystemPromptFile): CspPreset {
  const meta = f.source === "saved" ? "saved" : f.folder || "prompts/system-prompts";
  return { id: f.path, label: f.name, meta, path: f.path, source: f.source };
}

let presets: CspPreset[] = [];
let loaded = false;
const listeners = new Set<(p: CspPreset[]) => void>();

/** Read the list again (after a save, or when the menu opens). A failure is an empty list. */
export async function refreshCspPresets(): Promise<CspPreset[]> {
  let next: CspPreset[] = [];
  try {
    next = (await listSystemPrompts()).map(toPreset);
  } catch (err) {
    console.warn("system prompt presets: list failed", err);
  }
  presets = next;
  loaded = true;
  listeners.forEach((fn) => fn(next));
  return next;
}

export function useCspPresets(): CspPreset[] {
  const [list, setList] = useState<CspPreset[]>(presets);
  useEffect(() => {
    listeners.add(setList);
    if (!loaded) void refreshCspPresets();
    return () => {
      listeners.delete(setList);
    };
  }, []);
  return list;
}

export function __resetCspPresetsForTests(): void {
  presets = [];
  loaded = false;
  listeners.clear();
}
