// B585 (5, 6) (readers audit 2026-11-20, QA C04 / C17 / C43 on Claude Code 2.1.329): the B571 witness
// took a permission card's content from the open tool call for Bash, PowerShell and Fetch only. The
// file tools' prompts were still read off the screen - a 120-line Write showed its last 7 rows with
// no name and no count (the title and the top of the file had scrolled off), and two Edits of one
// file could not be told apart - and an MCP call's arguments wrapped at the screen's width. The call
// carries the path, the content and the arguments; the screen keeps the caret and the options.
//
// NEVER GUESS (B585 review, security: he approves what the card shows): a card takes its content
// from a call only when the screen PROVES it is that call - the path the prompt names, and whatever
// of the file or the change is on screen agreeing with the call; for MCP the server, the tool and
// the arguments. Anything less, or two calls that both fit, and the card keeps the screen.
//
// Return values: `undefined` = not this kind of prompt (the caller tries others); `null` = this
// kind, but no call is proven to be its call; a menu = the witnessed card.

import type { AuqMenu, PermissionContext, PermissionFile } from "./types";
import { fileFromQuestion } from "./permission";
import type { OpenToolUse } from "./permission-witness";

function str(input: unknown, key: string): string | null {
  const v = (input as Record<string, unknown> | null)?.[key];
  return typeof v === "string" ? v : null;
}

/** The file tools' prompt titles (2.1.303+: "Create file", "Edit file"; a notebook: "Edit notebook"),
 *  and the question each asks when a tall prompt pushed its title off the screen. */
const FILE_TITLES: Array<{ re: RegExp; ask: RegExp; title: string; names: (n: string) => boolean }> = [
  {
    re: /^(?:Create|Write|Overwrite) file\b/i,
    ask: /^Do you want to (?:create|overwrite)\b/i,
    title: "Create file",
    names: (n) => n === "Write",
  },
  {
    re: /^Edit notebook\b/i,
    ask: /^Do you want to make this edit to\b.*\.ipynb\??$/i,
    title: "Edit notebook",
    names: (n) => n === "NotebookEdit",
  },
  {
    re: /^Edit file\b/i,
    ask: /^Do you want to make this edit\b/i,
    title: "Edit file",
    names: (n) => n === "Edit" || n === "MultiEdit",
  },
];

const normPath = (p: string) =>
  p
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .toLowerCase();

const baseOf = (p: string) => normPath(p).split("/").pop() ?? "";

/** The file the prompt names: its path row first (it carries the folders), then the question
 *  ("Do you want to create long.txt?"). The two disagreeing = nothing is proven. */
function shownFile(menu: AuqMenu, perm: PermissionContext): string | null {
  const row = (perm.command ?? "").split("\n")[0]?.trim() || null;
  const asked = fileFromQuestion(menu.header ?? "");
  if (row && asked && baseOf(row) !== baseOf(asked)) return null;
  return row ?? asked;
}

function filePathOf(input: unknown): string | null {
  return str(input, "file_path") || str(input, "notebook_path");
}

/** The path the screen shows, as the call names it: the same path, or the call's absolute path ending
 *  in the screen's (relative to the session's folder) at a separator. Never a prefix or a basename
 *  of a different folder. */
function samePath(callPath: string, shown: string): boolean {
  const a = normPath(callPath);
  const b = normPath(shown);
  return a.length > 0 && b.length > 0 && (a === b || a.endsWith(`/${b}`));
}

/** The numbered rows of the screen's excerpt: `  114 row 114` -> { n: 114, text: "row 114" }. */
function numberedRows(excerpt: string): Array<{ n: number; text: string }> {
  const out: Array<{ n: number; text: string }> = [];
  for (const l of excerpt.split("\n")) {
    const m = /^\s*(\d+) (.*)$/.exec(l);
    if (m) out.push({ n: Number(m[1]), text: m[2]!.trimEnd() });
  }
  return out;
}

/** A Write's visible excerpt agrees with the call's content: every numbered row on screen is that
 *  row of the content (a row Claude Code wrapped shows its start), at least one of them not blank
 *  (blank rows alone prove nothing, second review D); with both of the excerpt's rules on screen
 *  (`whole`) the file's last row number is the content's row count. */
function writeRowsAgree(content: string, excerpt: string, whole: boolean): boolean {
  const rows = content.split("\n");
  if (rows.length > 1 && rows[rows.length - 1] === "") rows.pop();
  const shown = numberedRows(excerpt);
  if (!shown.some(({ text }) => text.trim())) return false;
  if (whole && Math.max(...shown.map((r) => r.n)) !== rows.length) return false;
  return shown.every(({ n, text }) => {
    const row = (rows[n - 1] ?? "").trimEnd();
    // third review: exact equality only - a prefix proves nothing (a row Claude Code wrapped keeps the screen)
    return n <= rows.length && (text.length > 0 ? row === text : row.trim() === "");
  });
}

/** What an Edit changes: its old and new text (MultiEdit: every edit; a notebook: the new source). */
function editPairs(name: string, input: unknown): Array<{ old: string; new: string }> {
  if (name === "MultiEdit") {
    const edits = (input as { edits?: unknown } | null)?.edits;
    if (!Array.isArray(edits)) return [];
    return edits.map((e) => ({ old: str(e, "old_string") ?? "", new: str(e, "new_string") ?? "" }));
  }
  if (name === "NotebookEdit") return [{ old: "", new: str(input, "new_source") ?? "" }];
  return [{ old: str(input, "old_string") ?? "", new: str(input, "new_string") ?? "" }];
}

/** The screen excerpt's marked rows (`2 -two` / `2 +TWO`); context rows (`1  one`) carry no mark. */
function markedRows(excerpt: string): { del: string[]; add: string[] } {
  const del: string[] = [];
  const add: string[] = [];
  for (const l of excerpt.split("\n")) {
    const m = /^\s*\d+ ([-+])(.*)$/.exec(l);
    if (m) (m[1] === "-" ? del : add).push(m[2]!.trimEnd());
  }
  return { del, add };
}

/** Every removed row on screen is a row of the call's old text, every added one a row of its new
 *  text (a wrapped row shows its start), and at least one row is marked. */
function editProven(use: OpenToolUse, marked: { del: string[]; add: string[] }): boolean {
  if (!marked.del.length && !marked.add.length) return false;
  const pairs = editPairs(use.name, use.input);
  const olds = pairs.flatMap((p) => p.old.split("\n").map((r) => r.trimEnd()));
  const news = pairs.flatMap((p) => p.new.split("\n").map((r) => r.trimEnd()));
  // third review: exact rows only, as for a Write
  const inRows = (rows: string[], t: string) => rows.some((r) => r === t);
  return marked.del.every((t) => inRows(olds, t)) && marked.add.every((t) => inRows(news, t));
}

/** A subagent may be running: the main session's Agent / Task call has no result yet. */
const subagentRunning = (open: OpenToolUse[]) => open.some((u) => u.name === "Agent" || u.name === "Task");

/** Is the title row off screen? Then nothing says who asks, and the file's head was never shown. */
export function fileTitleOff(perm: PermissionContext): boolean {
  return !(perm.tool ?? "").trim() || perm.titleOffScreen === true;
}

/** The Write calls among `uses` the screen proves are this prompt's: the title on screen, the path
 *  it names, and every visible row of the file. Shared with the transcript lookup
 *  (`pending-approval.ts`), which adds the same subagent guard. */
export function writesShownBy<T>(menu: AuqMenu, uses: Array<{ use: T; path: string; content: string }>): T[] {
  const perm = menu.permission;
  if (!perm || perm.agent || fileTitleOff(perm) || /·\s*from\b/i.test(perm.tool ?? "")) return [];
  const shown = shownFile(menu, perm);
  if (!shown) return [];
  const whole = menu.excerptWhole === true;
  return uses.filter((u) => samePath(u.path, shown) && writeRowsAgree(u.content, menu.preamble ?? "", whole)).map((u) => u.use);
}

/** A file tool's permission card from its open call (see the return values above). */
export function fileWitness(menu: AuqMenu, perm: PermissionContext, open: OpenToolUse[]): AuqMenu | null | undefined {
  const title = (perm.tool ?? "").trim();
  const header = (menu.header ?? "").trim();
  const kind = title ? FILE_TITLES.find((t) => t.re.test(title)) : FILE_TITLES.find((t) => t.ask.test(header));
  if (!kind) return undefined;
  const shown = shownFile(menu, perm);
  if (!shown) return null;
  // B585 review (8) + second review (A): with the title row off screen nothing says the main session
  // asks, and the file's head was never shown - no witness. While a subagent runs (an open Agent /
  // Task call or a background one still out), its prompt can read like the main session's - none.
  if (fileTitleOff(perm) || subagentRunning(open)) return null;
  const onPath = open.filter((u) => kind.names(u.name) && samePath(filePathOf(u.input) ?? "", shown));
  const tool = title || kind.title;
  const excerpt = menu.preamble ?? "";
  if (kind.title === "Create file") {
    const proven = writesShownBy(
      menu,
      onPath.flatMap((u) => {
        const content = str(u.input, "content");
        return content === null ? [] : [{ use: u, path: filePathOf(u.input)!, content }];
      }),
    );
    if (proven.length !== 1) return null;
    const use = proven[0]!;
    const path = filePathOf(use.input)!;
    const name = path.replace(/\\/g, "/").split("/").pop() || shown;
    const rows = str(use.input, "content")!.split("\n");
    if (rows.length > 1 && rows[rows.length - 1] === "") rows.pop();
    const width = String(rows.length).length;
    const file: PermissionFile = {
      title: `${tool} ${name}`,
      name,
      path,
      text: rows.map((r, n) => `${String(n + 1).padStart(width)} ${r}`).join("\n"),
      lineCount: rows.length,
    };
    return { ...menu, permission: { ...perm, tool, command: name, file } };
  }
  // An Edit: the change rows on screen must be this call's (two calls on one file: only one may fit).
  // Third review: with no -/+ rows on screen the path alone proves nothing - the screen stays.
  // Claude Code's numbered excerpt (line numbers, context rows) is what the card shows.
  const proven = onPath.filter((u) => editProven(u, markedRows(excerpt)));
  if (proven.length !== 1) return null;
  const path = filePathOf(proven[0]!.input)!;
  const name = path.replace(/\\/g, "/").split("/").pop() || shown;
  return { ...menu, permission: { ...perm, tool, command: name } };
}

// MCP: Claude Code names the call "<server> — <Tool>: (MCP)" - under a "Tool use" title with the
// arguments between `╌` rules as `key: value` rows (2.1.329, `permission-mcp-ruled-2.1.329.txt`), or
// inline as "<server> - <Tool> (MCP)(key: value, ...)" (2.1.310, B375).

/** `mcp__everything__echo` -> { server: "everything", tool: "echo" }. */
function mcpParts(name: string): { server: string; tool: string } | null {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? { server: m[1]!, tool: m[2]! } : null;
}

/** The arguments the way Claude Code lists them between rules: one `key: value` row each, the value
 *  as JSON. */
export function mcpArgsText(input: unknown): string {
  if (!input || typeof input !== "object" || Array.isArray(input)) return JSON.stringify(input ?? null);
  return Object.entries(input as Record<string, unknown>)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join("\n");
}

/** "<server> — <Tool>: (MCP)", "<server> - <Tool> (MCP)(args)" or "<server> - <tool>(args) (MCP)". */
const MCP_ROW_RE = /^(.+?)\s+[—–-]\s+([^(:]+?)(?:\(([\s\S]*?)\))?:?\s*\(MCP\)(?:\(([\s\S]*)\))?\s*$/;

/** A server or tool name as compared: case and punctuation aside ("claude_ai_Drive" = "claude-ai-drive"). */
const mcpName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The screen's tool title names the call's tool: the same name, or the server's display title for
 *  it with its trailing " Tool" word ("Echo Tool" = "echo"). Only the TOOL title loses that word
 *  (second review F) - a server named "...tool" keeps it. */
const sameMcpTool = (title: string, tool: string) =>
  mcpName(title) === mcpName(tool) || mcpName(title.replace(/\s+tool\s*$/i, "")) === mcpName(tool);

/** Arguments as compared: whitespace runs collapsed to one space, never removed (second review F). */
const spaced = (s: string) => s.replace(/\s+/g, " ").trim();

/** An MCP tool's permission card from its open call (see the return values above). */
export function mcpWitness(menu: AuqMenu, perm: PermissionContext, open: OpenToolUse[]): AuqMenu | null | undefined {
  if (!/^Tool use\b/i.test((perm.tool ?? "").trim())) return undefined;
  if (subagentRunning(open)) return null;
  // The row naming the call: the description under a "Tool use" title (2.1.329), or the command row (2.1.310).
  const fromDesc = MCP_ROW_RE.exec((perm.description ?? "").trim());
  const fromCmd = fromDesc ? null : MCP_ROW_RE.exec(spaced(perm.command ?? ""));
  const row = fromDesc ?? fromCmd;
  if (!row) return null;
  const server = mcpName(row[1]!);
  const toolTitle = row[2]!;
  // The arguments as the screen shows them: the rows between the rules, or the inline parentheses.
  const inline = row[3] ?? row[4];
  if (fromCmd && inline === undefined) return null;
  const screenArgs = spaced(fromDesc && inline === undefined ? (perm.command ?? "") : (inline ?? ""));
  const proven = open.filter((u) => {
    const p = mcpParts(u.name);
    if (!p || mcpName(p.server) !== server || !sameMcpTool(toolTitle, p.tool)) return false;
    const args = mcpArgsText(u.input);
    return spaced(inline === undefined ? args : args.split("\n").join(", ")) === screenArgs;
  });
  if (proven.length !== 1) return null;
  const use = proven[0]!;
  // The screen's "<server> — <Tool>: (MCP)" row stays as Claude Code drew it; arguments listed
  // between rules come from the call (whole, unwrapped); inline ones stay as drawn.
  return fromDesc && inline === undefined ? { ...menu, permission: { ...perm, command: mcpArgsText(use.input) } } : { ...menu };
}
