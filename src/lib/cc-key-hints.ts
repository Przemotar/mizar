// B851: the one reader of the key row Claude Code draws under its dialogs and prompts
// (`↑/↓ to navigate · enter to select · esc to cancel`). Its wording moved three times in one month
// (2.1.337 put every row in one order, 2.1.341 wrote the keys in lower case), and each reader with a
// pattern of its own over the row went blind: a permission prompt lost its tool and command. A reader
// asks here WHAT the row offers; the case, the order and the other hints on the row do not matter.

export interface KeyHint {
  /** the key as drawn, in lower case: `esc`, `enter`, `↑/↓`, `ctrl+x r` */
  key: string;
  /** what it does, in lower case: `cancel`, `go back`, `amend` */
  does: string;
}

const ARROWS = "[↑↓←→](?:\\s*\\/?\\s*[↑↓←→])?";
const NAMED = "esc(?:ape)?|enter|return|↵|tab|space|backspace|delete|any key|arrow keys|tab\\/arrow keys|[a-z/?]";
const CHORD = "(?:ctrl|alt|shift|cmd|meta|opt|option)\\+\\S+(?: (?:ctrl\\+)?[a-z])?(?: twice)?";
const KEY = `(?:${CHORD}|${ARROWS}|${NAMED})`;
/** One hint: a key, or several for the same thing (`Esc/Enter/Space to close`, `esc or q to close`). */
const HINT_RE = new RegExp(`^(?:press )?(${KEY}(?:(?:\\s*/\\s*|\\s+or\\s+)${KEY})*)\\s+to\\s+(\\S.*)$`, "i");

/** The hints on one row, in the order drawn; a part that is no key hint is left out. Pure. */
export function keyHints(row: string): KeyHint[] {
  const out: KeyHint[] = [];
  for (const part of row.split(/\s*[·⋅]\s*/)) {
    const m = HINT_RE.exec(part.trim());
    if (!m) continue;
    const key = m[1]!.toLowerCase().replace(/\s*\/\s*/g, "/").replace(/([↑↓←→])\s*(?=[↑↓←→])/g, "$1/");
    out.push({ key, does: m[2]!.trim().toLowerCase() });
  }
  return out;
}

/** A hint at the right end of a row that says something else (2.1.352+: ` Bash command · from the x agent
 *  ctrl+x r to report unwanted prompt · 1 of 2`): a chord, which no title holds. */
const TRAILING_HINT_RE = new RegExp(`\\s+${CHORD}\\s+to\\s+[^·⋅]+?(?:\\s*[·⋅](?=\\s*\\d)|\\s*$)`, "i");

/** The row without that hint; what follows it (the count) stays. Pure. */
export const withoutTrailingHint = (row: string): string => row.replace(TRAILING_HINT_RE, "");

/** What `key` does on this row (`"cancel"`), or null when the row does not offer it. Pure. */
export function hintFor(row: string, key: string): string | null {
  return keyHints(row).find((h) => h.key.split(/\/| or /).includes(key) || h.key === key)?.does ?? null;
}

/** Does the row offer every one of these (`{ enter: "select", esc: "cancel" }`)? A list is any of it. Pure. */
export function offers(row: string, want: Record<string, string | readonly string[]>): boolean {
  return Object.entries(want).every(([key, does]) => {
    const has = hintFor(row, key);
    return has !== null && (typeof does === "string" ? has === does : does.includes(has));
  });
}

/** Is the whole row key hints, with nothing else on it (and, given `count`, exactly that many)? Pure. */
export function isHintRow(row: string, count?: number): boolean {
  const parts = row.split(/\s*[·⋅]\s*/).filter((p) => p.trim()).length;
  return parts > 0 && keyHints(row).length === parts && (count === undefined || parts === count);
}

/** Does ↑/↓ walk a list here? Pure. */
export const movesInList = (row: string): boolean => ["navigate", "move"].includes(hintFor(row, "↑/↓") ?? "");

/** s792's drift sensor, LOOSER than any reader: a row that says some choice is open on the screen,
 *  also when a repaint cut it (`❯n1.rSubmitlanswersab/Arrow keys to navigate · Esc to cancel`). */
const CHOICE_HINT_RE = /(Enter|↵)\s*(to|=)?\s*(select|choose|confirm)|Tab\/Arrow|Esc to cancel|↑\/↓/i;
export const looksLikeChoiceHint = (row: string): boolean => CHOICE_HINT_RE.test(row);
