// Gate states: B193, the window-close prompt's three buttons (Cancel / End N sessions / Keep running
// in background) on one row, each label on one line - on the Mac and on Windows (report 2026-10-14-1340:
// on Windows the long labels wrapped inside their 30 px and the second line was cut off).
import { convo, sid } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle } from "../harness.mjs";

// sessions outlive the window (the session host), so a plain close asks keep-or-end
const HOST_DETACHED = `{
  const inner = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = (cmd, args) =>
    cmd === "pty_host_status" ? Promise.resolve({ detached: true, degraded: false, host_available: true }) : inner(cmd, args);
}`;

const askToClose = async (p) => {
  await p.evaluate(() => window.__mockEmit("tauri://close-requested", null));
  await p.locator("[data-testid='confirm-host']").waitFor({ timeout: 5000 });
  await settle(p, 400);
};

/** Every action button: one line, nothing clipped, inside the card; the row count. */
const actions = (p) => p.evaluate(() => {
  const card = document.querySelector("[data-testid='confirm-host'] .lc-dialog")?.getBoundingClientRect();
  const btns = [...document.querySelectorAll("[data-testid='confirm-host'] .lc-dialog-actions > button")];
  return {
    card: card ? { l: Math.round(card.left), r: Math.round(card.right), w: Math.round(card.width) } : null,
    btns: btns.map((b) => {
      const r = b.getBoundingClientRect();
      return { text: b.textContent.trim(), h: Math.round(r.height), t: Math.round(r.top), l: Math.round(r.left), r: Math.round(r.right), clipped: b.scrollHeight > b.clientHeight + 1 || b.scrollWidth > b.clientWidth + 1 };
    }),
  };
});

const assertActions = (g, tag, rows = 1) => {
  if (!g.card || g.btns.length !== 3) throw new Error(`${tag}: not the three-button close prompt: ${JSON.stringify(g)}`);
  // one geometry (B188 SPEC: 28 px) for every button in the row
  const bad = g.btns.filter((b) => b.clipped || b.h !== 28 || b.l < g.card.l || b.r > g.card.r);
  if (bad.length) throw new Error(`${tag}: a button wraps, clips or leaves the card: ${JSON.stringify(bad)}`);
  const lines = new Set(g.btns.map((b) => b.t)).size;
  if (lines !== rows) throw new Error(`${tag}: the buttons sit on ${lines} rows, expected ${rows}: ${JSON.stringify(g.btns)}`);
};

for (const [name, platform, theme] of [["193-close-prompt-dark", "mac", "dark"], ["193-close-prompt-light", "mac", "light"], ["193-close-prompt-win-dark", "win", "dark"]]) {
  await step(name, {
    width: 2048, height: 1112, theme, platform, extraInit: HOST_DETACHED,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await askToClose(p);
      assertActions(await actions(p), name);
    },
  });
}
// three sessions ("End 3 sessions") in a small window: still one row, nothing cut
await step("193-close-prompt-three-win-narrow-dark", {
  width: 900, height: 700, platform: "win", extraInit: HOST_DETACHED,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await spawnAgent(p, "beta");
    await spawnAgent(p, "sandbox");
    await settle(p, 600);
    await askToClose(p);
    const g = await actions(p);
    if (!g.btns.some((b) => b.text === "End 3 sessions")) throw new Error(`193 three: no "End 3 sessions": ${JSON.stringify(g.btns)}`);
    assertActions(g, "193 three narrow");
  },
});

// B518 (the maintainer's pick 2026-11-17): a pane's × on a session that can keep running, with Settings on Ask (B932: the
// default asks nothing), asks Cancel / End
// session / Keep running in background (focused), with "Remember my choice" under the buttons.
const KEEPABLE = `{
  window.localStorage.setItem("cl-pane-close-v1", "ask");
  const inner = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = (cmd, args) =>
    cmd === "spawn_session" ? Promise.resolve(inner(cmd, args)).then((info) => ({ ...info, keepable: true })) : inner(cmd, args);
}`;
for (const [name, platform, theme, width] of [["193-b518-pane-close-dark", "win", "dark", 1440], ["193-b518-pane-close-light", "mac", "light", 760]]) {
  await step(name, {
    width, height: 900, theme, platform, extraInit: KEEPABLE,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.locator(".lc-pane [aria-label='Close session']").first().click({ force: true });
      await p.locator("[data-testid='confirm-host']").waitFor({ timeout: 5000 });
      await settle(p, 400);
      const g = await actions(p);
      const extra = await p.evaluate(() => ({
        title: document.querySelector("[data-testid='confirm-title']")?.textContent ?? "",
        remember: !!document.querySelector("[data-testid='confirm-remember'] input[type='checkbox']"),
        focused: document.activeElement?.getAttribute("data-testid") ?? null,
      }));
      console.log(`    b518 ${name}: ${JSON.stringify({ btns: g.btns.map((b) => b.text), ...extra })}`);
      if (g.btns.map((b) => b.text).join("|") !== "Cancel|End session|Keep running in background") throw new Error(`b518: not the pane-close choices: ${JSON.stringify(g.btns)}`);
      if (!/^Close /.test(extra.title)) throw new Error(`b518: no "Close <name>?" title: ${extra.title}`);
      if (!extra.remember) throw new Error("b518: no remember box");
      if (extra.focused !== "confirm-choice-keep") throw new Error(`b518: the focus is on ${extra.focused}, want Keep running`);
      assertActions(g, name);
    },
  });
}
