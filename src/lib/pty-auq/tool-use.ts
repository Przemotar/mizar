// The AskUserQuestion menu from the tool_use payload, and its merge with the screen's menu.
// B83: split out of `lib/pty-auq.ts`; import from `@/lib/pty-auq`.

import type { AuqOption, AuqMenu } from "./types";

/** s792 — build an AuqMenu from the AskUserQuestion tool_use payload in the TRANSCRIPT.
 *
 *  Why this exists next to the buffer parser: the buffer parser reads a RENDERING (the TUI menu)
 *  and therefore breaks whenever the CLI restyles it — measured on CC 2.1.220, where it returned
 *  null on every poll and the question never reached the operator. The tool_use payload is a DATA
 *  contract and carries the same question verbatim.
 *
 *  Deliberate limits, stated rather than hidden:
 *   - `selected` is set on the FIRST option because the TUI opens with the caret there. That is an
 *     assumption about the CLI, but a far smaller one than parsing its layout, and the keystroke
 *     path computes a RELATIVE move from it.
 *   - only the first question is surfaced. A multi-question AUQ walks tab-by-tab and the buffer
 *     parser (which sees the tab bar and the Submit screen) remains the right reader for that;
 *     this fallback covers the single-question case, which is the common one.
 */
export function auqMenuFromToolUse(input: unknown): AuqMenu | null {
  return auqMenusFromToolUse(input)[0] ?? null;
}

/** s836 pt.1 - ALL questions of an AskUserQuestion tool_use, one menu each.
 *
 *  The owner's smoke caught the multi-question case: the card was built from the terminal buffer,
 *  where two repaint frames of a 2-question menu had overlapped into one line
 *  ("<- T[]oTerminal 5[]sBash-edits f(tick)rSubmitte->n"). The payload was never ambiguous; the
 *  RENDERING was. So the card's CONTENT now comes from here, and the buffer is demoted to what only
 *  it can know: that a menu is on screen, and which row the caret sits on.
 *
 *  Each returned menu carries the FULL tab-title list when there is more than one question, so the
 *  card can say which question of how many it is showing.
 */
/** T1755 — why an AskUserQuestion payload produced NO menu, as a name a log line can carry.
 *
 *  `auqMenusFromToolUse` returns `[]` for four different reasons and the caller could not tell them
 *  apart, so a payload it could not read left no trace at all — the EARS acceptance asks for the
 *  opposite ("log the parse error with the block id"). One of these is real and measured: in the
 *  real s843 session, block `toolu_01AgLeEtNUXVioc9tLrUyAwa` reached the transcript as
 *  `{"__unparsedToolInput": {...}}` because Claude Code itself rejected the call with an
 *  InputValidationError. That is not a question waiting for him; it is a call that never happened,
 *  and the difference matters to whoever reads the log.
 *
 *  `null` = the payload is readable. */
export type AuqPayloadError = "no-input" | "unparsed-tool-input" | "no-questions" | "no-options";

export function auqToolUsePayloadError(input: unknown): AuqPayloadError | null {
  if (!input || typeof input !== "object") return "no-input";
  if ("__unparsedToolInput" in (input as Record<string, unknown>)) return "unparsed-tool-input";
  const questions = (input as { questions?: unknown }).questions;
  if (!Array.isArray(questions) || questions.length === 0) return "no-questions";
  return auqMenusFromToolUse(input).length ? null : "no-options";
}

export function auqMenusFromToolUse(input: unknown): AuqMenu[] {
  if (!input || typeof input !== "object") return [];
  const questions = (input as { questions?: unknown }).questions;
  if (!Array.isArray(questions) || questions.length === 0) return [];
  const tabTitles =
    questions.length > 1
      ? questions.map((x, i) =>
          typeof (x as { header?: unknown })?.header === "string"
            ? (x as { header: string }).header
            : `Q${i + 1}`,
        )
      : null;
  const menus: AuqMenu[] = [];
  for (const [qIndex, raw] of questions.entries()) {
    const q = raw as {
      question?: unknown;
      header?: unknown;
      multiSelect?: unknown;
      options?: unknown;
    };
    const rawOptions = Array.isArray(q.options) ? q.options : [];
    const options: AuqOption[] = rawOptions
      .map((o, i) => {
        const label = typeof (o as { label?: unknown })?.label === "string" ? (o as { label: string }).label : "";
        const descRaw = (o as { description?: unknown })?.description;
        const desc = typeof descRaw === "string" && descRaw.trim() ? descRaw : undefined;
        // T1777: the schematic Claude Code renders beside the list, straight from the payload.
        const previewRaw = (o as { preview?: unknown })?.preview;
        const preview = typeof previewRaw === "string" && previewRaw.trim() ? previewRaw : undefined;
        return { index: i + 1, label, desc, preview, selected: i === 0 } as AuqOption;
      })
      .filter((o) => o.label);
    if (options.length === 0) continue;
    const header =
      typeof q.question === "string" && q.question.trim()
        ? q.question
        : typeof q.header === "string"
          ? q.header
          : "";
    menus.push({
      header,
      options,
      tabTitles,
      ...(tabTitles ? { tabIndex: qIndex } : {}),
      // B585 (24a): a single question keeps its header chip.
      ...(!tabTitles && typeof q.header === "string" && q.header.trim() && q.header !== header ? { topic: q.header.trim() } : {}),
      multiSelect: q.multiSelect === true,
    });
  }
  return menus;
}

/** Normalize a label for cross-source matching: the TUI truncates and re-wraps, so only a
 *  whitespace-collapsed, case-folded PREFIX is ever comparable. */
function labelKey(label: string): string {
  return label.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 24);
}

/** How alike two normalized labels are, 0..1 (Dice coefficient over character bigrams).
 *
 *  A strict prefix test is not enough: the screen the card is built from is a RENDERING, and a
 *  half-repainted frame drops characters INSIDE a word ("Color A" arrived as "Colo A"). Dice
 *  tolerates that while still scoring an unrelated row ("Yes, allow all") near zero, which is what
 *  keeps a permission prompt from being dressed up as a pending question.
 */
function labelSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b || a.startsWith(b) || b.startsWith(a)) return 1;
  const grams = (x: string) => {
    const out = new Map<string, number>();
    for (let i = 0; i < x.length - 1; i++) out.set(x.slice(i, i + 2), (out.get(x.slice(i, i + 2)) ?? 0) + 1);
    return out;
  };
  const ga = grams(a);
  const gb = grams(b);
  let shared = 0;
  let total = 0;
  ga.forEach((n) => (total += n));
  gb.forEach((n, g) => {
    total += n;
    shared += Math.min(n, ga.get(g) ?? 0);
  });
  return total === 0 ? 0 : (2 * shared) / total;
}

/** Above this, two labels are the same row seen through two different windows. Calibrated on the
 *  s836 frames: "color a" vs "colo a" = 0.73; "color a" vs "yes, allow all" = 0. */
const LABEL_MATCH = 0.6;

/** T1852 - is a card row and a terminal row the same option? Same tolerance the merge uses. */
export function sameOptionLabel(a: string, b: string): boolean {
  return labelSimilarity(labelKey(a), labelKey(b)) >= LABEL_MATCH;
}

/** s836 pt.1 - one card built from BOTH sources, each contributing only what it actually knows.
 *
 *  - the transcript (`menus`) owns every piece of TEXT: the question, the option labels, the
 *    descriptions, the tab titles, whether the question is multi-select;
 *  - the buffer (`buffer`) owns the LIVE state: which row the caret is on, which checkboxes the TUI
 *    has accepted, claude's preamble for this turn (not in the JSONL while the turn is paused), and
 *    the extra rows the TUI adds itself ("Other", "Chat about this") which are drivable but exist in
 *    no payload.
 *
 *  Returns null when the two cannot be matched - a guess here mis-answers the agent, so a failed
 *  match degrades to "use the buffer menu as before", never to a blend of two questions.
 */
export function mergeAuqMenus(menus: AuqMenu[], buffer: AuqMenu): AuqMenu | null {
  if (!menus.length) return null;
  // The resume dialog and CC's permission prompt are not AskUserQuestion at all - never merge them
  // into a question payload that happens to be pending.
  if (buffer.source) return null;
  const bufKeys = buffer.options.map((o) => labelKey(o.label));
  const headerKey = labelKey(buffer.header);
  let best: { menu: AuqMenu; score: number } | null = null;
  for (const m of menus) {
    let score = m.options.filter((o) =>
      bufKeys.some((b) => labelSimilarity(b, labelKey(o.label)) >= LABEL_MATCH),
    ).length;
    if (headerKey && labelSimilarity(labelKey(m.header), headerKey) >= LABEL_MATCH) score += 2;
    if (!best || score > best.score) best = { menu: m, score };
  }
  if (!best || best.score === 0) return null;
  const picked = best.menu;

  // Map each transcript option onto its buffer row (label prefix), so the caret and the checkbox
  // land on the right row even when the TUI reordered nothing but truncated everything.
  const usedBuf = new Set<number>();
  const options: AuqOption[] = picked.options.map((o, i) => {
    const key = labelKey(o.label);
    let bi = buffer.options.findIndex(
      (b, j) => !usedBuf.has(j) && labelSimilarity(labelKey(b.label), key) >= LABEL_MATCH,
    );
    if (bi < 0 && i < buffer.options.length && !usedBuf.has(i)) bi = i; // positional fallback
    if (bi >= 0) usedBuf.add(bi);
    const b = bi >= 0 ? buffer.options[bi] : undefined;
    return {
      index: i + 1,
      label: o.label,
      ...(o.desc ? { desc: o.desc } : {}),
      // T1777: the preview belongs to the PAYLOAD option — a buffer row cannot carry it.
      ...(o.preview ? { preview: o.preview } : {}),
      selected: b?.selected ?? false,
      ...(b?.checked !== undefined ? { checked: b.checked } : {}),
    };
  });
  // The TUI's own extra rows ("Other", "Chat about this") exist in no payload but ARE drivable.
  buffer.options.forEach((b, j) => {
    if (usedBuf.has(j)) return;
    options.push({ ...b, index: options.length + 1 });
  });
  // A card whose caret is nowhere is undrivable (the click path computes a RELATIVE move) - fall
  // back to the TUI's opening position, row 0, exactly as auqMenusFromToolUse assumes.
  if (!options.some((o) => o.selected) && options.length) options[0]!.selected = true;

  return {
    ...(buffer.screenKey ? { screenKey: buffer.screenKey } : {}),
    header: picked.header,
    options,
    tabTitles: picked.tabTitles,
    ...(picked.tabIndex !== undefined ? { tabIndex: picked.tabIndex } : {}),
    ...((picked.topic ?? buffer.topic) ? { topic: (picked.topic ?? buffer.topic)! } : {}),
    ...(buffer.preamble ? { preamble: buffer.preamble } : {}),
    // s842 obs 28: only the buffer can know this — while the turn is paused the transcript has no
    // assistant record for the turn at all.
    ...(buffer.pendingText ? { pendingText: buffer.pendingText } : {}),
    multiSelect: picked.multiSelect,
    ...(buffer.buttonRow ? { buttonRow: true } : {}),
    ...(buffer.noChatRow ? { noChatRow: true } : {}), // B883
  };
}
