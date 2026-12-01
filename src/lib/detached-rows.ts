// mizar-running-list (his pick 2026-11-27: variant C, Working expanded): the sessions no pane of this
// window shows - kept in Claude Code's background or a session host ("in background"), or held by
// another program ("other window") - join the Inbox's own groups instead of two lists under the
// projects. Where each goes comes from Claude Code's own status (`claude agents --json`, B619):
// `blocked` (it waits for his answer: a question, a permission, input needed) lights in Came back to
// you; `working` is Working; `done` lights until he has looked (clicked it) and for 6 h at most;
// anything else is Seen. A row idle more than 6 h offers Close? (End for a background session).

import type { HostedSession, MachineSession } from "@/lib/tauri";
import { outsideSessions, unadoptedSessions } from "@/lib/background-sessions";

export type DetachedKind = "background" | "outside";

export interface DetachedRow {
  /** The session uuid: its Inbox marks and seen time are the session's, like a pane's (O0120). */
  key: string;
  uuid: string;
  kind: DetachedKind;
  cwd: string | null;
  title: string | null;
  /** The one vocabulary (Rust cc_status): working, needs-you, done, idle, ...; null = no witness. */
  state: string | null;
  /** Epoch ms of its last input or output; null = unknown (never counts as idle). */
  lastActivityMs: number | null;
  startedAt: number;
  host?: HostedSession;
  machine?: MachineSession;
}

/** A row quiet this long offers Close? (his words: an offer to close after some hours without movement); closeOfferAge applies it. */
const CLOSE_OFFER_MS = 6 * 3600_000;

export function detachedRows(
  hosted: readonly HostedSession[],
  machine: readonly MachineSession[],
  paneSessionIds: ReadonlySet<string>,
): DetachedRow[] {
  const bg = unadoptedSessions(hosted, paneSessionIds).map<DetachedRow>((h) => ({
    key: h.session_uuid,
    uuid: h.session_uuid,
    kind: "background",
    cwd: h.cwd,
    title: h.title ?? null,
    state: h.cc_state ?? null,
    lastActivityMs: h.last_activity_ms,
    startedAt: h.started_at,
    host: h,
  }));
  const out = outsideSessions(machine, paneSessionIds, hosted).map<DetachedRow>((m) => ({
    key: m.session_uuid,
    uuid: m.session_uuid,
    kind: "outside",
    cwd: m.cwd,
    title: m.title ?? m.name ?? null,
    state: m.state ?? (m.status === "busy" ? "working" : m.status === "idle" ? "idle" : null),
    lastActivityMs: null,
    startedAt: m.started_at,
    machine: m,
  }));
  return [...bg, ...out];
}

export const closeOfferAge = (quietMs: number | null | undefined): number | null => (quietMs != null && quietMs > CLOSE_OFFER_MS ? quietMs : null);
/** Idle long enough to offer Close? - only a row whose last activity is known and that is not working. */
export function offersClose(r: DetachedRow, now: number): boolean {
  return r.kind === "background" && r.state !== "working" && r.lastActivityMs !== null && closeOfferAge(now - r.lastActivityMs) !== null;
}
