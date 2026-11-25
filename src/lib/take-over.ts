// B459 / B462: Take over, the one path for any origin, from a sidebar row or a watching pane. A session
// is its transcript and one process at a time holds it: the idle holder ends and a pane resumes. A
// working session is armed and taken when its turn ends; "Now" ends it at once, which cuts the turn.
// Here, not in a component: an armed take over must survive a collapsed sidebar or a closed pane.

import { create } from "zustand";
import { endOutsideSession, listMachineSessions, type MachineSession } from "@/lib/tauri";
import { agentForSessionCwd, inCcBackground } from "@/lib/background-sessions";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore } from "@/stores/tabsStore";

/** While a take over waits for a turn to end. */
export const TAKEOVER_POLL_MS = 3_000;

interface TakeoverState {
  /** The session a click armed. */
  armed: MachineSession | null;
  failed: { uuid: string; why: string } | null;
}

export const useTakeover = create<TakeoverState>(() => ({ armed: null, failed: null }));

let timer: ReturnType<typeof setInterval> | null = null;

function disarm() {
  if (timer !== null) clearInterval(timer);
  timer = null;
  useTakeover.setState({ armed: null });
}

async function run(m: MachineSession, force: boolean): Promise<void> {
  const agent = agentForSessionCwd(useAgentsStore.getState().agents, m.cwd);
  if (!agent) return;
  useTakeover.setState({ failed: null });
  const before = useTabsStore.getState();
  const watching = before.tabs.some((t) => t.kind === "watch" && t.watching?.session_uuid === m.session_uuid);
  if (!watching && before.tabs.length >= before.tabsLimit) {
    useTakeover.setState({ failed: { uuid: m.session_uuid, why: `Tabs limit reached (${before.tabsLimit}). Close a pane first.` } });
    return;
  }
  try {
    if (!inCcBackground(m) && !(await endOutsideSession(m.session_uuid, force))) {
      useTakeover.setState({ failed: { uuid: m.session_uuid, why: "Its process did not end." } });
      return;
    }
    const store = useTabsStore.getState();
    const watch = store.tabs.find((t) => t.kind === "watch" && t.watching?.session_uuid === m.session_uuid);
    // The working pane takes the watching pane's place: nothing on screen moves.
    const place = watch ? store.tabs.filter((t) => !t.minimized).indexOf(watch) : -1;
    if (watch) await store.closeTab(watch.tabId);
    await store.openTab(
      agent.id,
      agent.label,
      { resume_uuid: m.session_uuid, working_dir_override: m.cwd },
      undefined,
      m.title ? { title: m.title } : undefined,
    );
    const pane = useTabsStore.getState().tabs.find((t) => t.overrides?.resume_uuid === m.session_uuid);
    if (pane && place >= 0) useTabsStore.getState().moveTab(pane.tabId, place);
  } catch (e) {
    useTakeover.setState({ failed: { uuid: m.session_uuid, why: String(e) } });
  }
}

/** One look at an armed session: taken once it rests or its process is gone. A failed read changes nothing. */
export async function takeoverTick(): Promise<void> {
  const { armed } = useTakeover.getState();
  if (!armed) return;
  let machine: MachineSession[];
  try {
    machine = await listMachineSessions();
  } catch {
    return;
  }
  // Disarmed while the read ran.
  if (useTakeover.getState().armed?.session_uuid !== armed.session_uuid) return;
  const live = (Array.isArray(machine) ? machine : []).find((s) => s.session_uuid === armed.session_uuid);
  if (live && live.status !== "idle") return;
  disarm();
  await run(armed, false);
}

/** The Take over button. */
export function takeOver(m: MachineSession): void {
  if (m.status === "idle" || inCcBackground(m)) {
    void run(m, false);
    return;
  }
  disarm();
  useTakeover.setState({ armed: m, failed: null });
  timer = setInterval(() => void takeoverTick(), TAKEOVER_POLL_MS);
}

/** The Now button on an armed session. */
export function takeOverNow(m: MachineSession): void {
  disarm();
  void run(m, true);
}

export function cancelTakeOver(): void {
  disarm();
}
