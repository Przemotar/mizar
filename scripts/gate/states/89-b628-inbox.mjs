// Gate states: B628 + B629 (his picks 2026-11-24: B628 variant 2, Inbox; B629 variant 2, every turn
// end gated; the picked mockups) - one attention model.
//  - 628-inbox-*: three panes - alpha finished and unseen (came back to you), beta working (folded
//    into "1 working"), repo finished and seen (Seen). Dark at his width: the hover pair on alpha,
//    then Settle - alpha moves to "1 settled" and the 5 s Undo shows. Light, narrow: E on the
//    focused row settles it (D0033: only Settle).
//  - 629-in-app-notice-*: beta's pane minimized while Mizar is in front; its turn ends - after the
//    grace (2 s here) a notice in the window's corner names it, with Open.
// The OS toast itself cannot be shot: its XML is tested in toast.rs, its rules in notify-rules.b629.
import { convo } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle, ensureSidebar } from "../harness.mjs";
import { emit } from "../helpers.mjs";

const fail = (what, data) => {
  throw new Error(`b628: ${what}: ${JSON.stringify(data)}`);
};
const pane = (p, i) => p.locator(".lc-grid > .lc-pane").nth(i);
const pressIn = async (p, i) => {
  await pane(p, i).locator("[data-testid='transcript']").first().click({ position: { x: 40, y: 40 }, force: true });
  await settle(p, 300);
};
const send = async (p, i, text) => {
  const box = pane(p, i).locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await box.fill(text);
  await p.keyboard.press("Enter");
  await settle(p, 300);
};
const GRACE_2S = `window.localStorage.setItem("cl-attention-v2", JSON.stringify({ soundPolicy: "off", desktop: true, muted: true, graceMs: 2000 }));`;

/** alpha: a finished turn he has not looked at; beta: working; repo: finished and seen. */
const threeStates = async (p) => {
  await spawnAndStream(convo, "mock-sess-1")(p);
  await spawnAgent(p, "beta");
  await spawnAgent(p, "repo");
  await emit(p, "mock-sess-3", convo, 40);
  await p.waitForFunction(() => document.querySelectorAll(".lc-grid > .lc-pane")[2]?.getAttribute("data-attn") !== "working", null, { timeout: 10_000 }).catch(() => {});
  await pressIn(p, 2);
  await send(p, 1, "Check the repo state, please.");
  await emit(p, "mock-sess-2", convo.slice(0, 3), 40);
  await settle(p, 900);
};

const layout = (p) =>
  p.evaluate(() => {
    const box = document.querySelector("[data-testid='session-inbox']");
    const rows = [...(box?.querySelectorAll("[data-testid='inbox-row']") ?? [])].map((r) => ({
      name: r.querySelector(".lc-sb-session-agent")?.textContent ?? "",
      state: r.querySelector("[data-testid='sidebar-session-state']")?.textContent ?? "",
      waits: r.querySelector(".lc-sb-session")?.classList.contains("att-waits") ?? false,
    }));
    return {
      back: box?.querySelector("[data-testid='inbox-back-count']")?.textContent ?? null,
      working: box?.querySelector("[data-testid='inbox-fold-working']")?.textContent ?? null,
      settled: box?.querySelector("[data-testid='inbox-fold-settled']")?.textContent ?? null,
      seenHead: [...(box?.querySelectorAll(".lc-inbox-subhead .label-eyebrow") ?? [])].map((e) => e.textContent),
      rows,
      undo: document.querySelector("[data-testid='inbox-undo']")?.textContent ?? null,
    };
  });

for (const [theme, width] of [["dark", 1512], ["light", 1100]]) {
  await step(`628-inbox-${theme}`, {
    theme,
    width,
    height: 900,
    extraInit: GRACE_2S,
    drive: async (p) => {
      await threeStates(p);
      await ensureSidebar(p);
      await settle(p, 500);
      const before = await layout(p);
      console.log(`    b628 ${theme} before: ${JSON.stringify(before)}`);
      if (before.back !== "1" || before.rows[0]?.name !== "alpha" || !before.rows[0]?.waits) fail("alpha does not lead 'Came back to you'", before);
      if (!/1 working/.test(before.working ?? "")) fail("beta is not folded into '1 working'", before);
      if (!before.seenHead.includes("Seen") || !before.rows.some((r) => r.name === "repo")) fail("repo is not under Seen", before);
      const alpha = p.locator("[data-testid='inbox-row']").first();
      if (theme === "light") {
        await alpha.locator("[data-testid='sidebar-session-row']").focus();
        await p.keyboard.press("e");
      } else {
        await alpha.hover();
        await settle(p, 200);
        if (!(await alpha.locator("[data-testid='inbox-settle']").isVisible())) fail("no Settle on hover", {});
        await alpha.locator("[data-testid='inbox-settle']").click();
      }
      await settle(p, 400);
      const after = await layout(p);
      console.log(`    b628 ${theme} after Settle: ${JSON.stringify(after)}`);
      if (after.back !== "0" || !/1 settled/.test(after.settled ?? "")) fail("Settle did not move alpha to the settled fold", after);
      if (!/^Settled alpha/.test(after.undo ?? "")) fail("no Undo after Settle", after);
      await p.mouse.move(5, 5); // the shot: the Undo toast, no hover
    },
  });
}

for (const theme of ["dark", "light"]) {
  await step(`629-in-app-notice-${theme}`, {
    theme,
    width: 1512,
    height: 900,
    extraInit: GRACE_2S,
    drive: async (p) => {
      await spawnAndStream(convo, "mock-sess-1")(p);
      await spawnAgent(p, "beta");
      await send(p, 1, "Run the docs build, please.");
      await emit(p, "mock-sess-2", convo.slice(0, 3), 40);
      await settle(p, 500);
      await pane(p, 1).locator("[data-testid='pane-minimize']").first().click({ force: true });
      await settle(p, 500);
      // Mizar is in front
      await p.evaluate(() => window.dispatchEvent(new Event("focus")));
      await emit(p, "mock-sess-2", convo.slice(3), 40);
      await p.waitForSelector("[data-testid='in-app-notice']", { timeout: 6000 }).catch(() => {});
      const n = await p.evaluate(() => document.querySelector("[data-testid='in-app-notice']")?.textContent ?? null);
      console.log(`    b629 ${theme} notice: ${JSON.stringify(n)}`);
      if (!n || !/beta finished/.test(n)) fail("no in-app notice for the minimized pane's finished turn", n);
      // I0015: a notice that is not a turn (a failed close) goes the same way: in the corner while
      // Mizar is in front, no Open (its pane is gone)
      await p.evaluate(() => (window.__mockCloseFail = "os error 5"));
      await pane(p, 0).locator("[aria-label='Close session']").first().click({ force: true });
      // the close asks first only when the session could keep running in the background
      if (await p.locator("[data-testid='confirm-host']").waitFor({ timeout: 1500 }).then(() => true, () => false)) await p.getByRole("button", { name: "End session" }).click();
      await p.waitForFunction(() => /Failed to close/.test(document.querySelector("[data-testid='in-app-notices']")?.textContent ?? ""), null, { timeout: 6000 }).catch(() => {});
      const f = await p.evaluate(() => [...document.querySelectorAll("[data-testid='in-app-notice']")].map((e) => ({ t: e.textContent, open: !!e.querySelector("[data-testid='in-app-notice-open']") })));
      console.log(`    i0015 ${theme} notices: ${JSON.stringify(f)}`);
      const fc = f.find((x) => /Failed to close/.test(x.t));
      if (!fc || fc.open) fail("the failed close is not a corner notice without Open", f);
    },
  });
}

// mizar-running-list (his pick 2026-11-27: C, Working expanded): the sessions no pane shows join the
// Inbox's groups - a background session waiting on him lights in Came back to you, a working one and
// another program's sit in Working (expanded), a finished one he has seen under Seen, one quiet 37 h
// in the fold (B928); every row has its last-message line and its dot (filled: this window; hollow: not
// attached). Dark at his width; light at the narrow sidebar width the app allows.
const DETACHED = `(() => {
  const now = Date.now(), m = 60000, h = 3600000;
  const bg = (session_uuid, cwd, title, cc_state, idleMs, startedAgo) => ({ session_uuid, cwd, title, cc_state, started_at: now - startedAgo, claude_pid: 4100, host_pid: 4200, memory_bytes: null, exited: false, last_activity_ms: now - idleMs, in_cc_background: true });
  window.__mockBackgroundSessions = [
    bg("bg-0001-0000-4000-8000-000000000001", "projects/gamma", "site, live session", "needs-you", 4 * m, 2 * h),
    bg("bg-0002-0000-4000-8000-000000000002", "projects/much-longer-project-name", "engine rebuild deploy", "working", 0, 41 * m),
    bg("bg-0003-0000-4000-8000-000000000003", "C:/mock/sandbox", "release notes draft", "idle", 50 * m, 3 * h),
    bg("bg-0004-0000-4000-8000-000000000004", "projects/workspace", "greeting session", "idle", 37 * h, 40 * h),
  ];
  window.__mockMachineSessions = [
    { session_uuid: "out-0001-0000-4000-8000-000000000005", pid: 5100, cwd: "/opt/x-ba", status: "busy", name: "site builder test", kind: "interactive", entrypoint: "cli", started_at: now - 8 * m, title: "site builder test", state: "working" },
  ];
  window.__mockLastLines = {
    "mock-sess-1": "Repo state: 2 modified files, no conflicts.",
    "mock-sess-2": "Checking the repository state and the recent changes.",
    "mock-sess-3": "All consistent with the current sprint.",
    "out-0001-0000-4000-8000-000000000005": "Building the hero section now.",
    "bg-0001-0000-4000-8000-000000000001": "Which hero image do you want, A or B?",
    "bg-0003-0000-4000-8000-000000000003": "Done: the notes are in docs/release.md.",
    "bg-0004-0000-4000-8000-000000000004": "Hello! How can I help?",
  };
})();`;

const listed = (p) =>
  p.evaluate(() => {
    const box = document.querySelector("[data-testid='session-inbox']");
    const rows = [...(box?.querySelectorAll("[data-testid='inbox-row'], [data-detached]") ?? [])].map((r) => ({
      name: r.querySelector(".lc-sb-session-agent")?.textContent ?? "",
      kind: r.getAttribute("data-kind") ?? "pane",
      waits: r.querySelector(".lc-sb-session")?.classList.contains("att-waits") ?? false,
      last: r.querySelector(".lc-detached-l2 .last")?.textContent ?? null,
      dot: r.querySelector(".lc-sb-dot.is-off") ? "off" : r.querySelector(".lc-sb-dot.is-on") ? "on" : null,
    }));
    return {
      back: box?.querySelector("[data-testid='inbox-back-count']")?.textContent ?? null,
      working: box?.querySelector("[data-testid='inbox-fold-working']")?.getAttribute("aria-expanded") ?? null,
      oldLists: !!document.querySelector("[data-testid='background-sessions'], [data-testid='outside-sessions']"),
      rows,
    };
  });

for (const [theme, width] of [["dark", 1512], ["light", 1100]]) {
  await step(`running-list-${theme}`, {
    theme,
    width,
    height: 900,
    extraInit: GRACE_2S + DETACHED,
    drive: async (p) => {
      await threeStates(p);
      await ensureSidebar(p);
      await p.waitForSelector("[data-detached]", { timeout: 20_000 }).catch(() => {});
      await settle(p, 800);
      const got = await listed(p);
      console.log(`    running-list ${theme}: ${JSON.stringify(got)}`);
      if (got.oldLists) fail("the old Running in background / Elsewhere lists still show", got);
      if (got.working !== "true") fail("Working is not expanded by default", got);
      const gamma = got.rows.find((r) => r.name === "gamma");
      if (!gamma?.waits || gamma.kind !== "background" || gamma.dot !== "off") fail("the waiting background session is not lit, hollow-dotted, in Came back to you", got);
      if (!got.rows.some((r) => r.name === "x-ba" && r.kind === "outside")) fail("another program's session is not in the list", got);
      // I0034: compactAge spells 37 h as 1d
      const old = await p.locator("[data-testid='inbox-fold-old']").innerText({ timeout: 3000 }).catch(() => "");
      if (!/Older than a day\s*1$/.test(old) || got.rows.some((r) => r.name === "repo" && r.kind === "background")) fail("the session quiet 37 h is not folded as older", { old, got });
      if (!got.rows.some((r) => r.last === "Which hero image do you want, A or B?")) fail("no last-message line", got);
      // B889: beta's background session has no last message yet; no row's text may reach the next row
      if (!got.rows.some((r) => r.name === "much-longer-project-name" && r.kind === "background" && r.last === null)) fail("no background session without a last message", got);
      const over = await p.evaluate(() => {
        const rows = [...document.querySelectorAll("[data-testid='session-inbox'] .lc-sb-session")].map((e) => ({ name: e.querySelector(".lc-sb-session-agent")?.textContent, box: e.getBoundingClientRect(), text: Math.max(...[...e.children].map((c) => c.getBoundingClientRect().bottom)) }));
        return rows.filter((r) => r.text > r.box.bottom + 1).map((r) => r.name);
      });
      // a detached row's state stands whole, and with few projects no session row is cut by the list's edge
      const cut = await p.evaluate(() => {
        const list = document.querySelector("[data-testid='sidebar-open-list']");
        const states = [...document.querySelectorAll(".is-detached .lc-sb-session-state")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
        return { states, scrolls: list.scrollHeight > list.clientHeight + 1 };
      });
      if (cut.states.length || cut.scrolls) fail("a state is cut, or the list scrolls with room under it", cut);
      if (over.length) fail("a row's second line runs over the row under it", over);
    },
  });
}
