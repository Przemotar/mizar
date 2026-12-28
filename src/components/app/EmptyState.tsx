// The launcher with no pane open: the next click (add a project, or pick one), up to four project
// cards, the last run's panes to restore, and the key hints. B83: moved out of App.tsx.

import { asleepAtStart } from "@/lib/start-asleep";
import { useLastRequestStore } from "@/stores/lastRequestStore";
import type { TabSnapshot } from "@/stores/tabs-snapshot";
import { useColorOverrides } from "@/stores/projectFileStore";
import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { restoreOverrides, useTabsStore } from "@/stores/tabsStore";
import { survivorsWithoutTranscript, uuidsWithTranscript } from "@/lib/restore-transcripts";
import { carryFromPreviousRun } from "@/lib/draft-store";
import { listResumableSessions, sessionLastLines } from "@/lib/ipc/resume";
import { useAgentsStore } from "@/stores/agentsStore";
import { resolveProjectColor } from "@/lib/project-prefs";
import { readAgentExtras, type AgentExtended } from "@/lib/agent-extras";
import { Kbd } from "@/components/ui/Kbd";
import { PRODUCT } from "@/lib/product";
import { FirstRunFolders } from "./FirstRunFolders";
import { useUiPrefsStore } from "@/stores/uiPrefsStore";

/** B741: the last run's panes come back by themselves once per start of the app, never when the
 *  launcher is emptied later (closing the last pane must not bring the others back). */
let startupRestoreTried = false;
/** Tests only: a fresh start of the app. */
export function resetStartupRestoreForTests(): void {
  startupRestoreTried = false;
}

/** B825: how long a restore waits for the agent list before it goes without it. */
const AGENTS_WAIT_MS = 5000;

/** B825: the agent list, once it has loaded (or failed to), or after `AGENTS_WAIT_MS`. The start's
 *  restore runs on mount, before the shell has loaded the list; a pane saved without its own folder
 *  finds its project's folder only in it. */
function loadedAgents(): Promise<ReturnType<typeof useAgentsStore.getState>["agents"]> {
  if (useAgentsStore.getState().loaded) return Promise.resolve(useAgentsStore.getState().agents);
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    const done = () => {
      unsubscribe();
      if (timer !== undefined) clearTimeout(timer);
      resolve(useAgentsStore.getState().agents);
    };
    const unsubscribe = useAgentsStore.subscribe((s) => {
      if (s.loaded) done();
    });
    timer = setTimeout(done, AGENTS_WAIT_MS);
  });
}

export function EmptyState({ agentsExt: given }: { agentsExt?: AgentExtended[] } = {}) {
  const openTab = useTabsStore((s) => s.openTab);
  const readRecoverySnapshot = useTabsStore((s) => s.readRecoverySnapshot);
  const clearRecoverySnapshot = useTabsStore((s) => s.clearRecoverySnapshot);
  const agents = useAgentsStore((s) => s.agents);
  const tabsLimit = useTabsStore((s) => s.tabsLimit);
  const [snapshot, setSnapshot] = useState(() => readRecoverySnapshot());
  const [restoring, setRestoring] = useState(false);
  // B112 (owner 2026-10-12, the maintainer's pick "Steps"): the page says the three steps itself. B264 O9 removed
  // the welcome dialog it used to open (the palette's "Show tutorial" was its only door).
  // Audit L1 (s850): the cards carry the same identity dot as the sidebar row - one resolver
  // (user override, then the project's colour, then the stable auto-palette).
  // B148: a project's `.mizar.json` colour wins over this machine's pick.
  const projectColors = useColorOverrides();
  // B83: the shell already read the project extras and passes them in; read them here only when
  // rendered on its own (it was a second identical IPC call on every empty launcher).
  const [ownExt, setOwnExt] = useState<AgentExtended[]>([]);
  useEffect(() => {
    if (given) return;
    void readAgentExtras().then(setOwnExt).catch(() => setOwnExt([]));
  }, [given]);
  const agentsExt = given ?? ownExt;
  const identityColor = (id: string) =>
    resolveProjectColor(id, agentsExt.find((a) => a.id === id)?.color, projectColors[id]);

  const restore = async () => {
    if (snapshot.length === 0 || restoring) return;
    setRestoring(true);
    // T1819 H5: under a host that outlives the launcher, each tab asks for its own session back.
    // Unreadable status = the direct host's fresh spawn (no claim without evidence).
    const sessionsSurvive = await invoke<{ detached: boolean }>("pty_host_status")
      .then((s) => s.detached)
      .catch(() => false);
    // B116: without a surviving host, a pane whose conversation is on disk resumes it. A snapshot
    // from before the folder was saved falls back to the agent's folder - B825: from the loaded
    // list, which the start's restore (on mount) would otherwise read empty.
    const known = snapshot.some((s) => !s.workingDir) ? await loadedAgents() : agents;
    const candidates = snapshot.map((s) => ({
      sessionUuid: s.sessionUuid,
      workingDir: s.workingDir ?? known.find((a) => a.id === s.agentId)?.working_dir ?? undefined,
    }));
    // B809: a surviving session is looked for on disk too (one tail read each); only one found
    // absent loads no history (B793)
    const missing = sessionsSurvive ? await survivorsWithoutTranscript(candidates, sessionLastLines) : null;
    const onDisk = sessionsSurvive ? null : await uuidsWithTranscript(candidates, listResumableSessions);
    const dirOf = (s: TabSnapshot) => candidates[snapshot.indexOf(s)]?.workingDir;
    const asleep = await asleepAtStart(snapshot, dirOf, sessionLastLines);
    const transcriptOnDisk = (uuid: string | undefined) => !!uuid && (missing ? !missing.has(uuid) : !!onDisk?.has(uuid));
    try {
      // B640: every pane is placed at once (openTab inserts its placeholder before its first await),
      // so the grid takes its final shape in one step and a pane's history mounting later resizes no
      // other pane; the spawns still run one after another (portable-pty must not race), each
      // waiting for the previous one through `after`.
      let previous: Promise<unknown> = Promise.resolve();
      const spawns: Promise<unknown>[] = [];
      for (const snap of snapshot) {
        // s829 (backlog #4): carry a USER rename across the restore. `openTab` resolves void, so the
        // new pane is identified by diffing the tab ids around its synchronous placement.
        const before = new Set(useTabsStore.getState().tabs.map((t) => t.tabId));
        const lastRequest = snap.sessionUuid ? asleep.get(snap.sessionUuid) : undefined;
        const dir = dirOf(snap);
        const overrides = lastRequest === undefined
          ? restoreOverrides(snap, sessionsSurvive, transcriptOnDisk(snap.sessionUuid))
          : { ...restoreOverrides(snap, true, true), ...(dir ? { working_dir_override: dir } : {}) };
        const spawned = openTab(snap.agentId, snap.label, overrides, carryFromPreviousRun(snap.tabId), lastRequest === undefined ? { after: previous } : { asleep: true })
          .catch((err) => console.warn(`restore: openTab(${snap.agentId}) failed`, err));
        spawns.push(spawned);
        if (lastRequest === undefined) previous = spawned;
        const created = useTabsStore
          .getState()
          .tabs.find((t) => !before.has(t.tabId) && t.agentId === snap.agentId);
        if (created && lastRequest !== undefined) useLastRequestStore.getState().note(created.tabId, snap.sessionUuid, lastRequest);
        if (created && snap.titleIsUserSet && snap.sessionTitle) {
          useTabsStore.getState().renameTab(created.tabId, snap.sessionTitle);
        }
        // T1828: a pane he minimized comes back minimized, never into his grid.
        if (created && snap.minimized) useTabsStore.getState().minimizeTab(created.tabId);
      }
      await Promise.all(spawns);
    } finally {
      setRestoring(false);
      setSnapshot([]);
    }
  };

  // B741 (report 2026-11-27-1335: "by default just always open them"): on start the last
  // run's panes reopen without a click unless the setting is off; the card stays for the off case.
  const restoreOnStart = useUiPrefsStore((s) => s.restoreOnStart);
  useEffect(() => {
    if (startupRestoreTried) return;
    startupRestoreTried = true;
    if (restoreOnStart && snapshot.length > 0) void restore();
    // once per start: the first render's snapshot and setting decide
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dismiss = () => {
    clearRecoverySnapshot();
    setSnapshot([]);
  };

  // T355-sister session 185: quick-spawn grid -- the first 4 unlocked agents
  // as clickable cards (an alternative to the left sidebar). Discoverability
  // for first launch (the user does not know he can simply click in the sidebar).
  const zero = agents.length === 0;
  const quickPickAgents = zero ? [] : agents.filter((a) => !a.locked).slice(0, 4);
  const addButtons = (
    <div className="lc-empty-actions">
      <button
        type="button"
        className="btn-primary"
        data-testid="empty-add-project"
        onClick={() => window.dispatchEvent(new CustomEvent("lc-open-add-project"))}
        title="Add a folder, or clone a GitHub repository, as a project"
      >
        Add project…
      </button>
      <button
        type="button"
        className="btn-ghost"
        data-testid="empty-new-project"
        onClick={() => window.dispatchEvent(new CustomEvent("lc-open-new-project"))}
      >
        New empty project
      </button>
    </div>
  );

  // B762 (his restart, recorded 1.12): before the project list is read, an empty list drew the
  // first-run 'Start with a folder' for a moment, and before the restore made its panes the empty
  // 'Pick a project' showed - two looks flashed on every start. While either is pending the window
  // shows its plain background only (a given list, as in tests, is read already).
  const agentsLoaded = useAgentsStore((s) => s.loaded) || agents.length > 0 || given !== undefined;
  const restorePending = restoring || (restoreOnStart && snapshot.length > 0 && !startupRestoreTried);
  if (!agentsLoaded || restorePending) return <div className="lc-empty" data-testid="empty-state-waiting" aria-busy="true" />;

  return (
    <div className="lc-empty">
      <div className="lc-empty-inner">
        <div className="label-eyebrow">{PRODUCT}</div>
        {/* V1-c variant 1 (s849, audit DECISIONS row 11): the empty state names the NEXT CLICK.
            A stranger with no project gets the two ways to add one, here, not a pointer to the
            sidebar; with projects it says what a click does. The pane limit is the store's own
            number (it said 6 while the limit was 12). */}
        {zero ? (
          <div data-testid="first-run-steps">
            <h1>Start with a folder</h1>
            <p className="lead">Claude Code sessions side by side, each in its own pane. Three steps:</p>
            <ol className="lc-first-steps">
              <li>
                <span className="n">1</span>
                <span className="min-w-0 flex-1">
                  <FirstRunFolders addButtons={addButtons} />
                </span>
              </li>
              <li>
                <span className="n">2</span>
                <span>
                  <strong>Click it in the sidebar</strong> - Claude Code starts in that folder, in its own pane.
                </span>
              </li>
              <li>
                <span className="n">3</span>
                <span>
                  <strong>Run more at once</strong> - up to {tabsLimit} side by side; the sidebar shows which one is
                  waiting for you.
                </span>
              </li>
            </ol>
          </div>
        ) : (
          <>
            <h1>Pick a project to start</h1>
            <p className="lead">
              A click opens a Claude Code session in that folder, in its own pane; up to {tabsLimit}{" "}
              run side by side.
            </p>
          </>
        )}

        {quickPickAgents.length > 0 && (
          <div className="lc-empty-grid">
            {quickPickAgents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                className="lc-empty-card"
                onClick={() => void openTab(agent.id, agent.label)}
                title={`Start a ${agent.label} session`}
              >
                <span className="dot" data-testid="empty-card-dot" style={{ background: identityColor(agent.id) }} />
                <span className="flex-1 min-w-0">
                  <span className="name block truncate">{agent.label}</span>
                  <span className="path block">{agent.working_dir ?? agent.id}</span>
                </span>
                <Plus size={14} aria-hidden style={{ color: "var(--fg-muted)", flexShrink: 0 }} />
              </button>
            ))}
          </div>
        )}

        {snapshot.length > 0 && (
          <div className="lc-empty-recovery">
            <span className="grow">
              Last time you had {snapshot.length === 1 ? "1 tab" : `${snapshot.length} tabs`} open
              {" "}({snapshot.map((s) => s.agentId).join(", ")}).
            </span>
            <button onClick={() => void restore()} disabled={restoring} className="btn-accent">
              {restoring ? "Restoring…" : "Restore"}
            </button>
            <button onClick={dismiss} disabled={restoring} className="btn-ghost">Dismiss</button>
          </div>
        )}

        <div className="lc-empty-hints">
          <span><Kbd keys="Mod+K" /> all commands</span>
          <span><Kbd keys="Mod+1-9" /> switch pane</span>
          <span><Kbd keys="Mod+M" /> one pane, full size</span>
          <span><Kbd keys="?" /> all shortcuts</span>
        </div>
      </div>
    </div>
  );
}

