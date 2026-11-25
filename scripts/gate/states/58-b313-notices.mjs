// Gate states: the first Mac QA run (2026-10-23, Claude Code 2.1.309).
// B313: the "not started after 30 s" notice came back once the new-MCP-server card was answered
// (after the 30 s) and stayed above a session at its prompt that ran a turn. It stays out now once a
// start-up card shown after it was answered, and once Claude Code answered; his own message alone
// does not hide it.
// B315: `/cost` (an alias of `/usage`) left a note naming `/usage`, and the "opens as a card here in
// a moment" note stayed after the card had opened and closed. The note names what he typed and goes
// once the card is up.
// B316: the header and the panel's session row showed different initials for one session (the
// agent id vs the project's label). A project whose label is not its id shows the same letters in
// both. Dark wide, light narrow (~760).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, spawnAgent, settle, ensureSidebar } from "../harness.mjs";
import { mustSee, mustSeeText } from "../helpers.mjs";

const screen = (file) =>
  readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", file), "utf8")
    .split("\n---\n")[1].replace(/\n$/, "").split("\n")
    .map((l) => (/^[─]{20,}/.test(l) ? l.slice(0, 80) : l));
const MCP = screen("mcp-server-dialog-2.1.303.txt");
const USAGE = screen("usage-tui.txt");
// Claude Code at its prompt, the start-up card answered.
const COMPOSER = ["─".repeat(80), "❯ ", "─".repeat(80), "  ? for shortcuts"];

const paint = async (p, rows, times = 3) => {
  for (let k = 0; k < times; k++) {
    await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
    await settle(p, 600);
  }
};
const stream = (p, events) =>
  p.evaluate(([s2, ls]) => { for (const l of ls) window.__mockEmit("claude-stream:" + s2, { type: "stdout", line: l }); }, [sid, events.map((e) => JSON.stringify(e))]);
const paneText = (p) => p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");
const NOTICE = /has not started this session/;

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`313-notice-after-startup-card-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([], sid)(p);
      // The MCP card is up past the 30 s: the backend's notice comes in while it shows.
      await paint(p, MCP);
      await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-card']", "the MCP server card");
      await stream(p, [{ type: "system", subtype: "not_ready_warning", session_id: sid }]);
      await settle(p, 400);
      if (NOTICE.test(await paneText(p))) throw new Error("b313: the notice shows above the MCP card");
      // He answers the card; Claude Code is at its prompt.
      await paint(p, COMPOSER);
      await p.waitForFunction(() => !document.querySelector("[data-testid='pty-auq-card']"), null, { timeout: 8000 }).catch(() => {});
      if ((await p.locator("[data-testid='pty-auq-card']").count()) > 0) throw new Error("b313: the card did not leave");
      if (NOTICE.test(await paneText(p))) throw new Error("b313: the notice came back once the card was answered");
      // A turn runs.
      await stream(p, convo.slice(0, 4));
      await settle(p, 800);
      if (NOTICE.test(await paneText(p))) throw new Error("b313: the notice stays above a session that ran a turn");
    },
  });

  // M1's own case, kept: no card ever drawn (the raw-terminal screen), the notice arrives, he types
  // a message - his bubble proves nothing started, so the notice stays.
  await step(`313-notice-stays-on-send-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([], sid)(p);
      await stream(p, [{ type: "system", subtype: "not_ready_warning", session_id: sid }]);
      await settle(p, 400);
      if (!NOTICE.test(await paneText(p))) throw new Error("b313: the notice is missing with no card up");
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await p.keyboard.type("hello?");
      await p.keyboard.press("Enter");
      await settle(p, 800);
      await mustSeeText(p, "hello?", "his message in the pane");
      if (!NOTICE.test(await paneText(p))) throw new Error("b313: his own message hid the notice though nothing started");
    },
  });

  await step(`315-cost-card-note-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await p.evaluate(() => {
        window.__mockSlashCommands = [
          { name: "usage", kind: "builtin", tui: true, description: "Show plan usage limits" },
          { name: "cost", kind: "builtin", aliasOf: "usage", description: "(alias of /usage) Show plan usage limits" },
        ];
      });
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await p.keyboard.type("/cost");
      await settle(p, 400);
      await p.keyboard.press("Enter");
      await settle(p, 500);
      if (!/opens as a card here in a moment/.test(await paneText(p))) {
        // the popover took the first Enter (it completes the command); the second sends it
        await p.keyboard.press("Enter");
        await settle(p, 600);
      }
      await mustSeeText(p, "/cost — Claude Code's own full-screen view", "the note names /cost");
      if (/\/usage — /.test(await paneText(p))) throw new Error("b315: the note names /usage, not the /cost he typed");
      // The card comes up: the promise is kept and the note goes.
      await paint(p, USAGE, 2);
      await p.waitForSelector("[data-testid='usage-tui-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='usage-tui-card']", "the /usage card");
      if (/opens as a card here in a moment/.test(await paneText(p))) throw new Error("b315: the note still promises the card that is up");
      // Claude Code closes the view: nothing promises a card any more.
      await paint(p, COMPOSER, 2);
      await p.waitForFunction(() => !document.querySelector("[data-testid='usage-tui-card']"), null, { timeout: 8000 }).catch(() => {});
      if (/opens as a card here in a moment/.test(await paneText(p))) throw new Error("b315: the note came back after the card closed");
    },
  });

  // alpha's label is not its id: the badges read its initials (B316); the header crumb prints the
  // label, as the panel row does, and the title does not repeat it (B321: it read "AD alpha / Alpha Desk").
  await step(`316-one-set-of-initials-${theme}`, {
    theme,
    width,
    extraInit: `window.__mockAgents = [
      { id: "alpha", label: "Alpha Desk", working_dir: "projects/alpha", locked: false, default_model: "opus-4-8", default_permission: "on", default_effort: "auto" },
      { id: "beta", label: "beta", working_dir: "projects/beta", locked: false, default_model: "sonnet-4-6", default_permission: "on", default_effort: "auto" },
    ];`,
    drive: async (p) => {
      await spawnAgent(p, "Alpha Desk");
      await settle(p, 300);
      await stream(p, convo.slice(0, 4));
      await settle(p, 800);
      await ensureSidebar(p);
      await settle(p, 300);
      const got = await p.evaluate(() => ({
        header: document.querySelector("[data-testid='pane-agent-badge']")?.textContent ?? null,
        row: document.querySelector(".lc-sb-session .lc-agent-badge")?.textContent ?? null,
        crumb: document.querySelector(".lc-pane-header .crumb .agent")?.textContent ?? null,
        title: document.querySelector(".lc-pane-header .crumb .session-title")?.textContent ?? null,
        rowName: document.querySelector(".lc-sb-session .lc-sb-session-agent")?.textContent ?? null,
      }));
      console.log(`    b316 initials: ${JSON.stringify(got)}`);
      if (!got.header || !got.row) throw new Error(`b316: a badge is missing: ${JSON.stringify(got)}`);
      if (got.header !== got.row) throw new Error(`b316: the header reads ${got.header}, the panel row ${got.row}`);
      if (got.header !== "AD") throw new Error(`b316: the initials are not the project label's: ${got.header}`);
      if (got.crumb !== "Alpha Desk") throw new Error(`b321: the crumb reads "${got.crumb}", not the label`);
      if (got.rowName !== null && got.rowName !== got.crumb) throw new Error(`b321: the crumb reads "${got.crumb}", the panel row "${got.rowName}"`);
      if (got.title === got.crumb) throw new Error(`b321: the title repeats the label: ${JSON.stringify(got)}`);
    },
  });
}

// B321 review: a long label in narrow panes - the crumb's name is capped with an ellipsis (its full
// text in the title), stays inside its header, and the status word after it keeps its whole word.
// Four panes (the long-label project in the top-right one, away from the window's own controls):
// dark at 1280 px (panes ~500 px: every status word whole), light at 900 px (panes ~310-440 px: no
// header overflows, the name is capped; the status word gives way first there, B236, as it already
// did for a short name like "sandbox").
const LONG_LABEL = "Alpha Desk of the very long project name indeed";
for (const [theme, width] of [["dark", 1280], ["light", 900]]) {
  await step(`321-long-label-narrow-${theme}`, {
    theme,
    width,
    height: 800,
    extraInit: `window.__mockAgents = [
      { id: "beta", label: "beta", working_dir: "projects/beta", locked: false, default_model: "sonnet-4-6", default_permission: "on", default_effort: "auto" },
      { id: "alpha", label: ${JSON.stringify(LONG_LABEL)}, working_dir: "projects/alpha", locked: false, default_model: "opus-4-8", default_permission: "on", default_effort: "auto" },
      { id: "repo", label: "repo", working_dir: "projects/repo", locked: false, default_model: "sonnet-4-6", default_permission: "on", default_effort: "auto" },
      { id: "sandbox", label: "sandbox", working_dir: "projects/sandbox", locked: false, default_model: "sonnet-4-6", default_permission: "on", default_effort: "auto" },
    ];`,
    drive: async (p) => {
      for (const name of ["beta", LONG_LABEL, "repo", "sandbox"]) {
        await spawnAgent(p, name);
        await settle(p, 200);
      }
      await settle(p, 800);
      const list = await p.evaluate(() => {
        const r = (el) => (el ? (({ left, right, width }) => ({ l: Math.round(left), r: Math.round(right), w: Math.round(width) }))(el.getBoundingClientRect()) : null);
        return [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")].map((pane) => {
          const row = pane.querySelector(".lc-pane-header-row1");
          const agent = row?.querySelector(".crumb .agent");
          const sig = row?.querySelector("[data-testid='pane-signal']");
          return {
            name: agent?.getAttribute("title") ?? null,
            pane: r(pane),
            row: r(row),
            // B414: the crumb is display: contents (no box); its end is the fill after the status
            crumb: r(row?.querySelector(".crumb-fill")),
            agent: r(agent),
            agentCut: agent ? agent.scrollWidth > agent.clientWidth + 1 : null,
            sig: r(sig),
            // the word's own width, unrounded: an ellipsis can take 1 px ("id…")
            sigW: sig ? sig.getBoundingClientRect().width : 0,
            sigFull: sig ? (() => { const c = sig.cloneNode(true); c.style.cssText = "position:absolute;visibility:hidden;width:auto;max-width:none;flex:none"; sig.parentElement.appendChild(c); const w = c.getBoundingClientRect().width; c.remove(); return w; })() : 0,
            sigText: sig?.textContent ?? null,
            rowOverflow: row ? row.scrollWidth > row.clientWidth + 1 : null,
          };
        });
      });
      console.log(`    b321 narrow: ${JSON.stringify(list.map((x) => ({ ...x, name: x.name?.slice(0, 12) })))}`);
      const long = list.find((x) => x.name === LONG_LABEL);
      if (!long || !long.agent || !long.sig) throw new Error(`b321: the long-label pane, its name or its status is missing: ${JSON.stringify(list)}`);
      for (const x of list) x.sigWhole = x.sigW > 0 && x.sigW + 0.5 >= x.sigFull;
      for (const x of list) {
        if (x.rowOverflow || (x.agent && x.agent.r > x.crumb.r + 1) || x.crumb.r > x.row.r + 1) throw new Error(`b321: a header overflows (${x.name}): ${JSON.stringify(x)}`);
        if (theme === "dark" && !x.sigWhole) throw new Error(`b321: the status word of ${x.name} is cut: ${JSON.stringify(x)}`);
      }
      if (LONG_LABEL.length > 20 && !long.agentCut) throw new Error(`b321: the long label is not capped: ${JSON.stringify(long)}`);
    },
  });
}
