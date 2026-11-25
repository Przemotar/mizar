// B18 (owner report 2026-09-29): "you drop clickable paths into the rendering and when I click one
// there is an error - a link should show what it points to, and what points nowhere should not be
// clickable". A path in a message became a link on its SHAPE; `screenshots/state-*` (a glob) opened
// the preview on FILE_NOT_FOUND. A path is a link only once the backend has found the file (or the
// folder), with the same candidates the preview panel uses.

import { invoke } from "@tauri-apps/api/core";
import { useTabsStore } from "@/stores/tabsStore";
import { getSessionCwd } from "@/lib/session-cwd";
import { paneTabIdOf } from "@/lib/file-preview-origin";

/** Glob / pattern characters: a name with them describes files, it does not name one. */
export function isPattern(text: string): boolean {
  return /[*?[\]{}]/.test(text);
}

const cache = new Map<string, Promise<boolean>>();

/** The session a link in `el` belongs to, as the preview resolves it (its pane, else the active one). */
function contextOf(el: Element | null): { agentId: string | null; cwd: string | null } {
  return contextOfTab(paneTabIdOf(el));
}

function contextOfTab(tabId: string | undefined): { agentId: string | null; cwd: string | null } {
  const { tabs, activeTabId } = useTabsStore.getState();
  const tab = tabs.find((t) => t.tabId === tabId) ?? tabs.find((t) => t.tabId === activeTabId);
  return { agentId: tab?.agentId ?? null, cwd: tab ? getSessionCwd(tab.tabId) : null };
}

/** Does the preview panel find this path from where the link sits? Cached per session context. */
export function pathLinkResolves(path: string, folder: boolean, el: Element | null): Promise<boolean> {
  return resolves(path, folder, contextOf(el));
}

/** B266: the same question for an opener outside the pane's DOM (the image lightbox, a portal),
 *  which knows its pane by tab id. */
export function pathResolvesInTab(path: string, tabId: string | undefined): Promise<boolean> {
  return resolves(path, false, contextOfTab(tabId));
}

function resolves(path: string, folder: boolean, { agentId, cwd }: { agentId: string | null; cwd: string | null }): Promise<boolean> {
  if (isPattern(path)) return Promise.resolve(false);
  const key = `${agentId ?? ""}|${cwd ?? ""}|${folder ? "d" : "f"}|${path}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = invoke<boolean>("preview_path_exists", { path, agentId, cwd, folder })
      .then((v) => v === true)
      .catch(() => false);
    cache.set(key, hit);
    // a file created later in the session gets its link on the next render after a minute
    setTimeout(() => cache.delete(key), 60_000);
  }
  return hit;
}

/**
 * B46: what an unmarked path names - a file, a folder, or nothing found. A path with no trailing
 * slash and no extension (`E:\_backup_2024`) can be either; the file is asked first.
 */
export async function resolvePathKind(path: string, folderHint: boolean, el: Element | null): Promise<"file" | "folder" | null> {
  if (folderHint) return (await pathLinkResolves(path, true, el)) ? "folder" : null;
  if (await pathLinkResolves(path, false, el)) return "file";
  if (mayBeFolder(path) && (await pathLinkResolves(path, true, el))) return "folder";
  return null;
}

/**
 * B502 (report 2026-11-09-1256): a reply names one file with its folder and the next ones by name
 * alone (`docs/gallery/a.png`, `b.png`, `c.png`): the bare names sit in that folder, not at the
 * session's root. The folders of the paths beside a bare name, nearest first, to look it up in.
 */
export function siblingFolders(name: string, beside: string[]): string[] {
  if (/[\\/]/.test(name)) return [];
  const out: string[] = [];
  for (const b of beside) {
    const t = b.trim().replace(/^[`'"]+|[`'"]+$/g, "");
    const cut = Math.max(t.lastIndexOf("/"), t.lastIndexOf("\\"));
    if (cut <= 0 || isPattern(t)) continue;
    const dir = t.slice(0, cut);
    if (!out.includes(dir)) out.push(dir);
  }
  return out;
}

/** B502: a bare file name, looked up at the session's root first, then in the folders of the paths
 *  beside it (the same paragraph or list item). Returns what to open and what it is, or null. */
export async function resolveBesideKind(
  path: string,
  folderHint: boolean,
  el: Element | null,
  beside: string[],
): Promise<{ path: string; kind: "file" | "folder" } | null> {
  const kind = await resolvePathKind(path, folderHint, el);
  if (kind) return { path, kind };
  if (folderHint) return null;
  for (const dir of siblingFolders(path, beside)) {
    const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
    const joined = `${dir}${sep}${path}`;
    if (await pathLinkResolves(joined, false, el)) return { path: joined, kind: "file" };
  }
  return null;
}

/** The last segment has no extension, so the name may be a folder's. */
export function mayBeFolder(path: string): boolean {
  const last = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  return !!last && !/\.[A-Za-z0-9]{1,8}$/.test(last);
}

/** B46 (owner request): a folder link opens the folder in Explorer / Finder, looked up from the
 *  session of the pane the link sits in. A failure is said in that pane, never swallowed. */
export async function openFolderFromLink(path: string, el: Element | null): Promise<void> {
  const { agentId, cwd } = contextOf(el);
  try {
    await invoke("open_folder_in_os", { path, agentId, cwd });
  } catch (err) {
    const tabId = paneTabIdOf(el);
    const sessionId = useTabsStore.getState().tabs.find((t) => t.tabId === tabId)?.session?.session_id;
    window.dispatchEvent(
      new CustomEvent("lc-system-msg", { detail: { sessionId, text: `⚠ The folder could not be opened: ${String(err)}` } }),
    );
  }
}

export function __resetPathLinkCacheForTests(): void {
  cache.clear();
}
