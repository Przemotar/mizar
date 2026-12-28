// Gate states: B433 (the maintainer's pick 2026-11-02: variant 2 of docs/redesign/b437/mockups.html with
// Remote Control from variant 3). What the app draws for notifications with context: the Settings
// switch "Show what it asks" (B629: in the Notifications section, with variant 2's rules), the project row's Notifications submenu and the bell
// left on a quiet row, the pane's ⋯ entry for Remote Control and the header's "remote" mark, and
// the new-sessions default. The OS toast itself cannot be shot: its text is unit-tested
// (attention.test.ts, attention-sounds-toasts.t1850.test.ts, ask-text.test.ts, toast.rs).
// Both platforms (the toast chrome copy differs) and both themes; a narrow window where it matters.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { dialogAtRest, mustSee } from "../helpers.mjs";

const fail = (what, data) => {
  throw new Error(`b433: ${what}: ${JSON.stringify(data)}`);
};

const openSettingsTab = async (p, name) => {
  await p.keyboard.press("Control+Comma");
  await dialogAtRest(p);
  await settle(p, 300);
  await p.locator("[data-testid='settings-screen'] nav button", { hasText: name }).first().click();
  await settle(p, 300);
};

/** The settings row whose label matches, scrolled into view; its label, state and fit. */
const settingsRow = (p, labelRe) =>
  p.evaluate((src) => {
    const re = new RegExp(src);
    const page = document.querySelector("[data-testid='settings-screen'] .lc-set-page")?.getBoundingClientRect();
    const rows = [...document.querySelectorAll("[data-testid='settings-screen'] .lc-set-toggle")];
    const row = rows.find((r) => re.test(r.querySelector(".lc-set-label")?.textContent ?? ""));
    row?.scrollIntoView({ block: "center" });
    const r = row?.getBoundingClientRect();
    return {
      label: row?.querySelector(".lc-set-label")?.textContent ?? null,
      on: row?.querySelector("[role='switch']")?.getAttribute("aria-checked") ?? null,
      fits: !!(page && r && r.left >= page.left - 0.5 && r.right <= page.right + 0.5),
    };
  }, labelRe.source);

// macOS's own switch is off: the page says so above the rows it makes void, with the way to turn it on
for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`433-macos-off-mac-${theme}`, {
    theme,
    width,
    platform: "mac",
    extraInit: `window.__mockBannerPermission = "off";`,
    drive: async (p) => {
      await openSettingsTab(p, "Attention");
      await mustSee(p, "[data-testid='notify-macos-off']", "the row about macOS's switch");
      const g = await p.evaluate(() => {
        const row = document.querySelector("[data-testid='notify-macos-off']");
        const page = document.querySelector("[data-testid='settings-screen'] .lc-set-page").getBoundingClientRect();
        row.scrollIntoView({ block: "center" });
        const r = row.getBoundingClientRect();
        return { fits: r.left >= page.left - 0.5 && r.right <= page.right + 0.5, button: row.querySelector("button")?.textContent };
      });
      await settle(p, 200);
      if (!g.fits || g.button !== "Open System Settings") fail("macOS's switch", g);
    },
  });
}

for (const platform of ["mac", "win"]) {
  for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
    const tag = `${platform}-${theme}`;

    // Stage 1: the words switch sits under the desktop row, on by default.
    await step(`433-toast-words-${tag}`, {
      theme,
      width,
      platform,
      drive: async (p) => {
        if (theme === "dark") await spawnAndStream(convo.slice(0, 4), sid)(p);
        await openSettingsTab(p, "Attention");
        await mustSee(p, "[data-testid='settings-screen'] .lc-set-toggle", "the Attention toggles");
        const g = await settingsRow(p, /^Show what it asks/);
        await settle(p, 200);
        console.log(`    b433 words ${tag}: ${JSON.stringify(g)}`);
        if (!g.label) fail("no 'Show what it asks' row", tag);
        if (g.on !== "true") fail("the words switch is not on by default", g);
        if (!g.fits) fail("the row runs out of the page", g);
        // B629 (his pick 2026-11-24, variant 2): the Notifications section's rules, as the mockup's Settings
        const n = await p.evaluate(() => {
          const box = document.querySelector("[data-testid='settings-notifications']");
          const checks = [...(box?.querySelectorAll("[data-testid='notify-on'] label") ?? [])].map((l) => [l.textContent?.trim(), l.querySelector("input")?.checked]);
          const grace = box?.querySelector("[data-testid='notify-grace'] [aria-checked='true']")?.textContent?.trim() ?? null;
          const toggles = [...(box?.querySelectorAll(".lc-set-toggle .lc-set-label") ?? [])].map((l) => l.textContent?.trim());
          box?.querySelector("[data-testid='notify-on']")?.scrollIntoView({ block: "center" });
          return { checks, grace, toggles };
        });
        await settle(p, 200);
        console.log(`    b629 notifications ${tag}: ${JSON.stringify(n)}`);
        const want = [["A session needs you", true], ["A turn finishes", true], ["A session stops with an error", true], ["A subagent reports back", false]];
        if (JSON.stringify(n.checks) !== JSON.stringify(want)) fail("b629: the 'Notify me when' rows", n.checks);
        if (n.grace !== "5 s") fail("b629: the grace is not 5 s by default", n.grace);
        for (const t of ["Skip sessions seen for the first time", "Group by project", "Clear once I open the pane", "In the app, for sessions not on screen"]) {
          if (!n.toggles.includes(t)) fail(`b629: no '${t}' row`, n.toggles);
        }
      },
    });

    // Stage 2: the project row's menu with its Notifications submenu open on a timed silence; the
    // bell marks on the rows beside it (beta asks only, alpha silent for 52 minutes).
    await step(`433-project-quiet-menu-${tag}`, {
      theme,
      // the sidebar folds away at the narrow width: the light one is a small laptop window
      width: theme === "dark" ? width : 1280,
      platform,
      extraInit: `localStorage.setItem("cl-quiet-rules-v1", JSON.stringify({ alpha: { mode: "silent", until: Date.now() + 52 * 60000 + 20000 }, beta: { mode: "asks" } }));`,
      drive: async (p) => {
        await spawnAndStream(convo.slice(0, 4), sid)(p);
        const row = p.locator("[data-testid='project-row'][data-agent-id='alpha']");
        await row.click({ button: "right" });
        await settle(p, 300);
        await mustSee(p, "[data-testid='project-row-menu']", "the project row's menu");
        await p.locator("[data-testid='project-menu-notifications']").click();
        await settle(p, 300);
        await mustSee(p, "[data-testid='project-notifications-menu']", "the Notifications submenu");
        const g = await p.evaluate(() => {
          const box = (sel) => {
            const r = document.querySelector(sel)?.getBoundingClientRect();
            return r ? { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) } : null;
          };
          const marks = [...document.querySelectorAll("[data-testid='project-row']")].map((r) => ({
            id: r.getAttribute("data-agent-id"),
            mark: r.querySelector("[data-testid='project-quiet-mark']")?.textContent ?? null,
            kind: r.querySelector("[data-testid='project-quiet-mark']")?.getAttribute("data-quiet") ?? null,
            nameFits: (() => {
              const n = r.querySelector(".name")?.getBoundingClientRect();
              const m = r.querySelector("[data-testid='project-quiet-mark']")?.getBoundingClientRect();
              return !n || !m || n.right <= m.left + 0.5;
            })(),
          }));
          return {
            menu: box("[data-testid='project-row-menu']"),
            sub: box("[data-testid='project-notifications-menu']"),
            state: document.querySelector("[data-testid='project-menu-notifications-state']")?.textContent ?? null,
            checked: document.querySelector("[data-testid='project-notifications-menu'] [aria-checked='true']")?.getAttribute("data-testid") ?? null,
            win: { w: innerWidth, h: innerHeight },
            marks: marks.filter((m) => m.mark !== null),
          };
        });
        console.log(`    b433 quiet menu ${tag}: ${JSON.stringify(g)}`);
        if (!g.sub) fail("no submenu", g);
        if (g.sub.r > g.win.w || g.sub.b > g.win.h || g.sub.l < 0) fail("the submenu leaves the window", g);
        if (g.sub.l < g.menu.r && g.sub.r > g.menu.l) fail("the submenu covers the menu", g);
        if (!/^Silent 5[23]m/.test(g.state ?? "")) fail(`the Notifications row reads "${g.state}"`, g);
        if (g.checked !== "quiet-hour") fail("the timed silence is not the checked choice", g);
        const alpha = g.marks.find((m) => m.id === "alpha");
        const beta = g.marks.find((m) => m.id === "beta");
        if (!alpha || !/^5[23]m$/.test(alpha.mark) || alpha.kind !== "silent") fail("alpha has no crossed bell with its minutes", g.marks);
        if (!beta || beta.mark !== "" || beta.kind !== "asks") fail("beta has no bell", g.marks);
        if (g.marks.some((m) => !m.nameFits)) fail("a mark sits on the project name", g.marks);
      },
    });
  }
}

// Stage 2: picking a rule closes the menu and the row shows it; "All" takes the mark away.
await step("433-project-quiet-pick-dark", {
  width: 1440,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    const open = async () => {
      await p.locator("[data-testid='project-row'][data-agent-id='beta']").click({ button: "right" });
      await settle(p, 250);
      await p.locator("[data-testid='project-menu-notifications']").click();
      await settle(p, 250);
    };
    await open();
    await p.locator("[data-testid='quiet-silent']").click();
    await settle(p, 300);
    const after = await p.evaluate(() => ({
      menu: !!document.querySelector("[data-testid='project-row-menu']"),
      mark: document.querySelector("[data-testid='project-row'][data-agent-id='beta'] [data-testid='project-quiet-mark']")?.getAttribute("data-quiet") ?? null,
      stored: localStorage.getItem("cl-quiet-rules-v1"),
    }));
    console.log(`    b433 pick: ${JSON.stringify(after)}`);
    if (after.menu) fail("the menu stays open after a pick", after);
    if (after.mark !== "silent") fail("the row shows no silent mark", after);
    await open();
    await p.locator("[data-testid='quiet-all']").click();
    await settle(p, 300);
    const cleared = await p.evaluate(() => !document.querySelector("[data-testid='project-row'][data-agent-id='beta'] [data-testid='project-quiet-mark']"));
    if (!cleared) fail("'All' leaves the mark on the row", {});
  },
});

// Stage 4: Remote Control per session (variant 3's): the pane's ⋯ entry, the header's "remote"
// mark, and the default for new sessions in Settings > New sessions. Each platform (the header's
// window controls differ), both themes; the light one is a narrow two-pane grid, where the mark
// must give way to nothing it collides with.
for (const platform of ["mac", "win"]) {
  for (const [theme, width] of [["dark", 1440], ["light", 1000]]) {
    const tag = `${platform}-${theme}`;

    await step(`433-remote-menu-${tag}`, {
      theme,
      width,
      platform,
      drive: async (p) => {
        await spawnAndStream(convo.slice(0, 4), sid)(p);
        await p.locator(".lc-pane-header button[aria-label='More actions']").first().click();
        await settle(p, 300);
        await mustSee(p, "[data-testid='menu-remote-control']", "the Remote Control entry");
        const before = await p.evaluate(() => ({
          checked: document.querySelector("[data-testid='menu-remote-control']")?.getAttribute("aria-checked") ?? null,
          mark: !!document.querySelector("[data-testid='pane-remote-mark']"),
          text: document.querySelector("[data-testid='menu-remote-control']")?.textContent ?? null,
        }));
        console.log(`    b433 remote menu ${tag}: ${JSON.stringify(before)}`);
        if (before.checked !== "false" || before.mark) fail("a fresh session reads as remote", before);
        if (!/Remote Control/.test(before.text ?? "")) fail("the entry has no label", before);
        // The pick sends Claude Code's own command and the header says so.
        await p.evaluate(() => {
          window.__b433Writes = [];
          const orig = window.__TAURI_INTERNALS__.invoke;
          window.__TAURI_INTERNALS__.invoke = (cmd, args, o) => {
            if (cmd === "write_session") window.__b433Writes.push(args?.data);
            return orig(cmd, args, o);
          };
        });
        await p.locator("[data-testid='menu-remote-control']").click();
        await settle(p, 300);
        const after = await p.evaluate(() => ({
          writes: window.__b433Writes,
          checked: document.querySelector("[data-testid='menu-remote-control']")?.getAttribute("aria-checked") ?? null,
          mark: document.querySelector("[data-testid='pane-remote-mark']")?.textContent ?? null,
        }));
        console.log(`    b433 remote on ${tag}: ${JSON.stringify(after)}`);
        if (!after.writes.some((w) => /^\/remote-control\r$/.test(w ?? ""))) fail("no /remote-control sent", after);
        if (after.checked !== "true") fail("the entry is not checked after the pick", after);
        if (after.mark !== "remote") fail("no 'remote' mark in the header", after);
      },
    });

    await step(`433-remote-mark-${tag}`, {
      theme,
      // the sidebar folds away under ~1100: two panes side by side at 1280 are each ~500 px wide
      width: theme === "dark" ? width : 1280,
      platform,
      extraInit: `window.__mockRemoteControl = true;`,
      drive: async (p) => {
        await spawnAndStream(convo.slice(0, 4), sid)(p);
        // a second pane: the light run is a narrow two-column grid
        if (theme === "light") {
          await p.locator("[data-testid='project-row'][data-agent-id='beta']").click();
          await settle(p, 900);
        }
        await mustSee(p, "[data-testid='pane-remote-mark']", "the header's remote mark");
        const g = await p.evaluate(() =>
          [...document.querySelectorAll(".lc-pane-header")].map((h) => {
            const m = h.querySelector("[data-testid='pane-remote-mark']")?.getBoundingClientRect();
            const row = h.getBoundingClientRect();
            // what shows beside it (the pane's buttons are unseen until the pointer is on the header)
            const others = [...h.querySelectorAll(".lc-ph-sign, .agent, .session-title, .lc-attn, .ctrl")]
              .filter((e) => Number(getComputedStyle(e).opacity) > 0.05)
              .map((e) => e.getBoundingClientRect())
              .filter((r) => r.width > 0);
            const hit = m ? others.some((r) => r.left < m.right - 0.5 && r.right > m.left + 0.5 && r.top < m.bottom && r.bottom > m.top) : false;
            const word = h.querySelector("[data-testid='pane-remote-mark'] .lc-rc-word");
            const wordShown = !!word && getComputedStyle(word).display !== "none";
            return { w: Math.round(row.width), mark: m ? Math.round(m.width) : null, wordShown, inside: !m || (m.left >= row.left && m.right <= row.right), hit };
          }),
        );
        console.log(`    b433 remote mark ${tag}: ${JSON.stringify(g)}`);
        if (g.some((h) => h.mark === null)) fail("a remote pane has no mark", g);
        if (g.some((h) => !h.inside || h.hit)) fail("the mark collides or leaves the header", g);
        // a narrow pane keeps the phone only; a wide one says "remote"
        if (g.some((h) => (h.w > 600) !== h.wordShown)) fail("the word 'remote' shows in the wrong pane width", g);
      },
    });

    await step(`433-remote-default-${tag}`, {
      theme,
      width,
      platform,
      extraInit: `window.__mockRemoteControlDefault = true;`,
      drive: async (p) => {
        if (theme === "dark") await spawnAndStream(convo.slice(0, 4), sid)(p);
        await openSettingsTab(p, "New sessions");
        await mustSee(p, "[data-testid='settings-screen'] .lc-set-toggle", "the New sessions toggles");
        const g = await settingsRow(p, /^New sessions start with Remote Control/);
        await settle(p, 200);
        console.log(`    b433 remote default ${tag}: ${JSON.stringify(g)}`);
        if (!g.label) fail("no Remote Control switch in New sessions", tag);
        if (g.on !== "true") fail("the switch does not start from the config key (true)", g);
        if (!g.fits) fail("the row runs out of the page", g);
        // B741: the start-up restore sits on the same page, on by default
        const r = await settingsRow(p, /^Reopen the last run's sessions/);
        console.log(`    b741 restore on start ${tag}: ${JSON.stringify(r)}`);
        if (!r.label) fail("b741: no 'Reopen the last run's sessions' switch in New sessions", tag);
        if (r.on !== "true") fail("b741: the switch is not on by default", r);
        if (!r.fits) fail("b741: the row runs out of the page", r);
      },
    });
  }
}

// Review (HIGH): with a permission card open the ⋯ entry is disabled and says why - its CR would
// answer the card blindly. Nothing is written to the session when it is clicked anyway.
const PERMISSION_SCREEN = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "permission-bash-2.1.303.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n")
  .map((l) => (/^[╌─]{20,}/.test(l) ? l.slice(0, 80) : l));
for (const platform of ["mac", "win"]) {
  for (const theme of ["dark", "light"]) {
    await step(`433-remote-menu-permission-open-${platform}-${theme}`, {
      theme,
      width: 1440,
      platform,
      drive: async (p) => {
        await spawnAndStream(convo.slice(0, 4), sid)(p);
        for (let k = 0; k < 3; k++) {
          await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + PERMISSION_SCREEN.join("\r\n")]);
          await settle(p, 700);
        }
        await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
        await mustSee(p, "[data-testid='pty-auq-card']", "the permission card");
        await p.evaluate(() => {
          window.__b433Writes = [];
          const orig = window.__TAURI_INTERNALS__.invoke;
          window.__TAURI_INTERNALS__.invoke = (cmd, args, o) => {
            if (cmd === "write_session") window.__b433Writes.push(args?.data);
            return orig(cmd, args, o);
          };
        });
        await p.locator(".lc-pane-header button[aria-label='More actions']").first().click();
        await settle(p, 300);
        await mustSee(p, "[data-testid='menu-remote-control']", "the Remote Control entry");
        await p.locator("[data-testid='menu-remote-control']").click({ force: true });
        await settle(p, 300);
        const g = await p.evaluate(() => {
          const el = document.querySelector("[data-testid='menu-remote-control']");
          return {
            disabled: el?.getAttribute("aria-disabled") ?? el?.getAttribute("data-disabled"),

            text: el?.textContent ?? null,
            writes: window.__b433Writes,
            mark: !!document.querySelector("[data-testid='pane-remote-mark']"),
          };
        });
        console.log(`    b433 remote with a card ${platform}-${theme}: ${JSON.stringify(g)}`);
        if (!/question or permission/.test(g.text ?? "")) fail("the entry does not say why it is blocked with a card open", g);
        if (g.disabled == null || g.disabled === "false") fail("the entry is not disabled", g);
        if (g.writes.some((w) => /remote-control/.test(w ?? ""))) fail("/remote-control reached the session under a card", g);
        if (g.mark) fail("a mark without a join", g);
      },
    });
  }
}
