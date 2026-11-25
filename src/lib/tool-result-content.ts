// T1748 (s832) — the parts a tool result's content array can hold.
//
// MEASURED: a `tool_result` whose content is an array can contain `{type:"text"}`, `{type:"image"}`
// and `{type:"tool_reference", tool_name:"SendMessage"}` (2 in the s832 transcript, from
// `ToolSearch`). Every widget flattened the array with `c?.text ?? JSON.stringify(c)`, so a
// tool_reference printed as raw JSON — the launcher showing its own plumbing where a tool NAME
// belongs.

/** The tool names referenced by a result's content parts, in order, de-duplicated. */
export function toolReferenceNames(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const names: string[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const p = part as { type?: unknown; tool_name?: unknown };
    if (p.type !== "tool_reference") continue;
    const name = typeof p.tool_name === "string" && p.tool_name.trim() ? p.tool_name.trim() : null;
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}
