// Gate states: B517 (reports 2026-11-16-0955 / -0956 / -0958; the maintainer's pick 2026-11-17: variant 1 of
// docs/redesign/b517/mockups.html plus the sidebar's "signed out" mark). alpha's request is refused
// for an ended login (the record shape from his transcript); beta beside it is fine.
//   93-b517-signed-out-*  the sign-in card in alpha, alpha's sidebar row "signed out", beta untouched
//   93-b517-method-*      Claude Code's method screen (fixture login-method-2.1.326) as the card
//   93-b517-browser-*     the browser step: the URL, Copy / Open, the code field
//   93-b517-refused-*     the same after a refused code: Claude Code's reason under the field
//   93-b517-foreign-*     SEC E: a look-alike Login block whose address is not Anthropic's (2.1.332's screen,
//                         the host swapped): no URL, no Copy / Open, the host named and the terminal left to him
// Dark Windows wide (1440), light Mac narrow (900: two panes, the card in a ~440 px pane).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, spawnAgent, settle } from "../harness.mjs";
import { emit } from "../helpers.mjs";

const fixture = (name) => {
  const raw = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", name), "utf8");
  const rows = raw.slice(raw.indexOf("\n---\n") + 5).split(/\r?\n/);
  // the probe's 45-row screen ends in blank rows; a shorter pane would scroll its title away
  while (rows.length && !rows[rows.length - 1].trim()) rows.pop();
  return rows;
};
const EXPIRED = {
  type: "assistant",
  isApiErrorMessage: true,
  error: "authentication_failed",
  message: { id: "msg_b517_err", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "Login reached its time limit · Please run /login" }] },
};
const showScreen = async (p, rows) => {
  for (let k = 0; k < 3; k++) {
    await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
    await settle(p, 700);
  }
};

const SCREENS = {
  "signed-out": null,
  method: fixture("login-method-2.1.326.txt"),
  browser: fixture("login-code-2.1.326.txt"),
  refused: fixture("login-code-rejected-2.1.326.txt"),
  foreign: fixture("login-code-2.1.332.txt").map((l) => l.replace("https://claude.ai/oauth/authorize?", "https://claude-ai.example/oauth/authorize?")),
};

for (const [what, rows] of Object.entries(SCREENS)) {
  for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 900]]) {
    await step(`93-b517-${what}-${theme}`, {
      theme,
      platform,
      width,
      drive: async (p) => {
        await spawnAndStream(convo.slice(0, 4), sid)(p);
        await spawnAgent(p, "beta");
        await emit(p, "mock-sess-2", convo.slice(0, 4), 60);
        await settle(p, 300);
        await emit(p, sid, [EXPIRED], 60);
        await settle(p, 500);
        if (rows) {
          await showScreen(p, rows);
          // the screen reader settles a frame before it reads it; under load that takes longer
          await p
            .waitForFunction(() => document.querySelector("[data-testid='login-card']")?.getAttribute("data-step") !== "signed-out", null, { timeout: 5000 })
            .catch(() => undefined);
          await settle(p, 300);
        }
        // B236 F8 / B585 (13): the in-pane card commits with at most one neutral-primary button, no honey.
        const acts = await p.evaluate(() => {
          const card = document.querySelector("[data-testid='login-card']");
          if (!card) return [];
          const s = document.createElement("span");
          s.style.color = "var(--fg-primary)";
          card.appendChild(s);
          const primary = getComputedStyle(s).color;
          s.remove();
          return [...card.querySelectorAll(".lc-auq-btn:not(:disabled)")].map((b) => ({ text: b.textContent, neutral: getComputedStyle(b).backgroundColor === primary && getComputedStyle(b).backgroundImage === "none", honey: /gradient/.test(getComputedStyle(b).backgroundImage) }));
        });
        if (acts.some((a) => a.honey) || acts.filter((a) => a.neutral).length > 1) throw new Error(`b585-13: the login card's buttons: ${JSON.stringify(acts)}`);
        const g = await p.evaluate(() => {
          const card = document.querySelector("[data-testid='login-card']");
          const pane = card?.closest(".lc-pane");
          const r = card?.getBoundingClientRect();
          const pr = pane?.getBoundingClientRect();
          const rowsText = [...document.querySelectorAll("[data-testid='sidebar-session-row']")].map((e) => e.textContent ?? "");
          const url = document.querySelector("[data-testid='login-url'] .lc-login-url-text");
          return {
            step: card?.getAttribute("data-step") ?? null,
            cards: document.querySelectorAll("[data-testid='login-card']").length,
            // alpha's header, and only alpha's, says so
            words: [...document.querySelectorAll(".lc-grid > .lc-pane")].map((el) => [el.querySelector(".agent")?.textContent ?? "", el.querySelector("[data-testid='pane-signal'] > .word")?.textContent ?? ""]),
            inside: r && pr ? r.left >= pr.left - 1 && r.right <= pr.right + 1 : null,
            methods: document.querySelectorAll("[data-testid='login-method']").length,
            url: url ? { text: url.textContent ?? "", scrollW: url.scrollWidth, clientW: url.clientWidth } : null,
            error: document.querySelector("[data-testid='login-error']")?.textContent ?? null,
            foreign: document.querySelector("[data-testid='login-foreign-url']")?.textContent ?? null,
            openCopy: document.querySelectorAll("[data-testid='login-open'], [data-testid='login-copy']").length,
            body: document.body.innerText,
            rowsText,
          };
        });
        console.log(`    b517 ${what} ${theme}: ${JSON.stringify({ ...g, body: undefined })}`);
        const want = { "signed-out": "signed-out", method: "method", browser: "browser", refused: "browser", foreign: "browser" }[what];
        if (g.step !== want) throw new Error(`b517 ${what}: the card's step is ${g.step}, want ${want}`);
        if (g.cards !== 1) throw new Error(`b517 ${what}: ${g.cards} login cards (beta must have none)`);
        if (g.inside === false) throw new Error(`b517 ${what}: the card runs out of alpha's pane`);
        if (g.words.some(([name, word]) => (name === "alpha") !== (word === "Signed out")) || !g.words.some(([name]) => name === "alpha")) throw new Error(`b517 ${what}: "Signed out" is not alpha's word, and its alone: ${JSON.stringify(g.words)}`);
        if (g.rowsText.length && g.rowsText.filter((t) => /signed out/.test(t)).length !== 1) throw new Error(`b517 ${what}: alpha's row does not say "signed out": ${JSON.stringify(g.rowsText)}`);
        if (/cannot read this menu/.test(g.body)) throw new Error(`b517 ${what}: the generic "cannot read this menu" card is still up`);
        if (what === "method" && g.methods !== 3) throw new Error(`b517 method: ${g.methods} method rows, want 3`);
        if ((what === "browser" || what === "refused") && !g.url?.text.startsWith("https://claude.com/cai/oauth/authorize")) throw new Error(`b517 ${what}: no sign-in URL on the card`);
        if (g.url && g.url.scrollW > g.url.clientW + 1) throw new Error(`b517 ${what}: the URL runs out sideways`);
        if (what === "foreign" && (g.url || g.openCopy || !/claude-ai\.example/.test(g.foreign ?? ""))) throw new Error(`b517 foreign: a non-Anthropic sign-in address is offered (url ${JSON.stringify(g.url)}, open/copy ${g.openCopy}, note ${JSON.stringify(g.foreign)})`);
        if (what !== "foreign" && g.foreign) throw new Error(`b517 ${what}: the not-Anthropic note shows on an Anthropic address`);
        if (what === "refused" && !/full code/.test(g.error ?? "")) throw new Error("b517 refused: Claude Code's reason is not under the field");
        // Audit 2026-11-20: the box under the card speaks of the sign-in, not of a question.
        if (/Answer the question/.test(g.body)) throw new Error(`b517 ${what}: the box under the sign-in card says "Answer the question"`);
      },
    });
  }
}
