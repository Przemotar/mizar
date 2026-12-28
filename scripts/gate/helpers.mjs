// Drive and assertion helpers shared by several state areas.
import { sid, convo, B61_NOW, T1760_EVENTS } from "./fixtures.mjs";
import { ensureSidebar, spawnAndStream, settle } from "./harness.mjs";

// R51: an unknown reading says so in words (or carries its label) - never a bare "?" or "—"
// standing alone in the pane footer or the sidebar gauges.
export const noBareUnknown = async (p) => {
  const bare = await p.evaluate(() =>
    [...document.querySelectorAll(".lc-pane-status *, .lc-use *")]
      .filter((el) => el.children.length === 0 && el.getClientRects().length > 0)
      .map((el) => ({ text: (el.textContent ?? "").trim(), cls: el.className, parent: (el.parentElement?.textContent ?? "").trim().slice(0, 30) }))
      // B911: ctx and msg have no place in the line before their first reading, so none is spared
      .filter((x) => x.text === "?" || x.text === "—"),
  );
  console.log(`    r51: ${JSON.stringify(bare)}`);
  if (bare.length) throw new Error(`r51: bare unknown markers: ${JSON.stringify(bare)}`);
};

/**
 * A fixture that renders NOTHING passes a crash-and-contrast gate perfectly. So each new state
 * below names the element it exists to draw, and a missing one throws — `step` records that as a
 * failed state rather than a green tick over an empty screen.
 */
export const mustSee = async (p, selector, what) => {
  if ((await p.locator(selector).count()) === 0) {
    throw new Error(`fixture drew nothing for ${what} (${selector} not in the DOM)`);
  }
};

/** A piece of text that must be on screen. */
export const mustSeeText = async (p, text, what) => {
  if ((await p.getByText(text).count()) === 0) throw new Error(`fixture drew nothing for ${what} ("${text}" not on screen)`);
};

export const B61_REPO = (reason) => `window.__mockGitStatus = { branch: "main", modified: 2, added: 1, is_worktree: false };
window.__mockRepo = {
  overview: ${JSON.stringify(reason ? { root: "", head: { branch: null, upstream: null, ahead: 0, behind: 0, upstream_gone: false, unborn: false }, head_short: null, changes: [], commits: [], reason } : {
    root: "C:/mock/alpha",
    head: { branch: "main", upstream: "origin/main", ahead: 2, behind: 0, upstream_gone: false, unborn: false },
    head_short: "f6efddf",
    changes: [
      { path: "src/lib/pty-auq.ts", old_path: null, status: "M", staged: false, added: 40, removed: 3, binary: false },
      { path: "src/components/stream-view/StreamView.tsx", old_path: null, status: "M", staged: true, added: 12, removed: 4, binary: false },
      { path: "scripts/probe.mjs", old_path: null, status: "?", staged: false, added: null, removed: null, binary: false },
    ],
    commits: [
      { hash: "f6efddf0a1", short: "f6efddf", subject: "Confirm on a multi-select works after typing your own answer", author: "A", time: B61_NOW - 720, pushed: false },
      { hash: "0713616b22", short: "0713616", subject: "A permission prompt still waiting keeps its card", author: "A", time: B61_NOW - 2400, pushed: false },
      { hash: "4961e2f3c3", short: "4961e2f", subject: "A 2.1.289 permission prompt is read whole", author: "A", time: B61_NOW - 3900, pushed: true },
      { hash: "3af8b26d44", short: "3af8b26", subject: "Claude Code retrying a failed API call shows in the spinner row", author: "A", time: B61_NOW - 7300, pushed: true },
      { hash: "795d2b8e55", short: "795d2b8", subject: "Claude's message before a question is a message of the conversation", author: "A", time: B61_NOW - 11000, pushed: true },
    ],
    reason: null,
  })},
  commitFiles: { "f6efddf0a1": [
    { path: "src/lib/auq-driver.ts", old_path: null, status: "M", staged: false, added: 21, removed: 1, binary: false },
    { path: "src/lib/tui-fixtures/auq-ms-next-typed-2.1.289.txt", old_path: null, status: "A", staged: false, added: 30, removed: 0, binary: false },
  ] },
  diffs: { "work:src/lib/pty-auq.ts": { truncated: false, reason: null, diff: "diff --git a/src/lib/pty-auq.ts b/src/lib/pty-auq.ts\\n--- a/src/lib/pty-auq.ts\\n+++ b/src/lib/pty-auq.ts\\n@@ -216,7 +216,9 @@ rows Claude Code draws under the options\\n  *  indented row under the last option.\\n-const MENU_CHROME_RE = /^\\\\s*(?:Chat about this|Submit)\\\\s*$/i;\\n+ *  On a form of several questions it reads Next.\\n+const MENU_CHROME_RE = /^\\\\s*(?:Chat about this|Submit|Next)\\\\s*$/i;\\n const SUBMIT_CARET_RE = /^\\\\s*[>]\\\\s+(?:Submit|Next)\\\\s*$/;\\n" } },
};`;

/** The store fills from the LIVE listener (nothing calls `refreshFromBackend`), so the fixture
 *  emits each event exactly as the backend does. */
export const emitObservability = async (p) => {
  await p.evaluate((events) => {
    for (const ev of events) window.__mockEmit("claude:observability-event", ev);
  }, T1760_EVENTS);
  await settle(p, 400);
};

/** B264: the Context panel opens from the pane's ⋯ > Panels > Context (Debug usage, which opened it
 *  by itself, is gone). The pane must already show a session. */
export const openContextPanelFromMenu = async (p) => {
  if ((await p.locator("[data-testid='context-panel']").count()) === 0) {
    await p.locator("button[aria-label='More actions']").first().click();
    await settle(p, 300);
    await p.getByRole("menuitemcheckbox", { name: "Context" }).first().click();
    // a checkbox item keeps the menu open, and the menu sits over the panel: close it first
    await p.keyboard.press("Escape");
    await settle(p, 500);
  }
  await mustSee(p, "[data-testid='context-panel']", "the Context panel");
};

export const openContextPanel = async (p) => {
  await spawnAndStream(convo.slice(0, 4), sid)(p);
  await settle(p, 600);
  await openContextPanelFromMenu(p);
  await mustSee(p, "[data-testid='context-turn']", "the turn list, read from the mocked ledger");
};

// B27 (owner 2026-09-29): the reading position in a pane must survive the layout changing around it
// - a pane at the end stays at the end, a pane scrolled up stays on the same message - when a pane
// is added and when two panes are swapped. Two sessions with 30 turns each; alpha is read in the
// middle, beta at the end.
export const longConvo = (tag, sessId) => [
  { type: "system", subtype: "init", session_id: sessId, model: "claude-fable-5", tools: ["Read"], mcp_servers: [], plugins: [] },
  ...Array.from({ length: 30 }, (_, i) => {
    const n = String(i).padStart(2, "0");
    return [
      { type: "user", origin: { kind: "human" }, message: { role: "user", content: `${tag} question ${n}` } },
      { type: "assistant", message: { id: `${tag}-${n}`, role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: `${tag} answer ${n}: ` + "a sentence long enough to wrap onto more lines when the pane gets narrower. ".repeat(3) }] } },
    ];
  }).flat(),
];

export const emit = async (p, sess, events, gap = 60) => {
  for (const ev of events) {
    await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sess, JSON.stringify(ev)]);
    await settle(p, gap);
  }
};

/** B183: pause every CSS / Web animation on the elements matching `sel` (and inside them) at `ms`;
 *  returns how many. A state shows a moment part-way and two runs never differ. */
export const pauseAt = (p, sel, ms) =>
  p.evaluate(([s, t]) => {
    const els = [...document.querySelectorAll(s)];
    let n = 0;
    for (const a of document.getAnimations()) {
      const target = a.effect?.target;
      if (!target || !els.some((el) => el === target || el.contains(target))) continue;
      a.pause();
      a.currentTime = t;
      n++;
    }
    return n;
  }, [sel, ms]);

/** B236 (F39): a dialog opened by a key can arrive a moment later (its chunk loads first), and a
 *  fixed settle could end inside its 120 ms rise: the shot then showed the page through a fading
 *  panel. Wait for the panel, then for the enter animations of it and its scrim to finish. */
export const dialogAtRest = async (p, sel = ".lc-dialog") => {
  await p.waitForSelector(sel, { timeout: 8000 });
  await p.evaluate(async (s) => {
    const d = document.querySelector(s);
    const scrim = d?.closest(".lc-scrim") ?? d;
    const anims = scrim ? scrim.getAnimations({ subtree: true }).filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime)) : [];
    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
  }, sel);
};

/** B323: a read-only screen (the /usage card) asks nothing - the pane header's word is not
 *  "question", the pane is not warm for a question, and no left-panel row says "question". */
export const mustNotAsk = async (p, tag) => {
  const got = await p.evaluate(() => {
    const pane = document.querySelector(".lc-grid > .lc-pane:not([data-minimized])");
    return {
      found: Boolean(pane),
      signal: pane?.querySelector("[data-testid='pane-signal']")?.textContent ?? null,
      attn: pane?.getAttribute("data-attn") ?? null,
      why: pane?.getAttribute("data-attn-why") ?? null,
      warmKind: pane?.getAttribute("data-warm-kind") ?? null,
      rows: [...document.querySelectorAll("[data-testid='sidebar-session-row']")].map((r) => r.textContent ?? ""),
    };
  });
  console.log(`    ${tag} header: ${JSON.stringify(got)}`);
  if (!got.found) throw new Error(`${tag}: no pane on screen to check`);
  if (got.signal === null) throw new Error(`${tag}: the pane header has no status word to check`);
  if (/question/i.test(got.signal ?? "")) throw new Error(`${tag}: the pane header says "${got.signal}" over a read-only report`);
  if (got.why === "decision" || got.warmKind === "question") throw new Error(`${tag}: the pane glows as a question: ${JSON.stringify(got)}`);
  if (got.rows.some((r) => /question/i.test(r))) throw new Error(`${tag}: a left-panel row says question: ${JSON.stringify(got.rows)}`);
};

// Audit pick 2 (2026-11-20): a group shows its pictures on its header only while folded. Fold every
// open group whose rows carry a picture, so a state can reach the header's thumbnails.
export const foldPictureGroups = async (p) => {
  const heads = p.locator("[data-testid='nc-group']:has([data-testid='nc-row-thumb']) > [data-testid='nc-group-header']");
  for (let i = (await heads.count()) - 1; i >= 0; i--) await heads.nth(i).click();
  await p.waitForTimeout(400);
};

/** The groups of the left panel that are folded (B911: Working is always open). */
const FOLDS = ["old", "settled", "muted"];

/** B628: the left panel's row of grid pane i. The list orders rows by what came back to him, so a
 *  row is found by its pane's tab id (opening the folds when it is in one). */
export const sessionRowOf = async (p, i) => {
  const tabId = await p.locator(".lc-grid > .lc-pane").nth(i).locator("[data-tab-id]").first().getAttribute("data-tab-id");
  const row = p.locator(`[data-testid='inbox-row'][data-row='${tabId}'] [data-testid='sidebar-session-row']`);
  if ((await row.count()) === 0) {
    await openInboxFolds(p);
  }
  return row.first();
};

/** B628: open the list's folds, so every open session has its row. */
export const openInboxFolds = async (p) => {
  for (const f of FOLDS) {
    const fold = p.locator(`[data-testid='inbox-fold-${f}'][aria-expanded='false']`);
    if ((await fold.count()) > 0) await fold.first().click();
  }
  await settle(p, 200);
};

/** B911: the saved sessions are one line at the panel's bottom ("Past conversations N"); its list is
 *  the "Recent sessions" dialog, opened here. */
export const openRecent = async (p) => {
  await ensureSidebar(p);
  if ((await p.locator("[data-testid='recent-all-dialog']").count()) === 0) await p.locator("[data-testid='recent-all']").click();
  await dialogAtRest(p, "[data-testid='recent-all-dialog']");
  await p.waitForSelector("[data-testid='recent-all-dialog'] [data-testid='resume-row']", { timeout: 8000 });
  await settle(p, 300);
};
