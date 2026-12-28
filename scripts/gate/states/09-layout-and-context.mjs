// Gate states: reading position, effort scope, launch chips, what-loaded and context panels, signals.
// Run in this order by scripts/render-audit.mjs; each `step()` is one state.
import { sid, convo, L004_LEDGER_INIT, T1760_INIT } from "../fixtures.mjs";
import { step, assertEqualComposers, spawnAgent, openLaunchOptions, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText, emitObservability, openContextPanel, openContextPanelFromMenu, longConvo, emit } from "../helpers.mjs";

/** Where one pane is reading: the first answer whose top is inside the viewport, and whether it sits at the end. */
const readingPos = (p, tabId) =>
  p.evaluate((id) => {
    const pane = document.querySelector(`[data-pane-tab='${id}']`);
    const sc = pane?.querySelector("[data-testid='transcript']");
    if (!sc) return null;
    const top = sc.getBoundingClientRect().top;
    const atEnd = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 40;
    const hits = [...sc.querySelectorAll("p, div")].filter((el) => /^(alpha|beta) answer \d\d:/.test(el.textContent ?? "") && el.children.length === 0);
    const first = hits.find((el) => el.getBoundingClientRect().top >= top - 2);
    return { atEnd, first: (first?.textContent ?? "").slice(0, 15) };
  }, tabId);

for (const [theme, width] of [["dark", 1440], ["light", 1100]]) {
  await step(`70-b27-reading-position-survives-layout-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      const emitAll = async (events, sessId) => {
        for (const ev of events) await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sessId, JSON.stringify(ev)]);
      };
      await spawnAgent(p, "alpha");
      await spawnAgent(p, "beta");
      await settle(p, 500);
      await emitAll(longConvo("alpha", "mock-sess-1"), "mock-sess-1");
      await emitAll(longConvo("beta", "mock-sess-2"), "mock-sess-2");
      await settle(p, 1500);
      const ids = await p.evaluate(() => [...document.querySelectorAll("[data-pane-tab]")].map((e) => e.getAttribute("data-pane-tab")));
      const [a, b] = ids;
      // alpha: scroll to 40 % of the conversation (the list is virtualized - scroll by position)
      // with the reader's wheel on it: a move up with no hand within 500 ms of a new row is the list's
      // own correction, which goes back to the end (B834) - a slow machine was still drawing rows here
      await p.evaluate((id) => {
        const sc = document.querySelector(`[data-pane-tab='${id}'] [data-testid='transcript']`);
        sc.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
        sc.scrollTop = (sc.scrollHeight - sc.clientHeight) * 0.4;
        sc.dispatchEvent(new Event("scroll"));
      }, a);
      await settle(p, 800);
      // B192: under --jobs 3 beta had once not reached its end yet after the fixed settle; wait for
      // the condition itself (up to 10 s), the check below still fails if it never comes
      await p.waitForFunction((id) => {
        const sc = document.querySelector(`[data-pane-tab='${id}'] [data-testid='transcript']`);
        return !!sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 40;
      }, b, { timeout: 10_000 }).catch(() => {});
      const before = { a: await readingPos(p, a), b: await readingPos(p, b) };
      if (!before.a?.first.startsWith("alpha answer") || before.a.atEnd) throw new Error(`setup: alpha is not mid-conversation: ${JSON.stringify(before.a)}`);
      if (!before.b?.atEnd) throw new Error(`setup: beta is not at the end: ${JSON.stringify(before.b)}`);
      // 1. a third pane arrives: both panes narrow
      await spawnAgent(p, "repo");
      await settle(p, 1200);
      const added = { a: await readingPos(p, a), b: await readingPos(p, b) };
      // 2. alpha and beta swap places
      // B224: by its grip, a pointer drag onto the middle of beta (a swap)
      const grip = await p.locator(`[data-pane-tab='${a}'] [data-pane-grip]`).first().boundingBox();
      const onto = await p.locator(`[data-pane-tab='${b}']`).first().boundingBox();
      await p.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
      await p.mouse.down();
      await p.mouse.move(onto.x + onto.width / 2, onto.y + onto.height / 2, { steps: 12 });
      await settle(p, 200);
      await p.mouse.up();
      await settle(p, 1200);
      const swapped = { a: await readingPos(p, a), b: await readingPos(p, b) };
      const log = JSON.stringify({ before, added, swapped });
      console.log(`    b27: ${log}`);
      if (added.a?.first !== before.a.first) throw new Error(`adding a pane moved alpha off its message: ${log}`);
      if (!added.b?.atEnd) throw new Error(`adding a pane took beta off the end: ${log}`);
      if (swapped.a?.first !== before.a.first) throw new Error(`the swap moved alpha off its message: ${log}`);
      if (!swapped.b?.atEnd) throw new Error(`the swap took beta off the end: ${log}`);
    },
  });
}

// B28 (owner screenshot 2026-09-29): in a 4-pane grid the footer broke onto two lines (branch +
// "12 mod" above ctx / cr / msg / model / effort / perms). His pick: one line, no `cr`, and the
// shedding order "N mod" -> dot, branch ellipsizes, msg goes, effort / perms keep their values.
// Measured per pane: every footer child on one row, nothing clipped, ctx + model present, no cr.
for (const [theme, width, height] of [["dark", 2000, 1080], ["light", 1440, 900]]) {
  await step(`71-b28-footer-one-line-4-panes-${theme}`, {
    theme,
    width,
    height,
    extraInit: `window.__mockGitStatus = { branch: "main", modified: 12, added: 0, is_worktree: false };
window.__mockClaudeHelp = "";`,
    drive: async (p) => {
      for (const a of ["alpha", "repo", "beta", "sandbox"]) {
        await p.locator(`[data-testid='project-row'][data-agent-id='${a}']`).click();
        await settle(p, 400);
      }
      await settle(p, 600);
      for (let i = 1; i <= 4; i++) {
        for (const ev of convo.slice(0, 4)) {
          await p.evaluate(([s, line]) => window.__mockEmit("claude-stream:" + s, { type: "stdout", line }), ["mock-sess-" + i, JSON.stringify(ev)]);
        }
      }
      await settle(p, 1200);
      // The mock session has no usage window, effort or permission reading, so its values are
      // short ("?", "ask"). Measure with the owner's real lengths ("21%", "12m", "high", "skip") -
      // written straight into the value spans just before the measurement.
      await p.evaluate(() => {
        for (const st of document.querySelectorAll(".lc-pane-status")) {
          const set = (sel, t) => st.querySelectorAll(sel).forEach((n) => { n.textContent = t; });
          set("[data-testid='statusline-ctx'] .val", "21%");
          set(".f-msg .val", "12m");
          // B155: the dropdowns show their value alone (no "effort:" / "perms:" label)
          set(".f-effort .ui-pick > span:first-child", "high");
          set(".f-perms .ui-pick > span:first-child", "skip");
          set(".model-label", "opus-5-5");
        }
      });
      const bars = await p.evaluate(() =>
        [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized]) .lc-pane-status")].map((st) => {
          const kids = [...st.children].filter((k) => !k.classList.contains("gap") && k.getClientRects().length > 0);
          // B155: centres, not tops - the borderless dropdown values are a few px shorter than the fields
          const mids = kids.map((k) => { const b = k.getBoundingClientRect(); return (b.top + b.bottom) / 2; });
          const r = st.getBoundingClientRect();
          return {
            w: Math.round(r.width),
            h: Math.round(r.height),
            rows: mids.length && Math.max(...mids) - Math.min(...mids) > 6 ? 2 : 1,
            clipped: kids.some((k) => k.getBoundingClientRect().right > r.right + 1),
            ctx: !!st.querySelector("[data-testid='statusline-ctx']"),
            model: !!st.querySelector(".model-label"),
            cr: /\\bcr\\b/.test(st.innerText ?? ""),
            text: (st.innerText ?? "").replace(/\\s+/g, " ").trim(),
          };
        }),
      );
      console.log(`    b28: ${JSON.stringify(bars)}`);
      if (bars.length !== 4) throw new Error(`expected 4 footers, got ${bars.length}`);
      for (const b of bars) {
        if (b.rows !== 1 || b.h > 26) throw new Error(`a footer is not one line: ${JSON.stringify(b)}`);
        if (b.clipped) throw new Error(`a footer clips its last item: ${JSON.stringify(b)}`);
        // B131 P7: ctx appears with its first figure; the model is always there.
        if (!b.model) throw new Error(`the model is missing: ${JSON.stringify(b)}`);
        if (b.cr) throw new Error(`the cr seat is still there: ${JSON.stringify(b)}`);
      }
      await assertEqualComposers(p, "b29");
    },
  });
}

// B229 (owner report 2026-10-18, a 433 px pane): the "msg" age left the footer of a narrow pane, and
// he wants it kept. It replaces B28's "msg goes": the branch ellipsizes, then folds to its icon, and
// msg stays. Four panes in a small window (~500 px and ~340 px each), Mac dark and Windows light.
for (const [theme, width, platform] of [["dark", 1100, "mac"], ["light", 700, "win"]]) {
  await step(`71-b229-footer-msg-narrow-${theme}`, {
    theme,
    width,
    height: 800,
    platform,
    extraInit: `window.__mockGitStatus = { branch: "feature/a-long-branch-name", modified: 12, added: 0, is_worktree: false };
window.__mockClaudeHelp = "";`,
    drive: async (p) => {
      // below 1200 px the sidebar is unpinned (B155): spawnAgent pins it for each click
      for (const a of ["alpha", "repo", "beta", "sandbox"]) await spawnAgent(p, a);
      await settle(p, 600);
      for (let i = 1; i <= 4; i++) {
        // a send seeds the msg clock (the field appears with its value, B131)
        await p.evaluate((s) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s, text: "hello" } })), "mock-sess-" + i);
        for (const ev of convo) {
          await p.evaluate(([s, line]) => window.__mockEmit("claude-stream:" + s, { type: "stdout", line }), ["mock-sess-" + i, JSON.stringify(ev)]);
        }
      }
      await settle(p, 1200);
      await p.evaluate(() => {
        for (const st of document.querySelectorAll(".lc-pane-status")) {
          const set = (sel, t) => st.querySelectorAll(sel).forEach((n) => { n.textContent = t; });
          set("[data-testid='statusline-ctx'] .val", "32%");
          set(".f-msg .val", "6m");
          set(".f-effort .ui-pick > span:first-child", "high");
          set(".f-perms .ui-pick > span:first-child", "skip");
          set(".model-label", "opus-5-5");
        }
      });
      await settle(p, 300);
      const bars = await p.evaluate(() =>
        [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized]) .lc-pane-status")].map((st) => {
          const kids = [...st.children].filter((k) => !k.classList.contains("gap") && k.getClientRects().length > 0);
          const mids = kids.map((k) => { const b = k.getBoundingClientRect(); return (b.top + b.bottom) / 2; });
          const r = st.getBoundingClientRect();
          const msg = st.querySelector(".f-msg");
          const boxes = kids.map((k) => k.getBoundingClientRect()).sort((a, b) => a.left - b.left);
          return {
            w: Math.round(r.width),
            rows: mids.length && Math.max(...mids) - Math.min(...mids) > 6 ? 2 : 1,
            clipped: kids.some((k) => k.getBoundingClientRect().right > r.right + 1),
            overlap: boxes.some((b, i) => i > 0 && b.left < boxes[i - 1].right - 1),
            msg: !!msg && msg.getClientRects().length > 0 && msg.getBoundingClientRect().width > 0,
            text: (st.innerText ?? "").replace(/\\s+/g, " ").trim(),
          };
        }),
      );
      console.log(`    b229: ${JSON.stringify(bars)}`);
      if (bars.length !== 4) throw new Error(`expected 4 footers, got ${bars.length}`);
      for (const b of bars) {
        if (!b.msg) throw new Error(`b229: the msg age is gone from a ${b.w} px footer: ${JSON.stringify(b)}`);
        if (b.rows !== 1) throw new Error(`b229: a footer is not one line: ${JSON.stringify(b)}`);
        if (b.clipped || b.overlap) throw new Error(`b229: a footer clips or overlaps: ${JSON.stringify(b)}`);
      }
    },
  });
}

// B26 (owner decision 2026-09-29, option a): Claude Code stays the source of a new session's model
// and effort, and the picker says what a pick does - before the first message "this session only",
// after it "Claude Code's default for new sessions in every project". The footer's effort dropdown,
// open, in both states; dark and light.
for (const theme of ["dark", "light"]) {
  await step(`72-b26-effort-pick-scope-${theme}`, {
    theme,
    width: 1100,
    extraInit: `window.__mockClaudeHelp = "";`,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const openEffort = async () => {
        await p.locator(".lc-pane-status .f-effort button").first().click({ force: true });
        await settle(p, 400);
      };
      await openEffort();
      // B542 (the maintainer's words 2026-11-19): a fresh live session switches now too, no restart
      await mustSeeText(p, "Applies now, to this session", "the fresh-session note (B542: applies now; B38: remembered for the project)");
      await p.keyboard.press("Escape");
      await settle(p, 300);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await box.fill("first message");
      await p.keyboard.press("Enter");
      await settle(p, 600);
      await openEffort();
      await mustSeeText(p, "Mizar remembers it here", "the running-session note (B38)");
      // Audit 2026-11-20: the menu stays inside the window; its note wraps instead of running out.
      const box2 = await p.locator("[role='menu']").last().boundingBox();
      const vw = await p.evaluate(() => window.innerWidth);
      if (!box2 || box2.x < 0 || box2.x + box2.width > vw || box2.width > 360) throw new Error(`audit: the effort menu leaves the window or spans it: ${JSON.stringify(box2)} in ${vw}`);
    },
  });
}

// R18 (owner pick 2026-09-29, variant B): the three new-session chips name their setting
// ("perms: project", "sys: default", "worktree: off") and must stay on ONE line of the 288 px sidebar -
// checked with every chip ON, the longest labels ("perms: SKIP", "sys: replace", "worktree: on").
// B20: the launch chips end inside the sidebar row (no overflow, nothing cut).
const chipsInsideRow = async (p, tag) => {
  const m = await p.evaluate(() => {
    const row = document.querySelector("[data-testid='launch-chips']");
    const last = document.querySelector("[data-testid='worktree-chip']");
    // The prompt chip sits in an overflow-hidden split pill: a label too long for the row is CUT
    // there, not pushed out, so the row's own overflow reads 0 while the text is clipped.
    const clipped = [...row.querySelectorAll("button"), row.querySelector("[data-testid='csp-chip']")?.parentElement].filter(Boolean)
      .filter((b) => b.getClientRects().length > 0 && b.scrollWidth > b.clientWidth + 1)
      .map((b) => `${(b.innerText || b.getAttribute("aria-label") || "").trim()} needs ${b.scrollWidth - b.clientWidth}px`);
    const chevron = row.querySelector("[aria-label='System prompt menu']")?.getBoundingClientRect().width ?? 0;
    return { row: Math.round(row.getBoundingClientRect().right), last: Math.round(last.getBoundingClientRect().right), overflow: row.scrollWidth - row.clientWidth, clipped, chevron: Math.round(chevron) };
  });
  console.log(`    ${tag}: ${JSON.stringify(m)}`);
  if (m.overflow > 0 || m.last > m.row) throw new Error(`${tag}: the chips overflow the sidebar row: ${JSON.stringify(m)}`);
  if (m.clipped.length > 0 || m.chevron < 10) throw new Error(`${tag}: a chip's label is cut or the menu arrow is squeezed: ${JSON.stringify(m)}`);
};

await step("65-r18-launch-chips-all-on-dark", {
  extraInit: `window.localStorage.setItem("cl-launch-options-open-v1", "true"); window.localStorage.setItem("cl.launchOptions.v1", JSON.stringify({ dangerouslySkipPermissions: true, customSystemPrompt: true, customSystemPromptPath: "C:/mock/prompt.md", customSystemPromptMode: "replace", startInWorktree: true }));`,
  drive: async (p) => {
    await openLaunchOptions(p);
    await mustSee(p, "[data-testid='launch-chips']", "the launch chips");
    const tops = await p.evaluate(() =>
      ["dsp-chip", "csp-chip", "worktree-chip"].map((id) => Math.round(document.querySelector(`[data-testid='${id}']`)?.getBoundingClientRect().top ?? -1)),
    );
    // the prompt chip sits in a bordered split pill: 1 px lower is still the same line
    if (tops.includes(-1) || Math.max(...tops) - Math.min(...tops) > 3) throw new Error(`the chips are not on one line: tops ${tops.join(", ")}`);
    const text = await p.locator("[data-testid='launch-chips']").first().innerText();
    // B236 F29: the chips use plain names
    if (!/Permissions: SKIP/.test(text) || !/System prompt: replace/.test(text) || !/Worktree: on/.test(text)) throw new Error(`unexpected chip text: ${text}`);
    await chipsInsideRow(p, "b20");
  },
});

// B20 (owner 2026-09-29, label picked 2026-09-30): the chip says `sys: default | replace | append`, and its menu
// switches between the three. Default state (the longest label a fresh install shows next to the
// others), the menu open; dark and light.
for (const theme of ["dark", "light"]) {
  await step(`74-b20-system-prompt-menu-${theme}`, {
    theme,
    extraInit: `window.localStorage.setItem("cl-launch-options-open-v1", "true"); window.localStorage.setItem("cl.launchOptions.v1", JSON.stringify({ dangerouslySkipPermissions: false, customSystemPrompt: false, customSystemPromptPath: "C:/mock/prompt.md", customSystemPromptMode: "replace", startInWorktree: false }));`,
    drive: async (p) => {
      await openLaunchOptions(p);
      await mustSee(p, "[data-testid='csp-chip']", "the system prompt chip");
      const label = (await p.locator("[data-testid='csp-chip']").first().innerText()).trim();
      if (label !== "System prompt: default") throw new Error(`unexpected chip label: ${label}`);
      await chipsInsideRow(p, "b20");
      await openLaunchOptions(p);
      await p.locator("[aria-label='System prompt menu']").first().click();
      await settle(p, 400);
      await mustSee(p, "[data-testid='csp-mode-default'][aria-pressed='true']", "Default picked in the menu");
      await mustSee(p, "[data-testid='csp-mode-append']", "the Append choice");
    },
  });
}

/** New style (owner 2026-09-29): the stream's Session start row opens the Context panel's
 *  session-start breakdown - what loaded before the first message (L18 point 3). */
// B264: the stream's "Session start" row (Debug usage) is gone; the panel opens from the pane's menu.
const openSessionStart = async (p) => {
  await spawnAndStream(convo, sid)(p);
  await emitObservability(p);
  await settle(p, 300);
  await openContextPanelFromMenu(p);
  if ((await p.locator("[data-testid='context-start-detail']").count()) === 0) {
    await p.locator("[data-testid='context-start']").first().click({ force: true });
    await settle(p, 400);
  }
  await mustSee(p, "[data-testid='context-start-detail']", "the session-start breakdown");
};

await step("42-t1760-what-loaded-side-panel-dark", {
  extraInit: `${T1760_INIT}
${L004_LEDGER_INIT}`,
  drive: openSessionStart,
});

// R53 (rest): the side-panel reader's header - opened from the Context panel's skill catalogue row -
// shows the NAME of what is open in full; the meta beside it yields first. A 1100 px window keeps
// the side panel narrow. Both themes.
for (const theme of ["dark", "light"]) {
  await step(`93-r53-reader-header-${theme}`, {
    theme,
    width: 1100,
    extraInit: `${T1760_INIT}
${L004_LEDGER_INIT}`,
    drive: async (p) => {
      await openSessionStart(p);
      await p.locator("[data-testid='context-item'][data-kind='skills'], [data-testid='context-item']:has-text('Skill')").first().click({ force: true });
      await settle(p, 600);
      await mustSee(p, "[data-testid='debug-doc-panel']", "the side-panel reader");
      // The long meta the review saw ("50 ski…"): the Context panel's opener adds family, size and basis.
      await p.evaluate((body) => window.dispatchEvent(new CustomEvent("lc-open-skill-preview", {
        detail: { name: "50 skills listed", body, debug: true, subtitle: "skill_listing · 24.3 kB · unknown · 2,651 chars as stored" },
      })), "# Skills\n\n- demo-skill: what it is for.");
      await settle(p, 400);
      const head = await p.evaluate(() => {
        const n = document.querySelector("[data-testid='debug-doc-panel'] [data-testid='reader-name']");
        return n ? { text: n.textContent, cut: n.scrollWidth > n.clientWidth + 1, w: n.clientWidth } : null;
      });
      console.log(`    r53: ${JSON.stringify(head)}`);
      if (!head) throw new Error("r53: the reader has no name in its header");
      if (head.cut) throw new Error(`r53: the reader's name is cut: ${JSON.stringify(head)}`);
    },
  });
}

await step("43-t1760-what-loaded-side-panel-light", {
  theme: "light",
  extraInit: `${T1760_INIT}
${L004_LEDGER_INIT}`,
  drive: openSessionStart,
});

await step("53-l004-context-panel-legend-in-flow-dark", {
  width: 1440,
  height: 900,
  extraInit: L004_LEDGER_INIT,
  drive: async (p) => {
    await openContextPanel(p);
    // The startup breakdown holds the rows finding 3 saw clipped ("1.1k ch ~427").
    await p.locator("[data-testid='context-start']").first().click({ force: true });
    await settle(p, 300);
    const g = await p.evaluate(() => {
      const panel = document.querySelector("[data-testid='context-panel']");
      const legend = document.querySelector("[data-testid='context-legend']");
      const rows = [...panel.querySelectorAll(".lc-ctx-trow, .lc-ctx-it")];
      const pr = panel.getBoundingClientRect();
      const innerRight = pr.left + panel.clientWidth;
      const clipped = [...panel.querySelectorAll(".lc-ctx-tk, .lc-ctx-trow .r")]
        .filter((el) => el.getBoundingClientRect().width > 0)
        .filter((el) => el.getBoundingClientRect().right > innerRight + 0.5 || el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.textContent.trim());
      return {
        // The shape of finding 1 needs a list taller than the panel: all 14 mocked turns rendered.
        turnRows: panel.querySelectorAll("[data-testid='context-turn']").length,
        lastRowBottom: Math.max(...rows.map((r) => r.getBoundingClientRect().bottom)),
        legendTop: legend.getBoundingClientRect().top,
        clipped,
      };
    });
    console.log(`    context: ${JSON.stringify(g)}`);
    if (g.turnRows < 14) throw new Error(`only ${g.turnRows} turn rows rendered - the state no longer reproduces finding 1`);
    if (g.legendTop < g.lastRowBottom - 1) {
      throw new Error(`the legend starts at y=${Math.round(g.legendTop)}, above the last row's bottom at y=${Math.round(g.lastRowBottom)} (drawn over the rows)`);
    }
    if (g.clipped.length) throw new Error(`numbers past the right edge: ${g.clipped.slice(0, 5).join(" | ")}`);
  },
});

// B84 (owner 2026-10-07): the Heaviest tab with "Group repeats" off - every load its own row with
// the request it entered. Both themes; the panel's own width (not expanded).
for (const theme of ["dark", "light"]) {
  await step(`133-b84-heaviest-ungrouped-${theme}`, {
    theme,
    width: 1440,
    height: 900,
    extraInit: L004_LEDGER_INIT,
    drive: async (p) => {
      await openContextPanel(p);
      await p.locator("[data-testid='context-tab-heavy']").first().click({ force: true });
      await settle(p, 300);
      await mustSee(p, "[data-testid='context-heavy-grouped']", "the Group repeats toggle");
      await p.locator("[data-testid='context-heavy-grouped']").first().click({ force: true });
      await settle(p, 300);
      const reqTags = await p.locator("[data-testid='context-heavy-req']").count();
      if (reqTags === 0) throw new Error("b84: no per-load request tags with grouping off");
      if ((await p.locator("[data-testid='context-reread']").count()) > 0) throw new Error("b84: a re-read flag on a single load");
    },
  });
}

// B87 (owner 2026-10-09): both copy formats in view on hover - Markdown and plain text. B164 (owner
// 2026-10-13, the maintainer's pick B): two icon buttons on their own background over the end of the reply's
// last line, inside the message box (the reply runs to the column's edge, no reserved gutter), and
// inside the pane at a narrow width; both themes.
for (const theme of ["dark", "light"]) {
  await step(`134-b87-copy-pills-narrow-${theme}`, {
    theme,
    width: 900,
    height: 800,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      const msg = p.locator(".lc-assistant-msg").last();
      await msg.hover();
      await settle(p, 300);
      const g = await msg.evaluate((el) => {
        const btns = Array.from(el.querySelectorAll(".lc-copy-md-btn button")).map((b) => ({ label: (b.getAttribute("aria-label") ?? "").split(" · ")[0], r: b.getBoundingClientRect() }));
        const box = el.querySelector(".lc-copy-md-btn");
        const msgBox = el.getBoundingClientRect();
        const pane = el.closest("[data-testid='transcript']") ?? document.body;
        return {
          labels: btns.map((x) => x.label),
          opacity: getComputedStyle(box).opacity,
          bg: getComputedStyle(box).backgroundColor,
          msgRight: msgBox.right,
          msgBottom: msgBox.bottom,
          boxRight: box.getBoundingClientRect().right,
          boxBottom: box.getBoundingClientRect().bottom,
          paneRight: pane.getBoundingClientRect().right,
        };
      });
      console.log(`    copy controls: ${JSON.stringify(g)}`);
      if (g.labels.join(",") !== "Copy as Markdown,Copy as plain text") throw new Error(`b164: expected the two copy icons, saw ${g.labels.join(",")}`);
      if (g.opacity !== "1") throw new Error(`b164: the copy controls are not shown on hover (opacity ${g.opacity})`);
      if (!g.bg || g.bg === "rgba(0, 0, 0, 0)") throw new Error("b164: the copy controls have no background of their own");
      if (g.boxRight > g.msgRight + 1) throw new Error("b164: the copy controls sit outside the message box");
      if (g.boxBottom < g.msgBottom - 32) throw new Error("b164: the copy controls are not over the last line");
      if (g.boxRight > g.paneRight + 1) throw new Error(`b164: the copy controls run past the pane's edge (${Math.round(g.boxRight)} > ${Math.round(g.paneRight)})`);
    },
  });
}

// B88/B89/B98 (owner 2026-10-09): the panes' working / waiting signal, rebuilt from zero after "stand
// out, but balanced between burning the eyes and vanishing in the crowd". One scene at his real
// window (2048x1112, the maintainer's reports' window) per variant, both themes, plus a narrow light run:
//   - alpha, a wait he HAS seen (he pressed in it after it finished), 55 min old - late in the cache;
//   - a second alpha, minimized, a NEW wait (it finished while parked) - the dock chip, 55 min;
//   - a third alpha, a NEW wait that finished ~5 min ago while beta was the active pane;
//   - beta, working - his message opened the turn ~5 min ago.
// The clock is moved by an offset on Date.now, so every age is exact; the shot is taken after the
// one-time animations (glow-in, underline) have settled.
const B88_CLOCK = `(() => { const real = Date.now.bind(Date); Date.now = () => real() + (window.__clockOffset || 0); })();`;

const b98UserTurn = (sess, text) => [
  { type: "system", subtype: "init", session_id: sess, model: "claude-fable-5", tools: ["Bash"], mcp_servers: [], plugins: [] },
  { type: "user", origin: { kind: "human" }, message: { role: "user", content: [{ type: "text", text }] } },
];

const b88Check = async (p) => {
  // alpha #1: a finished turn, then he presses in it - a SEEN wait
  await spawnAndStream(convo, sid)(p);
  await p.locator(".lc-grid > .lc-pane:not([data-minimized]) [data-testid='transcript']").first().click({ force: true });
  await settle(p, 300);
  // alpha #2: opened, parked in the dock, and it finishes there - a NEW wait nobody looked at
  await p.keyboard.press("Control+Shift+T");
  await settle(p, 500);
  await emit(p, "mock-sess-2", convo.slice(0, 1));
  await p.locator(".lc-grid > .lc-pane:not([data-minimized]) [data-testid='pane-minimize']").last().click({ force: true });
  await settle(p, 300);
  await emit(p, "mock-sess-2", convo.slice(1));
  // the clock moves 52 min less 125 s: what starts now is 5 min old at the shot
  await p.evaluate(() => { window.__clockOffset = 52 * 60 * 1000 - 125 * 1000; });
  // alpha #3: the maintainer's question, Claude starts working on it
  await p.keyboard.press("Control+Shift+T");
  await settle(p, 500);
  await emit(p, "mock-sess-3", b98UserTurn("mock-sess-3", "summarise the open branches"));
  // beta: his message, a tool call running - and beta becomes the active pane
  await spawnAgent(p, "beta");
  await settle(p, 300);
  await emit(p, "mock-sess-4", [
    ...b98UserTurn("mock-sess-4", "run the tests"),
    { type: "assistant", message: { id: "msg_b1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Running the test suite now." }, { type: "tool_use", id: "tu_b1", name: "Bash", input: { command: "pnpm test" } }] } },
  ], 80);
  // alpha #3 finishes while beta is the active pane - a NEW wait
  await emit(p, "mock-sess-3", [
    { type: "assistant", message: { id: "msg_a3", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Three branches are open: **feat/dock**, **fix/paste** and **spike/osc**. Do you want them rebased?" }], usage: { input_tokens: 900, output_tokens: 60, cache_read_input_tokens: 40000, cache_creation: { ephemeral_1h_input_tokens: 900, ephemeral_5m_input_tokens: 0 } } } },
    { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 9000, session_id: "mock-sess-3", usage: { input_tokens: 900, output_tokens: 60 } },
  ]);
  await p.evaluate(() => { window.__clockOffset = 55 * 60 * 1000; });
  await p.evaluate(() => window.__mockEmit("claude-pty-activity:mock-sess-4", {}));
  // B129: the dock strip shows only while the left panel is hidden (the panel lists them otherwise);
  // B155: below 1200 px it is hidden already
  // B866: a pane just opened holds the keyboard, and Ctrl+B in a text field is not the panel's key
  await p.evaluate(() => document.activeElement?.blur?.());
  if ((await p.locator("aside.lc-sidebar").count()) > 0) await p.keyboard.press("Control+b");
  await settle(p, 2400);
  const g = await p.evaluate(() => {
    const panes = [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")];
    return {
      panes: panes.map((el) => {
        const sig = el.querySelector("[data-testid='pane-signal']");

        const cs = getComputedStyle(el);
        const head = el.querySelector(".lc-pane-header");
        const hs = head ? getComputedStyle(head) : null;
        return {
          // B155 (A4): one attention state - needs-you, working, quiet; B217: the waiting one is warm.
          signal: el.getAttribute("data-attn"),
          warm: el.getAttribute("data-warm"),
          fresh: el.getAttribute("data-attn") === "needs-you",
          anim: getComputedStyle(el).animationName,
          text: sig?.textContent?.replace(/\s+/g, " ").trim() ?? null,
          mark: [cs.borderBottomColor, cs.boxShadow, hs?.backgroundColor].join("|"),
          headTint: hs?.backgroundColor ?? null,
          // B911: the status is cut when its words run past its own box, or the box past the row
          clipped: sig ? sig.scrollWidth > sig.clientWidth + 1 || sig.getBoundingClientRect().right > el.querySelector(".lc-pane-header-row1").getBoundingClientRect().right + 1 : false,
          width: Math.round(el.getBoundingClientRect().width),
        };
      }),
      dock: document.querySelector("[data-testid='dock-chip-age']")?.textContent ?? null,
      dockNew: document.querySelector("[data-testid='dock-chip']")?.getAttribute("data-new") ?? null,
      dockTone: document.querySelector("[data-testid='dock-chip']")?.getAttribute("data-tone") ?? null,
      dockTitle: document.querySelector("[data-testid='dock-chip'] .lc-dock-chip-main")?.getAttribute("title")?.split("\n")[1] ?? null,
      hscroll: document.documentElement.scrollWidth > innerWidth,
    };
  });
  console.log(`    b98: ${JSON.stringify({ ...g, panes: g.panes.map((x) => ({ ...x, mark: x.mark.slice(0, 90) })) })}`);
  // B155 (A4, owner; B217 words): "your turn" for a finished turn shows until he looks at the pane, then the
  // pane is quiet - no hairline, no tint, no pill (B98's seen hairline and B99's lit header retired
  // with it). Working reads "working m:ss". No animation anywhere.
  const working = g.panes.filter((x) => x.signal === "working");
  const fresh = g.panes.filter((x) => x.signal === "needs-you");
  const seen = g.panes.filter((x) => x.signal === "quiet");
  if (working.length !== 1 || fresh.length !== 1 || seen.length !== 1) {
    throw new Error(`b155: expected one working, one needs-you and one quiet pane, saw ${JSON.stringify(g.panes.map((x) => x.signal))}`);
  }
  if (!/working\s*5:0\d/i.test(working[0].text)) throw new Error(`b89: the working pane's clock: ${working[0].text}`);
  if (!/^Your turn 5m$/.test(fresh[0].text ?? "")) throw new Error(`b155: the unseen wait: ${JSON.stringify(fresh[0])}`);
  // B250 B21 (owner pick 2026-10-19): a seen wait says only the quiet "idle".
  if (seen[0].text && seen[0].text !== "Idle") throw new Error(`b155: the seen wait still says something: ${JSON.stringify(seen[0])}`);
  // B217: the unseen wait is warm; the seen one is plain. B911: and the wait has a frame of its own
  if (!fresh[0].warm || seen[0].warm || working[0].warm) throw new Error(`b217: warmth: ${JSON.stringify(g.panes.map((x) => [x.signal, x.warm]))}`);
  const frame = (x) => x.mark.split("|")[0];
  const none = (c) => /rgba\(0, 0, 0, 0\)|\/ 0\)/.test(c);
  if (none(frame(fresh[0])) || !none(frame(seen[0])) || !none(frame(working[0]))) throw new Error(`b217: the frame is the waiting pane's, and its alone: ${JSON.stringify(g.panes.map((x) => [x.signal, frame(x)]))}`);
  if (g.panes.some((x) => x.anim && x.anim !== "none")) throw new Error(`b155: a pane animates: ${JSON.stringify(g.panes.map((x) => x.anim))}`);
  if (g.dock !== "55m" || g.dockNew !== "1" || g.dockTone !== "warn") throw new Error(`b98: the dock chip: ${g.dock} new=${g.dockNew} tone=${g.dockTone}`);
  if (g.hscroll) throw new Error("b98: the page scrolls sideways");
  if (g.panes.some((x) => x.clipped)) throw new Error(`b98: a state signal is cut off by its header: ${JSON.stringify(g.panes)}`);
  if (g.panes.some((x) => x.width < 250)) throw new Error(`b98: an open pane collapsed: ${JSON.stringify(g.panes.map((x) => x.width))}`);
};

for (const [theme, width, height] of [["dark", 2048, 1112], ["light", 2048, 1112], ["light", 1000, 900]]) {
  await step(`135-b99-signal-${theme}-${width}`, { theme, width, height, extraInit: B88_CLOCK, drive: b88Check });
}

// B102 (owner after B99 live: "any entry into the pane's focus should clear the frame"): a press in the
// NEW pane's conversation - not its input box - settles it, and it stays settled.
await step("135b-b102-press-settles-dark", {
  width: 2048,
  height: 1112,
  extraInit: B88_CLOCK,
  // B159: this state waits on the PTY screen's poll interval, which settle() does not track - fixed waits.
  drive: async (p) => {
    await b88Check(p);
    const fresh = p.locator(".lc-grid > .lc-pane[data-attn='needs-you']:not([data-minimized])");
    if ((await fresh.count()) !== 1) throw new Error("b102: no needs-you pane to press in");
    const tabId = await fresh.first().getAttribute("data-pane-tab");
    await fresh.first().locator("[data-testid='transcript']").click({ position: { x: 40, y: 40 }, force: true });
    await p.waitForTimeout(2000);
    const after = await p.evaluate((id) => document.querySelector(`.lc-pane[data-pane-tab="${id}"]`)?.getAttribute("data-attn"), tabId);
    if (after === "needs-you") throw new Error("b102 / b155: the pane still needs him after a press in its conversation");
  },
});

await step("54-l004-context-panel-expanded-full-width-dark", {
  width: 1440,
  height: 900,
  extraInit: L004_LEDGER_INIT,
  drive: async (p) => {
    await openContextPanel(p);
    await p.locator(".lc-ctx-btn[aria-pressed]").first().click({ force: true });
    await settle(p, 500);
    const g = await p.evaluate(() => {
      const stack = document.querySelector("[data-testid='side-stack']");
      const split = stack.closest(".lc-pane-split");
      const sr = stack.getBoundingClientRect();
      const pr = split.getBoundingClientRect();
      const th = [...document.querySelectorAll(".lc-ctx-trow.th > *")].map((el) => el.getBoundingClientRect());
      let collide = false;
      for (let k = 1; k < th.length; k++) if (th[k].width > 0 && th[k - 1].width > 0 && th[k].left < th[k - 1].right - 1) collide = true;
      const bg = getComputedStyle(stack).backgroundColor;
      return { expanded: stack.classList.contains("is-expanded"), stackW: sr.width, splitW: pr.width, stackL: sr.left, splitL: pr.left, bg, collide, chart: !!document.querySelector(".lc-ctx-bigc") };
    });
    console.log(`    expanded: ${JSON.stringify(g)}`);
    if (!g.expanded) throw new Error("Expand did not mark the stack expanded");
    if (Math.abs(g.stackW - g.splitW) > 2 || Math.abs(g.stackL - g.splitL) > 2) {
      throw new Error(`expanded panel is ${Math.round(g.stackW)} px at x=${Math.round(g.stackL)}, the pane is ${Math.round(g.splitW)} px at x=${Math.round(g.splitL)} - not full width`);
    }
    if (/rgba\(0, 0, 0, 0\)|transparent/.test(g.bg)) throw new Error(`expanded panel background is ${g.bg} - the conversation shows through`);
    if (g.collide) throw new Error("turn table headers overlap each other");
    if (!g.chart) throw new Error("the per-request chart is missing in the expanded view");
  },
});

// B101 (owner 2026-10-09: "a resumed session gets effort medium although that agent had high").
// Claude Code does not restore a session's effort on a resume (measured, 2.1.295), so the spawn
// passes back the level the session last answered at - and until the first reply the bar shows THAT
// spawn effort, not Claude Code's settings guess. The mock spawn reports `--effort xhigh`.
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`139-b101-spawn-effort-${theme}`, {
    theme,
    width,
    extraInit: `window.__mockSpawnEffort = "xhigh";`,
    drive: async (p) => {
      await spawnAgent(p, "alpha");
      await settle(p, 800);
      // Without Claude Code's option list (the gate has none) the bar prints the level as a label.
      await mustSee(p, ".effort-label, .f-effort button", "the effort on the bar");
      const text = ((await p.locator(".effort-label, .f-effort button").first().innerText()) ?? "").replace(/\s+/g, " ").trim();
      console.log(`    b101: ${JSON.stringify({ text })}`);
      if (!/xhigh|xh/i.test(text)) throw new Error(`b101: the bar does not show the spawn's effort: ${text}`);
    },
  });
}

// B214 (owner report 2026-10-16 17:09): reading above the end (scrolled up to answer a long message),
// a 12-line draft grows the composer; the last line he could see stays visible above it.
await step("214-b214-composer-grows-dark", {
  width: 1512,
  height: 900,
  drive: async (p) => {
    await spawnAndStream(longConvo("b214", sid), sid)(p);
    await settle(p, 600);
    const sc = p.locator("[data-testid='transcript']").first();
    const box = await sc.boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.mouse.wheel(0, -700);
    await settle(p, 600);
    // the lowest answer whose bottom is inside the view, and how far its bottom sits above the view's
    const lowest = () => p.evaluate(() => {
      const view = document.querySelector("[data-testid='transcript']");
      const vb = view.getBoundingClientRect();
      const rows = [...view.querySelectorAll("p, li")].filter((e) => /b214 answer \d\d/.test(e.textContent ?? ""));
      const inView = rows.map((e) => ({ t: (e.textContent ?? "").slice(0, 16), b: e.getBoundingClientRect().bottom })).filter((x) => x.b <= vb.bottom + 1 && x.b > vb.top);
      const last = inView[inView.length - 1];
      return last ? { text: last.t, gap: Math.round(vb.bottom - last.b), viewH: Math.round(vb.height) } : null;
    });
    const before = await lowest();
    await p.locator("[data-testid='composer']").first().fill(Array.from({ length: 12 }, (_, i) => `point ${i + 1}: ok`).join("\n"));
    await settle(p, 800);
    const after = await p.evaluate((text) => {
      const view = document.querySelector("[data-testid='transcript']");
      const vb = view.getBoundingClientRect();
      const row = [...view.querySelectorAll("p, li")].find((e) => (e.textContent ?? "").startsWith(text));
      if (!row) return null;
      const b = row.getBoundingClientRect().bottom;
      return { visible: b <= vb.bottom + 1 && b > vb.top, gap: Math.round(vb.bottom - b), viewH: Math.round(vb.height) };
    }, before?.text ?? "");
    console.log(`    b214: before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
    if (!before) throw new Error("b214: no answer visible after scrolling up");
    if (!after || !after.visible) throw new Error(`b214: the line he was reading went under the composer: ${JSON.stringify({ before, after })}`);
    if (after.viewH >= before.viewH) throw new Error(`b214: the composer did not grow: ${JSON.stringify({ before, after })}`);
    if (Math.abs(after.gap - before.gap) > 24) throw new Error(`b214: the bottom of what he reads moved: ${JSON.stringify({ before, after })}`);
  },
});

// B363 (report 2026-10-23-1301: "as I type in the input box the session window moves and hides my
// ending"): B214's state fills 12 lines at once; typing grows the composer a line at a time, each
// growth landing inside the previous one's settle window. Scrolled up (dark, wide) the bottom of what
// he reads stays put; at the end (light, a narrow pane) the last answer stays on screen.
for (const [theme, width, scrolled] of [["dark", 1512, true], ["light", 900, false]]) {
  await step(`363-b363-composer-grows-by-line-${theme}`, {
    theme,
    width,
    height: 900,
    drive: async (p) => {
      await spawnAndStream(longConvo("b363", sid), sid)(p);
      await settle(p, 600);
      if (scrolled) {
        const box = await p.locator("[data-testid='transcript']").first().boundingBox();
        await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await p.mouse.wheel(0, -700);
        await settle(p, 600);
      }
      const lowest = () => p.evaluate(() => {
        const view = document.querySelector("[data-testid='transcript']");
        const vb = view.getBoundingClientRect();
        const rows = [...view.querySelectorAll("p, li")].filter((e) => /b363 answer \d\d/.test(e.textContent ?? ""));
        const inView = rows.map((e) => ({ t: (e.textContent ?? "").slice(0, 16), b: e.getBoundingClientRect().bottom })).filter((x) => x.b <= vb.bottom + 1 && x.b > vb.top);
        const last = inView[inView.length - 1];
        return last ? { text: last.t, gap: Math.round(vb.bottom - last.b), viewH: Math.round(vb.height) } : null;
      });
      const before = await lowest();
      const composer = p.locator("[data-testid='composer']").first();
      for (let n = 1; n <= 8; n++) {
        await composer.fill(Array.from({ length: n }, (_, i) => `point ${i + 1}: ok`).join("\n"));
        await settle(p, 250);
      }
      await settle(p, 900);
      const after = await p.evaluate((text) => {
        const view = document.querySelector("[data-testid='transcript']");
        const vb = view.getBoundingClientRect();
        const row = [...view.querySelectorAll("p, li")].find((e) => (e.textContent ?? "").startsWith(text));
        if (!row) return null;
        const b = row.getBoundingClientRect().bottom;
        return { visible: b <= vb.bottom + 1 && b > vb.top, gap: Math.round(vb.bottom - b), viewH: Math.round(vb.height) };
      }, before?.text ?? "");
      console.log(`    b363 ${theme}: before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
      if (!before) throw new Error("b363: no answer visible before typing");
      if (!after || !after.visible) throw new Error(`b363: the line he was reading went under the composer: ${JSON.stringify({ before, after })}`);
      if (after.viewH >= before.viewH) throw new Error(`b363: the composer did not grow: ${JSON.stringify({ before, after })}`);
      if (Math.abs(after.gap - before.gap) > 24) throw new Error(`b363: the bottom of what he reads moved: ${JSON.stringify({ before, after })}`);
    },
  });
}

// B209 (cc-update idea, owner go-ahead 2026-10-18): the Context panel's Requests view - the last
// request's parameters, the system prompt and tools it carried, the sources and the recent requests.
const B209_LOG = `window.__mockRequestLog = {
  total: 42,
  recent: [
    ...Array.from({ length: 6 }, (_, i) => ({ timestamp: new Date(Date.now() - (7 - i) * 60000).toISOString(), source: i === 3 ? "compact" : "repl_main_thread", model: i === 3 ? "claude-haiku-5-5" : "claude-opus-5-5", effort: i === 3 ? null : "high", max_tokens: i === 3 ? null : 128000, thinking: i === 3 ? null : "adaptive / summarized", betas: 17, version: "2.1.302", shape_hash: i === 3 ? "h2" : "h1", shape_changed: i === 3 || i === 4 })),
  ],
  by_source: [{ source: "repl_main_thread", count: 39 }, { source: "compact", count: 3 }],
  shapes: [{ hash: "h1", system_blocks: [41230, 2210, 880], system_chars: 44320, tools: [{ name: "Agent", chars: 14210 }, { name: "Bash", chars: 11030 }, { name: "Edit", chars: 3120 }, { name: "Read", chars: 2890 }, { name: "Write", chars: 1980 }], tools_chars: 33230 }],
};`;
for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`75-b209-context-requests-${theme}`, {
    theme,
    platform,
    width: 1440,
    height: 900,
    extraInit: L004_LEDGER_INIT + B209_LOG,
    drive: async (p) => {
      await openContextPanel(p);
      await p.locator("[data-testid='context-tab-requests']").first().click({ force: true });
      await settle(p, 400);
      await p.locator("[data-testid='context-requests-tools']").first().click({ force: true });
      await settle(p, 300);
      const g = await p.evaluate(() => {
        const panel = document.querySelector("[data-testid='context-panel']");
        const pr = panel.getBoundingClientRect();
        const clipped = [...panel.querySelectorAll(".lc-ctx-kv dd, .lc-ctx-lb, .lc-ctx-flag")]
          .filter((el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().right > pr.left + panel.clientWidth + 0.5);
        return { last: document.querySelector("[data-testid='context-requests-last']")?.textContent ?? "", rows: document.querySelectorAll("[data-testid='context-requests-row']").length,
          tools: document.querySelectorAll("[data-testid='context-requests-toollist'] .lc-ctx-it").length, newShape: document.querySelectorAll("[data-testid='context-requests-new-shape']").length, clipped: clipped.length };
      });
      console.log(`    b209 ${theme}: ${JSON.stringify(g)}`);
      if (!/44,320 chars/.test(g.last) || !/claude-opus-5-5 · high/.test(g.last)) throw new Error(`b209: the last request reads ${g.last}`);
      if (g.rows !== 6 || g.tools !== 5 || g.newShape !== 2) throw new Error(`b209: rows ${g.rows}, tools ${g.tools}, new shapes ${g.newShape}`);
      if (g.clipped) throw new Error(`b209: ${g.clipped} item(s) run past the panel`);
    },
  });
}
