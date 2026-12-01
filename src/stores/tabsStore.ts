import { create } from "zustand";
import { spawnSession, closeSession, type MachineSession, type SessionInfo, type SessionOverrides } from "@/lib/tauri";
import { useQueueStore } from "@/stores/queueStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { bindSeenToTabs, forgetPaneSignals } from "@/stores/paneSignalStore";
import { useObservabilityStore } from "@/stores/observabilityStore";
import { forgetPaneExpand } from "@/stores/paneExpandStore";
import { forgetActivityLine } from "@/stores/activityLineStore";
import { forgetLogin } from "@/stores/loginStore";
import { useCcStatusStore } from "@/stores/ccStatusStore";
import { endingDone, markEnding } from "@/lib/background-sessions";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { restoreComposer, type ComposerCarry } from "@/lib/draft-store";
import { readFromStorage as readLaunchOptions } from "@/lib/launch-options";
import { projectPick } from "@/lib/project-pick-memory";

// T302a: the side panel stack. s836 point 11: the raw terminal docks as its OWN grid tile
// (`Tab.kind === "terminal"`), not a side panel. T1838: `context` = the Context panel. B61: `repo` =
// the read-only repo view; a stored `diff` panel opens as it. B264 (owner 2026-10-21): the
// Terminal (no input), Reader (a placeholder) and Subagents side panels are gone.
export type SidePanelKind = "files" | "diff" | "repo" | "context";
export const SIDE_PANEL_KINDS: readonly SidePanelKind[] = ["files", "diff", "repo", "context"];

export interface SidePanel {
  kind: SidePanelKind;
  /** Stack position (0 = top). */
  order: number;
}

export interface Tab {
  tabId: string;
  /** s836 point 11: a grid slot is a SESSION or a session's raw TERMINAL tile (moved, resized and
   *  closed like a session tile). Absent = "session". */
  kind?: "session" | "terminal" | "watch";
  /** B462: the session a watching pane shows (`kind: "watch"`): another program runs it. */
  watching?: MachineSession;
  /** For a terminal tile: the session whose PTY it mirrors. */
  terminalFor?: string;
  agentId: string;
  label: string;
  session: SessionInfo | null;
  status: "spawning" | "ready" | "ended" | "error";
  errorMessage?: string;
  /** B417: the session ended because another program took it over (exit 1, no resume line): the
   *  pane reads "Session ended outside Mizar" and offers Resume, not a crash. */
  endedOutside?: boolean;
  /** B461: where it went, when that is known: "in a terminal (pid 42)". */
  endedWhere?: string;
  /** B610 (B518): another window holds this background session since then (epoch ms); the pane
   *  follows it live (shared_follow.rs), its header says so and holds Take back. */
  sharedSince?: number;
  /** B513: Claude Code exited here (not taken over) on a session with a transcript: Resume continues it. */
  endedResumable?: boolean;
  overrides: SessionOverrides;
  /** T302a: side panels open in this pane (multi-stack). */
  sidePanels?: SidePanel[];
  /** T302a: auto-generated session title from first prompt summary. */
  sessionTitle?: string;
  /** s825 N5-a: the operator renamed this pane; CC's `ai-title` never overwrites it (`applyAiTitle`). */
  titleIsUserSet?: boolean;
  /** s804: which step of a `status: "spawning"` pane runs, so the pane says what it waits FOR: a
   *  worktree spawn is `git worktree add` then the launch. Absent = a plain spawn. */
  spawnPhase?: "worktree" | "setup" | "session";
  /** B634: the worktree setup command's last output lines, and why it failed (then it waits for him). */
  spawnSetup?: { lines: string[]; failure: string | null };
  /** s804: when this spawn started (ms), for the overlay's elapsed counter (a wait with no number
   *  looks like a hang). */
  spawnStartedAt?: number;
  /** T1828: minimized to the dock. It stays MOUNTED (parked off-screen), so its session keeps running. */
  minimized?: boolean;
  /** B645: docked and idle long enough, the pane let its session go (it stays in Claude Code's
   *  background); restoring the pane attaches it again (lib/idle-detach.ts). */
  asleep?: boolean;
}

// Persisted to localStorage: the metadata needed to respawn the tabs; `session` / `status` /
// `tabId` are runtime-only.
/** A tab that is a session of this launcher: neither a terminal tile nor a watching pane. */
export const isSessionTab = (t: Pick<Tab, "kind">) => !t.kind || t.kind === "session";

export interface TabSnapshot {
  agentId: string;
  label: string;
  overrides: SessionOverrides;
  /** s829: the title AS THE USER RENAMED IT, so a recovery restore keeps it (and CC's `ai-title`
   *  does not rename it again). */
  sessionTitle?: string;
  titleIsUserSet?: boolean;
  /** T1819 H5: the session the tab showed. MEASURED under `pty_host: host`: the session ran on in its
   *  host and Restore started a SECOND claude. Used only when sessions survive (`restoreOverrides`). */
  sessionUuid?: string;
  /** B116: the session's folder, so a restore can check that its transcript is on disk. */
  workingDir?: string;
  /** T1828: the pane was minimized — a restore puts it back in the dock, not in the grid. */
  minimized?: boolean;
  tabId?: string; // B724: a restore carries the pane's unsent draft by it
}

/**
 * The overrides a recovery Restore spawns a tab with. When the PTY host keeps sessions alive across
 * a close (`pty_host_status().detached`), the tab asks for ITS session back (re-attach; resume when
 * the host is gone). B116: on the direct host (or a host unavailable at that start) the restore was
 * a FRESH spawn and every pane came back empty; now a session whose transcript is on disk is resumed.
 * One that never got a message has none and starts fresh (`--resume` of it would fail).
 */
export function restoreOverrides(snap: TabSnapshot, sessionsSurvive: boolean, transcriptOnDisk = false): SessionOverrides {
  if (!snap.sessionUuid || (!sessionsSurvive && !transcriptOnDisk)) return snap.overrides;
  return { ...snap.overrides, resume_uuid: snap.sessionUuid };
}

const STORAGE_KEY = "claude-launcher:last-tabs";

function loadSnapshot(): TabSnapshot[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Shape guard — ignore anything that doesn't look like a TabSnapshot.
    return parsed.filter(
      (t: unknown): t is TabSnapshot =>
        typeof t === "object" && t !== null && "agentId" in t && "label" in t,
    );
  } catch {
    return [];
  }
}

function saveSnapshot(tabs: Tab[]): void {
  try {
    // s839 obs 12: SESSIONS only - a terminal tile is a view of a session that will not exist next
    // launch (restoring it would spawn a second copy). Their ORDER is kept.
    const snap: TabSnapshot[] = tabs
      .filter(isSessionTab)
      .map((t) => ({
        agentId: t.agentId,
        label: t.label,
        overrides: t.overrides,
        // Only a USER rename is worth restoring: an `ai-title` will be regenerated by the new
        // session anyway, and carrying it over would pin the previous session's subject.
        ...(t.titleIsUserSet && t.sessionTitle
          ? { sessionTitle: t.sessionTitle, titleIsUserSet: true }
          : {}),
        ...(t.session?.session_id ? { sessionUuid: t.session.session_id } : {}),
        ...(t.session?.working_dir ? { workingDir: t.session.working_dir } : {}),
        ...(t.minimized ? { minimized: true } : {}),
        tabId: t.tabId,
      }));
    if (snap.length === 0) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snap));
    }
  } catch {
    // Storage quota / parse errors — silently ignore. Persistence is
    // best-effort, not a hard requirement.
  }
}

interface TabsState {
  tabs: Tab[];
  activeTabId: string | null;
  /** User-mode default; Phase 4B will read this from agents-config.yaml. */
  tabsLimit: number;
  /** T302a: sidebar collapsed state (Cmd+B toggle, persisted). */
  sidebarCollapsed: boolean;
  /** s792: SOLO / zoom - one pane fills the grid; the others stay MOUNTED, parked off-screen by CSS.
   *  Never `display:none` (a zero-size pane makes the hidden xterm mis-measure). Null = normal grid. */
  soloTabId: string | null;
  toggleSolo: (tabId: string) => void;
  /** T1828: move a pane to the dock (it keeps running). Focus moves to the next visible pane; a
   *  minimized solo pane ends solo. */
  minimizeTab: (tabId: string) => void;
  /** T1828: put a minimized pane back in its grid slot (its place in the tab order) and focus it. */
  restoreTab: (tabId: string) => void;
  /** B645: the docked pane let its session go (lib/idle-detach.ts). */
  markAsleep: (tabId: string) => void;
  /** B133: the pane that just arrived in the grid (new or restored) - it flashes once. B183 (1): the
   *  flash is the neutral landing light, and a jump to a pane (keyboard, palette, a notification, a
   *  sidebar row: `landOn`) plays it too; `arrivedSeq` counts arrivals, so a second jump replays it. */
  arrivedTabId: string | null;
  arrivedSeq: number;
  clearArrived: (tabId: string) => void;
  /** B183 (1): focus JUMPS to a pane: a minimized one is restored, any other made active; either way
   *  it gets the landing light. A mouse click into a pane does not come here (it gets none). */
  landOn: (tabId: string) => void;
  /** `carry` (B2): the composer of the tab this one replaces (a restart), put under the new tab id
   *  before the pane mounts, so an unsent draft and its attachments survive. */
  openTab: (
    agentId: string,
    label: string,
    overrides?: SessionOverrides,
    carry?: ComposerCarry,
    /** B337: `title` = the session's own title (Claude Code's `ai-title`, as a Recent row shows it),
     *  so a resumed pane names it from its first frame; not a rename, a later `ai-title` replaces it. */
    opts?: { title?: string | null; after?: Promise<unknown> },
  ) => Promise<void>;
  /** T1371: adopt an ALREADY-RUNNING session (e.g. spawned into a detached window) as a grid tab, no
   *  new spawn. A duplicate session_id focuses the existing tab. Returns the tabId. */
  adoptSession: (info: SessionInfo, label: string, overrides?: SessionOverrides) => string;
  /** s691 detach = MOVE: remove a tab from THIS window's grid WITHOUT closing its session (the
   *  inverse of adoptSession). */
  releaseTab: (tabId: string) => void;
  /** B518: `keep` = the session keeps running without the pane (Running in background). */
  closeTab: (tabId: string, opts?: { keep?: boolean }) => Promise<void>;
  /** B462: a pane that shows a session another program runs; a second click brings the same one up. */
  openWatch: (session: MachineSession, agentId: string, label: string) => void;
  setActive: (tabId: string) => void;
  markStatus: (tabId: string, status: Tab["status"], message?: string) => void;
  /** B417: the session went on elsewhere (`session-end.ts` sessionEndKind): status "ended", the flag set.
   *  B610: `away` (another window attached to its background session): not ended - shared, live. */
  markEndedOutside: (tabId: string, where?: string, away?: boolean) => void;
  /** B513: Claude Code exited for any other reason: status "ended", so the pane says so and offers Resume
   *  (a session with a transcript) or Restart; the composer no longer looks live. */
  markEnded: (tabId: string, resumable: boolean) => void;
  /** Changes this pane's overrides only; nothing becomes a launch default (s825, T1877, B264). */
  updateOverrides: (tabId: string, patch: Partial<SessionOverrides>) => void;
  /** s836 point 11: open (or focus) the session's raw-terminal tile next to it; returns its tabId.
   *  `focus` moves the active pane onto it (by default he keeps typing where he was). */
  openTerminalTile: (sessionId: string, label: string, opts?: { focus?: boolean }) => string;
  /** s836 point 11: closing a session closes its terminal tile, never the reverse. */
  closeTerminalTiles: (sessionId: string) => void;
  /** T302a: side panel actions */
  addSidePanel: (tabId: string, panel: SidePanel) => void;
  removeSidePanel: (tabId: string, kind: SidePanelKind) => void;
  /** T302a: sidebar actions */
  toggleSidebar: () => void;
  /** T302b session 123: swap two tabs' grid positions (B224: a drop on a pane's middle). */
  swapTabs: (idA: string, idB: string) => void;
  /** B224: put a tab at this place among the VISIBLE tabs (a drop in the gap between panes); minimized tabs keep their places. */
  moveTab: (tabId: string, toVisibleIndex: number) => void;
  /** T438: rename the tab (`sessionTitle`; `label` keeps the agent default); persisted. */
  renameTab: (tabId: string, newTitle: string) => void;
  /** s825 N5-a: adopt CC's generated `ai-title`; a user rename ALWAYS wins, a blank title is ignored. */
  applyAiTitle: (tabId: string, title: string, opts?: { ifUntitled?: boolean }) => void;
  /** Read last-session snapshot without touching running state. */
  readRecoverySnapshot: () => TabSnapshot[];
  /** Drop the persisted snapshot (user dismissed the recovery prompt). */
  clearRecoverySnapshot: () => void;
}

const SIDEBAR_COLLAPSED_KEY = "claude-launcher:sidebar-collapsed";

function loadSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

let tabSeq = 0;
/** B724: ids carry this run's mark; counted from 1 they reused a previous run's ids and drafts. */
const RUN_MARK = Date.now().toString(36);
export const newTabId = (): string => `tab-${RUN_MARK}-${++tabSeq}`;

/** B585 review (6): Claude Code exited - what its screen said (the permission mode, which the plan
 *  banner keeps while a dialog hides the footer) is no longer true; the screen read may publish
 *  again from what is left on it. */
function forgetCcStatus(tabs: Tab[], tabId: string): void {
  const sid = tabs.find((t) => t.tabId === tabId)?.session?.session_id;
  if (sid) useCcStatusStore.getState().clearSession(sid);
}

export const useTabsStore = create<TabsState>((set, get) => ({
  tabs: [],
  activeTabId: null,
  // T1805: 12 (the grid lays out any count); the cap only guards a runaway spawn loop.
  tabsLimit: 12,
  sidebarCollapsed: loadSidebarCollapsed(),
  soloTabId: null,
  openTab: async (agentId, label, overrides, carry, opts) => {
    const { tabs, tabsLimit } = get();
    if (tabs.length >= tabsLimit) {
      throw new Error(`Tabs limit reached (${tabsLimit}). Close an existing tab first.`);
    }
    const tabId = newTabId();
    // The launch defaults: only the project's last pick (B38, below); caller overrides still win.
    // T1877 / 2026-09-28 / B264: no model, effort, permission or view mode is seeded from localStorage.
    const persistedDefaults: SessionOverrides = {};
    // T480: the global launch-option chips (DSP + CSP) win over persistedDefaults and lose to
    // explicit caller overrides.
    const launchOptsOverrides: SessionOverrides = {};
    try {
      const launchOpts = readLaunchOptions();
      // DSP ON -> --dangerously-skip-permissions. T1843: OFF passes no flag, so Claude Code's
      // `permissions.defaultMode` applies.
      if (launchOpts.dangerouslySkipPermissions) launchOptsOverrides.permission = "bypassPermissions";
      // CSP -> --system-prompt-file (absent when off). s842: never with an EMPTY path (a fresh
      // install has none selected, and the spawn fails unreadably).
      if (launchOpts.customSystemPrompt && launchOpts.customSystemPromptPath.length > 0) {
        launchOptsOverrides.system_prompt_file = launchOpts.customSystemPromptPath;
        // T1902: append adds the file to CC's own prompt; replace (absent) swaps it.
        if (launchOpts.customSystemPromptMode === "append") launchOptsOverrides.system_prompt_mode = "append";
      }
      console.info("[tabsStore.openTab] launch options overrides:", launchOptsOverrides);
    } catch (err) {
      console.warn("[tabsStore.openTab] readLaunchOptions failed:", err);
    }
    // B38: the pick last made in a project (project-pick-memory) is a flag for its new sessions;
    // permissions stay CC's settings plus the launch chips. s811: a RESUME inherits no default
    // model / effort - CC restores the session's own when --model is absent, and a different one
    // kills the conversation cache. An explicit caller override still wins.
    if (overrides?.resume_uuid) {
      delete persistedDefaults.model;
      delete persistedDefaults.effort;
    } else {
      // B38: a NEW session starts on the model / effort last picked in its project, as flags (they
      // outrank the project's `.claude/settings.json`).
      const pick = typeof window !== "undefined" ? projectPick(agentId) : null;
      if (pick?.model) persistedDefaults.model = pick.model;
      if (pick?.effort) persistedDefaults.effort = pick.effort;
    }
    // s825: a caller key with an `undefined` / `null` value erased the default when spread (no
    // `--model`); absent = no opinion, so such keys are dropped first.
    const callerOverrides = Object.fromEntries(
      Object.entries(overrides ?? {}).filter(([, v]) => v !== undefined && v !== null),
    ) as SessionOverrides;
    const effectiveOverrides: SessionOverrides = {
      ...persistedDefaults,
      ...launchOptsOverrides,
      ...callerOverrides,
    };
    console.info("[tabsStore.openTab] effective overrides:", effectiveOverrides);
    // T1411: `allow_occupied` is a ONE-SHOT ticket for this spawn. Tabs are persisted and replayed,
    // so a stored flag would disarm the guard days later for another occupant.
    const { allow_occupied: _oneShot, ...storedOverrides } = effectiveOverrides;
    const placeholder: Tab = {
      tabId,
      agentId,
      label,
      session: null,
      status: "spawning",
      overrides: storedOverrides,
      // s804: stamped on every spawn, so the pane tells a one-second launch from a long wait.
      spawnStartedAt: Date.now(),
      // B337: a resume names its session from the first frame.
      ...(opts?.title?.trim() ? { sessionTitle: opts.title.trim() } : {}),
    };
    // T1805: the cap is re-checked with no await before the insert (two concurrent calls both
    // passed the early check).
    if (get().tabs.length >= get().tabsLimit) {
      throw new Error(`Tabs limit reached (${get().tabsLimit}). Close an existing tab first.`);
    }
    // A functional updater: `tabs` was read before several awaits, so a concurrent openTab would
    // otherwise be lost (s545). B2: the carried draft is stored under the new id before the
    // placeholder mounts.
    if (carry) restoreComposer(tabId, carry);
    // B133: a new session takes the last slot and flashes once.
    set((state) => ({ tabs: [...state.tabs, placeholder], activeTabId: tabId, arrivedTabId: tabId, arrivedSeq: state.arrivedSeq + 1 }));
    try {
      // B640: `after` = the spawn waits its turn (a restore places every pane at once, so the grid
      // takes its final shape in one step, and spawns them one by one).
      if (opts?.after) await opts.after.catch(() => undefined);
      const session = await spawnSession(agentId, effectiveOverrides);
      set((state) => ({
        tabs: state.tabs.map((t) =>
          t.tabId === tabId ? { ...t, session, status: "ready" } : t,
        ),
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set((state) => ({
        tabs: state.tabs.map((t) =>
          t.tabId === tabId ? { ...t, status: "error", errorMessage: message } : t,
        ),
      }));
      // T1850: the error sound is the pane's attention event (PaneShell), not a second chirp here.
    }
  },
  adoptSession: (info, label, overrides) => {
    const existing = get().tabs.find((t) => t.session?.session_id === info.session_id);
    if (existing) {
      set({ activeTabId: existing.tabId });
      return existing.tabId;
    }
    const tabId = `tab-adopt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set((state) => ({
      tabs: [
        ...state.tabs,
        {
          tabId,
          agentId: info.agent_id,
          label,
          session: info,
          status: "ready" as const,
          // s691: an adopted tab binds to an EXISTING session, so it carries `resume_uuid`
          // (StreamView's transcript replay) and `working_dir_override` (the session's real project dir).
          overrides: {
            resume_uuid: info.session_id,
            working_dir_override: info.working_dir,
            ...(overrides ?? {}),
          },
        },
      ],
      activeTabId: tabId,
    }));
    return tabId;
  },
  releaseTab: (tabId) => {
    // s691 detach = MOVE: drop the tab entry only; the session keeps running in the other window.
    set((state) => {
      const tabs = state.tabs.filter((t) => t.tabId !== tabId);
      return {
        tabs,
        activeTabId:
          state.activeTabId === tabId ? (tabs[0]?.tabId ?? null) : state.activeTabId,
      };
    });
    // B220: this window no longer draws the tab - its seen / reply / warmth entries go.
    forgetPaneSignals(tabId);
    // B437: and its activity line.
    forgetActivityLine(tabId);
    forgetLogin(tabId); // B517
  },
  openWatch: (session, agentId, label) => {
    const { tabs, tabsLimit } = get();
    const open = tabs.find((t) => t.kind === "watch" && t.watching?.session_uuid === session.session_uuid);
    if (open) {
      get().landOn(open.tabId);
      return;
    }
    if (tabs.length >= tabsLimit) return;
    const tabId = `watch-${session.session_uuid}`;
    const tile: Tab = { tabId, kind: "watch", watching: session, agentId, label, session: null, status: "ready", overrides: {} };
    set((state) => ({ tabs: [...state.tabs, tile], activeTabId: tabId }));
  },
  closeTab: async (tabId, opts) => {
    const tab = get().tabs.find((t) => t.tabId === tabId);
    if (!tab) return;
    // B539 (owner 2026-11-18: "after I confirm it closes the pane only after a few seconds; it
    // should be instant"): the pane goes at once; ending the process (`claude stop` for a session in
    // Claude Code's background takes seconds) follows below. The promise still resolves after it, so
    // a restart / resume that reopens the same session waits for the old process as before.
    // s836 point 11: the terminal tile belongs to the session - it goes with it.
    if (tab.session) get().closeTerminalTiles(tab.session.session_id);
    // B552: a session this close ends is not "running in background" while its stop runs.
    if (tab.session && !opts?.keep) markEnding(tab.session.session_id);
    set((state) => {
      const remaining = state.tabs.filter((t) => t.tabId !== tabId);
      const newActive = state.activeTabId === tabId
        ? remaining[remaining.length - 1]?.tabId ?? null
        : state.activeTabId;
      return {
        tabs: remaining,
        activeTabId: newActive,
        // Soloing a pane and then closing it would leave the grid stuck showing nothing:
        // every remaining pane is parked off-screen and the solo target no longer exists.
        soloTabId: state.soloTabId === tabId ? null : state.soloTabId,
      };
    });
    // Release per-tab / per-session caches so memory follows LIVE tabs (s545).
    useQueueStore.getState().clearTab(tabId);
    usePaneActivityStore.getState().clear(tabId);
    // B220: the seen / reply times and the warmth track (paneSignalStore).
    forgetPaneSignals(tabId);
    // B437: the activity line's tool row and ask.
    forgetActivityLine(tabId);
    forgetLogin(tabId); // B517
    // B2: queued attachments are per-tab too; a restart captured them (`captureComposer`) first.
    useAttachmentsStore.getState().clear(tabId);
    // s825: the pane's saved draft + stash.
    void import("@/lib/draft-store").then(({ clearDrafts }) => clearDrafts(tabId));
    if (tab.session) {
      useObservabilityStore.getState().clearSession(tab.session.session_id);
      // B415 review: the pane's remembered group toggles and its Expand all
      forgetPaneExpand(tab.session.session_id);
      // R38: the mid-turn queue ledger of that session goes with it.
      const closedSession = tab.session.session_id;
      void import("@/lib/mid-turn-queue").then(({ ledgerForget }) => ledgerForget(closedSession));
    }
    if (tab.session) {
      try {
        if (opts?.keep) await closeSession(tab.session.session_id, true);
        else await closeSession(tab.session.session_id);
      } catch (err) {
        // T1368 F5: a failed close is surfaced (OS notification - the pane is gone); the child
        // could survive as an orphan.
        console.error("closeSession failed", err);
        void import("@/components/pane/use-pane-attention").then(({ notifyNotice }) =>
          notifyNotice({
            event: "error",
            title: "Failed to close the session process",
            body: `${tab.label}: the claude process may still be running (${String(err).slice(0, 120)})`,
            projectId: tab.agentId,
          }),
        );
      } finally {
        // B552: read the background list again now that the process is gone (or kept).
        endingDone(tab.session.session_id);
      }
      // B634: a worktree whose session ended goes, when its project asks for that (never forced)
      if (!opts?.keep) void import("@/lib/worktree-setup").then((m) => m.cleanupAfterEnd(tab.agentId, tab.label, tab.session?.working_dir));
    }
  },
  setActive: (tabId) => set({ activeTabId: tabId }),
  minimizeTab: (tabId) =>
    set((state) => {
      // B462: a watching pane closes instead: the dock restores sessions, and it would stay there unseen.
      if (state.tabs.find((t) => t.tabId === tabId)?.kind === "watch") return state;
      if (!state.tabs.some((t) => t.tabId === tabId && !t.minimized)) return state;
      const tabs = state.tabs.map((t) => (t.tabId === tabId ? { ...t, minimized: true } : t));
      const activeTabId =
        state.activeTabId === tabId
          ? (tabs.find((t) => !t.minimized)?.tabId ?? null)
          : state.activeTabId;
      return {
        tabs,
        activeTabId,
        soloTabId: state.soloTabId === tabId ? null : state.soloTabId,
      };
    }),
  // B133: a restored pane takes the last slot, like a new session (returning to its old index
  // shifted every pane after it), and flashes once.
  restoreTab: (tabId) =>
    set((state) => {
      const tab = state.tabs.find((t) => t.tabId === tabId);
      if (!tab) return state;
      if (!tab.minimized) return { activeTabId: tabId };
      return {
        tabs: [...state.tabs.filter((t) => t.tabId !== tabId), { ...tab, minimized: false }],
        activeTabId: tabId,
        arrivedTabId: tabId,
        arrivedSeq: state.arrivedSeq + 1,
      };
    }),
  markAsleep: (tabId) => set((state) => ({ tabs: state.tabs.map((t) => (t.tabId === tabId ? { ...t, asleep: true } : t)) })),
  arrivedTabId: null,
  arrivedSeq: 0,
  clearArrived: (tabId) => set((state) => (state.arrivedTabId === tabId ? { arrivedTabId: null } : state)),
  landOn: (tabId) => {
    const tab = get().tabs.find((t) => t.tabId === tabId);
    if (!tab) return;
    if (tab.minimized) {
      get().restoreTab(tabId);
      return;
    }
    set((state) => ({ activeTabId: tabId, arrivedTabId: tabId, arrivedSeq: state.arrivedSeq + 1 }));
  },
  toggleSolo: (tabId) =>
    set((state) => {
      const next = state.soloTabId === tabId ? null : tabId;
      // Entering solo also focuses that pane: soloing a pane you are not "in" and then typing
      // would send the keystrokes to a session you cannot see.
      return next ? { soloTabId: next, activeTabId: tabId } : { soloTabId: null };
    }),
  markStatus: (tabId, status, message) => {
    if (status === "ended") forgetCcStatus(get().tabs, tabId);
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.tabId === tabId ? { ...t, status, errorMessage: message } : t,
      ),
    }));
  },
  markEnded: (tabId, resumable) => {
    forgetCcStatus(get().tabs, tabId);
    set((state) => ({
      tabs: state.tabs.map((t) => (t.tabId === tabId ? { ...t, status: "ended", endedResumable: resumable } : t)),
    }));
  },
  markEndedOutside: (tabId, where, away) => {
    forgetCcStatus(get().tabs, tabId);
    set((state) => ({
      tabs: state.tabs.map((t) =>
        // B747: a repeat while the session is already shared keeps the first moment (the chip's clock)
        t.tabId !== tabId ? t : away ? { ...t, status: "ready", sharedSince: t.sharedSince ?? Date.now() } : { ...t, status: "ended", endedOutside: true, endedWhere: where },
      ),
    }));
  },
  updateOverrides: (tabId, patch) => {
    // Stored for display and respawn; applying mid-session needs a restart.
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.tabId === tabId ? { ...t, overrides: { ...t.overrides, ...patch } } : t,
      ),
    }));
  },
  // T302a: side panel actions
  openTerminalTile: (sessionId, label, opts) => {
    const existing = get().tabs.find((t) => t.kind === "terminal" && t.terminalFor === sessionId);
    if (existing) {
      if (opts?.focus) set({ activeTabId: existing.tabId });
      return existing.tabId;
    }
    const ownerIndex = get().tabs.findIndex((t) => t.session?.session_id === sessionId);
    const owner = ownerIndex >= 0 ? get().tabs[ownerIndex] : undefined;
    const tabId = `term-${sessionId}`;
    set((state) => {
      const tile: Tab = {
        tabId,
        kind: "terminal" as const,
        terminalFor: sessionId,
        agentId: owner?.agentId ?? "",
        label,
        session: null,
        status: "ready" as const,
        overrides: {},
      };
      // s837 point 22: the tile is inserted right after its session (the grid lays slots out in
      // this order); other tabs are the same objects, so nothing remounts (T254).
      const tabs =
        ownerIndex >= 0
          ? [...state.tabs.slice(0, ownerIndex + 1), tile, ...state.tabs.slice(ownerIndex + 1)]
          : [...state.tabs, tile];
      // Focus stays where the operator is typing (the session's composer) unless asked otherwise.
      return opts?.focus ? { tabs, activeTabId: tabId } : { tabs };
    });
    return tabId;
  },

  closeTerminalTiles: (sessionId) => {
    set((state) => {
      const remaining = state.tabs.filter(
        (t) => !(t.kind === "terminal" && t.terminalFor === sessionId),
      );
      if (remaining.length === state.tabs.length) return state;
      const closedIds = new Set(
        state.tabs.filter((t) => !remaining.includes(t)).map((t) => t.tabId),
      );
      return {
        tabs: remaining,
        activeTabId:
          state.activeTabId && closedIds.has(state.activeTabId)
            ? remaining[remaining.length - 1]?.tabId ?? null
            : state.activeTabId,
        soloTabId: state.soloTabId && closedIds.has(state.soloTabId) ? null : state.soloTabId,
      };
    });
  },

  addSidePanel: (tabId, panel) => {
    set((state) => ({
      tabs: state.tabs.map((t) => {
        if (t.tabId !== tabId) return t;
        const existing = t.sidePanels ?? [];
        // If this kind already open, no-op (toggle handled by caller).
        if (existing.some((p) => p.kind === panel.kind)) return t;
        return { ...t, sidePanels: [...existing, panel] };
      }),
    }));
  },
  removeSidePanel: (tabId, kind) => {
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.tabId === tabId
          ? { ...t, sidePanels: (t.sidePanels ?? []).filter((p) => p.kind !== kind) }
          : t,
      ),
    }));
  },
  // T302a: sidebar actions
  toggleSidebar: () => {
    set((state) => {
      const next = !state.sidebarCollapsed;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
      } catch {
        // ignore
      }
      return { sidebarCollapsed: next };
    });
  },
  swapTabs: (idA, idB) => {
    if (idA === idB) return;
    set((state) => {
      const idxA = state.tabs.findIndex((t) => t.tabId === idA);
      const idxB = state.tabs.findIndex((t) => t.tabId === idB);
      if (idxA === -1 || idxB === -1) return state;
      const next = [...state.tabs];
      const tmp = next[idxA]!;
      next[idxA] = next[idxB]!;
      next[idxB] = tmp;
      return { tabs: next };
    });
  },
  moveTab: (tabId, toVisibleIndex) => {
    set((state) => {
      const tab = state.tabs.find((t) => t.tabId === tabId);
      if (!tab || tab.minimized) return state;
      const visible = state.tabs.filter((t) => !t.minimized);
      const from = visible.indexOf(tab);
      const to = Math.max(0, Math.min(visible.length - 1, Math.round(toVisibleIndex)));
      if (from === to) return state;
      const order = visible.filter((t) => t !== tab);
      order.splice(to, 0, tab);
      // The visible slots of the array take the new order; a minimized tab stays where it was.
      let k = 0;
      return { tabs: state.tabs.map((t) => (t.minimized ? t : order[k++]!)) };
    });
  },
  renameTab: (tabId, newTitle) => {
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.tabId === tabId ? { ...t, sessionTitle: newTitle, titleIsUserSet: true } : t,
      ),
    }));
  },
  applyAiTitle: (tabId, title, opts) => {
    const clean = title.trim();
    if (!clean) return; // a blank title must not wipe the label
    set((state) => {
      const tab = state.tabs.find((t) => t.tabId === tabId);
      if (!tab || tab.titleIsUserSet || tab.sessionTitle === clean) return state; // no-op, no re-render
      // B337: a title read back from the transcript never replaces one the pane already has (a live
      // `ai-title` is newer).
      if (opts?.ifUntitled && tab.sessionTitle) return state;
      return {
        tabs: state.tabs.map((t) => (t.tabId === tabId ? { ...t, sessionTitle: clean } : t)),
      };
    });
  },
  readRecoverySnapshot: () => loadSnapshot(),
  clearRecoverySnapshot: () => {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  },
}));
bindSeenToTabs(() => useTabsStore.getState().tabs); // O0120: a pane's seen time is its session's

// Persist the tabs metadata after every set().
useTabsStore.subscribe((state) => {
  saveSnapshot(state.tabs);
});
