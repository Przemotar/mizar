// Gate states: B430 stage 2 (owner pick 2026-11-02, variant B of docs/redesign/b430/mockups.html):
// the Changes view takes the pane body. A session that wrote files shows the header chip and the
// end-of-turn link; the view has the scope switch, the file list (status, folder muted, name,
// +/-, viewed tick) and the whole-file diff in the NewDiffBox look; below 700 px of pane width the
// list folds into a picker row. Esc / the chip / Back return with the conversation's scroll kept.
// Real surroundings: the 2000 px two-pane grid (the view in the left pane, a working beta beside
// it), solo, a 760 px window; both themes; Mac and Windows chrome. Content: a created file, a
// deleted file, a long path, a file another session also changed, and a 30-file list.
import { step, spawnAgent, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const SID = "mock-sess-1";
const W = "C:/mock/alpha/";

const tu = (id, name, input) => ({ type: "assistant", message: { id: "m_" + id, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id, name, input }] } });
const ok = (id) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "The file has been updated." }] } });

const LONG = "packages/server/src/modules/accounts/internal/adapters/persistence/user-repository.adapter.ts";
const EVENTS = [
  { type: "system", subtype: "init", session_id: SID, model: "claude-fable-5", tools: ["Bash", "Read", "Edit", "Write"], mcp_servers: [], plugins: [] },
  { type: "user", message: { role: "user", content: "Move the user lookup onto a small cache, drop the legacy one, and add tests." } },
  tu("e1", "Edit", { file_path: W + "src/routes/users.ts", old_string: "  const user = legacyCache.get(id) ?? (await db.users.find(id));", new_string: "  try {\n    const user = await cache.wrap(`user:${id}`, () => db.users.find(id));" }),
  ok("e1"),
  tu("w1", "Write", { file_path: W + "src/lib/cache.ts", content: "export function createCache() {\n  return new Map();\n}\n" }),
  ok("w1"),
  tu("e2", "Edit", { file_path: W + "src/app.ts", old_string: "app.use(legacyCache());", new_string: "" }),
  ok("e2"),
  tu("e3", "Edit", { file_path: W + "test/users.test.ts", old_string: "describe(", new_string: "describe(\"users\", () => {" }),
  ok("e3"),
  tu("e4", "Edit", { file_path: W + "package.json", old_string: '"legacy-cache": "1.2.0",', new_string: "" }),
  ok("e4"),
  tu("e5", "Edit", { file_path: W + LONG, old_string: "find(id)", new_string: "findById(id)" }),
  ok("e5"),
  tu("e6", "Edit", { file_path: W + "src/lib/legacy-cache.ts", old_string: "export", new_string: "export" }),
  ok("e6"),
  { type: "assistant", message: { id: "m_done", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Done. The user route now reads through `createCache` with a 60 s TTL; misses fall back to the database and a delete clears the entry. The legacy cache is gone.\n\nTests: a cache hit, a miss, a missing user (404) and a delete. All 48 pass." }] } },
  { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 9200, session_id: SID, usage: { input_tokens: 3100, output_tokens: 210 } },
];

const f = (path, status, added, removed, extra = {}) => ({ path, status, added, removed, too_large: false, binary: false, before_source: status === "A" ? "none" : "backup", also_changed_by: [], ...extra });
const FILES = [
  f("src/routes/users.ts", "M", 11, 3),
  f("src/lib/cache.ts", "A", 58, 0),
  f("src/lib/legacy-cache.ts", "D", 0, 36),
  f("src/app.ts", "M", 2, 4, { also_changed_by: ["beta"] }),
  f("test/users.test.ts", "M", 21, 2),
  f("package.json", "M", 1, 1),
  f(LONG, "M", 3, 3),
];
// B498 (report 2026-11-08-2245): files the session changed in a sibling worktree, listed under it
const OUTSIDE = [
  f("/mock/alpha-wt/v1/hooks/core.ts", "M", 34, 2, { root: "/mock/alpha-wt" }),
  f("/mock/alpha-wt/v1/CHANGELOG.md", "M", 7, 0, { root: "/mock/alpha-wt" }),
];
const MANY = [...FILES];
for (let i = 0; MANY.length < 30; i++) MANY.push(f(`src/features/feature-${String(i + 1).padStart(2, "0")}/index.ts`, i % 5 === 0 ? "A" : "M", 3 + (i % 7), i % 3));

const lines = (n, fn) => Array.from({ length: n }, (_, i) => fn(i + 1)).join("\n") + "\n";
const USERS_BEFORE =
  'import { Router } from "express";\nimport { db } from "../db";\nimport { legacyCache } from "../lib/legacy-cache";\n\nexport const users = Router();\n\n' +
  lines(28, (i) => `// route helper ${i}: validates the request before the handler runs`) +
  'users.get("/:id", async (req, res, next) => {\n  const { id } = req.params;\n  const user = legacyCache.get(id) ?? (await db.users.find(id));\n  res.json(user);\n});\n\n' +
  lines(12, (i) => `// list helper ${i}`) +
  'users.delete("/:id", async (req, res) => {\n  await db.users.remove(req.params.id);\n  res.sendStatus(204);\n});\n';
const USERS_AFTER = USERS_BEFORE.replace('import { legacyCache } from "../lib/legacy-cache";', 'import { createCache } from "../lib/cache";\nimport { NotFound } from "../errors";\n\nconst cache = createCache({ ttlMs: 60_000 });')
  .replace(
    "  const user = legacyCache.get(id) ?? (await db.users.find(id));\n  res.json(user);",
    '  try {\n    const user = await cache.wrap(`user:${id}`, () => db.users.find(id));\n    if (!user) throw new NotFound("user", id);\n    res.json(user);\n  } catch (err) {\n    res.status(404).json({ error: "not found" });\n  }',
  )
  .replace("  await db.users.remove(req.params.id);\n", "  await db.users.remove(req.params.id);\n  cache.delete(`user:${req.params.id}`);\n");
const CACHE = "export interface CacheOptions {\n  ttlMs: number;\n}\n\n" + lines(54, (i) => `// cache line ${i}`);
const LEGACY = lines(36, (i) => `export const legacy${i} = ${i};`);
const TEXTS = {
  "src/routes/users.ts": [USERS_BEFORE, USERS_AFTER],
  "src/lib/cache.ts": [null, CACHE],
  "src/lib/legacy-cache.ts": [LEGACY, null],
  [LONG]: ["export class UserRepositoryAdapter {\n  find(id) {\n    return this.db.find(id);\n  }\n}\n", "export class UserRepositoryAdapter {\n  findById(id) {\n    return this.db.findById(id);\n  }\n}\n"],
};

/** The Rust answer's shape for one file: an LCS line diff in hunks with 3 lines of context (the
 *  state's stand-in for `session_change_file`; Rust's own diff is unit-tested in session_changes.rs). */
const changeFile = (path, before, after) => {
  const a = before === null ? [] : before.replace(/\n$/, "").split("\n");
  const b = after === null ? [] : after.replace(/\n$/, "").split("\n");
  const L = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const rows = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { rows.push({ t: "ctx", old: i + 1, new: j + 1, text: a[i] }); i++; j++; }
    else if (i < a.length && (j === b.length || L[i + 1][j] >= L[i][j + 1])) { rows.push({ t: "del", old: i + 1, new: null, text: a[i] }); i++; }
    else { rows.push({ t: "add", old: null, new: j + 1, text: b[j] }); j++; }
  }
  const wins = [];
  rows.forEach((r, k) => {
    if (r.t === "ctx") return;
    const s0 = Math.max(0, k - 3), e0 = Math.min(rows.length, k + 4);
    const last = wins[wins.length - 1];
    if (last && s0 <= last[1]) last[1] = Math.max(last[1], e0); else wins.push([s0, e0]);
  });
  const hunks = wins.map(([s0, e0]) => rows.slice(s0, e0));
  const added = rows.filter((r) => r.t === "add").length, removed = rows.filter((r) => r.t === "del").length;
  const status = before === null ? "A" : after === null ? "D" : "M";
  return { path, status, hunks, added, removed, more_rows: 0, too_large: false, binary: false, before_source: before === null ? "none" : "backup" };
};

// B608 (report 2026-11-24-1415): files the list cannot see (Bash, git, other apps), counted beside it
const UNSEEN = { count: 14, uncommitted: 5, since: "2026-11-02T13:05:00.000Z", sample: ["CHANGELOG.md", "dist/app.js", "package-lock.json", "scripts/release.mjs", "src/generated/schema.json", "src/version.ts", "tauri.conf.json", "test/fixtures/users.json"] };

const init = (files, { unseen = null } = {}) => {
  const changeFiles = {};
  for (const [path, [before, after]] of Object.entries(TEXTS)) {
    const answer = changeFile(path, before, after);
    for (const scope of ["session", "turn"]) changeFiles[`${scope}:${path}`] = answer;
  }
  // the list says what the diff draws (as Rust's one line diff does)
  const listed = files.map((f) => (changeFiles[`session:${f.path}`] ? { ...f, added: changeFiles[`session:${f.path}`].added, removed: changeFiles[`session:${f.path}`].removed } : f));
  const answer = { files: listed, since: "2026-11-02T13:20:00.000Z", has_backups: true, outside: 0, reason: null, unseen };
  return `
window.__mockChanges = ${JSON.stringify({ session: answer, turn: { ...answer, files: listed.slice(0, 3), since: "2026-11-02T13:31:00.000Z", unseen: unseen && { ...unseen, count: 2, uncommitted: 2, since: "2026-11-02T13:31:00.000Z", sample: unseen.sample.slice(0, 2) } } })};
window.__mockChangeFiles = ${JSON.stringify(changeFiles)};`;
};

/** alpha (the conversation that wrote the files), and beta beside it when `grid`. */
const setup = async (p, { grid }) => {
  await spawnAgent(p, "alpha");
  await settle(p, 300);
  const lines2 = EVENTS.map((ev) => JSON.stringify(ev));
  for (let i = 0; i < lines2.length; i += 6) {
    await p.evaluate(([sid, ls]) => { for (const line of ls) window.__mockEmit("claude-stream:" + sid, { type: "stdout", line }); }, [SID, lines2.slice(i, i + 6)]);
    await settle(p, 120);
  }
  await settle(p, 600);
  if (grid) {
    await spawnAgent(p, "beta");
    await settle(p, 600);
  }
  await mustSee(p, "[data-testid='changes-chip']", "the Changes chip in alpha's header");
};

const alphaPane = "[data-pane-tab]:has([data-testid='changes-chip'])";

const openView = async (p, file) => {
  await p.locator(`${alphaPane} [data-testid='changes-chip']`).first().click();
  await settle(p, 500);
  await mustSee(p, "[data-testid='changes-view']", "the Changes view");
  if (file) {
    const folded = (await p.locator("[data-testid='changes-picker']").count()) > 0;
    if (folded) {
      await p.locator("[data-testid='changes-picker-toggle']").click();
      await settle(p, 200);
    }
    await p.locator(`[data-testid='changes-file'][data-path='${file}'] .lc-ch-pick`).click();
    await settle(p, 400);
  }
  await mustSee(p, "[data-testid='changes-diff'] [data-testid='nc-diff']", "the picked file's diff");
};

/** Nothing in the view runs past its right edge. */
const noOverflow = async (p, tag) => {
  const over = await p.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("[data-testid='changes-view'], .lc-ch-head, [data-testid='changes-unseen'], [data-testid='changes-list'], .lc-ch-row, [data-testid='changes-picker'], [data-pane-tab] .lc-pane-header-row1")) {
      if (el.scrollWidth > el.clientWidth + 1) out.push({ cls: el.className || el.getAttribute("data-testid"), sw: el.scrollWidth, cw: el.clientWidth });
    }
    return out;
  });
  if (over.length) throw new Error(`${tag}: horizontal overflow ${JSON.stringify(over)}`);
};

/** B608 (E6): the line under the head row - the count beside the list, the names on hover, the way to
 *  Uncommitted; `click`: it switches the scope there (and back to This session for the shot). */
const unseenNote = async (p, tag, click = false) => {
  const n = await p.evaluate(() => {
    const el = document.querySelector("[data-testid='changes-unseen']");
    const head = document.querySelector(".lc-ch-head")?.getBoundingClientRect();
    const r = el?.getBoundingClientRect();
    return el && { text: el.textContent, title: el.getAttribute("title"), show: !!el.querySelector("[data-testid='changes-unseen-show']"), underHead: !!head && Math.abs(r.top - head.bottom) <= 1, h: Math.round(r.height) };
  });
  console.log(`    b608 ${tag}: ${JSON.stringify(n)}`);
  if (!n) throw new Error(`b608 ${tag}: no note of the files the list cannot see`);
  if (!/Not listed: 14 files changed in this folder since/.test(n.text ?? "") || !n.show || !n.underHead) throw new Error(`b608 ${tag}: the note ${JSON.stringify(n)}`);
  if (!/^CHANGELOG\.md\n/.test(n.title ?? "") || !/and 6 more$/.test(n.title ?? "")) throw new Error(`b608 ${tag}: the note's names ${JSON.stringify(n.title)}`);
  if (!click) return;
  await p.locator("[data-testid='changes-unseen-show']").click();
  await settle(p, 400);
  if ((await p.locator("[data-testid='changes-scope-uncommitted']").getAttribute("aria-pressed")) !== "true") throw new Error(`b608 ${tag}: Show uncommitted did not switch the scope`);
  if (await p.locator("[data-testid='changes-unseen']").count()) throw new Error(`b608 ${tag}: the note stayed in the Uncommitted scope`);
  await p.locator("[data-testid='changes-scope-session']").click();
  await settle(p, 400);
  await mustSee(p, "[data-testid='changes-unseen']", "the note back in This session");
};

const geometry = (p) =>
  p.evaluate(() => {
    const r = (sel) => document.querySelector(sel)?.getBoundingClientRect();
    const view = r("[data-testid='changes-view']");
    const list = r("[data-testid='changes-view'] > .lc-ch-cols > [data-testid='changes-list']");
    const composer = document.querySelector("[data-testid='changes-view']")?.closest(".lc-pane-main")?.querySelector("textarea, [contenteditable='true']");
    return {
      view: Math.round(view?.width ?? 0),
      list: Math.round(list?.width ?? 0),
      folded: !!document.querySelector("[data-testid='changes-picker']"),
      composerVisible: !!composer && composer.getBoundingClientRect().height > 0,
      rows: document.querySelectorAll("[data-testid='changes-file']").length,
    };
  });

// The grid at 2000 px: the view in the left pane (two columns), beta working beside it.
for (const [theme, platform] of [["dark", "mac"], ["light", "mac"], ["dark", "win"], ["light", "win"]]) {
  await step(`430-changes-grid-${theme}-${platform}`, {
    theme,
    platform,
    width: 2000,
    height: 1180,
    extraInit: init(FILES, { unseen: UNSEEN }),
    drive: async (p) => {
      await setup(p, { grid: true });
      await openView(p, "src/routes/users.ts");
      await unseenNote(p, `grid ${theme} ${platform}`, platform === "win");
      const g = await geometry(p);
      console.log(`    b430 grid ${theme} ${platform}: ${JSON.stringify(g)}`);
      if (g.folded) throw new Error(`b430: the list folded in a ${g.view} px view`);
      if (g.list < 320) throw new Error(`b430: the list column is ${g.list} px (min 320)`);
      if (!g.composerVisible) throw new Error("b430: the composer is not visible under the view");
      if (g.rows !== FILES.length) throw new Error(`b430: ${g.rows} rows, expected ${FILES.length}`);
      await mustSee(p, "[data-testid='changes-also']", "the 'also beta' mark on src/app.ts");
      // a viewed tick, as he would leave one
      await p.locator("[data-testid='changes-file'][data-path='package.json'] [data-testid='changes-viewed']").click();
      await settle(p, 200);
      await noOverflow(p, `b430 grid ${theme} ${platform}`);
    },
  });
}

// Solo (full window), a created file picked; the end-of-turn link and the scroll kept on return.
for (const theme of ["dark", "light"]) {
  await step(`430-changes-solo-${theme}`, {
    theme,
    width: 2000,
    height: 1180,
    extraInit: init([...FILES, ...OUTSIDE]),
    drive: async (p) => {
      await setup(p, { grid: false });
      // B471: no link under the turn that wrote files; the header's chip is the way in
      if (await p.locator("[data-testid='changes-endlink']").count()) throw new Error("b471: an end-of-turn link");
      const scroller = p.locator("[data-testid='transcript']").first();
      // a position he scrolled to (the top), kept across the view
      await scroller.evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
      await settle(p, 300);
      const before = await scroller.evaluate((el) => el.scrollTop);
      await p.locator("[data-testid='changes-chip']").first().click();
      await settle(p, 500);
      await mustSee(p, "[data-testid='changes-view']", "the view from the chip");
      await p.keyboard.press("Escape");
      await settle(p, 400);
      if (await p.locator("[data-testid='changes-view']").count()) throw new Error("b430: Esc did not return to the conversation");
      const after = await scroller.evaluate((el) => el.scrollTop);
      console.log(`    b430 solo ${theme}: scroll ${before} -> ${after}`);
      if (Math.abs(after - before) > 2) throw new Error(`b430: the conversation's scroll moved ${before} -> ${after}`);
      // Back returns too
      await p.locator("[data-testid='changes-chip']").click();
      await settle(p, 400);
      await p.locator("[data-testid='changes-back']").click();
      await settle(p, 300);
      if (await p.locator("[data-testid='changes-view']").count()) throw new Error("b430: Back did not return");
      // the shot: solo, a created file
      await p.locator("[data-testid='pane-fullwindow']").first().click();
      await settle(p, 500);
      await openView(p, "src/lib/cache.ts");
      const g = await geometry(p);
      console.log(`    b430 solo ${theme}: ${JSON.stringify(g)}`);
      if (g.folded || g.list < 320) throw new Error(`b430: solo layout ${JSON.stringify(g)}`);
      // B498: the sibling worktree's files under its own heading, after the session's, shown relative to it
      const out = await p.evaluate(() => {
        const head = document.querySelector("[data-testid='changes-outside']");
        const rows = [...document.querySelectorAll("[data-testid='changes-file']")];
        const after = head ? rows.filter((r) => head.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING) : [];
        return { head: head?.textContent ?? null, after: after.map((r) => r.querySelector(".lc-ch-path")?.textContent?.replace(/‎/g, "")) , total: document.querySelector("[data-testid='changes-total']")?.textContent ?? null };
      });
      console.log(`    b498 solo ${theme}: ${JSON.stringify(out)}`);
      if (!/^alpha-wt/.test(out.head ?? "") || out.after.join("|") !== "v1/hooks/core.ts|v1/CHANGELOG.md" || !/^9 files/.test(out.total ?? "")) throw new Error(`b498: the outside files ${JSON.stringify(out)}`);
      await noOverflow(p, `b430 solo ${theme}`);
    },
  });
}

// A 760 px window (the sidebar unpins itself, the pane is ~746 px): still two columns, the list at
// its 320 px minimum; a deleted file picked. The chip opens and closes with the scroll kept.
for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`430-changes-760-${theme}-${platform}`, {
    theme,
    platform,
    width: 760,
    height: 640,
    extraInit: init(FILES, { unseen: UNSEEN }),
    drive: async (p) => {
      await setup(p, { grid: false });
      // a short window: the conversation scrolls; a middle position he left must survive the view
      const scroller = p.locator("[data-testid='transcript']").first();
      const mid = await scroller.evaluate((el) => {
        el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2);
        el.dispatchEvent(new Event("scroll"));
        return el.scrollTop;
      });
      if (mid <= 0) throw new Error("b430: the conversation does not scroll in a 640 px window - the scroll check proves nothing");
      await settle(p, 300);
      const before = await scroller.evaluate((el) => el.scrollTop);
      await p.locator("[data-testid='changes-chip']").click();
      await settle(p, 400);
      await p.locator("[data-testid='changes-chip']").click(); // the chip returns too
      await settle(p, 400);
      const after = await scroller.evaluate((el) => el.scrollTop);
      console.log(`    b430 760 ${theme}: scroll ${before} -> ${after}`);
      if (Math.abs(after - before) > 2) throw new Error(`b430: the conversation's scroll moved ${before} -> ${after}`);
      await openView(p, "src/lib/legacy-cache.ts");
      await unseenNote(p, `760 ${theme} ${platform}`);
      const g = await geometry(p);
      console.log(`    b430 760 ${theme} ${platform}: ${JSON.stringify(g)}`);
      if (g.folded || g.list < 320) throw new Error(`b430: 760 layout ${JSON.stringify(g)}`);
      await noOverflow(p, `b430 760 ${theme}`);
    },
  });
}

// Two panes in a 1300 px window (~515 px each): below 700 px the list folds into the picker row;
// the picker's list open over the diff.
for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`430-changes-fold-${theme}-${platform}`, {
    theme,
    platform,
    width: 1300,
    height: 900,
    extraInit: init(FILES, { unseen: UNSEEN }),
    drive: async (p) => {
      await setup(p, { grid: true });
      await openView(p, "src/lib/legacy-cache.ts");
      await unseenNote(p, `fold ${theme} ${platform}`);
      const g = await geometry(p);
      console.log(`    b430 fold ${theme} ${platform}: ${JSON.stringify(g)}`);
      if (!g.folded) throw new Error(`b430: the list did not fold in a ${g.view} px view`);
      await noOverflow(p, `b430 fold ${theme}`);
      if (platform === "mac") {
        await p.locator("[data-testid='changes-picker-toggle']").click();
        await settle(p, 300);
        await mustSee(p, ".lc-ch-dropdown [data-testid='changes-file']", "the folded list's dropdown");
      }
    },
  });
}

// 30 files, a long path picked, "Last turn" switched and back (the grid, dark, Windows).
await step("430-changes-30-files-dark-win", {
  theme: "dark",
  platform: "win",
  width: 2000,
  height: 1180,
  extraInit: init(MANY),
  drive: async (p) => {
    await setup(p, { grid: true });
    await openView(p, LONG);
    await p.locator("[data-testid='changes-scope-turn']").click();
    await settle(p, 400);
    const turnRows = await p.locator("[data-testid='changes-file']").count();
    if (turnRows !== 3) throw new Error(`b430: Last turn shows ${turnRows} rows, expected 3`);
    await p.locator("[data-testid='changes-scope-session']").click();
    await settle(p, 400);
    await p.locator(`[data-testid='changes-file'][data-path='${LONG}'] .lc-ch-pick`).click();
    await settle(p, 400);
    const g = await geometry(p);
    console.log(`    b430 30 files: ${JSON.stringify(g)}`);
    if (g.rows !== 30) throw new Error(`b430: ${g.rows} rows, expected 30`);
    const head = await p.locator("[data-testid='changes-headline']").innerText();
    if (!/30 files changed since/.test(head)) throw new Error(`b430: the headline "${head}"`);
    await noOverflow(p, "b430 30 files");
  },
});

// ---------------------------------------------------------------------------------------------
// B430 stage 3 (mockups.html?v=B, key S "Drafting" / "Sent"): line comments and Send N comments.
// Drafting: one saved comment on a range (41-42, click then shift-click), one editor open on line
// 45 with words in it, the hovered row's `+` showing, the comment count in the file list, the
// review bar with the honey Send. Composed: his own words in the composer first, comments on a
// removed line and on a second file, Send - the review lands below his text, the view returns to
// the conversation with the quiet "Review added to the message" line; Back to Changes shows the
// comments dimmed "sent HH:MM".
// ---------------------------------------------------------------------------------------------

const lineSel = (side, n) => `[data-testid='changes-diff'] [data-testid='nc-diff-line'][data-side='${side}'][data-line='${n}']`;

const comment = async (p, side, n, text, { shiftTo } = {}) => {
  await p.locator(lineSel(side, n)).hover();
  await p.locator(`${lineSel(side, n)} [data-testid='review-plus']`).click();
  await settle(p, 150);
  if (shiftTo) {
    await p.locator(`${lineSel(side, shiftTo)} [data-testid='review-line-number']`).click({ modifiers: ["Shift"] });
    await settle(p, 150);
  }
  await p.locator("[data-testid='review-input']").fill(text);
};
const save = async (p) => {
  await p.locator("[data-testid='review-save']").click();
  await settle(p, 200);
};

const reviewGeometry = (p) =>
  p.evaluate(() => {
    const r = (sel) => document.querySelector(sel)?.getBoundingClientRect();
    const bar = r("[data-testid='review-bar']");
    const view = r("[data-testid='changes-view']");
    const editor = document.querySelector("[data-testid='review-input']");
    return {
      bar: bar ? Math.round(bar.height) : 0,
      barInView: !!bar && !!view && bar.bottom <= view.bottom + 1,
      cards: document.querySelectorAll("[data-testid='review-card']").length,
      editorFocused: !!editor && document.activeElement === editor,
      sendText: document.querySelector("[data-testid='review-send']")?.textContent ?? "",
      listCount: document.querySelector("[data-testid='changes-file'][data-path='src/routes/users.ts'] [data-testid='changes-comment-count']")?.textContent?.trim() ?? "",
      focusBorder: editor ? getComputedStyle(editor).borderTopColor : "",
      amber: (() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--lc-act-bot)";
        document.body.appendChild(probe);
        const c = getComputedStyle(probe).color;
        probe.remove();
        return c;
      })(),
    };
  });

/** The picker row folds the list below 700 px: open it before picking a file. */
const pickFile = async (p, path) => {
  if ((await p.locator("[data-testid='changes-picker']").count()) > 0) {
    await p.locator("[data-testid='changes-picker-toggle']").click();
    await settle(p, 200);
  }
  await p.locator(`[data-testid='changes-file'][data-path='${path}'] .lc-ch-pick`).click();
  await settle(p, 400);
};

for (const [theme, platform, width, height] of [
  ["dark", "mac", 2000, 1180],
  ["light", "win", 2000, 1180],
  ["light", "mac", 760, 640],
  ["dark", "win", 760, 640],
]) {
  await step(`430-review-drafting-${width === 760 ? "760" : "grid"}-${theme}-${platform}`, {
    theme,
    platform,
    width,
    height,
    extraInit: init(FILES),
    drive: async (p) => {
      await setup(p, { grid: width > 760 });
      await openView(p, "src/routes/users.ts");
      await comment(p, "new", 41, "The cache key needs the tenant id, or two tenants share entries.", { shiftTo: 42 });
      await save(p);
      await comment(p, "new", 45, "This turns every error into a 404. Only NotFound should be 404; pass the rest to next(err).");
      // the row he points at next shows its `+`; the bar counts the editor's words once they reach
      // the store (400 ms after the last key)
      await p.locator(lineSel("new", 43)).hover();
      await settle(p, 600);
      const g = await reviewGeometry(p);
      console.log(`    b430 drafting ${width} ${theme} ${platform}: ${JSON.stringify(g)}`);
      if (g.cards !== 1) throw new Error(`b430: ${g.cards} saved cards, expected 1`);
      if (!g.editorFocused) throw new Error("b430: the open editor does not hold the focus");
      if (!/Send 2 comments/.test(g.sendText)) throw new Error(`b430: the Send button reads "${g.sendText}"`);
      if (g.listCount !== "1") throw new Error(`b430: the file list's comment count is "${g.listCount}"`);
      if (!g.barInView || g.bar < 40) throw new Error(`b430: the review bar ${JSON.stringify(g)}`);
      // amber means "needs you": the editor's focus border is neutral
      if (g.focusBorder === g.amber) throw new Error("b430: the comment editor's focus border is amber");
      const card = await p.locator("[data-testid='review-card']").innerText();
      if (!/lines 41-42/.test(card)) throw new Error(`b430: the saved card reads "${card}"`);
      await noOverflow(p, `b430 drafting ${width} ${theme}`);
      // drafts survive the view's remount: back to the conversation and in again
      await p.locator("[data-testid='changes-back']").click();
      await settle(p, 300);
      await p.locator(`${alphaPane} [data-testid='changes-chip']`).first().click();
      await settle(p, 500);
      await mustSee(p, "[data-testid='review-input']", "the open editor after the view's remount");
      const again = await reviewGeometry(p);
      if (again.cards !== 1) throw new Error(`b430: drafts lost across a remount ${JSON.stringify(again)}`);
      await p.locator("[data-testid='review-input']").focus();
      await p.locator(lineSel("new", 43)).hover();
      await settle(p, 200);
    },
  });
}

const HIS = "Also bump the version in package.json.";

for (const [theme, platform, width, height] of [
  ["dark", "win", 2000, 1180],
  ["light", "mac", 2000, 1180],
  ["light", "win", 760, 640],
]) {
  await step(`430-review-composed-${width === 760 ? "760" : "grid"}-${theme}-${platform}`, {
    theme,
    platform,
    width,
    height,
    extraInit: init(FILES),
    drive: async (p) => {
      await setup(p, { grid: width > 760 });
      const box = p.locator(`${alphaPane} [data-testid='composer']`);
      await box.fill(HIS);
      await openView(p, "src/routes/users.ts");
      await comment(p, "new", 45, "Only NotFound should be 404; pass the rest to next(err).");
      await save(p);
      await comment(p, "old", 37, "Keep the legacy cache read for one release behind a flag.");
      await save(p);
      // a second file: the created cache module
      await pickFile(p, "src/lib/cache.ts");
      await comment(p, "new", 2, "ttlMs needs a lower bound.");
      await save(p);
      await p.locator("[data-testid='review-send']").click();
      await settle(p, 500);
      if (await p.locator("[data-testid='changes-view']").count()) throw new Error("b430: Send did not return to the conversation");
      await mustSee(p, "[data-testid='review-landed']", "the 'Review added to the message' line");
      const value = await box.inputValue();
      const expected = [
        HIS,
        "Review of my changes (3 comments):",
        "src/routes/users.ts:37 (removed)\n> const user = legacyCache.get(id) ?? (await db.users.find(id));\nKeep the legacy cache read for one release behind a flag.",
        'src/routes/users.ts:45\n> res.status(404).json({ error: "not found" });\nOnly NotFound should be 404; pass the rest to next(err).',
        "src/lib/cache.ts:2\n> ttlMs: number;\nttlMs needs a lower bound.",
        "Address each comment, then tell me what you changed.",
      ].join("\n\n");
      if (value !== expected) throw new Error(`b430: the composer holds:\n${value}\n--- expected:\n${expected}`);
      const focused = await box.evaluate((el) => document.activeElement === el);
      if (!focused) throw new Error("b430: the composer is not focused after Send");
      // Back to Changes: the comments are there, dimmed "sent HH:MM"; then back for the shot
      await p.locator("[data-testid='review-landed-back']").click();
      await settle(p, 400);
      const sentCards = p.locator("[data-testid='review-card'][data-sent='1']");
      if ((await sentCards.count()) < 1) throw new Error("b430: no comment shows as sent after Send");
      if (!/sent \d\d:\d\d/.test(await sentCards.first().innerText())) throw new Error("b430: a sent card without its time");
      await mustSee(p, "[data-testid='review-undo']", "the view bar's Undo after a send");
      await p.locator("[data-testid='changes-back']").click();
      await settle(p, 300);
      await mustSee(p, "[data-testid='review-landed']", "the landed line after coming back");
      await box.focus();
      // the shot shows the box's start: his own words above the review
      await box.evaluate((el) => { el.scrollTop = 0; });
      await settle(p, 200);
    },
  });
}

// Undo: the review leaves the composer, his own words stay, the comments are drafts again.
await step("430-review-undo-dark-mac", {
  theme: "dark",
  platform: "mac",
  width: 2000,
  height: 1180,
  extraInit: init(FILES),
  drive: async (p) => {
    await setup(p, { grid: true });
    const box = p.locator(`${alphaPane} [data-testid='composer']`);
    await box.fill(HIS);
    await openView(p, "src/routes/users.ts");
    await comment(p, "new", 41, "Tenant id in the key.");
    await p.keyboard.press("Control+Enter"); // Mod+Enter in the editor saves (Ctrl or Cmd)
    await settle(p, 200);
    if ((await p.locator("[data-testid='review-card']").count()) !== 1) throw new Error("b430: Mod+Enter did not save the comment");
    await p.locator("[data-testid='review-send']").click();
    await settle(p, 400);
    await p.locator("[data-testid='review-landed-undo']").click();
    await settle(p, 300);
    const value = await box.inputValue();
    if (value !== HIS) throw new Error(`b430: after Undo the composer holds "${value}"`);
    if (await p.locator("[data-testid='review-landed']").count()) throw new Error("b430: the landed line stayed after Undo");
    await p.locator(`${alphaPane} [data-testid='changes-chip']`).first().click();
    await settle(p, 400);
    const drafts = await p.locator("[data-testid='review-card']:not([data-sent])").count();
    if (drafts !== 1) throw new Error(`b430: ${drafts} drafts after Undo, expected 1`);
  },
});

// Review fix 1: comments follow their quoted text when the file is re-read at a turn end. Two lines
// land above (every new number +2) and line 41 is rewritten: the comment on 45 moves to 47; the one
// on 41 goes above the box, "line changed since" (grid, dark, Windows).
await step("430-review-moved-dark-win", {
  theme: "dark",
  platform: "win",
  width: 2000,
  height: 1180,
  extraInit: init(FILES),
  drive: async (p) => {
    await setup(p, { grid: true });
    await openView(p, "src/routes/users.ts");
    await comment(p, "new", 41, "The cache key needs the tenant id.");
    await save(p);
    await comment(p, "new", 45, "Only NotFound should be 404.");
    await save(p);
    await p.evaluate(() => {
      const k = "session:src/routes/users.ts";
      const f = window.__mockChangeFiles[k];
      for (const h of f.hunks) for (const r of h) {
        if (r.new === 41) r.text = "    const user = await cache.wrap(keyOf(req, id), () => db.users.find(id));";
        if (r.new !== null) r.new += 2;
      }
      f.added += 2;
      for (const s of ["session", "turn"]) for (const x of window.__mockChanges[s].files) if (x.path === "src/routes/users.ts") x.added += 2;
    });
    await p.locator("[data-testid='changes-reload']").click();
    await settle(p, 600);
    const moved = await p.locator(`${lineSel("new", 47)} + [data-testid='review-card']`).count();
    if (moved !== 1) throw new Error("b430: the comment on 45 did not follow its line to 47");
    const movedText = await p.locator(`${lineSel("new", 47)} + [data-testid='review-card']`).innerText();
    if (!/line 47/.test(movedText)) throw new Error(`b430: the moved card reads "${movedText}" (its new number is 47)`);
    const orphan = await p.locator("[data-testid='review-orphans'] [data-testid='review-card']").innerText({ timeout: 3000 }).catch(() => "");
    if (!/line changed since/.test(orphan)) throw new Error(`b430: the rewritten line's comment reads "${orphan}"`);
    await noOverflow(p, "b430 moved");
  },
});
