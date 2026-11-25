// B148 (owner 2026-10-13: "should a project's colour be the same on every machine?" -> "save it in a
// small file, as you wrote"): `.mizar.json` in the project's folder carries what is the PROJECT's,
// not this machine's - its colour and display name - so it travels with the repository. The app
// reads it first and writes it when he picks a colour or renames the project; every other key in the
// file is kept as it was.

export const PROJECT_FILE = ".mizar.json";
/** B590: the file's name before the rename. Still read; a project that has only this one keeps it
 *  (the app writes into the file the project already has, never a second one beside it). */
export const PROJECT_FILE_OLD = ".coorbit.json";

/** Which file to read and write: the new name if it holds text, else the old one if it does, else
 *  the new name (nothing yet). */
export function pickProjectFile(current: string | null, old: string | null): { file: string; text: string | null } {
  if (current !== null) return { file: PROJECT_FILE, text: current };
  if (old !== null) return { file: PROJECT_FILE_OLD, text: old };
  return { file: PROJECT_FILE, text: null };
}

export interface ProjectFile {
  color?: string;
  name?: string;
}

const HEX = /^#[0-9a-f]{6}$/i;

/** The fields this app understands, validated; anything unreadable is "no file". */
export function parseProjectFile(text: string | null | undefined): ProjectFile {
  if (!text) return {};
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: ProjectFile = {};
    if (typeof raw.color === "string" && HEX.test(raw.color.trim())) out.color = raw.color.trim().toLowerCase();
    if (typeof raw.name === "string" && raw.name.trim()) out.name = raw.name.trim().slice(0, 80);
    return out;
  } catch {
    return {};
  }
}

/** The file's new text: `patch` applied over what was there (null removes a key), other keys kept,
 *  two-space JSON with a trailing newline (a file people commit). */
export function updateProjectFile(previous: string | null | undefined, patch: { color?: string | null; name?: string | null }): string {
  let base: Record<string, unknown> = {};
  try {
    const raw = previous ? (JSON.parse(previous) as unknown) : {};
    if (raw && typeof raw === "object" && !Array.isArray(raw)) base = raw as Record<string, unknown>;
  } catch {
    base = {};
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null || value === "") delete base[key];
    else base[key] = value;
  }
  return `${JSON.stringify(base, null, 2)}\n`;
}
