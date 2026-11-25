// T617 M3 capture: serialize a hidden-xterm.js buffer into a stable, row-indexed text dump.
// Zero-padded `NNNN|<line>` prefixes let the M3 menu parser be authored against exact row
// positions; right-trim only (xterm's translateToString(true) already trims trailing cells);
// trailing blank rows are dropped so the dump ends at the last real content line.

interface BufferLineLike {
  translateToString(trim: boolean): string;
}
interface BufferLike {
  length: number;
  getLine(i: number): BufferLineLike | undefined;
}

export function serializeBuffer(buf: BufferLike, length: number): string {
  const lines: string[] = [];
  for (let i = 0; i < length; i++) {
    const raw = buf.getLine(i)?.translateToString(true) ?? "";
    const trimmed = raw.replace(/\s+$/, "");
    lines.push(`${String(i).padStart(4, "0")}|${trimmed}`);
  }
  while (lines.length && /^\d{4}\|$/.test(lines[lines.length - 1])) lines.pop();
  return lines.length ? lines.join("\n") : "<empty buffer>";
}
