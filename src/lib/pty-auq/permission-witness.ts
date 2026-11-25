// B571 (audit QA 2026-11-20, owner 2026-11-20: "can't we take it from code instead of reading the
// terminal?"): a permission card read off the screen showed Claude Code's "Tip:" line as the command
// when the screen came in shifted by one column. The tool call itself is a data contract: Claude Code
// writes the assistant record with the tool_use (name + input) to the transcript before it shows the
// prompt (B519 spike, 2.1.326: the record lands before PreToolUse, PermissionRequest ~90 ms after the
// prompt). So the card's WHAT - the command, its description, the URL - comes from the open tool_use
// of the main session when one matches the prompt; the screen still says WHEN a prompt is up, its
// options and caret, and stays the only source for a subagent's prompt (its tool_use lives in the
// subagent's own transcript) and for a session whose transcript has not caught up.

import type { AuqMenu, PermissionContext } from "./types";
import { fileWitness, mcpWitness } from "./permission-witness-tools";

/** A tool call the transcript showed and no tool_result has answered yet. */
export interface OpenToolUse {
  id: string;
  name: string;
  input: unknown;
}

/** The prompt title Claude Code draws for each tool, and the tool names it may stand for. */
const TITLES: Array<{ re: RegExp; title: string; names: (n: string) => boolean }> = [
  { re: /^Bash command\b/i, title: "Bash command", names: (n) => n === "Bash" },
  { re: /^PowerShell command\b/i, title: "PowerShell command", names: (n) => n === "PowerShell" },
  { re: /^(?:Web )?fetch\b/i, title: "Fetch", names: (n) => n === "WebFetch" },
];

/** The tool calls a transcript record opens: every tool_use block of an assistant message. */
export function toolUsesOf(content: unknown): OpenToolUse[] {
  if (!Array.isArray(content)) return [];
  const out: OpenToolUse[] = [];
  for (const b of content as Array<{ type?: string; id?: string; name?: string; input?: unknown }>) {
    if (b?.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string") {
      out.push({ id: b.id, name: b.name, input: b.input });
    }
  }
  return out;
}


function str(input: unknown, key: string): string | null {
  const v = (input as Record<string, unknown> | null)?.[key];
  return typeof v === "string" && v.trim() ? v : null;
}

function primary(name: string, input: unknown): string | null {
  return name === "WebFetch" ? str(input, "url") : str(input, "command");
}

/** Of several open calls of the prompt's tool, the one whose WHOLE text the screen shows (spaces
 *  aside; a screen shifted one column may have lost the first character). B585 (3, readers audit):
 *  a prefix match took the newer of two calls starting `cd <long path> && npm test …` while Claude
 *  Code asked about the older one - so when the screen does not single one out, there is no witness
 *  and the card keeps the screen's own text. */
function pick(cands: OpenToolUse[], perm: PermissionContext): OpenToolUse | null {
  // B585 reviews (1, E): a single candidate is proven like several, and only by the command / URL
  // rows - the screen shows the call's WHOLE text, nothing more and nothing less. Rows are joined
  // with spaces and whitespace runs collapsed to one space (never removed: "rm -rf /a b" is not
  // "rm -rf /ab"); a one-column shift may have lost the very first character, nothing else. The
  // description is the model's own words about the call and proves nothing.
  const shown = spaced(perm.command ?? "");
  if (!shown) return null;
  const hit = cands.filter((c) => {
    const p = spaced(primary(c.name, c.input) ?? "");
    return p.length >= 2 && (shown === p || shown === p.slice(1));
  });
  return hit.length === 1 ? hit[0]! : null;
}

/** Whitespace runs (row breaks included) collapsed to one space. */
const spaced = (s: string) => s.replace(/\s+/g, " ").trim();

/** "from the <name> agent" - Claude Code naming a subagent as the asker. */
const ASKER_RE = /\bfrom the\b.*\bagent\b/i;

/** A subagent may be running: an open Agent / Task call, or a background one still out (the
 *  lifecycle passes those in as open Agent calls, B585 second review A). */
const subagentRunning = (open: OpenToolUse[]) => open.some((u) => u.name === "Agent" || u.name === "Task");

/** The permission card with its content from the matching open tool call; the menu as it was when
 *  it is not a main-session permission prompt or no open call matches. */
export function withToolUseWitness(menu: AuqMenu, open: OpenToolUse[]): AuqMenu {
  return witnessToolUse(menu, open) ?? menu;
}

/** B585 review: the witnessed card, or null when no open call is proven to be this prompt's (the
 *  caller then keeps the screen - and must not treat the prompt's call as delivered). `menu` is
 *  always the card as the SCREEN read it, never one a witness already rewrote. */
export function witnessToolUse(menu: AuqMenu, open: OpenToolUse[]): AuqMenu | null {
  const perm = menu.permission;
  if (menu.source !== "permission" || !perm || perm.agent || !open.length) return null;
  // B585 reviews (B): a title naming an asker that did not parse (wrapped at some gap) is no
  // main-session prompt - "· from" in the title, or "from the … agent" in it or in the first
  // description row (where a wrapped asker lands).
  const firstDesc = (perm.description ?? "").split("\n")[0] ?? "";
  if (/·\s*from\b/i.test(perm.tool ?? "") || ASKER_RE.test(perm.tool ?? "") || ASKER_RE.test(firstDesc)) return null;
  // B585 (5): the file tools' and MCP tools' prompts (`permission-witness-tools.ts`).
  const file = fileWitness(menu, perm, open);
  if (file !== undefined) return file;
  const mcp = mcpWitness(menu, perm, open);
  if (mcp !== undefined) return mcp;
  // B585 second review (A): a command taller than the screen ("…" + its last rows, no title) is never
  // witnessed - two commands can share the visible tail, and the head was never on screen.
  // The title row may carry a wrapped tail ("Bash command T" on a shifted screen): match its start.
  const kind = TITLES.find((t) => t.re.test((perm.tool ?? "").trim()));
  if (!kind) return null;
  // B585 second review (B): while a subagent runs, its prompt and a main-session one can read alike.
  if (subagentRunning(open)) return null;
  const use = pick(open.filter((u) => kind.names(u.name)), perm);
  if (!use) return null;
  const command = primary(use.name, use.input);
  if (!command) return null;
  const description = use.name === "WebFetch" ? perm.description : (str(use.input, "description") ?? null);
  return { ...menu, permission: { ...perm, tool: kind.title, command, description } };
}
