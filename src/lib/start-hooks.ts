// B487 (owner 2026-11-08: "the plugin delivers something at session start - what does it inject?";
// the maintainer's pick: as recommended). A SessionStart hook's text (startup, resume, /clear) goes into the
// model's context and neither the terminal nor the pane drew it, so nothing said the start added
// context. The hooks of one start are ONE quiet folded row; it opens to each hook's name and text.

import type { RenderedMessage } from "@/lib/claude-session";

/** The title the row's system block carries. */
export const START_HOOKS_TITLE = "start-hooks";

export interface StartHook {
  name: string;
  content: string;
  /** the text's whole length (Rust caps what crosses) */
  chars: number;
}

/** The hooks a row holds, or null when the message is not such a row. */
export function startHooksOf(msg: RenderedMessage | undefined): StartHook[] | null {
  const b = msg?.role === "system" ? msg.contentBlocks[0] : undefined;
  if (!b || b.type !== "system" || b.title !== START_HOOKS_TITLE) return null;
  try {
    const v = JSON.parse(b.text) as unknown;
    return Array.isArray(v) ? (v as StartHook[]) : null;
  } catch {
    return null;
  }
}

/** The list with this hook added: onto the start's row when it is the last row, else a new row. */
export function appendStartHook(prev: RenderedMessage[], hook: StartHook): RenderedMessage[] {
  const last = prev[prev.length - 1];
  const held = startHooksOf(last);
  if (last && held) {
    const b = last.contentBlocks[0] as { type: "system"; text: string; title?: string };
    return [...prev.slice(0, -1), { ...last, contentBlocks: [{ ...b, text: JSON.stringify([...held, hook]) }] }];
  }
  return [
    ...prev,
    {
      id: `start-hooks-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: "system",
      contentBlocks: [{ type: "system", text: JSON.stringify([hook]), title: START_HOOKS_TITLE }],
      timestamp: Date.now(),
      finalized: true,
    },
  ];
}

/** "3.1k chars" / "640 chars". */
export function charsLabel(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k chars` : `${n} chars`;
}

/** B929 (D0096): the start hooks Claude Code stopped at their limit, ONE folded row. */
export const SLOW_HOOKS_TITLE = "slow-start-hooks";

export interface SlowHook {
  /** The script's file, or the event when no command came with the record. */
  name: string;
  command: string;
  limitMs: number | null;
}

/** The hook's own name: the first script its command runs, else its program. Pure. */
export function hookName(command: string, fallback: string): string {
  const files = command.match(/[^\s"'\\/]+\.(?:py|sh|mjs|cjs|js|ts|ps1|cmd|bat|exe)(?=["'\s]|$)/gi) ?? [];
  const name = files.find((f) => !/\.exe$/i.test(f)) ?? files[0] ?? fallback;
  return command.includes("${CLAUDE_PLUGIN_ROOT}") ? `${name} (plugin)` : name;
}

export function slowHooksOf(text: string): SlowHook[] {
  try {
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v) ? (v as SlowHook[]) : [];
  } catch {
    return [];
  }
}

/** The list with this stopped hook added: onto the start's row when it is the last row, else a new row. */
export function appendSlowHook(prev: RenderedMessage[], hook: SlowHook): RenderedMessage[] {
  const last = prev[prev.length - 1];
  const b = last?.role === "system" ? last.contentBlocks[0] : undefined;
  if (last && b?.type === "system" && b.title === SLOW_HOOKS_TITLE) {
    return [...prev.slice(0, -1), { ...last, contentBlocks: [{ ...b, text: JSON.stringify([...slowHooksOf(b.text), hook]) }] }];
  }
  return [
    ...prev,
    {
      id: `slow-hooks-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: "system",
      contentBlocks: [{ type: "system", text: JSON.stringify([hook]), title: SLOW_HOOKS_TITLE }],
      timestamp: Date.now(),
      finalized: true,
    },
  ];
}
