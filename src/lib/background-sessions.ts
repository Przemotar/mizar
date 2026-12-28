// T1872 (owner s851 09:15, "isn't it a problem that these sessions hang around and never get closed?") — the
// sessions a session host keeps alive that no pane shows. Measured that morning: after a restart
// three hosts ran on (~300 MB each) and the launcher had no pane, no list and no way to end them.
// Pure, so every rule of the "Running in background" section is one line of test.

import type { AgentConfig, HostedSession, MachineSession } from "@/lib/tauri";
import type { Tab } from "@/stores/tabsStore";

/**
 * B552 (report 2026-11-19-1614: after X a session "lands in Running in background, twice I think"):
 * since B539 the pane goes at once and `claude stop` follows for seconds, so the list read at the
 * close still found the ending session alive and showed it until the next 15 s read. The sessions
 * a pane's close is ending are held here until their process is gone (tabsStore.closeTab).
 */
const endingSessions = new Set<string>();
export const BACKGROUND_CHANGED_EVENT = "lc-background-changed";

export function markEnding(sessionId: string): void {
  endingSessions.add(sessionId);
}

/** The close finished: the id is released and the list is told to read again. */
export function endingDone(sessionId: string): void {
  endingSessions.delete(sessionId);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(BACKGROUND_CHANGED_EVENT));
}

/**
 * B807 (a UX pass 3.12): a pane closed with Keep running left its session in no place for up
 * to ~2 s - the pane went at once, the background list named it only on a later read. The close
 * announces the session it kept, with what the pane knew of it, and the list shows that row at
 * once until its own read names the session (detachedSessionsStore).
 */
export const PANE_KEPT_EVENT = "lc-pane-kept";

export function announceKept(row: HostedSession): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<HostedSession>(PANE_KEPT_EVENT, { detail: row }));
}

/** I0032: the session ids this window's panes hold (live, resuming, watched); the sidebar's and the idle exit's one rule. */
export const paneSessionIds = (tabs: readonly Pick<Tab, "session" | "overrides" | "kind" | "watching">[]): string[] =>
  tabs.map((t) => t.session?.session_id ?? t.overrides?.resume_uuid ?? (t.kind === "watch" ? t.watching?.session_uuid : null) ?? "").filter(Boolean);

/** The hosted sessions no pane is bound to - what the section lists. An ended one is not "running",
 *  nor one a pane's close is ending (B552); one row per session. */
export function unadoptedSessions(
  hosted: readonly HostedSession[],
  paneSessionIds: ReadonlySet<string>,
  ending: ReadonlySet<string> = endingSessions,
): HostedSession[] {
  const seen = new Set<string>();
  return hosted
    .filter((h) => !h.exited && !paneSessionIds.has(h.session_uuid) && !ending.has(h.session_uuid))
    .sort((a, b) => a.started_at - b.started_at)
    .filter((h) => !seen.has(h.session_uuid) && !!seen.add(h.session_uuid));
}

/** I0020: a folder path to compare (forward slashes, no trailing slash, case-folded). */
export const normPath = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/**
 * The project a session's folder belongs to: the agent whose folder IS the cwd, else the one whose
 * (possibly repo-relative) folder the cwd ends with - the longest match wins. `null` = no project
 * in the sidebar has this folder; the session can still be ended, not opened.
 */
export function agentForCwd<A extends Pick<AgentConfig, "id" | "label" | "working_dir">>(
  agents: readonly A[],
  cwd: string | null,
): A | null {
  if (!cwd) return null;
  const c = normPath(cwd);
  let best: A | null = null;
  let bestLen = -1;
  for (const a of agents) {
    const w = normPath(a.working_dir ?? "");
    if (!w) continue;
    const hit = c === w || c.endsWith(`/${w.replace(/^\.\//, "")}`);
    if (hit && w.length > bestLen) {
      best = a;
      bestLen = w.length;
    }
  }
  return best;
}

/**
 * B459: what the "Elsewhere on this machine" section lists: the machine's sessions minus the ones a
 * pane shows and the ones a host of this launcher keeps (by session, and by process: a `/clear`
 * gives a hosted claude a new session id).
 */
export function outsideSessions(
  machine: readonly MachineSession[],
  paneSessionIds: ReadonlySet<string>,
  hosted: readonly HostedSession[],
): MachineSession[] {
  const hostedIds = new Set(hosted.map((h) => h.session_uuid));
  const hostedPids = new Set(hosted.map((h) => h.claude_pid));
  return machine.filter(
    (m) => !paneSessionIds.has(m.session_uuid) && !hostedIds.has(m.session_uuid) && !hostedPids.has(m.pid),
  );
}

/**
 * B459: the project of a session that may run in one of its worktrees: `agentForCwd` on the folder,
 * then on the checkout that holds `.claude/worktrees/<name>` (a subfolder of the worktree maps to
 * the same subfolder of the checkout).
 */
export function agentForSessionCwd<A extends Pick<AgentConfig, "id" | "label" | "working_dir">>(
  agents: readonly A[],
  cwd: string | null,
): A | null {
  const direct = agentForCwd(agents, cwd);
  if (direct || !cwd) return direct;
  return agentForCwd(agents, cwd.replace(/[\\/]\.claude[\\/]worktrees[\\/][^\\/]+/, ""));
}

/** B934: what a session's project is muted by: its project's id, or its folder where no project holds it. */
export const muteKeyOf = (agents: readonly Pick<AgentConfig, "id" | "label" | "working_dir">[], cwd: string | null): string =>
  agentForSessionCwd(agents, cwd)?.id ?? `folder:${normPath(cwd ?? "")}`;

/** B459: Claude Code keeps this session in its own background: a resume attaches, nothing is ended. */
export const inCcBackground = (m: Pick<MachineSession, "kind">) => m.kind === "bg" || m.kind === "background";

/** The folder's last segment, for a session no project claims. */
/** B659 (his screenshots 2026-11-26: a session in a folder of his could not be opened and
 *  was missing from Recent): the folders sessions run in that no project in the sidebar holds, once
 *  each (compared as agentForCwd compares), in the order given. */
export function foldersOutsideProjects<A extends Pick<AgentConfig, "id" | "label" | "working_dir">>(
  agents: readonly A[],
  cwds: readonly (string | null)[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const cwd of cwds) {
    if (!cwd || agentForCwd(agents, cwd)) continue;
    const key = normPath(cwd);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cwd);
  }
  return out;
}

export function folderName(cwd: string | null): string {
  if (!cwd) return "unknown folder";
  const parts = cwd.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || cwd;
}

/** "3 h 12 min" / "4 min" / "just now" - how long the session has been running. */
export function formatAge(startedAtMs: number, nowMs: number): string {
  if (!Number.isFinite(startedAtMs) || startedAtMs <= 0) return "age unknown";
  const min = Math.floor((nowMs - startedAtMs) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ${min % 60} min`;
  return `${Math.floor(h / 24)} d`;
}

/**
 * B378 (owner 2026-10-26, "as you recommend"): a background session with no input and no output for
 * this many hours gets `/exit` typed into it, the way a person would end it - never killed; a pin
 * keeps one alive. Per launcher identity (this window's storage); 0 = off. Default 4 h since the owner's
 * pick 2026-11-30 (O0145: idle background sessions held ~2.8 GB for 6 panes on 28.11; was 24 h).
 */
export const IDLE_EXIT_KEY = "lc.bgIdleExitHours";
export const IDLE_PINS_KEY = "lc.bgIdlePins";
export const IDLE_EXIT_DEFAULT_HOURS = 4;
export const IDLE_EXIT_CHOICES = [0, 4, 8, 24, 72] as const;
/** How long a session that refused the `/exit` (its screen was not an idle, empty prompt) waits for the next try. */
export const IDLE_EXIT_RETRY_MS = 30 * 60_000;

export function readIdleExitHours(): number {
  try {
    const raw = window.localStorage.getItem(IDLE_EXIT_KEY);
    const n = raw === null ? IDLE_EXIT_DEFAULT_HOURS : Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : IDLE_EXIT_DEFAULT_HOURS;
  } catch {
    return IDLE_EXIT_DEFAULT_HOURS;
  }
}

export function writeIdleExitHours(hours: number): void {
  try {
    window.localStorage.setItem(IDLE_EXIT_KEY, String(hours));
    window.dispatchEvent(new CustomEvent("lc-pref-changed", { detail: { key: "bgIdleExit", value: hours } }));
  } catch {
    /* private mode: the default stands */
  }
}

export function readIdlePins(): Set<string> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(IDLE_PINS_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function writeIdlePins(pins: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(IDLE_PINS_KEY, JSON.stringify([...pins]));
  } catch {
    /* silent */
  }
}

/** B378: is this session due for its `/exit`? The backend's `idle_exit_due`, mirrored. Pure. */
export function idleExitDue(lastActivityMs: number | null | undefined, nowMs: number, idleHours: number, pinned: boolean): boolean {
  if (pinned || idleHours <= 0 || lastActivityMs == null || !Number.isFinite(lastActivityMs)) return false;
  return nowMs - lastActivityMs >= idleHours * 3_600_000;
}

/**
 * B619 + B620 (one status source): what a session is doing, in the words both sidebar lists show.
 * `state` comes from Rust `cc_status` (`claude agents --json` first, Claude Code's registry as the
 * fallback, its busy / shell already read as working): working, needs-you (blocked: a question, a
 * permission or a reply it waits for), done, idle, stopped, failed.
 */
export function stateWord(state: string | null | undefined): string | null {
  return state === "needs-you" ? "needs you" : state || null;
}


