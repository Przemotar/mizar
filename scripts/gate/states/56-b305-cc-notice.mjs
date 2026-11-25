// Gate state: B305 (owner report 2026-10-16 18:19, "what is this?"). Claude Code's informational
// notice after /remote-control ("This computer was enrolled as a trusted device ...") was a bare
// `ℹ` line that read as the launcher's own words. It now names Claude Code as its source. Dark wide,
// light narrow (his pane was ~620 px wide).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSeeText } from "../helpers.mjs";
import { join } from "node:path";
import { OUT } from "../env.mjs";

const NOTICE =
  "This computer was enrolled as a trusted device for your account (you will also get an email). If you did not expect this, review your devices in claude.ai settings.";

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`305-cc-notice-source-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const evt = { type: "system", subtype: "informational", level: "info", content: NOTICE };
      await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(evt)]);
      await settle(p, 1200);
      await mustSeeText(p, "Claude Code: This computer was enrolled", "the notice names Claude Code as its source");
      // B545 (the maintainer's pick C, 2026-11-19): Claude Code's "Remote Control is active" line draws no row;
      // the header's remote mark holds its link (Open in browser / Copy link)
      const rc = { type: "system", subtype: "bridge_status", content: "/remote-control is active · Continue here, on your phone, or at https://claude.ai/code/session_01MockAlpha" };
      await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(rc)]);
      await settle(p, 500);
      const row = await p.evaluate(() => (document.querySelector("[data-testid='transcript']")?.textContent ?? "").includes("remote-control is active"));
      if (row) throw new Error("b545: the Remote Control line still draws in the conversation");
      await p.locator("[data-testid='pane-remote-mark']").click();
      await p.waitForSelector("[data-testid='remote-popover']", { timeout: 3000 });
      const link = await p.evaluate(() => document.querySelector("[data-testid='remote-link']")?.textContent);
      if (link !== "https://claude.ai/code/session_01MockAlpha") throw new Error(`b545: the popover's link: ${link}`);
      await settle(p, 250);
      await p.screenshot({ path: join(OUT, `305-cc-notice-source-${theme}-remote.png`) });
    },
  });
}

// B364 (report 2026-10-23-1550): Claude Code paints this notice with the reply bullet too, so the
// screen mirror drew it a second time, bold, under the grey line - and the grey line stopped mid-
// sentence at 300 characters. Mid-turn: the notice draws once, as the info line, its cut marked.
const IDLE_NOTICE =
  String.raw`A process claiming the address uds:\\.\pipe\LOCAL\cc-msg-0123456789abcdef0123456789abcdef (no verifiable pid) asked to be told when this session is next idle — it will get one automated status notice; a one-line status detail is included only if that address is registered to the same process in the session registry (a same-user process can register itself).`;
for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`364-b364-cc-notice-once-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.evaluate(() => { window.__LC_E2E__ = true; });
      await p.evaluate((s2) => {
        window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s2, text: "fix the template paths" } }));
      }, sid);
      const evt = { type: "system", subtype: "informational", level: "notice", content: IDLE_NOTICE };
      await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(evt)]);
      await settle(p, 300);
      await p.evaluate(([s2, text]) => {
        window.dispatchEvent(new CustomEvent("lc-probe-live-reply", { detail: { sessionId: s2, text } }));
      }, [sid, IDLE_NOTICE.slice(0, 120) + "\nasked to be told when this session is next idle"]);
      await settle(p, 600);
      await mustSeeText(p, "Claude Code: A process claiming the address", "the notice as the info line");
      const g = await p.evaluate((cut) => {
        const body = document.querySelector("[data-testid='transcript']")?.textContent ?? "";
        return { fragment: document.querySelectorAll("[data-testid='live-reply-fragment']").length, copies: body.split("A process claiming the address").length - 1, cut: body.includes(cut) };
      }, "to the same process in…");
      console.log(`    b364 ${theme}: ${JSON.stringify(g)}`);
      if (g.fragment !== 0 || g.copies !== 1) throw new Error(`b364: the notice is drawn ${g.copies} times (live fragment: ${g.fragment})`);
      if (!g.cut) throw new Error("b364: the info line's cut is not marked with …");
    },
  });
}
