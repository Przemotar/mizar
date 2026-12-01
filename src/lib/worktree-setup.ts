// B634 (T3 plan K14, part of B432): a project's worktree setup - the command run in each new worktree
// before its session starts, and whether the worktree goes when its session ends. Kept on this
// machine in Mizar's own settings (never a repo file: projects never depend on Mizar).

import { create } from "zustand";
import { readLocalJson, writeLocalJson } from "@/lib/local-store";
import { cleanupWorktree, type WorktreeCleanupResult, type WorktreeSetupResult } from "@/lib/tauri";

const KEY = "lc-worktree-setup-v1";

export interface WorktreeSetup {
  /** shell lines run in the new worktree (Git Bash on Windows), e.g. `pnpm install && cp ../../../.env .env` */
  command: string;
  /** remove the worktree when its session ends (only what git removes without force) */
  cleanup: boolean;
}

export const NO_SETUP: WorktreeSetup = { command: "", cleanup: false };

interface Store {
  byProject: Record<string, WorktreeSetup>;
  set: (projectId: string, patch: Partial<WorktreeSetup>) => void;
}

function load(): Record<string, WorktreeSetup> {
  const raw = readLocalJson<Record<string, Partial<WorktreeSetup>>>(KEY, {});
  const out: Record<string, WorktreeSetup> = {};
  for (const [id, v] of Object.entries(raw && typeof raw === "object" ? raw : {})) {
    out[id] = { command: typeof v?.command === "string" ? v.command : "", cleanup: v?.cleanup === true };
  }
  return out;
}

export const useWorktreeSetupStore = create<Store>((set, get) => ({
  byProject: load(),
  set: (projectId, patch) => {
    const next = { ...get().byProject, [projectId]: { ...(get().byProject[projectId] ?? NO_SETUP), ...patch } };
    set({ byProject: next });
    writeLocalJson(KEY, next);
  },
}));

export function worktreeSetupOf(projectId: string): WorktreeSetup {
  return useWorktreeSetupStore.getState().byProject[projectId] ?? NO_SETUP;
}

/** What the pane says about a finished setup: null when it went through. */
function setupFailureText(r: WorktreeSetupResult): string | null {
  if (r.outcome.kind === "done") return null;
  if (r.outcome.kind === "failed") return `The setup command ended with exit status ${r.outcome.code}.`;
  return "The setup command did not finish (the shell ended before Mizar's done line).";
}

// ------------------------------------------------------------------ his choice after a failed setup
/** B756: "closed" - the pane went while the setup ran or waited; nothing is started for it. */
export type SetupChoice = "start" | "remove" | "closed";
const waiting = new Map<string, (c: SetupChoice) => void>();

/** The spawn waits here for his choice on the failed-setup overlay of `tabId`, or for the pane to
 *  close (B756: the wait used to outlive the pane, and nothing answered it). */
async function awaitSetupChoice(tabId: string): Promise<SetupChoice> {
  const { useTabsStore } = await import("@/stores/tabsStore");
  return new Promise((resolve) => {
    const stop = useTabsStore.subscribe((s) => {
      if (!s.tabs.some((t) => t.tabId === tabId)) chooseSetup(tabId, "closed");
    });
    waiting.set(tabId, (c) => {
      stop();
      resolve(c);
    });
  });
}

export function chooseSetup(tabId: string, choice: SetupChoice): void {
  const r = waiting.get(tabId);
  waiting.delete(tabId);
  r?.(choice);
}

// ------------------------------------------------------------------ cleanup after the session ended
/** A folder Mizar created a worktree in: `<repo>/.claude/worktrees/<name>[/...]`. */
function isMizarWorktree(dir: string | null | undefined): boolean {
  return Boolean(dir && /[\\/]\.claude[\\/]worktrees[\\/][^\\/]+/.test(dir));
}

/** What he is told when the cleanup kept something; null when the worktree and its branch went. */
export function cleanupNote(r: WorktreeCleanupResult): string | null {
  if (r.removed && r.branch_deleted) return null;
  if (!r.removed) return `The worktree stays: ${r.kept_because ?? "git did not remove it"}`;
  return `The worktree was removed; its branch stays (${r.kept_because ?? "not merged"}).`;
}

/** After a session in a Mizar worktree ended: remove it when its project asks for that. */
async function cleanupAfterSession(projectId: string, dir: string | null | undefined): Promise<string | null> {
  if (!dir || !isMizarWorktree(dir) || !worktreeSetupOf(projectId).cleanup) return null;
  const r = await cleanupWorktree(dir);
  return cleanupNote(r);
}

/** The pane of a session in a worktree closed with End: clean up, and say what stayed. */
export async function cleanupAfterEnd(projectId: string, label: string, dir: string | null | undefined): Promise<void> {
  try {
    const note = await cleanupAfterSession(projectId, dir);
    if (note) await import("@/components/pane/use-pane-attention").then((m) => m.notifyNotice({ event: "error", title: `${label}: worktree`, body: note, projectId }));
  } catch (err) {
    console.warn("[worktree] cleanup failed", err);
  }
}

// ------------------------------------------------------------------ the run, shown in the waiting pane
/** How many output lines the overlay keeps. */
export const SETUP_LINES = 8;

/**
 * Run the project's setup command in the new worktree for the pane `tabId` (its overlay shows the
 * output as it comes). Resolves "start" when the setup went through, else his choice on the
 * overlay: start the session anyway, or remove the worktree.
 */
export async function runSetupForTab(tabId: string, dir: string, command: string): Promise<SetupChoice> {
  const { useTabsStore } = await import("@/stores/tabsStore");
  const { listenEvent, runWorktreeSetup } = await import("@/lib/tauri");
  const patch = (lines: string[], failure: string | null) =>
    useTabsStore.setState((s) => ({
      tabs: s.tabs.map((t) => (t.tabId === tabId ? { ...t, spawnPhase: "setup" as const, spawnSetup: { lines, failure } } : t)),
    }));
  const runId = `${tabId}-${Date.now()}`;
  let lines: string[] = [];
  patch(lines, null);
  const unlisten = listenEvent<{ run_id: string; line: string }>("worktree-setup-line", (p) => {
    if (p.run_id !== runId) return;
    lines = [...lines, p.line].slice(-SETUP_LINES);
    patch(lines, null);
  });
  await unlisten.ready; // the lines are heard from the first one
  let result: WorktreeSetupResult;
  try {
    result = await runWorktreeSetup(dir, command, runId);
  } catch (err) {
    result = { outcome: { kind: "not_finished" }, tail: [String(err)] };
  } finally {
    unlisten();
  }
  // B756: the pane closed while the setup ran
  if (!useTabsStore.getState().tabs.some((t) => t.tabId === tabId)) return "closed";
  const failure = setupFailureText(result);
  if (!failure) return "start";
  patch(result.tail.slice(-SETUP_LINES), failure);
  return awaitSetupChoice(tabId);
}
