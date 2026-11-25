// T1402 (s691): active @path token detection at the caret — the @-file-mention sibling of
// slash-token.ts (T569 #14). Pure (no React/Tauri) so it is unit-testable. Fires for an "@"
// typed at a word boundary; the filter may contain "/" and "." (path characters), so it does
// NOT collide with activeSlashToken (whose "/" must itself start a word).

export interface AtTokenMatch {
  /** Lowercased text after the "@" up to the caret (the path filter). */
  filter: string;
  /** Index of the "@" in the input string (for token-only replacement on insert). */
  start: number;
}

export function activeAtToken(text: string, cursor: number): AtTokenMatch | null {
  const upto = text.slice(0, Math.max(0, Math.min(cursor, text.length)));
  let atIdx = -1;
  for (let j = upto.length - 1; j >= 0; j--) {
    const ch = upto[j]!;
    if (/\s/.test(ch)) break; // whitespace before a token-start "@" → no active token
    if (ch === "@" && (j === 0 || /\s/.test(upto[j - 1]!))) {
      atIdx = j;
      break;
    }
  }
  if (atIdx === -1) return null;
  const token = upto.slice(atIdx + 1);
  if (/\s/.test(token)) return null;
  return { filter: token.toLowerCase(), start: atIdx };
}

/** Rank file paths for the @ picker: basename prefix > path prefix > basename substring >
 * path substring. Returns filtered+sorted (stable within rank), capped by `max`. */
export function rankPathMatches(paths: string[], filter: string, max = 50): string[] {
  if (!filter) return paths.slice(0, max);
  const f = filter.toLowerCase();
  const scored: Array<{ p: string; s: number }> = [];
  for (const p of paths) {
    const lower = p.toLowerCase();
    const base = lower.split(/[\\/]/).pop() ?? lower;
    let s: number;
    if (base.startsWith(f)) s = 0;
    else if (lower.startsWith(f)) s = 1;
    else if (base.includes(f)) s = 2;
    else if (lower.includes(f)) s = 3;
    else continue;
    scored.push({ p, s });
  }
  scored.sort((a, b) => a.s - b.s);
  return scored.slice(0, max).map((x) => x.p);
}
