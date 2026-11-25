// T1812 (owner s849 14:09-14:10): the folder "New empty project" creates projects in. Empty = the
// default, which the backend resolves (`<home>/claude-projects`); a folder picked in Settings (or
// through the dialog's "Change…") overrides it. Stored per app, like the other launcher settings.

const KEY = "claude-launcher:new-projects-root";
export const NEW_PROJECTS_ROOT_EVENT = "lc-new-projects-root";

export function readNewProjectsRoot(): string | null {
  try {
    const v = window.localStorage.getItem(KEY);
    return v && v.trim() ? v : null;
  } catch {
    return null;
  }
}

export function writeNewProjectsRoot(path: string | null): void {
  try {
    if (path && path.trim()) window.localStorage.setItem(KEY, path);
    else window.localStorage.removeItem(KEY);
  } catch {
    // private mode / quota: the default still applies
  }
  window.dispatchEvent(new Event(NEW_PROJECTS_ROOT_EVENT));
}

/** A path with a space breaks scripts and hooks that do not quote it; the UI says so once. */
export const SPACE_WARNING =
  "This path contains a space: scripts and hooks that do not quote paths may break on it.";

export function hasSpace(path: string | null | undefined): boolean {
  return !!path && /\s/.test(path);
}
