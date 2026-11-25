// Gate states: B369 (report 2026-10-25-0041; delegated pick 2026-10-27, docs/redesign/b369/SPEC.md).
// The Repo panel's Branches section - three branches (current, one ahead/behind, one with no
// upstream); a click on a non-current branch shows its history - at a wide pane (dark) and at a
// narrow one where the stack floats over the conversation (light). And the full-size view: Expand
// takes the pane's full width, a file picked on the left, its diff on the right, in both themes.
import { convo, sid, B61_NOW } from "../fixtures.mjs";
import { step, spawnAndStream, spawnAgent, settle } from "../harness.mjs";
import { B61_REPO, mustSee } from "../helpers.mjs";

const BRANCHES = [
  { name: "main", current: true, upstream: "origin/main", ahead: 2, behind: 0, upstream_gone: false, time: B61_NOW - 720, short: "f6efddf", subject: "Confirm on a multi-select works after typing your own answer" },
  { name: "feature/beta-repo-branches", current: false, upstream: "origin/feature/beta-repo-branches", ahead: 2, behind: 1, upstream_gone: false, time: B61_NOW - 5400, short: "9c41a07", subject: "Branches section in the Repo panel" },
  { name: "spike/gamma", current: false, upstream: null, ahead: 0, behind: 0, upstream_gone: false, time: B61_NOW - 86400 * 3, short: "52be0d1", subject: "Try a two-column diff" },
];
const BETA_LOG = [
  { hash: "9c41a07e11", short: "9c41a07", subject: "Branches section in the Repo panel", author: "A", time: B61_NOW - 5400, pushed: false },
  { hash: "b07d3e2a12", short: "b07d3e2", subject: "repo_log reads one branch's history, read-only", author: "A", time: B61_NOW - 6600, pushed: false },
  { hash: "4961e2f3c3", short: "4961e2f", subject: "A 2.1.289 permission prompt is read whole", author: "A", time: B61_NOW - 3900 - 86400, pushed: true },
  { hash: "3af8b26d44", short: "3af8b26", subject: "Claude Code retrying a failed API call shows in the spinner row", author: "A", time: B61_NOW - 7300 - 86400, pushed: true },
];
const INIT =
  B61_REPO(null) +
  `
window.__mockRepo.overview.branch_count = ${BRANCHES.length};
window.__mockRepo.branches = ${JSON.stringify(BRANCHES)};
window.__mockRepo.logs = { "feature/beta-repo-branches": ${JSON.stringify(BETA_LOG)} };`;

const openRepo = async (p) => {
  await spawnAndStream(convo.slice(0, 8), sid)(p);
  await p.waitForSelector("[data-testid='statusline-branch']", { timeout: 8000 }).catch(() => {});
  await p.locator("[data-testid='statusline-branch']").first().click();
  await settle(p, 600);
  await mustSee(p, "[data-testid='repo-widget']", "the repo view");
};

/** Nothing in the panel runs past its right edge (a row, the heading, the diff column). */
const noOverflow = async (p, tag) => {
  const over = await p.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("[data-testid='repo-widget'], [data-testid='repo-list'], [data-testid='repo-diff-pane'], [data-testid='repo-branch-row'], [data-testid='repo-history-head']")) {
      if (el.scrollWidth > el.clientWidth + 1) out.push({ id: el.getAttribute("data-testid"), sw: el.scrollWidth, cw: el.clientWidth });
    }
    return out;
  });
  if (over.length) throw new Error(`${tag}: horizontal overflow ${JSON.stringify(over)}`);
};

for (const [theme, width, mode] of [["dark", 1512, "column"], ["light", 860, "overlay"]]) {
  await step(`369-repo-branches-${theme}-${mode === "column" ? "wide" : "narrow"}`, {
    theme,
    width,
    height: 900,
    extraInit: INIT,
    drive: async (p) => {
      await openRepo(p);
      const got = await p.locator("[data-testid='side-stack']").first().getAttribute("data-mode");
      if (got !== mode) throw new Error(`b369: the repo stack is "${got}", expected "${mode}" at ${width} px`);
      const toggle = p.locator("[data-testid='repo-branches-toggle']");
      if (!/3/.test(await toggle.innerText())) throw new Error("b369: the collapsed Branches row has no count");
      await toggle.click();
      await settle(p, 400);
      const rows = p.locator("[data-testid='repo-branch-row']");
      if ((await rows.count()) !== 3) throw new Error(`b369: ${await rows.count()} branch rows, expected 3`);
      const texts = (await rows.allInnerTexts()).map((t) => t.replace(/\s+/g, " "));
      if (!/current/.test(texts[0]) || !/↑2 ↓1/.test(texts[1]) || !/no upstream/.test(texts[2])) throw new Error(`b369: branch rows ${JSON.stringify(texts)}`);
      await rows.nth(1).click();
      await settle(p, 500);
      const head = await p.locator("[data-testid='repo-history-head']").innerText();
      if (!/feature\/beta-repo-branches/.test(head)) throw new Error(`b369: the history heading "${head}" does not name the branch`);
      const first = await p.locator("[data-testid='repo-commit'] .lc-repo-subject").first().innerText();
      if (first !== BETA_LOG[0].subject) throw new Error(`b369: the history shows "${first}", not the branch's`);
      if ((await p.locator("[data-testid='repo-unpushed']").count()) !== 2) throw new Error("b369: the branch's two unpushed commits are not marked");
      console.log(`    b369 ${theme}: rows ${JSON.stringify(texts)} head ${JSON.stringify(head.replace(/\s+/g, " "))}`);
      await noOverflow(p, `b369 branches ${theme}`);
    },
  });
}

for (const theme of ["dark", "light"]) {
  await step(`369-repo-expanded-${theme}`, {
    theme,
    width: 1512,
    height: 900,
    extraInit: INIT,
    drive: async (p) => {
      await openRepo(p);
      await p.locator("[data-testid='repo-expand']").click();
      await settle(p, 500);
      const geo = await p.evaluate(() => {
        const stack = document.querySelector("[data-testid='side-stack']");
        const pane = stack?.closest(".lc-pane");
        const r = (el) => (el ? Math.round(el.getBoundingClientRect().width) : 0);
        return { expanded: stack?.classList.contains("is-expanded"), stack: r(stack), pane: r(pane), list: r(document.querySelector("[data-testid='repo-list']")) };
      });
      if (!geo.expanded) throw new Error("b369: the stack did not expand");
      if (geo.stack < geo.pane - 4) throw new Error(`b369: the expanded stack is ${geo.stack} px in a ${geo.pane} px pane`);
      if (geo.list < 320) throw new Error(`b369: the list column is ${geo.list} px (min 320)`);
      await mustSee(p, "[data-testid='repo-diff-pane']", "the diff column");
      await p.locator("[data-testid='repo-list'] [data-testid='repo-change']").first().click();
      await settle(p, 500);
      await mustSee(p, "[data-testid='repo-diff-pane'] [data-testid='nc-diff']", "the picked file's diff on the right");
      if (await p.locator("[data-testid='repo-list'] [data-testid='repo-diff']").count()) throw new Error("b369: a diff is drawn under the row in the full-size view");
      // the left column also shows a commit's files, as in the narrow panel
      await p.locator("[data-testid='repo-list'] [data-testid='repo-commit']").first().click();
      await settle(p, 400);
      console.log(`    b369 expanded ${theme}: ${JSON.stringify(geo)}`);
      await noOverflow(p, `b369 expanded ${theme}`);
    },
  });
}

// B369 review: expanded in a narrow pane (two panes in a 900 px window, the stack floats over the
// conversation): no room for two columns, so the diff goes below the lists, at the pane's width.
await step("369-repo-expanded-narrow-light", {
  theme: "light",
  width: 900,
  height: 900,
  extraInit: INIT,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 8), sid)(p);
    await spawnAgent(p, "beta");
    await settle(p, 600);
    await p.waitForSelector("[data-testid='statusline-branch']", { timeout: 8000 }).catch(() => {});
    await p.locator("[data-testid='statusline-branch']").first().click();
    await settle(p, 600);
    await mustSee(p, "[data-testid='repo-widget']", "the repo view");
    await p.locator("[data-testid='repo-expand']").click();
    await settle(p, 500);
    await p.locator("[data-testid='repo-list'] [data-testid='repo-change']").first().click();
    await settle(p, 500);
    await mustSee(p, "[data-testid='repo-diff-pane'] [data-testid='nc-diff']", "the picked file's diff");
    const geo = await p.evaluate(() => {
      const r = (sel) => document.querySelector(sel)?.getBoundingClientRect();
      const stack = document.querySelector("[data-testid='side-stack']");
      const list = r("[data-testid='repo-list']");
      const diff = r("[data-testid='repo-diff-pane']");
      return {
        mode: stack?.getAttribute("data-mode"),
        expanded: stack?.classList.contains("is-expanded"),
        stack: Math.round(stack?.getBoundingClientRect().width ?? 0),
        list: Math.round(list?.width ?? 0),
        diff: Math.round(diff?.width ?? 0),
        below: (diff?.top ?? 0) >= (list?.bottom ?? 0) - 1,
      };
    });
    console.log(`    b369 expanded narrow: ${JSON.stringify(geo)}`);
    if (!geo.expanded || geo.stack >= 720) throw new Error(`b369: not an expanded narrow stack ${JSON.stringify(geo)}`);
    // (the stacked body scrolls as one: its scrollbar takes up to ~17 px of the width)
    if (!geo.below || geo.diff !== geo.list || geo.diff < geo.stack - 24) throw new Error(`b369: the diff is not below the lists at full width ${JSON.stringify(geo)}`);
    // bring the diff into view for the shot
    await p.locator("[data-testid='repo-diff-pane']").scrollIntoViewIfNeeded();
    await settle(p, 300);
    await noOverflow(p, "b369 expanded narrow");
  },
});
