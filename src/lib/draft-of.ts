// B621: one draft from messages that were written as payloads (their files' paths on the last line).

/** The words of a payload whose last line is its attached paths (the send appends them). */
function wordsOf(text: string, paths: string[] = []): string {
  if (paths.length === 0) return text.trim();
  const line = paths.join(" ");
  const t = text.trim();
  if (t === line) return "";
  return t.endsWith(`\n\n${line}`) ? t.slice(0, -line.length - 2).trim() : t;
}

export interface Draft {
  text: string;
  attachmentPaths: string[];
}

/** One draft from several messages, oldest first: their words a blank line apart, their files once. */
export function draftOf(items: { text: string; attachmentPaths?: string[] }[]): Draft {
  const words = items.map((i) => wordsOf(i.text, i.attachmentPaths)).filter(Boolean);
  const paths = [...new Set(items.flatMap((i) => i.attachmentPaths ?? []))];
  return { text: words.join("\n\n"), attachmentPaths: paths };
}
