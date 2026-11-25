// B486 (owner 2026-11-08: "the plugin delivers something at session start - what is it, how should
// Mizar show it?"; the maintainer's pick: as recommended). A Claude Code plugin's notice is a
// `system/informational` record with `level: "notice"` whose content starts "<plugin>: " - MEASURED
// over ten days of his transcripts: 163 such records, every one a plugin's, while Claude Code's own
// notices carry other levels ("warning", or none). The pane drew them under "ℹ Claude Code:" (B305),
// so the plugin read as Claude Code. Consecutive notices of one plugin become ONE card signed by it.

import type { RenderedMessage } from "@/lib/claude-session";

/** The title a plugin card's system block carries: `plugin:<name>`. */
export const PLUGIN_NOTICE_TITLE = "plugin:";

const NOTICE_RE = /^([a-z][\w.-]{0,63}): ([\s\S]+)$/;

/** A plugin's notice: its name and the line without the "<name>: " prefix; null for any other record. */
export function parsePluginNotice(evt: { level?: unknown; content?: unknown }): { name: string; line: string } | null {
  if (evt.level !== "notice" || typeof evt.content !== "string") return null;
  const m = NOTICE_RE.exec(evt.content.trim());
  if (!m) return null;
  // A plugin that names itself twice ("gamma: gamma: switches all on") is one sign.
  const line = m[2]!.startsWith(`${m[1]}: `) ? m[2]!.slice(m[1]!.length + 2) : m[2]!;
  return { name: m[1]!, line };
}

/** The plugin whose card a message is, or null. */
export function pluginNoticeName(msg: RenderedMessage | undefined): string | null {
  const b = msg?.role === "system" ? msg.contentBlocks[0] : undefined;
  if (!b || b.type !== "system" || !b.title?.startsWith(PLUGIN_NOTICE_TITLE)) return null;
  return b.title.slice(PLUGIN_NOTICE_TITLE.length);
}

/** The list with this notice added: onto the plugin's card when it is the last row, else a new card. */
export function appendPluginNotice(prev: RenderedMessage[], name: string, line: string): RenderedMessage[] {
  const last = prev[prev.length - 1];
  if (last && pluginNoticeName(last) === name) {
    const b = last.contentBlocks[0] as { type: "system"; text: string; title?: string };
    return [...prev.slice(0, -1), { ...last, contentBlocks: [{ ...b, text: `${b.text}\n${line}` }] }];
  }
  return [
    ...prev,
    {
      id: `plugin-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: "system",
      contentBlocks: [{ type: "system", text: line, title: `${PLUGIN_NOTICE_TITLE}${name}` }],
      timestamp: Date.now(),
      finalized: true,
    },
  ];
}
