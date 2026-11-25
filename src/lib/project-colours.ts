// B230 (owner 2026-10-18, via the registry agent: "every agent a different colour", set quickly, not
// one by one; then "maybe the file should be created automatically when a project is added, so it is
// known there is such a config file"): a project added to the list gets a `.mizar.json` with a
// colour no other project shows yet, and one action gives the existing projects distinct colours.
// The pool is the Project settings swatches (28 since the maintainer's pick C), dealt in `DEALING_ORDER`; with more
// projects than swatches the least-used one is taken, so colours repeat as evenly as they can.

import { DEALING_ORDER, orderProjects, resolveProjectColor } from "./project-prefs";
import { readAgentExtras } from "./agent-extras";
import { useAgentsStore } from "@/stores/agentsStore";
import { useProjectFileStore } from "@/stores/projectFileStore";
import { useProjectPrefsStore } from "@/stores/projectPrefsStore";

export const DISTINCT_POOL: readonly string[] = DEALING_ORDER.map((hex) => hex.toLowerCase());

/** The pool colour used least among `used` (case-insensitive); ties go to the pool's order. */
export function nextFreeColour(used: readonly string[], pool: readonly string[] = DISTINCT_POOL): string {
  const counts = new Map(pool.map((hex) => [hex, 0]));
  for (const hex of used) {
    const key = hex.toLowerCase();
    if (counts.has(key)) counts.set(key, counts.get(key)! + 1);
  }
  let best = pool[0];
  for (const hex of pool) if (counts.get(hex)! < counts.get(best)!) best = hex;
  return best;
}

/** One colour per project in `order`: a project in `fixed` (its own file names a colour) keeps it,
 *  the others get the least-used pool colour in turn. */
export function planDistinctColours(
  order: readonly string[],
  fixed: Readonly<Record<string, string>>,
  pool: readonly string[] = DISTINCT_POOL,
): Record<string, string> {
  const out: Record<string, string> = {};
  const used: string[] = order.filter((id) => fixed[id]).map((id) => fixed[id]);
  for (const id of order) {
    if (fixed[id]) {
      out[id] = fixed[id];
      continue;
    }
    const hex = nextFreeColour(used, pool);
    out[id] = hex;
    used.push(hex);
  }
  return out;
}

/** Every project's colour as the dots show it now (file, this machine's pick, config, auto). */
async function shownColours(): Promise<Record<string, string>> {
  const agents = useAgentsStore.getState().agents;
  const extras = await readAgentExtras().catch(() => []);
  const files = useProjectFileStore.getState().byId;
  const local = useProjectPrefsStore.getState().colors;
  const out: Record<string, string> = {};
  for (const a of agents) {
    const override = files[a.id]?.color ?? local[a.id];
    out[a.id] = resolveProjectColor(a.id, extras.find((e) => e.id === a.id)?.color, override);
  }
  return out;
}

/** A project just added: its folder gets `.mizar.json` with the least-used colour, unless the
 *  folder already has one with a colour (a cloned repository that carries its own). Returns the
 *  write error, or null. */
export async function seedProjectColour(id: string): Promise<string | null> {
  const files = useProjectFileStore.getState();
  await files.loadOne(id);
  if (useProjectFileStore.getState().byId[id]?.color) return null;
  const shown = await shownColours();
  const used = Object.entries(shown).filter(([other]) => other !== id).map(([, hex]) => hex);
  const hex = nextFreeColour(used);
  const err = await files.write(id, { color: hex });
  // an unwritable folder keeps the colour on this machine (as a pick in Project settings does)
  if (err) useProjectPrefsStore.getState().setColor(id, hex);
  return err;
}

/** The one-time action: every project in the sidebar's order gets a distinct colour written into
 *  its file; a project whose file already names a colour keeps it. Returns the projects whose file
 *  could not be written (they keep the colour on this machine). */
export async function giveEveryProjectItsOwnColour(): Promise<string[]> {
  const agents = useAgentsStore.getState().agents;
  const ids = orderProjects(agents.map((a) => a.id), useProjectPrefsStore.getState().order);
  await useProjectFileStore.getState().loadAll(ids);
  const files = useProjectFileStore.getState().byId;
  const fixed: Record<string, string> = {};
  for (const id of ids) if (files[id]?.color) fixed[id] = files[id].color!;
  const plan = planDistinctColours(ids, fixed);
  const failed: string[] = [];
  for (const id of ids) {
    if (fixed[id]) continue;
    const err = await useProjectFileStore.getState().write(id, { color: plan[id] });
    if (err) failed.push(id);
    // this machine's pick follows, so a stale local pick never disagrees with the file
    useProjectPrefsStore.getState().setColor(id, plan[id]);
  }
  return failed;
}
