// IPC wrappers - files: tree, reads, previews, writes, opening in the OS. Split out of `lib/tauri.ts` (B83); import them from
// `@/lib/tauri`, the barrel that tests mock, not from this file.

import { invoke } from "@tauri-apps/api/core";

/** s837 point 6: does this path exist NOW? The predicate behind the word "Deleted". */
export async function pathExists(path: string, cwd?: string | null): Promise<boolean> {
  return invoke<boolean>("path_exists", { path, cwd: cwd ?? null });
}

export interface TreeNode {
  name: string;
  path: string;
  is_dir: boolean;
  has_children: boolean;
  children?: TreeNode[];
}

export async function readFileTree(agentId: string, subPath?: string): Promise<TreeNode> {
  return invoke<TreeNode>("read_file_tree", { agentId, subPath: subPath ?? null });
}

export async function listFiles(agentId: string): Promise<string[]> {
  return invoke<string[]>("list_files", { agentId });
}

export async function readFile(agentId: string, subPath: string): Promise<string> {
  return invoke<string>("read_file", { agentId, subPath });
}

/** What a preview read answers with — the bytes AND the root they came from (T1746 item 15). */
export interface FilePreviewPayload {
  contents: string;
  /** the absolute file that was actually read */
  path: string;
  /** "session cwd" / "agent root" / "repo root" / "launcher cwd" / "absolute path" */
  root: string;
  /** B36: set for a non-text file (`contents` is then empty). `mime` null = unknown type. */
  binary?: { size: number; mime: string | null } | null;
}

/** An image file as base64 + its MIME type (T1746 item 9). */
/** T1848 - hand an absolute file to the OS default app for its type. Rejects with a readable reason. */
export async function openInDefaultApp(path: string): Promise<void> {
  return invoke("open_in_default_app", { path });
}

/** B392 - show an absolute file in Explorer / Finder, selected. Rejects with a readable reason. */
export async function revealInFileManager(path: string): Promise<void> {
  return invoke("reveal_in_file_manager", { path });
}

/** Open an http(s) / mailto link in the user's default browser (a webview `<a target=_blank>` goes nowhere in Tauri). */
export async function openUrl(url: string): Promise<void> {
  return invoke("open_url", { url });
}

export interface ImagePayload {
  mime: string;
  data: string;
  path: string;
  root: string;
}

// T569 #3 session 226: read-only preview that resolves absolute paths + files OUTSIDE the
// agent root. T1746 item 15 (s832): `cwd` is the SESSION's working directory and is tried
// FIRST — a relative path written by an agent running in a worktree means that worktree,
// and resolving it against the agent registry's dir answered "file not found" for a file
// one directory away.
export async function readFilePreview(
  path: string,
  agentId?: string,
  cwd?: string | null,
): Promise<FilePreviewPayload> {
  return invoke<FilePreviewPayload>("read_file_preview", {
    path,
    agentId: agentId ?? null,
    cwd: cwd ?? null,
  });
}

/** T1746 item 9: image bytes for the drawer's `<img>` branch and the inline thumbnails. */
export async function readFileBase64(
  path: string,
  agentId?: string,
  cwd?: string | null,
): Promise<ImagePayload> {
  return invoke<ImagePayload>("read_file_base64", {
    path,
    agentId: agentId ?? null,
    cwd: cwd ?? null,
  });
}

/** Mirrors `FileTail` in `src-tauri/src/files.rs`. */
export interface FileTailPayload {
  text: string;
  size: number;
  truncated: boolean;
}

/** B6: the last `maxBytes` (capped at 256 KB by the backend) of an absolute path. */
export async function readFileTail(path: string, maxBytes?: number): Promise<FileTailPayload> {
  return invoke<FileTailPayload>("read_file_tail", { path, maxBytes: maxBytes ?? null });
}

/** B901: with `expected` (the text the editor started from) a file that holds something else by now is
 *  not written; the call rejects with CHANGED_ON_DISK. */
export async function writeFile(agentId: string, subPath: string, contents: string, expected?: string): Promise<void> {
  return invoke("write_file", { agentId, subPath, contents, expected: expected ?? null });
}
export const CHANGED_ON_DISK = "changed-on-disk";

/** B903: clear the pasted pictures, dropped files and saved screens a week old; `inUse` stay. */
export async function pruneLeftFiles(inUse: string[]): Promise<void> {
  return invoke("prune_left_files", { inUse });
}

/** B772: copy a dropped file's bytes into Mizar's drops folder; resolves to the copy's path. */
export async function stageDroppedFile(bytes: Uint8Array, name: string): Promise<string> {
  return invoke<string>("stage_dropped_file", bytes, { headers: { "x-file-name": encodeURIComponent(name) } });
}
