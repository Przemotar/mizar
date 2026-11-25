// T1770 F17 (owner s846 12:12) — "a viewer for the subagent definitions we have available, so I
// can read exactly what they carry and how they are configured".
//
// A definition is a markdown file with YAML frontmatter: `<project>/.claude/agents/*.md` and
// `~/.claude/agents/*.md`. Rust reads the two directories whole (`cc_agent_definitions`); the
// parsing lives HERE so there is one parser with one test rather than a Rust half and a TS half
// that drift.
//
// Honesty rule, the same one the skills screen follows: a field the file does not carry comes back
// `null` and renders as "-". The built-in types have NO file at all (Claude Code ships them), so
// they are listed by name, marked `builtin`, and claim nothing else.

export interface AgentDefinitionFile {
  file_name: string;
  /** `project` | `user` */
  scope: string;
  path: string;
  raw: string;
}

export type AgentDefinitionSource = "project" | "user" | "builtin";

export interface AgentDefinition {
  /** frontmatter `name` when present, otherwise the file stem. */
  name: string;
  source: AgentDefinitionSource;
  description: string | null;
  /** frontmatter `tools`, as a list. A file that names none inherits them: `null`, not `[]`. */
  tools: string[] | null;
  model: string | null;
  effort: string | null;
  /** everything after the frontmatter - the agent's system prompt. */
  body: string;
  /** the whole file, for the Raw view. Empty for a built-in: there is no file. */
  raw: string;
  /** absolute path, or null for a built-in. */
  path: string | null;
}

/**
 * The types Claude Code ships with no file on disk. Listed so the viewer answers "what can I
 * dispatch", not merely "what did I write myself"; each one says it has no file rather than
 * showing an invented configuration.
 */
export const BUILTIN_AGENT_NAMES = ["general-purpose", "Explore", "Plan", "claude-code-guide"];

function unquote(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    return t.slice(1, -1);
  }
  return t;
}

/** `a, b, c` or `[a, b]` or a YAML block list - all three shapes appear in real files. */
function parseList(value: string, blockItems: string[]): string[] | null {
  if (blockItems.length > 0) return blockItems;
  const v = value.trim().replace(/^\[/, "").replace(/\]$/, "");
  if (!v) return null;
  const items = v
    .split(",")
    .map((s) => unquote(s))
    .filter((s) => s.length > 0);
  return items.length > 0 ? items : null;
}

/**
 * Split the frontmatter off and read the five keys the viewer prints. Deliberately not a YAML
 * engine: these files are flat `key: value` plus the occasional `- item` list, and a dependency
 * that parses anchors and multi-document streams would buy nothing here.
 */
export function parseAgentDefinition(raw: string, fallbackName: string): {
  name: string;
  description: string | null;
  tools: string[] | null;
  model: string | null;
  effort: string | null;
  body: string;
} {
  const normalised = raw.replace(/\r\n/g, "\n");
  const empty = {
    name: fallbackName,
    description: null,
    tools: null,
    model: null,
    effort: null,
    body: normalised.trim(),
  };
  if (!normalised.startsWith("---")) return empty;
  const end = normalised.indexOf("\n---", 3);
  if (end === -1) return empty;
  const front = normalised.slice(normalised.indexOf("\n") + 1, end);
  const body = normalised.slice(normalised.indexOf("\n", end + 1) + 1);

  const scalars = new Map<string, string>();
  const lists = new Map<string, string[]>();
  let currentKey: string | null = null;
  for (const line of front.split("\n")) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && currentKey) {
      const list = lists.get(currentKey) ?? [];
      list.push(unquote(item[1]!));
      lists.set(currentKey, list);
      continue;
    }
    const kv = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    currentKey = kv[1]!.toLowerCase();
    scalars.set(currentKey, kv[2]!);
  }
  const scalar = (k: string): string | null => {
    const v = scalars.get(k);
    if (v === undefined) return null;
    const t = unquote(v);
    return t.length > 0 ? t : null;
  };

  return {
    name: scalar("name") ?? fallbackName,
    description: scalar("description"),
    tools: parseList(scalars.get("tools") ?? "", lists.get("tools") ?? []),
    model: scalar("model"),
    effort: scalar("effort"),
    body: body.trim(),
  };
}

/**
 * The viewer's list: every file found, plus the built-ins that no file describes. A built-in whose
 * name a project file already uses is NOT added twice - the file is the more specific answer.
 */
export function buildAgentDefinitions(files: AgentDefinitionFile[]): AgentDefinition[] {
  const out: AgentDefinition[] = files.map((f) => {
    const parsed = parseAgentDefinition(f.raw, f.file_name);
    return {
      ...parsed,
      source: f.scope === "project" ? "project" : "user",
      raw: f.raw,
      path: f.path,
    };
  });
  const named = new Set(out.map((a) => a.name.toLowerCase()));
  for (const name of BUILTIN_AGENT_NAMES) {
    if (named.has(name.toLowerCase())) continue;
    out.push({
      name,
      source: "builtin",
      description: null,
      tools: null,
      model: null,
      effort: null,
      body: "",
      raw: "",
      path: null,
    });
  }
  return out;
}
