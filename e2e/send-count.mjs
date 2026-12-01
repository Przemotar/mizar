// B626 send set (his pick 2026-11-26, D0024, after B655 / B656 sent his messages 13 and 3 times):
// how many times each message a QA case sent reached Claude Code (its transcript's user rows) and
// how many times the pane shows it (the case's last pane text). Each must be exactly once.
// Pure parts are exported for e2e/send-count.test.mjs; `countSends` reads the files of one run.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** His words as both sides keep them: the line-ending `\` of a typed newline dropped (B658), the
 *  whitespace collapsed. */
export function sendKey(text) {
  // the pane draws markdown: a `code` span loses its backticks
  return String(text).replace(/\\(?=\r?\n|$)/g, "").replace(/`/g, "").replace(/\s+/g, " ").trim();
}

/** How many times `needle` occurs in `hay` (both keyed, non-overlapping). */
export function occurrences(hay, needle) {
  const h = sendKey(hay);
  const n = sendKey(needle);
  if (!n) return 0;
  let count = 0;
  for (let at = h.indexOf(n); at !== -1; at = h.indexOf(n, at + n.length)) count++;
  return count;
}

/** The text of a transcript record that he sent (a user row, not injected context, not a tool result). */
export function userRowText(record) {
  // a message sent mid-turn goes into the running turn as Claude Code's queued_command attachment
  // (MEASURED on 2.1.332: {"type":"attachment","attachment":{"type":"queued_command","prompt":...}})
  if (record?.type === "attachment" && record.attachment?.type === "queued_command") {
    return typeof record.attachment.prompt === "string" ? record.attachment.prompt : null;
  }
  // B621: a slash command Claude Code runs itself is its own record (MEASURED on 2.1.332:
  // {"type":"system","subtype":"local_command","content":"<command-name>/context</command-name>..."})
  if (record?.type === "system" && record.subtype === "local_command" && typeof record.content === "string") {
    return /<command-name>([^<]+)<\/command-name>/.exec(record.content)?.[1] ?? null;
  }
  if (record?.type !== "user" || record.isMeta) return null;
  const c = record.message?.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c) || c.some((b) => b?.type === "tool_result")) return null;
  const words = c.filter((b) => b?.type === "text").map((b) => b.text);
  return words.length ? words.join("\n") : null;
}

/** Every user row of every transcript in `dir` (a case's Claude Code project folder). */
export function userRowsIn(dir) {
  if (!existsSync(dir)) return [];
  const rows = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".jsonl"))) {
    for (const line of readFileSync(join(dir, f), "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const t = userRowText(JSON.parse(line));
        if (t !== null) rows.push(t);
      } catch {
        /* a half-written last line */
      }
    }
  }
  return rows;
}

/** One case: for each sent text, its count in the transcript rows and in the pane text. */
export function countCase(sentTexts, rows, paneText) {
  return sentTexts.map((text) => ({
    text,
    transcript: rows.reduce((n, r) => n + occurrences(r, text), 0),
    bubbles: occurrences(paneText ?? "", text),
  }));
}

/** A count is right when the message went in once and shows once. */
export const sendRight = (c) => {
  // B621: a send may expect other counts ("any" = not counted): a command held to the turn's end and
  // drawn as Claude Code's own block, words his Stop brought back to the box
  const want = (k) => (c.expect?.[k] === undefined ? 1 : c.expect[k]);
  return ["transcript", "bubbles"].every((k) => want(k) === "any" || c[k] === want(k));
};
