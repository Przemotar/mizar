import { useEffect, useState } from "react";
import { useColorOverrides } from "@/stores/projectFileStore";
import { readAgentExtras, type AgentExtended } from "@/lib/agent-extras";
import { resolveProjectColor } from "@/lib/project-prefs";
import { calmColor } from "@/lib/calm-color";

// Shared project identity-color resolver for every surface that names a project
// (sidebar rows, Resume list, pane-header breadcrumb, ...). Same precedence
// everywhere: user override -> the project's own color -> stable auto-palette.
// The project list is read once per app (module cache), not per component mount.

let tomlCache: AgentExtended[] | null = null;
let tomlInflight: Promise<AgentExtended[]> | null = null;

function loadToml(): Promise<AgentExtended[]> {
  if (tomlCache) return Promise.resolve(tomlCache);
  tomlInflight ??= readAgentExtras()
    .then((list) => {
      tomlCache = list;
      return list;
    })
    .catch(() => {
      tomlCache = [];
      return [] as AgentExtended[];
    });
  return tomlInflight;
}

/** Returns a resolver: project/agent id -> identity color hex, as it is drawn (B911: muted, calm-color.ts). Reactive to
 *  user overrides (prefs store) and to the one-time project-list load. */
export function useProjectColorResolver(): (id: string) => string {
  // B148: a project's `.mizar.json` colour wins over this machine's pick.
  const overrides = useColorOverrides();
  const [toml, setToml] = useState<AgentExtended[]>(tomlCache ?? []);
  useEffect(() => {
    if (!tomlCache) void loadToml().then(setToml);
  }, []);
  return (id: string) =>
    calmColor(resolveProjectColor(id, toml.find((a) => a.id === id)?.color, overrides[id]));
}
