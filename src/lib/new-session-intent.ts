// T1877 (owner s851): what a NEW session of a project starts on. Owner principle 2026-09-28: what it starts on is Claude Code's own
// settings for the project folder (read, never written, by the launcher); the sidebar's skip chip
// is the only launch-wide override, and a session's picker changes that session only.

import { ccDefaultEffort, ccDefaultModel, ccDefaultPermissionMode } from "@/lib/tauri";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { resolvedModelName } from "@/lib/model-families";
import { toCliModelId } from "@/lib/model-id";
import { reopenTab } from "@/lib/reopen-tab";
import { PRODUCT } from "@/lib/product";

/** A permission mode as the statusline's short word (skip / edits / plan / auto / manual). */
export function permShortLabel(mode: string): string {
  if (mode === "bypassPermissions" || mode === "on") return "skip";
  if (mode === "acceptEdits") return "edits";
  if (mode === "plan") return "plan";
  // s829 - CC's fourth cycled mode. Spelled out rather than left to the fallthrough below, because
  // the fallthrough is the arm for ids we do NOT understand; `auto` is one we do, and it is the one
  // whose misreading (as `ask`) understated what the session could do. Label = CC's own word, so
  // the chip and the terminal a few pixels below it say the same thing. (Opus chose it, s829.)
  if (mode === "auto") return "auto";
  // B250 A21 (QA run C01 / C05 / C07): Claude Code 2.1.303 names its default mode "manual mode on";
  // the chip says the same word (it said "ask").
  if (mode === "default" || mode === "off" || mode === "") return "manual";
  return mode;
}

/** What Claude Code's settings say a new session in a folder starts on; `null` = not set there. */
export interface CcLaunchSettings {
  model: string | null;
  effort: string | null;
  permission: string | null;
}

const launchCache = new Map<string, Promise<CcLaunchSettings>>();

/** Read (once per folder; `force` re-reads) the model, effort and permission mode Claude Code's
 *  settings give a new session in `workingDir`. Never throws: an unreadable value is `null`. */
export function readCcLaunchSettings(workingDir: string, force = false): Promise<CcLaunchSettings> {
  const hit = launchCache.get(workingDir);
  if (hit && !force) return hit;
  const p = (async () => {
    const model = await ccDefaultModel(workingDir).catch(() => null);
    const [effort, permission] = await Promise.all([
      ccDefaultEffort(workingDir, model).catch(() => null),
      ccDefaultPermissionMode(workingDir).catch(() => null),
    ]);
    return { model, effort: effort?.level ?? null, permission };
  })();
  launchCache.set(workingDir, p);
  return p;
}

/** "Opus 5.5 · high · ask (Claude Code settings)" - what a new session starts on. The skip chip is
 *  the one launcher override, and the summary says so. `null` settings = not read yet. */
export function newSessionSummary(
  settings: CcLaunchSettings | null,
  dspOn: boolean,
  pick: { model?: string; effort?: string } | null = null,
): string {
  if (!settings) return "reading Claude Code settings…";
  // B38: the pick the launcher remembers for the project outranks Claude Code's settings.
  const m = (pick?.model ? toCliModelId(pick.model) ?? pick.model : null) ?? settings.model?.trim();
  const model = m ? resolvedModelName(m) : "Claude Code's default model";
  const effort = pick?.effort ?? (settings.effort?.trim() || "default effort");
  const perm = dspOn ? `skip (${PRODUCT} override)` : permShortLabel(settings.permission?.trim() ?? "");
  const source = pick ? `remembered by ${PRODUCT} for this project` : "Claude Code settings";
  return `${model} · ${effort} · ${perm} (${source})`;
}

/** Restart a session with a new model / effort as flags (the spawn passes them): only when it cannot
 *  switch live (no live session, or the live write failed). B542 (owner 2026-11-19: "why
 *  did the model change close the session instead of changing the model in it?"): a live session,
 *  fresh or not, switches with `/model` / `/effort` (B255 puts Claude Code's global default back);
 *  T1877's restart of a fresh session cost a --bg stop + start and left him without the pane. */
export async function restartWith(tabId: string, patch: { model?: string; effort?: string }): Promise<boolean> {
  const tab = useTabsStore.getState().tabs.find((t) => t.tabId === tabId);
  if (!tab) return false;
  // B2: the restart replaces the tab (new tab id) - the unsent draft and attachments carried over.
  // the same session with its conversation; one that never got a message starts fresh (B793)
  const resume = tab.session?.session_id ? { resume_uuid: tab.session.session_id } : {};
  await reopenTab(tab, { ...tab.overrides, ...resume, ...patch }, { title: false });
  window.dispatchEvent(
    new CustomEvent("lc-system-msg", {
      detail: {
        text: `${Object.entries(patch).map(([k, v]) => `${k} → ${v}`).join(", ")} (session restarted with the flag; Claude Code's global default untouched)`,
      },
    }),
  );
  return true;
}

/**
 * B26 (owner decision 2026-09-29, option a) - superseded for new sessions by B38 (owner 2026-09-30):
 * a pick is also remembered per project (project-pick-memory) and new sessions there start on it.
 * The pickers say what a pick does. The same condition the pickers act on:
 *   - a live PTY session (B542: fresh or not) types `/model` or `/effort`, which Claude Code
 *     saves as its default for new sessions in EVERY project ("…saved as your default for new
 *     sessions", measured in the owner's transcripts up to Fable 5.1) - B255: the launcher puts
 *     that default back at once, so the pick is this session's only;
 *   - a session that is not live restarts with
 *     `--model` / `--effort`, which is this session only and saved nowhere.
 */
export function pickScope(
  tab: Pick<Tab, "tabId" | "overrides" | "status"> & { session?: { session_id: string } | null },
  kind: "model" | "effort",
): { short: string; note: string } {
  const live = Boolean(tab.session?.session_id) && tab.status === "ready";
  if (live) {
    // B255: the launcher puts Claude Code's user-wide default back at once (cc_default_guard.rs).
    return {
      short: "Applies now, to this session",
      note: `Applies now, to this session only: Claude Code saves a /${kind} as its user-wide default, and ${PRODUCT} puts that default back at once. New sessions in this project start on it too - ${PRODUCT} remembers it here, over the project's own .claude/settings.json.`,
    };
  }
  return {
    short: "Restarts this session",
    note: `This session restarts with the new ${kind}. New sessions in this project start on it too - ${PRODUCT} remembers it here, over the project's own .claude/settings.json.`,
  };
}
