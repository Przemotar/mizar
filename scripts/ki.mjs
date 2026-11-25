// B277 (the retrospective: KNOWN_ISSUES.md was edited 183 times through hand-written Python, about
// 27 minutes of generation): `pnpm ki` - the backlog edits as commands.
//   pnpm ki add "<line without the leading '- '>"      a new line at the top of § Backlog, after the
//                                                        dated handoff lines
//   pnpm ki done <id> "<text after the id>"            replaces the line that starts with `· <id> ·`
//                                                        with `- <date> · <id> · <text>` (put
//                                                        `**DONE (next release)**` in the text)
//   pnpm ki show <id>                                   prints that line
//   pnpm ki handoff "<line without the leading '- '>"  replaces the handoff line(s) at the top of
//                                                        § Backlog; the old ones move to the top of
//                                                        KNOWN_ISSUES-done.md § Superseded handoffs
// Lines are matched by their id field (`· B276 ·`), never by position.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "KNOWN_ISSUES.md");
const DONE_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "KNOWN_ISSUES-done.md");

/** The handoff lines (with their sub-lines) at the top of § Backlog, as [start, end) indices. */
function handoffSpan(lines) {
  const head = lines.findIndex((l) => /^## Backlog\b/.test(l));
  if (head === -1) throw new Error("no ## Backlog section");
  let i = head + 1;
  while (i < lines.length && !lines[i].startsWith("- ")) i++;
  const start = i;
  while (i < lines.length && /^- [^·]*· handoff/.test(lines[i])) {
    i++;
    while (i < lines.length && /^\s+- /.test(lines[i])) i++;
  }
  return [start, i];
}

/** Inserts a line after the § Backlog intro and the handoff lines at its top. Pure. */
export function addLine(text, line) {
  const lines = text.split("\n");
  const [, end] = handoffSpan(lines);
  lines.splice(end, 0, line.startsWith("- ") ? line : `- ${line}`);
  return lines.join("\n");
}

/** B277 (C): replaces the current handoff with `line`; the old handoff lines go to the top of the
 *  done file's "### Superseded handoffs" section, so § Backlog keeps one handoff. Pure. */
export function handoffLine(known, done, line) {
  const k = known.split("\n");
  const [start, end] = handoffSpan(k);
  const old = k.slice(start, end);
  k.splice(start, end - start, line.startsWith("- ") ? line : `- ${line}`);
  const d = done.split("\n");
  const h = d.findIndex((l) => /^### Superseded handoffs\b/.test(l));
  if (h === -1) throw new Error("no ### Superseded handoffs section in KNOWN_ISSUES-done.md");
  let at = h + 1;
  while (at < d.length && d[at].trim() === "") at++;
  d.splice(at, 0, ...old);
  return { known: k.join("\n"), done: d.join("\n"), moved: old.length };
}

/** The index of the top-level line whose id field is `id`. */
function findId(lines, id) {
  const re = new RegExp(`^- [^·]*· ${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} ·`);
  const hits = lines.map((l, i) => (re.test(l) ? i : -1)).filter((i) => i > -1);
  if (hits.length === 0) throw new Error(`no line with id ${id}`);
  if (hits.length > 1) throw new Error(`${hits.length} lines with id ${id} - edit by hand`);
  return hits[0];
}

/** Replaces the line of `id` (its sub-lines stay). Pure. B351: a line opened from a report keeps
 *  its `report <stamp>` field, or the session-start scan lists that report as new again. */
export function doneLine(text, id, rest, date) {
  const lines = text.split("\n");
  const i = findId(lines, id);
  const stamps = lines[i].match(/report \d{4}-\d{2}-\d{2}-\d{4}/g) ?? [];
  const kept = [...new Set(stamps)].filter((s) => !rest.includes(s));
  lines[i] = `- ${date} · ${id} · ${kept.map((s) => `${s} · `).join("")}${rest}`;
  return lines.join("\n");
}

export function showLine(text, id) {
  const lines = text.split("\n");
  return lines[findId(lines, id)];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, a, b] = process.argv.slice(2);
  // B558: the backlog is the maintainer's and stays in the private repository.
  if (!existsSync(FILE)) {
    console.error("ki: no KNOWN_ISSUES.md here - the backlog is kept by the maintainer; use GitHub issues");
    process.exit(1);
  }
  const text = readFileSync(FILE, "utf8");
  const date = new Date().toISOString().slice(0, 10);
  if (cmd === "add" && a) {
    writeFileSync(FILE, addLine(text, a.startsWith("- ") || /^\d{4}-/.test(a) ? a : `${date} · ${a}`));
    console.log("ki: added");
  } else if (cmd === "done" && a && b) {
    writeFileSync(FILE, doneLine(text, a, b, date));
    console.log(`ki: ${a} rewritten`);
  } else if (cmd === "handoff" && a) {
    const r = handoffLine(text, readFileSync(DONE_FILE, "utf8"), a.startsWith("- ") || /^\d{4}-/.test(a) ? a : `${date} · ${a}`);
    writeFileSync(FILE, r.known);
    writeFileSync(DONE_FILE, r.done);
    console.log(`ki: handoff replaced; ${r.moved} old line(s) archived`);
  } else if (cmd === "show" && a) {
    console.log(showLine(text, a));
  } else {
    console.error('usage: pnpm ki add "<line>" | pnpm ki done <id> "<text>" | pnpm ki show <id> | pnpm ki handoff "<line>"');
    process.exit(2);
  }
}
