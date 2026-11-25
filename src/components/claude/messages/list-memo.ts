// What lets the message list skip work on a re-render: per-row caching by dependencies, stable values, and the rows it never draws.
// B83: split out of `Messages.tsx`.

import { useRef, type ReactNode } from "react";
import type { RenderedMessage } from "@/lib/claude-session";
import { parseLocalCommandRow } from "@/lib/slash-token";
import type { KnownAgent } from "@/lib/agent-directory";
import type { RenderUnit } from "@/lib/action-grouping";

/** T1894: one list row's element and the inputs it was built from. */
export interface CachedRow {
  deps: readonly unknown[];
  el: ReactNode;
}

export function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}

/** What a unit is drawn from: the message or block objects themselves (a streaming update replaces
 *  only the objects it changed), and for a group each step's identity. */
export function unitDeps(unit: RenderUnit): unknown[] {
  if (unit.kind === "message") return ["message", unit.msg];
  if (unit.kind === "block") return ["block", unit.msgId, unit.block];
  return ["group", unit.id, ...unit.items.flatMap((it) => [it.kind, it.msgId, it.block, "itemKey" in it ? it.itemKey : undefined])];
}

/** Keep the previous value while `equal` says the new one is the same, so its identity is stable. */
export function useStableValue<T>(value: T, equal: (a: T, b: T) => boolean): T {
  const ref = useRef(value);
  if (ref.current !== value && !equal(ref.current, value)) ref.current = value;
  return ref.current;
}

export function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}

export function sameAgentDirectory(a: Map<string, KnownAgent>, b: Map<string, KnownAgent>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, x] of a) {
    const y = b.get(id);
    if (!y || x.agentType !== y.agentType || x.description !== y.description || x.model !== y.model) return false;
  }
  return true;
}

/** s845 L14 point 1 — a local-command row that renders NOTHING: the caveat envelope, and the
 *  invocation row s839 already dropped. Both still cost a list row, which is empty space. */
export function isSilentLocalCommandRow(msg: RenderedMessage): boolean {
  if (msg.role !== "user") return false;
  const text = msg.contentBlocks.find((b) => b.type === "text");
  if (!text || text.type !== "text") return false;
  const kind = parseLocalCommandRow(text.text)?.kind;
  return kind === "caveat" || kind === "invocation";
}

const SKILL_BODY_RE = /^\s*Base directory for this skill:/;

/** B262 (owner 2026-10-21: "when I run /boost:which I do not see the skill being started ... it
 *  worked before"): a skill run from the `/` menu is recorded as the invocation row (or his typed
 *  bubble that absorbed it) and then an isMeta row with the skill's body - which the normal view
 *  hides as injected context (T1876), so nothing said the skill ran. Such a pair is drawn as the
 *  same Skill row a model-called skill gets ("Loaded skill boost:which", the body in its preview),
 *  right after the command; the body row goes. A local command (`/effort`) has no body: untouched. */
export function withSlashSkillRows(messages: RenderedMessage[]): RenderedMessage[] {
  let out: RenderedMessage[] | null = null;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role !== "user") continue;
    const text = m.contentBlocks.find((b) => b.type === "text");
    if (!text || text.type !== "text") continue;
    const row = parseLocalCommandRow(text.text);
    const typed = row ? null : /^(\/[\w.:-]+)(?:\s+([\s\S]*))?$/.exec(text.text.trim());
    const cmd = row?.kind === "invocation" ? { name: row.name, args: row.args } : typed ? { name: typed[1]!, args: (typed[2] ?? "").trim() } : null;
    if (!cmd) continue;
    // the body row follows within two rows (a caveat envelope may sit between)
    for (let j = i + 1; j <= i + 2 && j < messages.length; j++) {
      const b = messages[j]!;
      const bt = b.role === "user" ? b.contentBlocks.find((x) => x.type === "text") : undefined;
      if (!bt || bt.type !== "text") break;
      if (!SKILL_BODY_RE.test(bt.text)) {
        if (parseLocalCommandRow(bt.text)?.kind === "caveat") continue;
        break;
      }
      const name = cmd.name.replace(/^\//, "");
      const id = `slash-skill-${b.id}`;
      const skill: RenderedMessage = {
        id,
        role: "assistant",
        timestamp: b.timestamp,
        finalized: true,
        contentBlocks: [
          {
            type: "tool_use",
            toolUseId: id,
            toolName: "Skill",
            input: cmd.args ? { skill: name, args: cmd.args } : { skill: name },
            result: { content: `Launching skill: ${name}`, isError: false },
            skillBody: bt.text,
          },
        ],
      };
      out ??= [...messages];
      const at = out.indexOf(b);
      out.splice(at, 1, skill);
      break;
    }
  }
  return out ?? messages;
}
