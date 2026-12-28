// IPC wrappers - live sessions: spawn, write, PTY, liveness, search, background sessions, the stream. Split out of `lib/tauri.ts` (B83); import them from
// `@/lib/tauri`, the barrel that tests mock, not from this file.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface SessionInfo {
  session_id: string;
  agent_id: string;
  working_dir: string;
  spawned_at: string;
  /** s792: the model this spawn actually resolved, or null when `claude` used its own default.
   *  Carried on the RETURN VALUE because the `system/init` event that used to feed the welcome
   *  banner is emitted before the frontend can possibly be subscribed - see the Rust struct. */
  model?: string | null;
  /** s850: the permission value the spawn actually resolved (this launch's choice; empty = no
   *  flag, Claude Code's settings apply) - what became `--dangerously-skip-permissions` /
   *  `--permission-mode`. */
  permission?: string | null;
  /** B101: the `--effort` the spawn passed - this launch's choice, or on a resume the level the
   *  session last answered at (Claude Code does not restore it). Null = no flag. */
  effort?: string | null;
  /** B433: the session started with `--remote-control` (the header's "remote" mark). */
  remote_control?: boolean;
  /** B492: when the Claude Code process behind the pane started (a host re-attach: the host's
   *  start); null / absent = unknown (joined a running process, an adopted tab) - no cutoff. */
  process_started_at?: string | null;
  /** B518: the session keeps running without its pane (Claude Code's background or a session host). */
  keepable?: boolean;
}

export type SessionEvent =
  | { type: "data"; chunk: string; seq?: number } // seq: T1371 replay dedup
  | { type: "end" }
  | { type: "error"; message: string };

// T1371 late-joiner replay: raw PTY output since spawn (capped ring) + seq of the last chunk
// included. Consumer contract: subscribe first (queue events), write `data`, then flush the
// queue skipping data-events with `seq <= last_seq`.
export interface SessionBacklog {
  data: string;
  last_seq: number;
  /** B252: the PTY's size now (absent on -p and from an older backend). */
  cols?: number | null;
  rows?: number | null;
}

/** B252: the size a replaying buffer must take before it writes the backlog, or null to keep its own. */
export function backlogSize(b: SessionBacklog, current: { cols: number; rows: number }): { cols: number; rows: number } | null {
  const { cols, rows } = b;
  if (!cols || !rows) return null;
  if (cols === current.cols && rows === current.rows) return null;
  return { cols, rows };
}

export async function readSessionBacklog(sessionId: string): Promise<SessionBacklog> {
  return invoke<SessionBacklog>("read_session_backlog", { sessionId });
}

export interface SessionOverrides {
  /** B793: the UI's own mark (the backend ignores it): a restored session with no transcript on disk -
   *  it never got a message - so its pane loads no history (there is none to load, and the miss is no
   *  lost file). */
  no_history?: boolean;
  permission?: string;
  effort?: string;
  model?: string;
  /** T637 — `--fallback-model` for this launch (resilience). Omitted → none. */
  fallback_model?: string;
  /** T328 session 119 polish iter 3b: when set, spawn_session passes `--resume <uuid>`
   *  instead of `--session-id <new>`. Restores past session from claude jsonl logs. */
  resume_uuid?: string;
  /** Session 122 split-button design: when set, spawn_session uses this absolute path
   *  as the cwd instead of the resolved agent.working_dir. Used for a worktree spawn (the ⎇ click). */
  working_dir_override?: string;
  /** T480 session 194: custom system prompt file (path). When set, the backend adds
   *  `--system-prompt-file <resolved-path>`. Relative paths are resolved against
   *  the repo root. Comes from LaunchOptionsToggle (the CSP chip + popover). */
  system_prompt_file?: string;
  /** T1902: "append" = `--append-system-prompt-file` instead. Absent = replace. */
  system_prompt_mode?: string;
  /** T1411 (s702): one-shot override of the backend's live-session guard, set only after the
   *  operator confirms the occupying session is dead. ABSENT = guarded (fail-safe). Deliberately
   *  NOT kept in the tab's stored overrides — the guard re-arms on the next spawn, so a stale
   *  flag can never silently wave a future spawn into an occupied checkout. */
  allow_occupied?: boolean;
}

/** L12 point 3 — is this session id already held by a live process on this machine? `kind`:
 *  `tmux` (attachable) · `host` (a live Windows session host: the resume attaches to it, T1819)
 *  · `background` (Claude Code runs it in its own background: the resume attaches, B49)
 *  · `process` (a live claude pid) · `none` · `unknown` (could not look — T1823:
 *  it asks, never reads as none). Never refuses anything by itself; the resume click asks the
 *  operator (owner ruling s843 20:09: never a silent takeover). */
export interface SessionLiveness {
  live: boolean;
  kind: "background" | "tmux" | "host" | "process" | "none" | "unknown";
  detail: string;
  pid: number | null;
  tmux_socket: string | null;
  tmux_session: string | null;
}

/** B610: follow the transcript of a session another window holds, on the pane's own stream. */
export async function followShared(workingDir: string, uuid: string): Promise<void> {
  return invoke("follow_shared", { workingDir, uuid });
}

/** B610: stop that (take back, the pane closed); nothing to stop is fine. */
export async function unfollowShared(uuid: string): Promise<void> {
  return invoke("unfollow_shared", { uuid });
}

export async function probeSessionLiveness(uuid: string): Promise<SessionLiveness> {
  return invoke<SessionLiveness>("probe_session_liveness", { uuid });
}

/** Open a terminal attached to that tmux session (no new claude process). Resolves with the
 *  command line used, so a host with no GUI terminal still learns what to type. */
export async function attachTmuxSession(socket: string, session: string): Promise<string> {
  return invoke<string>("attach_tmux_session", { socket, session });
}

/** B909: open the session in the user's own terminal (`claude attach`; the pane then follows it, B610).
 *  `false`: Claude Code does not run it in its background, so no terminal can attach to it. */
export async function openSessionInTerminal(uuid: string, workingDir: string): Promise<boolean> {
  return invoke<boolean>("open_session_in_terminal", { uuid, workingDir });
}

/** T350 session 123: cross-pane search hit (Ctrl+Shift+F). */
export interface SearchHit {
  agent_id: string;
  uuid: string;
  working_dir: string;
  /** Unix epoch seconds. */
  mtime: number;
  line_no: number;
  role: string;
  /** Snippet with `<<match>>` highlight markers. */
  snippet: string;
}

/** Cross-pane search over the session history (a linear scan of the last 30 days).
 *  Per-session 5 hits, total cap 100. Case-insensitive substring match. */
export async function searchSessions(
  query: string,
  agentFilter?: string | null,
): Promise<SearchHit[]> {
  return invoke<SearchHit[]>("search_sessions", { query, agentFilter: agentFilter ?? null });
}

/** T302b session 123: emit an OS notification (Windows toast / macOS banner).
 *  The frontend keeps a 30s per-pane cooldown; the OS handles its own deduplication. */
/** T1371: enumerate live sessions from the backend registry (id+agent+cwd+state). */
export interface ActiveSession {
  session_id: string;
  agent_id: string;
  working_dir: string;
  state: string;
  spawned_at: string;
  /** B492: see `SessionInfo.process_started_at`. */
  process_started_at?: string | null;
  /** B433: in Remote Control (started with it, or joined from the pane's menu). */
  remote_control?: boolean;
}

export async function listActiveSessions(): Promise<ActiveSession[]> {
  return invoke<ActiveSession[]>("list_active_sessions");
}

/** A desktop toast. `tabId` (T1850): on Windows a click on the toast raises the launcher and
 *  emits `lc-toast-activated` with this tab id. */
export async function notifyPaneReady(
  title: string,
  body: string,
  tabId?: string | null,
  /** B433: the session under the title (macOS subtitle, the Windows toast's last line). */
  subtitle?: string | null,
  /** B455: the one project it is about: its "Quiet <project> for 1 h" button (Windows). */
  project?: { id: string; name: string } | null,
  /** B629: group under the project in the Notification Center; keep a "needs you" toast on screen. */
  how?: { group: boolean; keep: boolean },
): Promise<void> {
  return invoke<void>("notify_pane_ready", {
    title,
    body,
    tabId: tabId ?? null,
    subtitle: subtitle ?? null,
    project: project ?? null,
    how: how ?? null,
  });
}

/** B629: take a pane's notifications back out of the Notification Center (the pane was opened). */
export async function clearPaneToasts(tabId: string): Promise<void> {
  return invoke<void>("clear_pane_toasts", { tabId });
}

/** Does macOS show Mizar's banners? Null on a system that does not ask. "off" is macOS's to turn on. */
export async function bannerPermission(): Promise<"on" | "off" | "unasked" | null> {
  return invoke("banner_permission");
}

export async function openBannerSettings(): Promise<void> {
  return invoke<void>("open_banner_settings");
}

export async function spawnSession(
  agentId: string,
  overrides?: SessionOverrides,
): Promise<SessionInfo> {
  return invoke<SessionInfo>("spawn_session", { agentId, overrides: overrides ?? null });
}

/** B938: who wrote to a session last ("send", an automatic write's reason, "terminal"): what a line left
 *  in Claude Code's input is traced to. */
const lastWrites = new Map<string, { who: string; at: number }>();
export const lastWrite = (sessionId: string) => lastWrites.get(sessionId);

/** The last messages written to a session, oldest first: the whole of what the screen may show in part. */
const sent = new Map<string, string[]>();
export const recentlySent = (sessionId: string): string[] => sent.get(sessionId) ?? [];

let onSend: (sessionId: string) => void = () => {};
/** B938: `run` is called right before every message, whoever sends it. One owner: `stores/heldLineStore`. */
export function beforeEverySend(run: (sessionId: string) => void): void {
  onSend = run;
}

/** s841 point 8: a send is no longer a decision. There is no readiness gate to force past, so
 *  there is no `force` flag either - the text goes to the PTY, and the only failure left is
 *  physical (no PTY for this session). */
export async function writeSession(sessionId: string, data: string): Promise<void> {
  onSend(sessionId);
  lastWrites.set(sessionId, { who: "send", at: Date.now() });
  sent.set(sessionId, [...recentlySent(sessionId).slice(-9), data]);
  return invoke("write_session", { sessionId, data });
}

/** T1488: the terminal answering the application's own capability queries (DA / DSR / DECRQM /
 *  kitty) — NOT operator input. These bypass the boot-readiness guard and are written raw: no
 *  bracketed-paste wrap, no trailing CR. Measured (live boot, HR_RAW_TRACE): claude asks for the
 *  cursor position at 20ms but only enables bracketed paste at 739ms, so routing these through the
 *  submit path meant the early reply was refused and later ones were submitted as if typed. */
/** SEC F (security review 27.11, D0028): this pane's session shows a question or a permission
 *  prompt (true) or no longer does (false); Rust refuses text from outside while any pane says so. */
export async function setSessionAsking(sessionId: string, pane: string, asking: boolean): Promise<void> {
  return invoke("set_session_asking", { sessionId, pane, asking });
}

export async function writeSessionProtocol(sessionId: string, data: string): Promise<void> {
  return invoke("write_session", { sessionId, data, protocol: true });
}

/** T611: send raw keystrokes to a PTY session (off-`-p`) — drives interactive TUI
 *  menus (AskUserQuestion) via number-key selection + Enter. Errors on `-p`.
 *
 *  s836 point 13: `reason` marks an AUTOMATIC write (anything the operator did not type himself)
 *  and is logged (reason and size) by the Rust command. Automatic senders must go through
 *  `ptyAutoWrite` (src/lib/pty-auto-write.ts), which always supplies one. */
export async function ptySendKeys(sessionId: string, keys: string, reason?: string): Promise<void> {
  lastWrites.set(sessionId, { who: reason ?? "terminal", at: Date.now() });
  return invoke("pty_send_keys", { sessionId, keys, reason: reason ?? null });
}

/** s836 point 3: resize the REAL PTY to the grid the operator is looking at. The backend clamps
 *  the numbers and emits `pty-size:<sessionId>` so the hidden parser buffer follows the same size. */
export async function ptyResize(sessionId: string, cols: number, rows: number): Promise<void> {
  return invoke("pty_resize", { sessionId, cols, rows });
}

/** T617 M3 capture: persist a hidden-xterm.js buffer dump to `~/.claude-launcher/captures/`
 *  (`latest.txt` + a timestamped archive). Returns the archive path. */
export async function savePtyCapture(label: string, content: string): Promise<string> {
  return invoke<string>("save_pty_capture", { label, content });
}

/** B518: `keep` = the pane lets go and the session keeps running (Claude Code's background or its
 *  session host); absent = end it. */
export async function closeSession(sessionId: string, keep?: boolean): Promise<void> {
  return invoke("close_session", keep ? { sessionId, keep: true } : { sessionId });
}

/** T1872: a session a host of this launcher keeps alive (Rust `HostedSession`). */
export interface HostedSession {
  session_uuid: string;
  cwd: string | null;
  /** Epoch ms the host started. */
  started_at: number;
  claude_pid: number | null;
  host_pid: number;
  /** claude + host working sets; null = not readable (never 0). */
  memory_bytes: number | null;
  exited: boolean;
  /** B378: epoch ms of the last input or output turn (the newer of the transcript's mtime and
   *  `started_at`); null = unknown, which never counts as idle. */
  last_activity_ms: number | null;
  /** B523: Claude Code keeps it in its own background (no host of ours): Open attaches, End stops it there. */
  in_cc_background?: boolean;
  /** B540: the session's own name (its /rename or Claude Code's title); null = none yet. */
  title?: string | null;
  /** B619: what it is doing, from the one status source (Rust `cc_status`); null = no witness. */
  cc_state?: string | null;
}

/** B459: a live Claude Code process this launcher did not start (Rust `MachineSession`). */
export interface MachineSession {
  session_uuid: string;
  pid: number;
  cwd: string;
  /** `busy` | `idle` | whatever a later Claude Code writes. */
  status: string;
  name: string;
  kind: string;
  entrypoint: string;
  /** Epoch ms; 0 = the registry does not say. */
  started_at: number;
  title: string | null;
  /** B619: what it is doing, from the one status source (Rust `cc_status`); null = only `status`. */
  state?: string | null;
  /** B651: the folder of the Claude Code session that started this one; null = none did. */
  spawned_by_cwd?: string | null;
}

export async function listMachineSessions(): Promise<MachineSession[]> {
  return invoke<MachineSession[]>("list_machine_sessions");
}

/** B459: end the process holding a session this launcher does not run. `true` = measurably gone. A
 *  working one rejects unless `force` (the owner's "Now": its turn is cut, not finished). */
export async function endOutsideSession(sessionId: string, force: boolean): Promise<boolean> {
  return invoke<boolean>("end_outside_session", { sessionId, force });
}

/** B461: a pane's session that a later process resumed elsewhere (Rust `ContinuedElsewhere`). */
export interface ContinuedElsewhere {
  session_id: string;
  pid: number;
  entrypoint: string;
  /** The pane's own claude waits for input: its turn has ended. */
  own_idle: boolean;
}

export async function listContinuedElsewhere(): Promise<ContinuedElsewhere[]> {
  return invoke<ContinuedElsewhere[]>("list_continued_elsewhere");
}

export async function listBackgroundSessions(): Promise<HostedSession[]> {
  return invoke<HostedSession[]>("list_background_sessions");
}

/** `true` = the session's claude and host are measurably gone. */
export async function endBackgroundSession(sessionId: string): Promise<boolean> {
  return invoke<boolean>("end_background_session", { sessionId });
}

/** B378: type `/exit` into an idle background session, the way a person would; never a kill.
 *  `true` = the keys were written (Claude Code then exits and its host follows); `false` = no host
 *  serves it, its claude already ended, or a pane of this launcher shows it. */
export async function exitBackgroundSession(sessionId: string): Promise<boolean> {
  return invoke<boolean>("exit_background_session", { sessionId });
}

export async function detachTabToWindow(sessionId: string, label: string): Promise<string> {
  return invoke<string>("detach_tab_to_window", { sessionId, label });
}

export async function listenSessionStream(
  sessionId: string,
  onEvent: (evt: SessionEvent) => void,
): Promise<UnlistenFn> {
  return listen<SessionEvent>(`session:${sessionId}`, (event) => {
    onEvent(event.payload);
  });
}

// --- Phase 4B hook server / permission modal ------------------------------
