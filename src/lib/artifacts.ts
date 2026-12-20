// B158 (owner 2026-10-13): a session's artifacts, from its transcript.
//
// The Rust side (`session_artifacts`) filters the transcript down to the Artifact tool's calls and
// their answers; this groups them for the pane: one entry per artifact URL, "Created or edited" when
// this session published or updated it, "Referenced" when it only read one. Pure, unit-tested on a
// fixture shaped like real records (lib/__tests__/artifacts.b158.test.ts).

import { compactAgo } from "./relative-time";

export interface ArtifactRecord {
  kind: "use" | "result";
  tool_use_id: string;
  timestamp?: string | null;
  input?: Record<string, unknown> | null;
  result?: Record<string, unknown> | null;
  text?: string | null;
  is_error?: boolean;
}

export interface SessionArtifactsPayload {
  records: ArtifactRecord[];
  plan?: string | null;
  plan_at?: string | null;
}

export type ArtifactGroup = "created" | "referenced";

export interface ArtifactEntry {
  url: string;
  title: string;
  /** The local page the session wrote (absolute, or relative to the session's folder); null = none. */
  localPath: string | null;
  group: ArtifactGroup;
  /** ms epoch of the newest call that touched it. */
  at: number;
  /** How many times this session published it. */
  publishes: number;
  /** B872: the earlier session it comes from; unset = the pane's own. */
  fromSession?: string;
}

/** B872: one other session of the same folder, as the Rust side lists them. */
export interface EarlierSessionPayload {
  session_id: string;
  records: ArtifactRecord[];
}

const URL_RE = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]+/;

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function baseName(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  return name.replace(/\.html?$/i, "");
}

/** Group the transcript's Artifact calls into one entry per artifact, newest first. */
export function parseArtifacts(records: ArtifactRecord[]): ArtifactEntry[] {
  const uses = new Map<string, ArtifactRecord>();
  for (const r of records) if (r.kind === "use") uses.set(r.tool_use_id, r);
  const byUrl = new Map<string, ArtifactEntry>();
  for (const r of records) {
    if (r.kind !== "result" || r.is_error) continue;
    const use = uses.get(r.tool_use_id);
    if (!use) continue;
    const input = use.input ?? {};
    const res = r.result ?? {};
    const action = str(input.action) ?? "publish";
    if (action !== "publish" && action !== "read") continue;
    // an asset upload goes INTO an artifact; it is not one
    if (input.asset === true) continue;
    const url = str(res.url) ?? str(input.url) ?? (r.text ? URL_RE.exec(r.text)?.[0] ?? null : null);
    if (!url || !URL_RE.test(url)) continue;
    const at = Date.parse(r.timestamp ?? use.timestamp ?? "") || 0;
    const created = action === "publish";
    const path = created ? str(res.path) ?? str(input.file_path) : str(res.path);
    const title = str(res.title) ?? str(input.title) ?? (path ? baseName(path) : null);
    const prev = byUrl.get(url);
    if (!prev) {
      byUrl.set(url, {
        url,
        title: title ?? url.split("/").pop()!,
        localPath: path,
        group: created ? "created" : "referenced",
        at,
        publishes: created ? 1 : 0,
      });
      continue;
    }
    // created wins over referenced; the newest call's title and page win
    if (created) prev.group = "created";
    if (created) prev.publishes += 1;
    if (at >= prev.at) {
      prev.at = at;
      if (title) prev.title = title;
      if (path) prev.localPath = path;
    } else {
      if (!prev.localPath && path) prev.localPath = path;
    }
  }
  return [...byUrl.values()].sort((a, b) => b.at - a.at);
}

/** B872: the folder's other sessions as one list, newest first: an artifact touched by several stands
 *  once, under its newest title; "created" in any of them wins. The local page is the newest one a
 *  session names, and `fromSession` is that session: the preview is admitted by its transcript. */
export function parseEarlier(sessions: EarlierSessionPayload[]): ArtifactEntry[] {
  const all = sessions
    .flatMap((s) => parseArtifacts(s.records).map((e) => ({ ...e, fromSession: s.session_id })))
    .sort((a, b) => b.at - a.at);
  const byUrl = new Map<string, ArtifactEntry>();
  for (const e of all) {
    const newest = byUrl.get(e.url);
    if (!newest) {
      byUrl.set(e.url, e);
      continue;
    }
    newest.publishes += e.publishes;
    if (e.group === "created") newest.group = "created";
    if (!newest.localPath && e.localPath) {
      newest.localPath = e.localPath;
      newest.fromSession = e.fromSession;
    }
  }
  return [...byUrl.values()];
}

export function groupArtifacts(entries: ArtifactEntry[]): { created: ArtifactEntry[]; referenced: ArtifactEntry[] } {
  return {
    created: entries.filter((e) => e.group === "created"),
    referenced: entries.filter((e) => e.group === "referenced"),
  };
}

/** The one the panel opens on: the newest this session made, else the newest it read. */
export function latestArtifact(entries: ArtifactEntry[]): ArtifactEntry | null {
  return entries.find((e) => e.group === "created") ?? entries[0] ?? null;
}

/** "3m ago", "2h ago" - the header's age (B236 F26: the one compact format, relative-time.ts). */
export function artifactAge(at: number, now: number): string {
  if (!at) return "";
  if (now - at < 60_000) return "just now";
  return compactAgo(now - at);
}
