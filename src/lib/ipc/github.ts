// B144 - IPC wrappers for "Add project" from GitHub (src-tauri/src/github_clone.rs). Import them
// from `@/lib/tauri`, the barrel that tests mock, not from this file.

import { Channel, invoke } from "@tauri-apps/api/core";

/** `gh_state`: is the GitHub CLI installed and signed in. */
export type GhState =
  | { state: "missing"; install: string }
  | { state: "signed_out" }
  | { state: "signed_in"; login: string | null };

/** One repository the signed-in account can list (gh's own JSON names). */
export interface GhRepo {
  nameWithOwner: string;
  description: string | null;
  isPrivate: boolean;
  pushedAt: string | null;
  url: string | null;
}

export interface ProjectOrigin {
  id: string;
  label: string;
  dir: string;
  /** `owner/name`, lowercase; null when it is not a GitHub clone. */
  origin: string | null;
}

export interface LocalFolder {
  path: string;
  name: string;
  origin: string | null;
}

export interface LocalClones {
  /** Where a clone goes (`<clone_root>/<name>`). */
  clone_root: string | null;
  home: string | null;
  projects: ProjectOrigin[];
  /** Root subfolders with a .git or a CLAUDE.md that are not projects yet. */
  folders: LocalFolder[];
}

export interface ClonePlan {
  path: string;
  /** That folder is already a clone of this repository: add it, do not clone. */
  already_cloned: boolean;
}

export type CloneEvent =
  | { kind: "started"; path: string }
  | { kind: "progress"; phase: string; percent: number | null; size: string | null; speed: string | null };

export type CloneOutcome =
  | { kind: "done"; path: string; name: string }
  | { kind: "already_cloned"; path: string }
  | { kind: "cancelled" }
  | { kind: "failed"; reason: "auth" | "network" | "other"; message: string };

/** `url`: the page to enter the code on - the app opens it (gh does not when its output is a pipe). */
export type LoginEvent = { kind: "code"; code: string; url: string } | { kind: "setting_up_git" };

export function ghState(): Promise<GhState> {
  return invoke<GhState>("gh_state");
}

/** The dialog closed: stop the gh / git queries it was still waiting on. */
export function ghQueriesStop(): Promise<number> {
  return invoke<number>("gh_queries_stop");
}

export function ghRepos(): Promise<GhRepo[]> {
  return invoke<GhRepo[]>("gh_repos");
}

export function localClones(rootOverride: string | null): Promise<LocalClones> {
  return invoke<LocalClones>("local_clones", { rootOverride });
}

export function clonePlan(repo: string, parent: string | null, rootOverride: string | null): Promise<ClonePlan> {
  return invoke<ClonePlan>("clone_plan", { repo, parent, rootOverride });
}

export function cloneRepo(
  id: string,
  repo: string,
  parent: string | null,
  rootOverride: string | null,
  onEvent: (ev: CloneEvent) => void,
): Promise<CloneOutcome> {
  const channel = new Channel<CloneEvent>();
  channel.onmessage = onEvent;
  return invoke<CloneOutcome>("clone_repo", { id, repo, parent, rootOverride, onEvent: channel });
}

export function cloneCancel(id: string): Promise<boolean> {
  return invoke<boolean>("clone_cancel", { id });
}

/** gh's browser sign-in; resolves to the state after it (signed in, normally). */
export function ghLogin(onEvent: (ev: LoginEvent) => void): Promise<GhState> {
  const channel = new Channel<LoginEvent>();
  channel.onmessage = onEvent;
  return invoke<GhState>("gh_login", { onEvent: channel });
}

export function ghLoginCancel(): Promise<boolean> {
  return invoke<boolean>("gh_login_cancel");
}
