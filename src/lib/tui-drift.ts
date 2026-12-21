// T1728 (s829) — the PARSER-drift gate: does Claude Code still draw the screens this launcher parses?
//
// ## The disease
//
// The launcher hosts `claude` over a PTY and READS ITS TERMINAL OUTPUT to render menus, permission
// prompts, the workspace-trust dialog, the agents strip and the statusline. Every one of those
// parsers is coupled to wording and glyphs that belong to another program, on another release
// train. When Anthropic moves a caret or rewords a footer, the parser does not throw — it returns
// `null`, and the launcher silently stops recognising the thing.
//
// Thirteen releases went by that way with a broken AskUserQuestion parser. The suite was green the
// whole time, because every parser test asked "does the parser still parse the screen I handed it?"
// — a question whose answer cannot change when Claude Code changes. Tonight it cost twice: the
// trust prompt's detector was DEAD on 2.1.269 while its blind `\r` answered "No, exit", and the
// agents footer had three branches of which two were invisible.
//
// ## What this gate asks instead
//
// Three questions per surface, in `src/lib/tui-fixtures/*.txt`:
//
//   1. RECOGNITION (hermetic, always) — feed the captured screen back to its parser. Fails when
//      OUR side regresses. This is the half the old tests already did, kept because it is cheap.
//   2. AGE (hermetic, always) — the fixture's header names the CC version that DREW it. A fixture
//      older than the installed CLI is itself a finding: "this surface has not been re-captured
//      since 2.1.2xx". Not a failure — a reported number, because re-capturing costs a session.
//   3. BINARY ANCHORS (opt-in: CC_TUI_DRIFT_BIN=1) — does the installed `claude` bundle still
//      contain the CC-owned strings this screen is built from? This is the only half that can
//      notice Claude Code moving, and it needs no live session: the wording is in the shipped
//      single-file executable, which is already on disk.
//
// ## What a MISSING anchor does and does not prove  (instrument honesty)
//
// Many rows are ASSEMBLED at render time — `bypass permissions on (shift+tab to cycle)` and
// `Esc to cancel · Tab to amend` are NOT string literals in any installed binary from 2.1.263 to
// 2.1.270, though both were captured verbatim off a 2.1.263 screen. So absence alone means
// "not extractable", not "gone". The verdict therefore compares TWO binaries whenever both are on
// disk — the installed one, and the one the fixture says drew the screen:
//
//   present in installed                         -> `confirmed`     (KNOW: the wording is still shipped)
//   absent in installed, absent in capture-ver   -> `not-a-literal` (no coverage claimed, and said so)
//   absent in installed, PRESENT in capture-ver  -> `drifted`       (KNOW: the wording was removed)
//   absent in installed, capture-ver unavailable -> `unverifiable`  (DON'T-KNOW, never a pass)
//
// `unverifiable` is deliberately not green. A gate that reports "ok" when it could not look is the
// failure class this file exists to end.

// This module is PURE on purpose: it lives under `src/`, which is the browser app's tree and has no
// node types. Everything that touches the filesystem — walking the fixture directory, and the
// chunked scan of the 200 MB `claude` executable — lives in `tui-drift.test.ts`, which runs in node
// and is excluded from the app's `tsc`. Keeping the verdict logic here is what lets it be unit-
// tested with planted inputs instead of only exercised through a binary nobody can plant into.

/** One captured screen plus the provenance that makes it ageable. */
export interface TuiFixture {
  /** stable id; also the key into the expectation table. */
  surface: string;
  /** the function this screen is fed to, as free text (documentation, not a symbol reference). */
  parser: string;
  /** the Claude Code version that DREW the screen, or `null` when the capture never recorded it. */
  ccVersion: string | null;
  /** when + how it was taken. */
  captured: string;
  /** CC-owned substrings of the screen to look for in the binary. Empty = none extractable. */
  anchors: string[];
  /** one sentence: what recognising this screen means. */
  expect: string;
  /** a newer screen took this one's place: older Claude Codes still draw it, the installed one need not. */
  supersededBy: string | null;
  /** the screen, verbatim, trailing spaces included. */
  lines: string[];
}

const HEADER_KEYS = ["surface", "parser", "cc-version", "captured", "anchors", "expect"] as const;

/** An anchor shorter than this is not evidence: short strings occur by accident in a 200 MB bundle. */
export const MIN_ANCHOR_LENGTH = 12;

/**
 * Parse a fixture file. Throws with the offending file's own words rather than returning a
 * half-built object — a fixture the gate cannot read must stop the gate, not be skipped.
 */
export function parseFixtureFile(text: string, filename = "<fixture>"): TuiFixture {
  const sep = text.indexOf("\n---\n");
  if (sep < 0) throw new Error(`${filename}: no '---' line separating the header from the screen`);
  const header = text.slice(0, sep);
  // The screen is verbatim: no trimming, no trailing-newline games beyond dropping the final one.
  let body = text.slice(sep + "\n---\n".length);
  if (body.endsWith("\n")) body = body.slice(0, -1);

  const fields = new Map<string, string>();
  for (const line of header.split("\n")) {
    const m = /^#\s*([a-z-]+):\s*(.*)$/.exec(line);
    if (m) fields.set(m[1]!, m[2]!.trim());
  }
  for (const k of HEADER_KEYS) {
    if (!fields.has(k)) throw new Error(`${filename}: header is missing '# ${k}:'`);
  }

  const rawAnchors = fields.get("anchors")!;
  // `(none …)` is a first-class answer — it says WHY there is no binary coverage instead of
  // leaving an empty field that reads like an oversight.
  const anchors = rawAnchors.startsWith("(none")
    ? []
    : rawAnchors.split("|").map((s) => s.trim()).filter(Boolean);

  const ccVersionRaw = fields.get("cc-version")!;
  return {
    surface: fields.get("surface")!,
    parser: fields.get("parser")!,
    ccVersion: /^\d+\.\d+\.\d+$/.test(ccVersionRaw) ? ccVersionRaw : null,
    captured: fields.get("captured")!,
    anchors,
    expect: fields.get("expect")!,
    supersededBy: fields.get("superseded-by") ?? null,
    lines: body.split("\n"),
  };
}

/** -1 / 0 / 1 over `x.y.z`. Non-numeric segments sort as 0 — versions here are always numeric. */
export function compareCcVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

export type FixtureAge = "current" | "stale" | "ahead" | "unknown";

/** How far behind the installed CLI this capture is. `unknown` when the capture never said. */
export function fixtureAge(fixtureVersion: string | null, installed: string | null): FixtureAge {
  if (!fixtureVersion || !installed) return "unknown";
  const d = compareCcVersions(fixtureVersion, installed);
  return d === 0 ? "current" : d < 0 ? "stale" : "ahead";
}

export type AnchorVerdict = "confirmed" | "drifted" | "not-a-literal" | "unverifiable";

/**
 * The four-way verdict for one anchor. See this file's header for why absence alone is not drift.
 *
 * @param inInstalled  is the anchor a literal in the INSTALLED binary?
 * @param inCapture    is it a literal in the binary the fixture says drew the screen?
 *                     `null` = that binary is not on disk, so the question was not asked.
 */
export function classifyAnchor(inInstalled: boolean, inCapture: boolean | null): AnchorVerdict {
  if (inInstalled) return "confirmed";
  if (inCapture === true) return "drifted";
  if (inCapture === false) return "not-a-literal";
  return "unverifiable";
}

/**
 * Fixed-string search over a file too large to hold in memory comfortably — the `claude` binary is
 * ~200 MB and reading it whole costs ~465 MB RSS (measured s829). The caller feeds chunks; this
 * keeps an overlap of the longest needle so a match straddling a chunk boundary is still found.
 *
 * The caller decodes those chunks as latin1, which keeps every byte addressable as one char. That
 * is what byte-level anchors need, and it costs nothing: the bundle escapes its own non-ASCII
 * (`←`), so every anchor worth asserting is ASCII to begin with.
 */
export interface NeedleScanner {
  /** Feed the next chunk, in order. Returns true once every needle has been found. */
  feed(chunk: string): boolean;
  /** needle -> was it seen. Complete only after the last chunk (or after `feed` returned true). */
  result(): Map<string, boolean>;
}

/** How an anchor can stand in the binary. The compiled program (2.1.339+) keeps a string with any
 *  non-ASCII character in it as UTF-16, so its ASCII part is found with a zero byte after each letter;
 *  a key hint is read without its case (cc-key-hints), as Claude Code changed it (2.1.341). */
function anchorForms(anchor: string): string[] {
  const words = /^(?:Esc|Enter|Tab|Space) to /.test(anchor) ? [anchor, anchor.toLowerCase()] : [anchor];
  return words.flatMap((w) => [w, [...w].map((c) => `${c}\0`).join("")]);
}

export function createNeedleScanner(needles: readonly string[]): NeedleScanner {
  const found = new Map<string, boolean>(needles.map((n) => [n, false]));
  const forms = new Map(needles.map((n) => [n, anchorForms(n)]));
  const overlap = needles.length === 0 ? 0 : Math.max(...[...forms.values()].flat().map((n) => n.length)) - 1;
  let tail = ""; // the last `overlap` chars of the previous chunk, so boundary matches survive
  return {
    feed(chunk: string): boolean {
      const text = tail + chunk;
      for (const n of needles) {
        if (!found.get(n) && forms.get(n)!.some((f) => text.includes(f))) found.set(n, true);
      }
      tail = overlap > 0 ? text.slice(-overlap) : "";
      return [...found.values()].every(Boolean);
    },
    result: () => new Map(found),
  };
}
