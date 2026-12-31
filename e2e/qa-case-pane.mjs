// B855 - the pure parts of how qa-run keeps a case on its OWN pane and reads only what Claude Code
// answered. Found by checking a 16-case run (12.12):
//   1. a second click on the sidebar row while the first pane was still starting opened a second
//      session; the case typed into one, closed only the last, and later cases (C49's
//      `document.querySelector('[data-testid=composer]')`) read a leftover pane;
//   2. a `wait_for` matched the text the runner had just sent ("sleep 30", "Agent", "plan mode");
//   3. `wait_for "· done \d"` matched an EARLIER turn's done line;
//   4. the transcript sampler read nothing on Windows (it asked the macOS UI driver only) and passed;
//   5. the trust case ran in a folder inside a trusted tree, and the runner answered its question.

/** The runner clicks the sidebar row again only when the first click left nothing: no pane of this
 *  case in the grid (a starting pane counts) and no click for `againMs`. */
export const CLICK_AGAIN_MS = 20000;
export function shouldClickRow({ sinceClickMs, newPanes, againMs = CLICK_AGAIN_MS }) {
  if (sinceClickMs === null || sinceClickMs === undefined) return true;
  // an unread grid (null) is not an empty one: no second click on a guess
  return newPanes === 0 && sinceClickMs >= againMs;
}

/** Puts the pointer on the pane header `button` stands in, if it stands in one. In a pane under 560 px the
 *  header's buttons take a click only while the header is hovered (pane.css), as a person's pointer does on its
 *  way; a scripted click does not, and six panes stayed open behind a silent miss. A driver with no pointer
 *  (macOS) has no `hover` and clicks without one. */
export async function hoverPaneHeader(button) {
  if (typeof button.hover !== "function") return;
  const header = button.locator("xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' lc-pane-header ')]").first();
  if ((await header.count().catch(() => 0)) > 0) await header.hover({ timeout: 2000 }).catch(() => {});
}

/** The panes in the grid now that were not there when the case began (in grid order); null when
 *  either read failed - unknown, never "all of them" or "none". */
export function newPaneIds(before, now) {
  if (!Array.isArray(before) || !Array.isArray(now)) return null;
  const was = new Set(before);
  return now.filter((id) => id && !was.has(id));
}

/** The macOS channel's answer for `.lc-grid > .lc-pane` as `#1..#n`: NOT_FOUND is an empty grid,
 *  any other refusal is unknown (null). */
export function paneIdsFromQuery(q) {
  if (q?.ok) return Array.from({ length: q.matches ?? 1 }, (_, i) => `#${i + 1}`);
  if (String(q?.error ?? "").startsWith("NOT_FOUND")) return [];
  return null;
}

/**
 * Which pane `closeCasePanes` closes next: the newest of the case's panes not tried yet (a pane whose
 * close did nothing is not tried again; the others still are). Positional ids (`#n`, macOS) shift
 * as panes close, so the last one is always the one to try. Null = nothing left to try.
 */
export function nextPaneToClose(mine, tried) {
  if (!mine?.length) return null;
  const last = mine[mine.length - 1];
  if (last.startsWith("#")) return last;
  for (let i = mine.length - 1; i >= 0; i--) if (!tried.has(mine[i])) return mine[i];
  return null;
}

/** The pane a case goes on in: its own while it stands, else the newest one that came since the case
 *  began (a pane opened again - Keep running, /model, a restart - has a new tab id); null = no change
 *  (nothing came, or the grid was not read). Pure. */
export function followedPane(current, opened) {
  if (!Array.isArray(opened) || !opened.length || opened.includes(current)) return null;
  return opened[opened.length - 1];
}

/** The CSS of one pane by its tab id (`data-pane-tab`, PaneShell's root). */
export function paneSelector(tabId) {
  return `.lc-grid > .lc-pane[data-pane-tab=${JSON.stringify(String(tabId))}]`;
}

/** Where a driver cannot read attributes (the macOS UI channel): the grid's last pane. */
export const LAST_PANE_SELECTOR = ".lc-grid > :nth-last-child(1 of .lc-pane)";

/**
 * A catalogue script with the case's values: `$SID` the case session, `$DIR` its folder (inside a
 * string literal), `$PANE` the case's pane element - so an `eval` / `expect_eval` reads that pane,
 * never `document`'s first match, which may be another pane's.
 */
export function fillCaseScript(src, { sid = "", dir = "", paneSel }) {
  return String(src)
    .split("$PANE")
    .join(`document.querySelector(${JSON.stringify(paneSel)})`)
    .split("$SID")
    .join(sid ?? "")
    .split("$DIR")
    .join(JSON.stringify(dir).slice(1, -1));
}

/** A catalogue selector with `$PANE` = the case pane's selector (a sampler's targets). */
export function fillPaneSelector(sel, paneSel) {
  return String(sel).split("$PANE").join(paneSel);
}

// ---------------------------------------------------------------- wait_for: only Claude Code's answer

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A sent message as it may be drawn: any whitespace between its words (wrapped on Claude Code's
 *  screen, line breaks in a bubble), backticks optional (inline code rendered without them). */
export function sentPattern(text, flags = "g") {
  const words = String(text ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  return new RegExp(words.map((w) => escapeRe(w).replace(/`/g, "`?")).join("\\s+"), flags);
}

/** Claude Code's screen as the capture writes it carries a `0041|` gutter on every line. */
export const screenBody = (screen) => String(screen ?? "").replace(/^\d{4}\|/gm, "");

/** The message a wait is anchored on: the last sent one that is not a slash command (a command
 *  draws a dialog, often no bubble; its wait reads from the message before it). */
export function anchorOf(sent) {
  for (let i = sent.length - 1; i >= 0; i--) if (!isCommand(sent[i])) return sent[i];
  return null;
}

/** A slash command (it draws a dialog, often no bubble). */
export const isCommand = (msg) => String(msg ?? "").trim().startsWith("/");

/** The text after the LAST place `msg` is drawn (whole, else its first eight words - a long bubble
 *  may be folded); null when it is not drawn at all (not sent yet, or the old turn still shows). */
export function afterLastSent(text, msg) {
  if (!msg) return text;
  const words = String(msg).trim().split(/\s+/);
  const tries = [sentPattern(msg)];
  if (words.length > 8) tries.push(sentPattern(words.slice(0, 8).join(" ")));
  for (const re of tries) {
    if (!re) continue;
    let end = -1;
    for (const m of text.matchAll(re)) end = m.index + m[0].length;
    if (end >= 0) return text.slice(end);
  }
  return null;
}

/** The text with every message the case sent taken out (a queued row, an echo in Claude Code's input). */
export function withoutSent(text, sent) {
  let t = text;
  for (const s of sent) {
    const re = sentPattern(s);
    if (re) t = t.replace(re, "");
  }
  return t;
}

/**
 * What a `wait_for` may match: the text after the case's latest message, with its own messages
 * removed - so neither the words it sent nor an earlier turn's done line count. Null = nothing to
 * read yet (the latest message is not drawn).
 */
export function waitScope(text, sent = []) {
  const t = String(text ?? "");
  const after = afterLastSent(t, anchorOf(sent));
  if (after !== null) return withoutSent(after, sent);
  // after a command whose screen no longer draws the message before it (C40's /compact clears the
  // conversation): the whole text, the case's messages taken out
  if (isCommand(sent[sent.length - 1])) return withoutSent(t, sent);
  return null;
}

export function waitHit(re, text, sent = []) {
  const scope = waitScope(text, sent);
  return scope !== null && re.test(scope);
}

// ---------------------------------------------------------------- the trust case's folder

const normPath = (p, win) => {
  const raw = String(p ?? "").split("\\").join("/");
  let s = raw.replace(/\/+$/, "");
  if (!s && raw.startsWith("/")) s = "/"; // a trusted "/" covers everything
  if (win) s = s.toLowerCase();
  return s;
};
const covers = (t, d) => d === t || d.startsWith(t.endsWith("/") ? t : `${t}/`);

/**
 * The project in Claude Code's own config (`~/.claude.json` `projects`) whose accepted trust covers
 * `dir` - the folder itself or a parent (Claude Code asks nothing there). Null = the trust question
 * will come.
 */
export function trustedAncestor(dir, claudeJson, { win = process.platform === "win32" } = {}) {
  const d = normPath(dir, win);
  let best = null;
  for (const [path, p] of Object.entries(claudeJson?.projects ?? {})) {
    if (!p?.hasTrustDialogAccepted) continue;
    const t = normPath(path, win);
    if (!t) continue;
    if (covers(t, d) && (!best || t.length > normPath(best, win).length)) best = path;
  }
  return best;
}

/** Claude Code's trust question, as its screen or the launcher's card words it. */
export const TRUST_QUESTION_RE = /trust this folder|Is this a project you created or one you trust/i;

/** A `fresh_folder` + `leave_trust` case tests the trust question: without it seen, it tested nothing. */
export function trustVerdict(c, seen) {
  if (!c?.fresh_folder || !c?.leave_trust || seen) return null;
  return "fresh_folder: the trust question was never seen (neither in the pane nor on Claude Code's screen) - the case tested nothing";
}

/** A case id goes into a folder name: letters, digits, `_` and `-` only. */
export const SAFE_CASE_ID = /^[A-Za-z0-9_-]+$/;

/** The leaf a run gives a case's fresh folder. */
export function freshLeaf(pid, id) {
  if (!SAFE_CASE_ID.test(String(id))) throw new Error(`fresh_folder: case id ${JSON.stringify(id)} is not a safe folder name`);
  return `qa-fresh-${pid}-${id}`;
}

/**
 * Whether the run may remove `dir`: a folder it created itself (in `created`), directly under the
 * fresh root, its leaf this run's own. `path` is node:path (win32 / posix in a test).
 */
export function freshRemovable(dir, { root, pid, created, path }) {
  if (!created.has(dir)) return false;
  if (path.dirname(dir) !== root) return false;
  return path.basename(dir).startsWith(`qa-fresh-${pid}-`) && path.basename(dir).length > `qa-fresh-${pid}-`.length;
}

// ---------------------------------------------------------------- the transcript sampler

/**
 * The sampler's read of one element, in the shape of the UI driver's `query` answer (src/lib/
 * ui-driver.ts), for a driver that evaluates in the page (CDP). It runs in the page, so it uses
 * nothing from this module; `doc` is there for a test.
 */
export function queryInPage(sel, doc = globalThis.document) {
  let el = null;
  try {
    el = doc.querySelector(sel);
  } catch (e) {
    return { ok: false, error: `BAD_SELECTOR: ${String(e?.message ?? e)}` };
  }
  if (!el) return { ok: false, error: `NOT_FOUND: ${sel}` };
  const r = el.getBoundingClientRect();
  return {
    ok: true,
    text: String(el.textContent ?? "").trim(),
    rect: { x: r.x, y: r.y, w: r.width, h: r.height },
    scrollTop: el.scrollTop,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  };
}

/** A sampler that recorded nothing failed: its target was never read. */
export function sampleVerdict(rows, { reads, misses, sel }) {
  if (rows.length) return null;
  return reads === 0
    ? `sample: ${sel} never read (${misses} misses) - the selector matched nothing or the driver cannot query`
    : `sample: ${sel} read ${reads} times and recorded no row`;
}

// ---------------------------------------------------------------- the instance's own log

/** The lines of a Mizar log written at `ms` or later; a line with no time of its own goes with the one above it. */
export function logSince(text, ms) {
  let on = false;
  return String(text ?? "").split(/\r?\n/).filter((l) => {
    const m = /^\[(\d{4}-\d\d-\d\d)\]\[(\d\d:\d\d:\d\d)([+-]\d\d:\d\d|Z)?\]/.exec(l);
    if (m) on = Date.parse(`${m[1]}T${m[2]}${m[3] ?? ""}`) >= Math.floor(ms / 1000) * 1000;
    return on && l !== "";
  });
}

// ---------------------------------------------------------------- a catalogue that borrows cases

/** A catalogue whose rows may be `{ from, id }`: the case of another catalogue, read by `load(from)`. */
export function composeCatalog(rows, load) {
  return rows.map((r) => {
    if (!r.from) return r;
    const hit = load(r.from).find((c) => c.id === r.id);
    if (!hit) throw new Error(`no case ${r.id} in ${r.from}`);
    return hit;
  });
}
