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
  return newPanes === 0 && sinceClickMs >= againMs;
}

/** The panes in the grid now that were not there when the case began (in grid order). */
export function newPaneIds(before, now) {
  const was = new Set(before);
  return now.filter((id) => id && !was.has(id));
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
  for (let i = sent.length - 1; i >= 0; i--) if (!String(sent[i]).trim().startsWith("/")) return sent[i];
  return null;
}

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
  const after = afterLastSent(String(text ?? ""), anchorOf(sent));
  return after === null ? null : withoutSent(after, sent);
}

export function waitHit(re, text, sent = []) {
  const scope = waitScope(text, sent);
  return scope !== null && re.test(scope);
}

// ---------------------------------------------------------------- the trust case's folder

const normPath = (p, win) => {
  let s = String(p ?? "").split("\\").join("/").replace(/\/+$/, "");
  if (win) s = s.toLowerCase();
  return s;
};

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
    if (d === t || d.startsWith(`${t}/`)) if (!best || t.length > normPath(best, win).length) best = path;
  }
  return best;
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
