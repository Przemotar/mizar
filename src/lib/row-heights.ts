// B640 part 3 (his pick 2026-11-25: before 0.2, the cheap try first): a transcript history mounted
// with react-virtuoso guessed every row's height from the first row it measured, then corrected the
// list's total ~8 times as rows came in (each a synchronous render while the other panes restored
// and he typed). The list is handed a height per row before it mounts instead:
//   (1b) the height this row had the last time it was measured at this width (kept per session,
//        across restarts), else
//   (1)  an estimate from its text: a line of reply text is ~22.5 px at the pane's width, a tool
//        row 30 px, a folded group 34 px (calibrated on a real 400-record tail, 264 rows, 540 px).
import type { RenderUnit } from "@/lib/action-grouping";
import type { ListRow } from "@/lib/background-turns";
import { readLocalJson, removeLocal, writeLocalJson } from "@/lib/local-store";
import { messageText } from "@/lib/mid-turn-queue";

const LINE_PX = 22.5;
const CHAR_PX = 7.2;
const TEXT_PAD_PX = 12;
const BUBBLE_PAD_PX = 36;
const TOOL_ROW_PX = 30;
const GROUP_PX = 34;
const MULTI_GROUP_PX = 86;

/** Wrapped lines of `text` at `cpl` characters per line, a blank line between paragraphs counted. */
function wrappedLines(text: string, cpl: number): number {
  let lines = 0;
  for (const para of text.split("\n")) lines += Math.max(1, Math.ceil(para.length / cpl));
  return lines;
}

/** (1): a row's height from its content at a list `width` (CSS px). Rough by design: it only has
 *  to be close enough that the first measured screen does not move the list. */
function estimateRowHeight(row: ListRow, units: readonly RenderUnit[], width: number): number {
  if (row.kind === "background") return GROUP_PX;
  const unit = units[row.unitIdx];
  if (!unit) return TOOL_ROW_PX;
  const cpl = Math.max(20, Math.floor(width / CHAR_PX));
  if (unit.kind === "group") return unit.items.length > 1 ? MULTI_GROUP_PX : GROUP_PX;
  if (unit.kind === "block") {
    const b = unit.block;
    if (b.type === "text") return Math.round(TEXT_PAD_PX + LINE_PX * wrappedLines(b.text, cpl));
    if (b.type === "thinking") return GROUP_PX;
    return TOOL_ROW_PX;
  }
  const text = messageText(unit.msg);
  if (unit.msg.role === "user") return Math.round(BUBBLE_PAD_PX + LINE_PX * wrappedLines(text, Math.max(20, Math.floor(cpl * 0.75))));
  return Math.round(TEXT_PAD_PX + LINE_PX * wrappedLines(text || " ", cpl));
}

// (1b): measured heights, per session, at the width they were measured at.
const STORE_PREFIX = "lc-row-heights-v1:";
const KEEP_ROWS = 600;
const KEEP_SESSIONS = 16;
const INDEX_KEY = `${STORE_PREFIX}index`;

interface Remembered {
  width: number;
  heights: Map<string, number>;
}

const memory = new Map<string, Remembered>();
const dirty = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function load(sessionId: string): Remembered | null {
  const hit = memory.get(sessionId);
  if (hit) return hit;
  const parsed = readLocalJson<{ w: number; h: [string, number][] } | null>(STORE_PREFIX + sessionId, null);
  if (!Array.isArray(parsed?.h)) return null;
  const r = { width: parsed.w, heights: new Map(parsed.h) };
  memory.set(sessionId, r);
  return r;
}

function flush(): void {
  flushTimer = null;
  const ids = [...dirty];
  dirty.clear();
  const stored = readLocalJson<unknown>(INDEX_KEY, []);
  const index: string[] = Array.isArray(stored) ? stored : [];
  for (const id of ids) {
    const r = memory.get(id);
    if (!r) continue;
    // a full or blocked storage keeps the estimates: the first refused write ends the flush
    if (!writeLocalJson(STORE_PREFIX + id, { w: r.width, h: [...r.heights.entries()].slice(-KEEP_ROWS) })) return;
    if (index.includes(id)) index.splice(index.indexOf(id), 1);
    index.push(id);
  }
  while (index.length > KEEP_SESSIONS) removeLocal(STORE_PREFIX + index.shift()!);
  writeLocalJson(INDEX_KEY, index);
}

/** (1b): a row was measured at `width`. A new width starts the session's heights over. */
export function rememberRowHeight(sessionId: string, key: string, height: number, width: number): void {
  if (!sessionId || height <= 0) return;
  let r = load(sessionId);
  if (!r || Math.abs(r.width - width) > 2) {
    r = { width, heights: new Map() };
    memory.set(sessionId, r);
  }
  if (r.heights.get(key) === height) return;
  r.heights.delete(key);
  r.heights.set(key, height);
  dirty.add(sessionId);
  if (!flushTimer) flushTimer = setTimeout(flush, 2000);
}

/** Per-row heights for the list to start from: the measured height where it is known at this
 *  width, else the estimate. */
export function rowHeightEstimates(sessionId: string | undefined, rows: readonly ListRow[], units: readonly RenderUnit[], width: number): number[] {
  const r = sessionId ? load(sessionId) : null;
  const known = r && Math.abs(r.width - width) <= 2 ? r.heights : null;
  return rows.map((row) => known?.get(row.key) ?? estimateRowHeight(row, units, width));
}

// B640 part 3 (2): a restored history's first paint is its last screen of plain rows.
const MIN_SCREEN_PX = 900;
const SCREEN_MARGIN_PX = 240;
const MAX_SCREEN_ROWS = 60;

/** The first row of the last screen: rows from the end until their heights fill `screenPx` and a
 *  margin (an estimate a little short still fills the screen); a pane not laid out yet counts as
 *  MIN_SCREEN_PX tall. */
export function lastScreenStart(heights: readonly number[], screenPx: number): number {
  const fill = Math.max(screenPx, MIN_SCREEN_PX) + SCREEN_MARGIN_PX;
  let sum = 0;
  let i = heights.length;
  while (i > 0 && sum < fill && heights.length - i < MAX_SCREEN_ROWS) sum += heights[--i]!;
  return i;
}

/** Write what is pending now: the window is closing (the 2 s timer would not fire), or a test. */
export function flushRowHeights(): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  flush();
}

// The heights measured in the last 2 s before the app closes are the ones its next restore needs.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("pagehide", flushRowHeights);
}

/**
 * B806: a row's layout height, fractional. offsetHeight rounds each row to a whole pixel: a screen of
 * rows summed ~3 px over their drawn height, the list scrolled its end that much too far, and the
 * newest line moved up 4 px as the list took over from the last screen (gate 89-b762). The computed
 * height is layout too, so the grid FLIP's scale does not count (B509); offsetHeight is the border
 * box, so a content-box height gets its padding and border back, and a value further than the
 * rounding from offsetHeight (an `auto`, a row mid-change) is not used.
 */
export function rowLayoutHeight(el: HTMLElement): number {
  const whole = el.offsetHeight;
  const cs = getComputedStyle(el);
  let h = parseFloat(cs.height);
  if (cs.boxSizing !== "border-box") {
    for (const v of [cs.paddingTop, cs.paddingBottom, cs.borderTopWidth, cs.borderBottomWidth]) h += parseFloat(v) || 0;
  }
  return Number.isFinite(h) && Math.abs(h - whole) < 1 ? h : whole;
}
