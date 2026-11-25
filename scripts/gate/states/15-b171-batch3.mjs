// Gate states: B171 batch 3 (side panels and separate windows in the A4 look), at his window
// (1512 x 949), dark and light. Run in this order by scripts/render-audit.mjs; each `step()` is one
// state. Two halves, one section each: 3a (the side panels, `185-b171-3a-*`) and 3b (subagents and
// separate windows, `185-b171-3b-*`, added by its own builder).
import { sid, convo, L004_LEDGER_INIT, T1760_INIT } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText, B61_REPO, openContextPanel } from "../helpers.mjs";

const SIZE = { width: 1512, height: 949 };

// ================================================================== 3a: the side panels
// The pane's side stack (Files, Repo, Context), the file drawer inside the artifacts panel's Files
// tab, and the skill / debug-document readers. None is "needs you", so none shows amber - except the
// Context panel's chart, whose amber "new tokens" series is a data colour left for the owner's look.

// The Files tree reads `read_file_tree` and `git_status`, which the shared mock leaves unhandled:
// a small neutral project with one change of each kind (M, A, D, untracked).
const FILES_TREE = `{
  const inner = window.__TAURI_INTERNALS__.invoke;
  const tree = {
    "": { name: "alpha", path: "", is_dir: true, has_children: true, children: [
      { name: "src", path: "src", is_dir: true, has_children: true },
      { name: "docs", path: "docs", is_dir: true, has_children: true },
      { name: "package.json", path: "package.json", is_dir: false, has_children: false },
      { name: "README.md", path: "README.md", is_dir: false, has_children: false },
      { name: "notes.txt", path: "notes.txt", is_dir: false, has_children: false },
    ] },
    "src": { name: "src", path: "src", is_dir: true, has_children: true, children: [
      { name: "main.ts", path: "src/main.ts", is_dir: false, has_children: false },
      { name: "pricing.ts", path: "src/pricing.ts", is_dir: false, has_children: false },
      { name: "store.ts", path: "src/store.ts", is_dir: false, has_children: false },
    ] },
  };
  window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
    if (cmd === "read_file_tree") return Promise.resolve(tree[args?.subPath ?? ""] ?? { name: args?.subPath, path: args?.subPath, is_dir: true, has_children: false, children: [] });
    if (cmd === "git_status") return Promise.resolve({ branch: "main", clean: false, entries: [
      { path: "src/pricing.ts", status: "M", untracked: false, staged: false },
      { path: "src/store.ts", status: "A", untracked: false, staged: true },
      { path: "README.md", status: "M", untracked: false, staged: false },
      { path: "notes.txt", status: "?", untracked: true, staged: false },
    ] });
    return inner(cmd, args);
  };
}`;

const FILE_PREVIEW = `window.__mockFilePreview = { "src/pricing.ts": { contents: "export function price(qty: number, unit: number): number {\\n  if (qty <= 0) return 0;\\n  const base = qty * unit;\\n  return qty >= 10 ? base * 0.9 : base;\\n}\\n", path: "/mock/alpha/src/pricing.ts", root: "session cwd" } };`;

const SKILL_BODY = "# Release notes\n\nWrite the release notes for the tagged version.\n\n## Steps\n\n1. Read the changelog since the previous tag.\n2. Group the lines by area.\n3. Keep each line to one sentence.\n\n```sh\ngit log --oneline v0.1.0..HEAD\n```\n";

/** The pane's ⋯ menu > a panel (a checkbox item keeps the menu open: Esc closes it). */
const openPanelFromMenu = async (p, name) => {
  await p.locator("button[aria-label='More actions']").first().click();
  await settle(p, 300);
  await p.getByRole("menuitemcheckbox", { name }).first().click();
  await p.keyboard.press("Escape");
  await settle(p, 600);
};

/** [surface, opts] */
const SURFACES_3A = [
  ["files-panel", {
    extraInit: FILES_TREE,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 6), sid)(p);
      await openPanelFromMenu(p, "Files");
      await mustSee(p, "[data-testid='side-stack'] .lc-side-header", "the side panel header");
      await mustSeeText(p, "4 changes", "the Files tree's git line");
      await p.locator("[data-testid='side-stack'] button[title='src']").first().click();
      await settle(p, 500);
      await mustSeeText(p, "pricing.ts", "the opened folder's files");
    },
  }],
  ["repo-panel", {
    extraInit: B61_REPO(null),
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 8), sid)(p);
      await p.waitForSelector("[data-testid='statusline-branch']", { timeout: 8000 }).catch(() => {});
      await p.locator("[data-testid='statusline-branch']").first().click();
      await settle(p, 600);
      await mustSee(p, "[data-testid='repo-widget']", "the repo view");
      await mustSee(p, "[data-testid='repo-unpushed']", "a commit not pushed");
    },
  }],
  ["file-drawer", {
    extraInit: FILE_PREVIEW,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 6), sid)(p);
      const tabId = await p.locator(".lc-grid > .lc-pane:not([data-minimized])").first().getAttribute("data-pane-tab");
      await p.evaluate((id) => window.dispatchEvent(new CustomEvent("lc-open-file-preview", { detail: { path: "src/pricing.ts", tabId: id } })), tabId);
      await settle(p, 1200);
      await mustSee(p, "[data-testid='file-drawer-head-row1']", "the file drawer");
      // an unsaved edit: "modified" and an enabled Save, the states B171 moved off amber
      await p.waitForSelector(".cm-content", { timeout: 8000 }).catch(() => {});
      await p.locator(".cm-content").first().click();
      await p.keyboard.press("End");
      await p.keyboard.insertText(" // ten or more");
      await settle(p, 400);
      await mustSeeText(p, "modified", "the unsaved state");
    },
  }],
  ["skill-reader", {
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 6), sid)(p);
      await p.evaluate((body) => window.dispatchEvent(new CustomEvent("lc-open-skill-preview", {
        detail: { name: "CLAUDE.md", body, debug: true, subtitle: "instructions · 1.2 kB · project" },
      })), SKILL_BODY);
      await settle(p, 600);
      await mustSee(p, "[data-testid='debug-doc-panel']", "the debug-document reader");
    },
  }],
  ["skill-popup", {
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 6), sid)(p);
      await p.evaluate((body) => window.dispatchEvent(new CustomEvent("lc-open-skill-popup", { detail: { name: "release-notes", body } })), SKILL_BODY);
      await settle(p, 600);
      await mustSee(p, "[role='dialog'][aria-label='Preview of skill release-notes']", "the pop-out skill preview");
    },
  }],
  ["context-panel", {
    extraInit: `${T1760_INIT}
${L004_LEDGER_INIT}`,
    drive: openContextPanel,
  }],
];

for (const [surface, opts] of SURFACES_3A) {
  for (const theme of ["dark", "light"]) {
    await step(`185-b171-3a-${surface}-${theme}`, { ...SIZE, theme, ...opts });
  }
}

// ================================================================== 3b: subagents and separate windows
// (added by the 3b builder)
