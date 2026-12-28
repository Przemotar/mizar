// Gate states: B144 Add project (one field for a folder, a GitHub URL or owner/name; the account's
// repositories and this machine's folders matched by git origin). One state per state 1-8 of version
// B in docs/redesign/b144/mockups.html that matters most, at his Mac window (1512 px): the dialog open
// (both groups, matched rows), a clone in progress, and signed out (owner 2026-10-13: three states). Mock names only (alpha / beta / gamma, acme/..., mock-user).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle, ensureSidebar } from "../harness.mjs";

const hoursAgo = (h) => `new Date(Date.now() - ${h} * 3600e3).toISOString()`;

/** The account and the machine of the mockup: five repositories, beta already a project, gamma-sync
 *  cloned but not on the list, theta a folder not added yet. */
const B144_DATA = (extra = "") => `
window.__mockGhRepos = [
  { nameWithOwner: "acme/alpha-cli", description: "Command-line tools for alpha", isPrivate: true, pushedAt: ${hoursAgo(2)}, url: null },
  { nameWithOwner: "acme/beta-web", description: "The beta website", isPrivate: false, pushedAt: ${hoursAgo(26)}, url: null },
  { nameWithOwner: "gamma-labs/gamma-sync", description: "Sync service", isPrivate: true, pushedAt: ${hoursAgo(72)}, url: null },
  { nameWithOwner: "acme/delta-docs", description: "Documentation", isPrivate: false, pushedAt: ${hoursAgo(24 * 8)}, url: null },
  { nameWithOwner: "mock-user/dotfiles", description: null, isPrivate: true, pushedAt: ${hoursAgo(24 * 35)}, url: null },
];
window.__mockLocalClones = {
  clone_root: "/mock/Projects",
  home: "/mock",
  projects: [{ id: "beta", label: "beta", dir: "/mock/Projects/beta", origin: "acme/beta-web" }],
  folders: [
    { path: "/mock/Projects/gamma-sync", name: "gamma-sync", origin: "gamma-labs/gamma-sync" },
    { path: "/mock/Projects/theta", name: "theta", origin: null },
  ],
};
${extra}`;

/** One pane open (alpha), as in the mockup, then the + menu. */
const openPlus = async (p) => {
  await spawnAndStream(convo.slice(0, 4), sid)(p);
  // a narrow window hides the sidebar: open it the way he would (B179 narrow state)
  await ensureSidebar(p);
  await p.locator("[data-testid='projects-add']").click();
  await settle(p, 250);
};

const openDialog = async (p) => {
  await openPlus(p);
  await p.locator("[data-testid='add-existing-project']").click();
  await p.locator("[data-testid='add-project-dialog']").waitFor();
  await settle(p, 400);
};

/** What the dialog shows, read once. */
const dialogFacts = (p) =>
  p.evaluate(() => {
    const d = document.querySelector("[data-testid='add-project-dialog']");
    const r = (el) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { l: Math.round(b.left), t: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), r: Math.round(b.right) };
    };
    return {
      box: r(d),
      title: d?.querySelector(".lc-addp-title")?.textContent,
      head: d?.querySelector("[data-testid='addp-gh-head']")?.textContent,
      repos: [...(d?.querySelectorAll("[data-testid='addp-repo-row']") ?? [])].map((x) => ({
        name: x.querySelector(".lc-addp-name")?.textContent,
        sel: x.getAttribute("aria-selected") === "true",
        matched: x.classList.contains("is-matched"),
        text: x.textContent,
        r: r(x),
      })),
      folders: [...(d?.querySelectorAll("[data-testid='addp-folder-row']") ?? [])].map((x) => x.textContent),
      primary: d?.querySelector("[data-testid='addp-primary']")?.textContent ?? null,
      primaryDisabled: d?.querySelector("[data-testid='addp-primary']")?.disabled ?? null,
      hint: d?.querySelector("[data-testid='addp-clone-hint']")?.textContent ?? null,
      list: r(d?.querySelector(".lc-addp-list")),
      hscroll: document.documentElement.scrollWidth > innerWidth,
    };
  });

// 2. the dialog open: both sources, matched rows last with Open / Add, theta not added yet
for (const theme of ["dark"]) {
  await step(`180-b144-2-open-${theme}`, {
    theme,
    width: 1512,
    height: 949,
    extraInit: B144_DATA(),
    drive: async (p) => {
      await openDialog(p);
      const g = await dialogFacts(p);
      console.log(`    b144-2 ${theme}: ${JSON.stringify({ ...g, repos: g.repos.map((x) => x.name) })}`);
      if (g.title !== "Add project" || g.box?.w !== 600) throw new Error(`b144-2: the dialog: ${g.title} ${JSON.stringify(g.box)}`);
      if (g.head !== "On GitHub · mock-usergh signed in") throw new Error(`b144-2: the group head: ${g.head}`);
      const order = g.repos.map((x) => x.name).join("|");
      if (order !== "acme/alpha-cli|acme/delta-docs|mock-user/dotfiles|acme/beta-web|gamma-labs/gamma-sync") throw new Error(`b144-2: the order: ${order}`);
      if (!g.repos[3].matched || !/already a project: beta/.test(g.repos[3].text) || !/Open$/.test(g.repos[3].text)) throw new Error(`b144-2: beta-web: ${g.repos[3].text}`);
      if (!g.repos[4].matched || !/cloned in ~\/Projects\/gamma-sync, not on the list/.test(g.repos[4].text)) throw new Error(`b144-2: gamma-sync: ${g.repos[4].text}`);
      if (g.folders.join("|") !== "~/Projects/thetanot added yet") throw new Error(`b144-2: folders: ${g.folders}`);
      if (g.primary !== "Add" || !g.primaryDisabled) throw new Error(`b144-2: the button: ${g.primary} ${g.primaryDisabled}`);
    },
  });
}

// 4. B179 (owner 2026-10-14, mockup A + B's finish sweep; docs/redesign/b179/mockups.html): Clone
// closes the dialog at once and the clone is an entry at the bottom of Projects (B238; the top before). Its mockup's states:
// running, status open, failed, the finish; both themes for the running one, and a narrow window.
const cloneFacts = (p) =>
  p.evaluate(() => {
    const row = document.querySelector("[data-testid='clone-row']");
    const list = document.querySelector("[data-testid='sidebar-project-list']");
    return {
      dialog: !!document.querySelector("[data-testid='add-project-dialog']"),
      state: row?.getAttribute("data-state") ?? null,
      // B238: the entry sits where its project lands - the bottom (it was the top)
      last: list?.lastElementChild === row,
      text: row?.textContent ?? null,
      h: row ? Math.round(row.getBoundingClientRect().height) : null,
      line: row?.querySelector(".lc-clone-line i")?.style.transform ?? null,
      // the entry says whose clone it is, whole
      nameCut: (() => { const n = row?.querySelector(".name"); return n ? n.scrollWidth > n.clientWidth + 1 : null; })(),
      status: document.querySelector("[data-testid='clone-status']")?.textContent ?? null,
    };
  });
const startClone = async (p) => {
  await openDialog(p);
  await p.locator("[data-testid='addp-field']").fill("alpha");
  await settle(p, 300);
  await p.locator("[data-testid='addp-primary']").click();
  await settle(p, 500);
};
for (const [theme, width] of [["dark", 1512], ["light", 1512], ["dark", 1100]]) {
  await step(`182-b179-cloning-${width}-${theme}`, {
    theme,
    width,
    height: 949,
    extraInit: B144_DATA("window.__mockCloneHangs = true;"),
    drive: async (p) => {
      await startClone(p);
      const g = await cloneFacts(p);
      console.log(`    b179 cloning ${width} ${theme}: ${JSON.stringify(g)}`);
      if (g.dialog) throw new Error("b179: the dialog stays open during the clone");
      if (g.state !== "running" || !g.last || g.h !== 26 || g.nameCut) throw new Error(`b179: the entry: ${JSON.stringify(g)}`);
      if (!/alpha-cli/.test(g.text ?? "") || !/64%/.test(g.text ?? "") || g.line !== "scaleX(0.64)") throw new Error(`b179: the entry's progress: ${JSON.stringify(g)}`);
    },
  });
}
await step("182-b179-status-dark", {
  width: 1512,
  height: 949,
  extraInit: B144_DATA("window.__mockCloneHangs = true;"),
  drive: async (p) => {
    await startClone(p);
    await p.locator("[data-testid='clone-row']").click();
    await settle(p, 400);
    const g = await cloneFacts(p);
    console.log(`    b179 status: ${JSON.stringify(g)}`);
    const phaseFirst = /^Receiving objects · 64%acme\/alpha-cli/.test(g.status ?? "");
    const sizeOnce = ((g.status ?? "").match(/12\.40 MiB/g) ?? []).length === 1;
    if (!phaseFirst || !sizeOnce || !/Cancel/.test(g.status ?? "")) {
      throw new Error(`b179: the status: ${JSON.stringify(g)}`);
    }
  },
});
await step("182-b179-failed-dark", {
  width: 1512,
  height: 949,
  extraInit: B144_DATA(`window.__mockCloneOutcome = { kind: "failed", reason: "network", message: "fatal: unable to access 'https://github.com/acme/alpha-cli.git/': Could not resolve host: github.com" };`),
  drive: async (p) => {
    await startClone(p);
    await settle(p, 400);
    const g = await cloneFacts(p);
    console.log(`    b179 failed: ${JSON.stringify(g)}`);
    if (g.state !== "failed" || !/failed/.test(g.text ?? "") || !/Check the connection, then Retry/.test(g.status ?? "") || !/Retry/.test(g.status ?? "") || !/Remove/.test(g.status ?? "") || g.nameCut) {
      throw new Error(`b179: the failed entry: ${JSON.stringify(g)}`);
    }
    // B236 (F8): the card sits in the main window, so its Retry is the neutral primary, not honey
    const retry = await p.evaluate(() => {
      const b = document.querySelector("[data-testid='clone-retry']");
      const s = document.createElement("span");
      s.style.color = "var(--fg-primary)";
      document.body.appendChild(s);
      const primary = getComputedStyle(s).color;
      s.remove();
      return { bg: b ? getComputedStyle(b).backgroundColor : null, img: b ? getComputedStyle(b).backgroundImage : null, primary };
    });
    if (retry.bg !== retry.primary || retry.img !== "none") throw new Error(`b236-f8: the failed clone's Retry is not the neutral primary: ${JSON.stringify(retry)}`);
    // B236 (F28): only the git output is mono, and it breaks lines only after a "/" or a space
    // (the URL was cut "alpha-" / "cli.git")
    const out = await p.evaluate(() => {
      const st = document.querySelector("[data-testid='clone-status']");
      const outEl = [...(st?.querySelectorAll(".is-mono") ?? [])].find((e) => /fatal/.test(e.textContent ?? ""));
      const fixEl = [...(st?.querySelectorAll("span") ?? [])].find((e) => e.children.length === 0 && /Check the connection/.test(e.textContent ?? ""));
      const breaks = [];
      if (outEl) {
        const walker = document.createTreeWalker(outEl, NodeFilter.SHOW_TEXT);
        const chars = [];
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          for (let i = 0; i < n.textContent.length; i++) {
            const r = document.createRange();
            r.setStart(n, i);
            r.setEnd(n, i + 1);
            const b = r.getClientRects()[0];
            // a space collapsed at a line's end has no box: it keeps the line it ends
            chars.push({ c: n.textContent[i], top: b ? Math.round(b.top) : (chars.at(-1)?.top ?? 0) });
          }
        }
        for (let i = 1; i < chars.length; i++) {
          if (chars[i].top > chars[i - 1].top + 2) breaks.push(chars[i - 1].c + "|" + chars[i].c);
        }
      }
      const mono = (e) => (e ? /mono|Consol|Menlo|Courier/i.test(getComputedStyle(e).fontFamily) : null);
      return { breaks, fixMono: mono(fixEl), fix: fixEl?.textContent ?? null, outMono: mono(outEl) };
    });
    console.log(`    b236-f28: ${JSON.stringify(out)}`);
    if (out.fixMono !== false || out.outMono !== true) throw new Error(`b236-f28: the advice is set in mono (or the output is not): ${JSON.stringify(out)}`);
    if (out.breaks.some((b) => !/^[/\s]|\s$/.test(b))) throw new Error(`b236-f28: the git output breaks inside a word: ${JSON.stringify(out.breaks)}`);
  },
});
// B179 review: the very first project can be a clone (the first-run page's Add project) - the
// entry must show in a sidebar that had no Projects list yet.
await step("182-b179-first-project-dark", {
  width: 1512,
  height: 949,
  extraInit: B144_DATA("window.__mockAgents = []; window.__mockCloneHangs = true;"),
  drive: async (p) => {
    await settle(p, 600);
    await p.locator("[data-testid='empty-add-project']").click();
    await p.locator("[data-testid='add-project-dialog']").waitFor();
    await settle(p, 400);
    await p.locator("[data-testid='addp-field']").fill("alpha");
    await settle(p, 300);
    await p.locator("[data-testid='addp-primary']").click();
    await settle(p, 500);
    const g = await cloneFacts(p);
    console.log(`    b179 first project: ${JSON.stringify(g)}`);
    if (g.dialog || g.state !== "running" || !g.last) throw new Error(`b179: no entry with zero projects: ${JSON.stringify(g)}`);
  },
});
// the finish, caught in its first frames (the line fills and turns green, the check pops in)
await step("182-b179-finish-dark", {
  width: 1512,
  height: 949,
  extraInit: B144_DATA("window.__mockCloneDelay = 600;"),
  drive: async (p) => {
    await startClone(p);
    await p.locator("[data-testid='clone-row'][data-state='done']").waitFor({ timeout: 4000 });
    await p.waitForTimeout(380);
    const g = await cloneFacts(p);
    console.log(`    b179 finish: ${JSON.stringify(g)}`);
    if (g.state !== "done" || g.line !== "scaleX(1)") throw new Error(`b179: the finish: ${JSON.stringify(g)}`);
  },
});

// B195 (owner 2026-10-14: "only added to the list, not opened right away"): the clone lands as a
// project row; no session starts and no pane opens
await step("195-clone-lands-only-dark", {
  width: 1512,
  height: 949,
  extraInit: B144_DATA(),
  drive: async (p) => {
    await startClone(p);
    await p.locator("[data-testid='project-row'][data-agent-id='alpha-cli']").waitFor({ timeout: 6000 });
    await p.locator("[data-testid='clone-row']").waitFor({ state: "detached", timeout: 6000 });
    await settle(p, 800);
    // the state's own alpha session stays the only one: no pane and no open-session row for the clone
    const g = await p.evaluate(() => ({
      panes: [...document.querySelectorAll(".lc-grid .lc-pane .lc-pane-header .agent")].map((e) => e.textContent?.trim()),
      sessions: [...document.querySelectorAll("[data-testid='sidebar-session-row']")].map((e) => e.textContent?.trim()),
    }));
    if (g.panes.includes("alpha-cli") || g.sessions.some((t) => t?.includes("alpha-cli"))) throw new Error(`b195: a landed clone opened a session: ${JSON.stringify(g)}`);
    if (g.panes.length !== 1) throw new Error(`b195: expected only the state's own pane: ${JSON.stringify(g)}`);
  },
});

// 6. gh installed, signed out: one sign-in row; folders still listed
await step("180-b144-6-signed-out-dark", {
  width: 1512,
  height: 949,
  extraInit: B144_DATA('window.__mockGhState = { state: "signed_out" };'),
  drive: async (p) => {
    await openDialog(p);
    const g = await p.evaluate(() => ({
      row: document.querySelector("[data-testid='addp-gh-signin']")?.textContent,
      head: document.querySelector("[data-testid='addp-gh-head']")?.textContent,
      folders: document.querySelectorAll("[data-testid='addp-folder-row']").length,
    }));
    console.log(`    b144-6: ${JSON.stringify(g)}`);
    if (!/Sign in to see your repositories, private ones included/.test(g.row ?? "") || !/Sign in to GitHub$/.test(g.row ?? "")) throw new Error(`b144-6: the row: ${g.row}`);
    if (g.head !== "On GitHubnot signed in" || g.folders < 1) throw new Error(`b144-6: ${JSON.stringify(g)}`);
  },
});

// B238 (owner 2026-10-18: a new project should land at the bottom of the list, not the top): a long,
// scrolling Projects list, a folder added - its row is the last one, scrolled into view, reads "new";
// the saved order of the rest is untouched. A clone in progress sits where it will land: the bottom.
// B911: the list has two columns, so it takes this many to scroll
const MANY = Array.from({ length: 25 }, (_, i) => `proj-${String.fromCharCode(97 + i)}`);
const B238_DATA = () => B144_DATA(`
window.__mockAgents = ${JSON.stringify(["alpha", ...MANY].map((id) => ({ id, label: id, working_dir: `/mock/Projects/${id}`, locked: false, user_added: true, default_model: "opus-4-8", default_permission: "on", default_effort: "auto" })))};
`);
const listFacts = (p) =>
  p.evaluate(() => {
    const list = document.querySelector("[data-testid='sidebar-project-list']");
    const rows = [...(list?.querySelectorAll("[data-testid='project-row'], [data-testid='clone-row']") ?? [])];
    const lb = list?.getBoundingClientRect();
    const last = rows[rows.length - 1];
    const b = last?.getBoundingClientRect();
    return {
      ids: rows.map((r) => r.dataset.agentId ?? "clone"),
      lastNew: !!last?.querySelector("[data-testid='project-row-new']"),
      scrolls: list ? list.scrollHeight > list.clientHeight : false,
      lastVisible: !!(lb && b && b.top >= lb.top - 1 && b.bottom <= lb.bottom + 1),
    };
  });
for (const theme of ["dark", "light"]) {
  await step(`238-new-project-bottom-${theme}`, {
    theme,
    width: 1512,
    height: 760,
    extraInit: B238_DATA(),
    drive: async (p) => {
      await openDialog(p);
      await p.locator("[data-testid='addp-folder-row']", { hasText: "theta" }).click();
      await settle(p, 200);
      await p.locator("[data-testid='addp-primary']").click();
      await p.locator("[data-testid='project-row'][data-agent-id='theta']").waitFor({ timeout: 4000 });
      await settle(p, 500);
      const g = await listFacts(p);
      console.log(`    b238 ${theme}: ${JSON.stringify({ ...g, ids: g.ids.slice(-3) })}`);
      if (!g.scrolls) throw new Error(`b238: the list should scroll in this state: ${JSON.stringify(g)}`);
      if (g.ids[g.ids.length - 1] !== "theta") throw new Error(`b238: the new project is not last: ${g.ids.join(",")}`);
      if (g.ids[0] !== "alpha") throw new Error(`b238: the rest moved: ${g.ids.join(",")}`);
      if (!g.lastNew || !g.lastVisible) throw new Error(`b238: the new row is not visible / not "new": ${JSON.stringify(g)}`);
    },
  });
}

await step("238-clone-at-bottom-dark", {
  width: 1512,
  height: 760,
  extraInit: B238_DATA(),
  drive: async (p) => {
    await startClone(p);
    await p.locator("[data-testid='clone-row']").waitFor({ timeout: 4000 });
    await settle(p, 300);
    const g = await listFacts(p);
    console.log(`    b238 clone: ${JSON.stringify({ ...g, ids: g.ids.slice(-2) })}`);
    if ((g.ids[g.ids.length - 1] !== "clone" && !g.lastNew) || !g.lastVisible) throw new Error(`b238: the clone entry is not at the bottom in view: ${JSON.stringify(g)}`);
  },
});
