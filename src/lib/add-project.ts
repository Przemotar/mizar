// B144 (owner 2026-10-13, variant B): the pure half of the Add project dialog. One field takes a
// folder, a GitHub URL or owner/name; the list below shows the account's repositories and the
// folders on this machine, matched by git origin so nothing is cloned twice.
//
// `classifyField` is the twin of `classify_field` in src-tauri/src/github_clone/parse.rs; both read
// `__tests__/github-field-cases.json`, so the button label and the clone the backend runs agree.

import type { GhRepo, LocalClones, LocalFolder } from "./tauri";
import { compactAge } from "./relative-time";

export type FieldKind =
  | { kind: "empty" }
  | { kind: "path"; path: string }
  /** `slug` keeps the case as typed, without `.git`. */
  | { kind: "repo"; owner: string; name: string; slug: string }
  | { kind: "filter"; text: string };

function isAbsolutePath(s: string): boolean {
  return (
    s.startsWith("/") ||
    s === "~" ||
    s.startsWith("~/") ||
    s.startsWith("~\\") ||
    s.startsWith("\\\\") ||
    /^[A-Za-z]:[\\/]/.test(s)
  );
}

const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

function ownerName(owner: string, rawName: string): { owner: string; name: string } | null {
  const name = rawName.endsWith(".git") ? rawName.slice(0, -4) : rawName;
  if (!OWNER.test(owner) || !NAME.test(name) || name === "." || name === "..") return null;
  return { owner, name };
}

function stripPrefixCi(s: string, prefix: string): string | null {
  return s.slice(0, prefix.length).toLowerCase() === prefix ? s.slice(prefix.length) : null;
}

/** owner/name of a GitHub URL in any form git or a browser uses; null for anything else. */
export function parseGithubUrl(input: string): { owner: string; name: string } | null {
  const s = input.trim();
  if (!s || /\s/.test(s)) return null;
  let path = stripPrefixCi(s, "git@github.com:");
  if (path === null) {
    let t = s;
    for (const scheme of ["https://", "http://", "ssh://", "git+ssh://", "git://"]) {
      const rest = stripPrefixCi(t, scheme);
      if (rest !== null) {
        t = rest;
        break;
      }
    }
    const slash = t.indexOf("/");
    if (slash < 0) return null;
    const authority = t.slice(0, slash);
    const host = (authority.split("@").pop() ?? "").split(":")[0].toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") return null;
    path = t.slice(slash + 1);
  }
  const parts = path.split(/[?#]/)[0].split("/").filter(Boolean);
  if (parts.length < 2) return null;
  return ownerName(parts[0], parts[1]);
}

function parseSlug(s: string): { owner: string; name: string } | null {
  const parts = s.split("/");
  if (parts.length !== 2) return null;
  return ownerName(parts[0], parts[1]);
}

export function classifyField(input: string): FieldKind {
  const s = input.trim();
  if (!s) return { kind: "empty" };
  if (isAbsolutePath(s)) return { kind: "path", path: s };
  const repo = parseGithubUrl(s) ?? parseSlug(s);
  if (repo) return { kind: "repo", ...repo, slug: `${repo.owner}/${repo.name}` };
  return { kind: "filter", text: s };
}

/** What the list is filtered by: the text, a repository's owner/name, or nothing (a path). */
export function filterTextOf(field: FieldKind): string {
  if (field.kind === "filter") return field.text;
  if (field.kind === "repo") return field.slug.toLowerCase();
  return "";
}

// ---- rows -----------------------------------------------------------------------------------------

export type RepoMatch =
  | { kind: "project"; id: string; label: string; dir: string }
  | { kind: "folder"; path: string };

export interface RepoRow {
  type: "repo";
  key: string;
  repo: GhRepo;
  /** lowercase owner/name */
  slug: string;
  match: RepoMatch | null;
}

export interface FolderRow {
  type: "folder";
  key: string;
  folder: LocalFolder;
}

export type Row = RepoRow | FolderRow;

function basename(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

/** The project or root folder whose origin is `slug` (lowercase), a project first. */
export function matchOrigin(slug: string, local: LocalClones | null): RepoMatch | null {
  if (!local) return null;
  const p = local.projects.find((x) => x.origin === slug);
  if (p) return { kind: "project", id: p.id, label: p.label, dir: p.dir };
  const f = local.folders.find((x) => x.origin === slug);
  if (f) return { kind: "folder", path: f.path };
  return null;
}

/** The GitHub group: filtered, push order kept, matched rows last (never hidden). */
export function buildRepoRows(repos: GhRepo[] | null, local: LocalClones | null, filter: string): RepoRow[] {
  if (!repos) return [];
  const q = filter.trim().toLowerCase();
  const rows: RepoRow[] = repos.map((repo) => {
    const slug = repo.nameWithOwner.toLowerCase();
    return { type: "repo", key: `gh:${slug}`, repo, slug, match: matchOrigin(slug, local) };
  });
  const hit = (r: RepoRow) => {
    if (!q) return true;
    const hay = [
      r.repo.nameWithOwner,
      r.repo.description ?? "",
      r.match?.kind === "project" ? `${r.match.label} ${basename(r.match.dir)}` : "",
      r.match?.kind === "folder" ? basename(r.match.path) : "",
    ]
      .join("\n")
      .toLowerCase();
    return hay.includes(q);
  };
  const shown = rows.filter(hit);
  return [...shown.filter((r) => !r.match), ...shown.filter((r) => r.match)];
}

/** "Folders on this Mac": filtered; a folder already shown as a matched repository is left out. */
export function buildFolderRows(local: LocalClones | null, repos: GhRepo[] | null, filter: string): FolderRow[] {
  if (!local) return [];
  const q = filter.trim().toLowerCase();
  const listed = new Set((repos ?? []).map((r) => r.nameWithOwner.toLowerCase()));
  return local.folders
    .filter((f) => !(f.origin && listed.has(f.origin)))
    // by the folder's NAME: every path shares the home and root folders, which would match everything
    .filter((f) => !q || f.name.toLowerCase().includes(q))
    .map((folder) => ({ type: "folder", key: `dir:${folder.path}`, folder }));
}

// ---- what the button does -------------------------------------------------------------------------

export type Target =
  | { kind: "path"; path: string }
  | { kind: "clone"; slug: string; name: string }
  | { kind: "open"; id: string; label: string }
  | { kind: "add-folder"; path: string; name: string };

function fromMatch(m: RepoMatch): Target {
  return m.kind === "project"
    ? { kind: "open", id: m.id, label: m.label }
    : { kind: "add-folder", path: m.path, name: basename(m.path) };
}

/** One spelling of a folder for comparing: `~` expanded, no trailing separator, and case-folded
 *  for a Windows path (its file system ignores case). */
export function samePath(a: string, b: string, home: string | null): boolean {
  const norm = (p: string) => {
    let x = home && (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) ? home + p.slice(1) : p;
    x = x.replace(/[\\/]+$/, "");
    return /^[A-Za-z]:[\\/]/.test(x) || x.startsWith("\\\\") ? x.replace(/\//g, "\\").toLowerCase() : x;
  };
  return norm(a) === norm(b);
}

/** What Enter / the button does: a typed path, the selected row, or a typed repository. */
export function targetOf(field: FieldKind, selected: Row | null, local: LocalClones | null): Target | null {
  if (field.kind === "path") {
    // a folder that is already a project opens it rather than adding it twice
    const p = local?.projects.find((x) => samePath(x.dir, field.path, local.home));
    return p ? { kind: "open", id: p.id, label: p.label } : { kind: "path", path: field.path };
  }
  if (selected?.type === "folder") {
    return { kind: "add-folder", path: selected.folder.path, name: selected.folder.name };
  }
  if (selected?.type === "repo") {
    if (selected.match) return fromMatch(selected.match);
    const name = selected.repo.nameWithOwner.split("/")[1] ?? selected.repo.nameWithOwner;
    return { kind: "clone", slug: selected.repo.nameWithOwner, name };
  }
  if (field.kind === "repo") {
    const m = matchOrigin(field.slug.toLowerCase(), local);
    return m ? fromMatch(m) : { kind: "clone", slug: field.slug, name: field.name };
  }
  return null;
}

export function primaryLabel(target: Target | null): string {
  if (target?.kind === "clone") return "Clone and add";
  if (target?.kind === "open") return "Open";
  return "Add";
}

// ---- labels ---------------------------------------------------------------------------------------

export function pushedAgo(iso: string | null, now: number = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "never pushed";
  const min = Math.max(0, Math.floor((now - t) / 60_000));
  if (min < 1) return "pushed just now";
  // B236 (F26): the one compact format for the first week ("pushed 19m ago", "pushed 3d ago")
  const d = Math.floor(min / 1440);
  if (d < 7) return `pushed ${compactAge(now - t)} ago`;
  if (d < 14) return "pushed last week";
  if (d < 30) return `pushed ${Math.floor(d / 7)} weeks ago`;
  if (d < 60) return "pushed last month";
  if (d < 365) return `pushed ${Math.floor(d / 30)} months ago`;
  if (d < 730) return "pushed last year";
  return `pushed ${Math.floor(d / 365)} years ago`;
}

/** `<home>/x` -> `~/x` (and `<home>\x` -> `~\x` on Windows); anything outside the home folder as is. */
export function tildify(path: string, home: string | null): string {
  if (!home) return path;
  const h = home.replace(/[\\/]+$/, "");
  if (path === h) return "~";
  for (const sep of ["/", "\\"]) {
    if (path.startsWith(h + sep)) return `~${sep}${path.slice(h.length + 1)}`;
  }
  return path;
}

export interface CloneProgress {
  phase: string;
  percent: number | null;
  size: string | null;
  speed: string | null;
}

/** "Receiving objects 64% · 12.40 MiB" */
export function progressLabel(p: CloneProgress | null): string {
  if (!p) return "Starting…";
  const head = p.percent == null ? p.phase : `${p.phase} ${p.percent}%`;
  return p.size ? `${head} · ${p.size}` : head;
}

/** The short fix shown under a failed clone. `signedIn`: gh is signed in (then an auth failure is
 *  not fixed by signing in - the account cannot read the repository, or it does not exist). */
/** "Folders on this Mac" says Mac only on a Mac. */
export function foldersHeading(mac: boolean): string {
  return mac ? "Folders on this Mac" : "Folders on this computer";
}

/** The not-installed row copies a command on macOS / Windows and a link on Linux. */
export function installCopyLabel(install: string): string {
  return /^https?:\/\//.test(install) ? "Copy link" : "Copy command";
}

export function cloneFix(reason: "auth" | "network" | "other", signedIn?: { login: string | null }): string {
  if (reason === "auth" && signedIn) {
    const who = signedIn.login ? ` (${signedIn.login})` : "";
    return `GitHub refused the signed-in account${who} for this repository. Check the name and that this account can read it, then Retry.`;
  }
  if (reason === "auth") return "Sign in to GitHub";
  if (reason === "network") return "Check the connection, then Retry";
  return "";
}
