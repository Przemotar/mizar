// B38 (owner 2026-09-30, reverses the B26 / 2026-09-28 "no per-project defaults" ruling): the
// launcher remembers the model and effort last picked in a project and starts that project's NEW
// sessions with them as flags. Why flags and not a settings file: Claude Code's `/model` saves only
// the user-wide default, which a project's own `.claude/settings.json` outranks (measured: the
// owner's project pinned fable-5-1 medium, so every pick "came back" as Fable). `--model` /
// `--effort` outrank every settings file and the launcher writes into no project's tree (rule 3).
// A resume gets nothing from here: Claude Code restores the session's own model (s811).
//
// A convenience of this machine's launcher, so localStorage (per-viewer, may be empty): every read
// and write is guarded and an empty store means "follow Claude Code's settings", as before B38.

export interface ProjectPick {
  model?: string;
  effort?: string;
}

const KEY = "cl.projectPick.v1";

function readAll(): Record<string, ProjectPick> {
  try {
    const raw = window.localStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === "object" ? (v as Record<string, ProjectPick>) : {};
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, ProjectPick>): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage unavailable: the pick still applies to this session, it is just not remembered.
  }
  window.dispatchEvent(new CustomEvent("lc-project-pick-changed"));
}

/** What new sessions in this project start on, or null = Claude Code's own settings decide. */
export function projectPick(agentId: string): ProjectPick | null {
  const p = readAll()[agentId];
  if (!p || (!p.model && !p.effort)) return null;
  return p;
}

/** Remember a pick. "auto" (the picker's "Claude Code default" row) forgets that half. */
export function rememberProjectPick(agentId: string, patch: ProjectPick): void {
  if (!agentId) return;
  const all = readAll();
  const next: ProjectPick = { ...all[agentId] };
  for (const k of ["model", "effort"] as const) {
    const v = patch[k];
    if (v === undefined) continue;
    if (!v || v === "auto") delete next[k];
    else next[k] = v;
  }
  if (next.model || next.effort) all[agentId] = next;
  else delete all[agentId];
  writeAll(all);
}

/** "Use Claude Code's setting": forget both halves for this project. */
export function forgetProjectPick(agentId: string): void {
  const all = readAll();
  if (!(agentId in all)) return;
  delete all[agentId];
  writeAll(all);
}

/** "Opus 5.5 · high" style line for the pickers and the sidebar tooltip. */
export function projectPickLabel(p: ProjectPick, modelName: (m: string) => string): string {
  return [p.model ? modelName(p.model) : null, p.effort ?? null].filter(Boolean).join(" · ");
}
