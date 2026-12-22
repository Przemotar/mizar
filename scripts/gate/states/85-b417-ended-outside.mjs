// Gate state: B417 (owner's pick 2026-11-01, the small variant). He continues a Mizar session from
// his phone: the program that takes it over ends the pane's claude with exit code 1 and no resume line
// (MEASURED, Claude Code 2.1.316, Windows). alpha's pane reads "Session ended outside Mizar" with a
// Resume card; beta beside it ended with a crash (exit 1, a stack on its last rows) and keeps today's
// "[session ended] exit 1: ..." row; B513: its pane now ends too ("Session ended", Resume - it has a
// transcript), where it used to stay "ready" with a live-looking composer. Dark Windows wide, light Windows narrow (two panes in
// 900 px). B417 review: the rule holds on Windows only (measured there); the Mac state shows the same
// end keeping today's row, no card, until a Mac measurement.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, spawnAgent, settle } from "../harness.mjs";
import { emit, mustSee } from "../helpers.mjs";

const RULE = "─".repeat(80);
const KILLED_TAIL = ["● The alpha build is green.", "", RULE, "❯ ", RULE, "  ⏵⏵ bypass permissions on (shift+tab to cycle)"];
const CRASH_TAIL = [...KILLED_TAIL, "TypeError: Cannot read properties of undefined (reading 'rows')", "    at render (/mock/cli.js:12:34)"];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "win", 900], ["light-mac", "mac", 900]]) {
  const mac = platform === "mac";
  await step(`85-b417-ended-outside-${theme}`, {
    theme: mac ? "light" : theme,
    platform,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await spawnAgent(p, "beta");
      await emit(p, "mock-sess-2", convo.slice(0, 4), 60);
      await settle(p, 400);
      await p.evaluate(([a, b, ta, tb]) => {
        window.__mockEmit("claude-stream:" + a, { type: "end", exit_code: 1, tail: ta });
        window.__mockEmit("claude-stream:" + b, { type: "end", exit_code: 1, tail: tb });
      }, [sid, "mock-sess-2", KILLED_TAIL, CRASH_TAIL]);
      await settle(p, 1200);
      const panes = await p.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")].map((el) => {
        const card = el.querySelector("[data-testid='refusal-banner']");
        const r = card?.getBoundingClientRect();
        const pr = el.getBoundingClientRect();
        return {
          agent: el.querySelector("[data-testid='pane-agent-badge']")?.textContent ?? null,
          text: el.textContent ?? "",
          kind: card?.getAttribute("data-refusal-kind") ?? null,
          resume: Boolean(el.querySelector("[data-testid='ended-outside-resume']")),
          restart: Boolean(el.querySelector("[data-testid='error-restart']")),
          // the card stays inside its pane (a narrow pane must not push it out sideways)
          inside: r ? r.left >= pr.left - 1 && r.right <= pr.right + 1 : null,
          paneW: Math.round(pr.width),
        };
      }));
      console.log(`    b417 ${theme}: ${JSON.stringify(panes.map(({ text, ...x }) => ({ ...x, outside: /ended outside Mizar/.test(text) })))}`);
      const [a, b] = panes;
      if (!a || !b) throw new Error("b417: two panes expected (the state proves nothing)");
      if (mac) {
        if (/outside Mizar/.test(a.text)) throw new Error("b417: macOS reads 'ended outside' before any Mac measurement");
        if (!a.resume || !/Session ended/.test(a.text)) throw new Error("b513: alpha on macOS does not end with Resume");
        if (!/\[session ended\] exit 1: /.test(a.text)) throw new Error("b417: alpha on macOS lost today's [session ended] row");
        return;
      }
      if (a.kind !== "outside" || !a.resume || a.restart) throw new Error(`b417: alpha does not read 'ended outside' with Resume: ${JSON.stringify({ ...a, text: undefined })}`);
      if (!/Session ended outside Mizar/.test(a.text)) throw new Error("b417: alpha's card does not say 'Session ended outside Mizar'");
      if (a.inside === false) throw new Error("b417: the card runs out of alpha's pane");
      if (/outside Mizar/.test(b.text)) throw new Error("b417: the crashed pane reads 'ended outside'");
      if (b.kind !== "crash" || !b.resume || b.restart || !/Claude Code exited/.test(b.text)) throw new Error(`b513: the crashed pane does not end with Resume: ${JSON.stringify({ ...b, text: undefined })}`);
      if (b.inside === false) throw new Error("b513: the card runs out of beta's pane");
      if (!/\[session ended\] exit 1: /.test(b.text)) throw new Error("b417: the crashed pane lost today's [session ended] row");
    },
  });
}

// B610 (report 2026-11-24-1510, his pick variant A "shared"): his phone attached to alpha's
// background session, so alpha's own attach is let go (MEASURED 2.1.326: exit 0, "Session opened in
// another window"). The pane does not end: a quiet "Also open elsewhere" chip in its header, no ended
// card, the session's next record still drawn (followed live). Dark Windows wide: the chip's popover
// open (a send here takes it back; Take back). Light Mac narrow (two panes), part 2 (his words 25.11):
// his send takes the session back - a new pane on it, no chip, the message sent from its tray.
const AWAY_TAIL = ["● The alpha build is green.", "", RULE, "❯ ", RULE, "Session opened in another window"];
for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 900]]) {
  await step(`85-b610-shared-${theme}-${platform}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await spawnAgent(p, "beta");
      await settle(p, 400);
      await p.evaluate(([a, tail]) => window.__mockEmit("claude-stream:" + a, { type: "end", exit_code: 0, tail }), [sid, AWAY_TAIL]);
      await settle(p, 800);
      // what the other window's turn writes still reaches the pane
      await p.evaluate((a) => {
        const line = JSON.stringify({ type: "assistant", message: { id: "m_phone", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "All 12 pass. One gap: nothing covers a timeout on the last try." }] } });
        window.__mockEmit("claude-stream:" + a, { type: "stdout", line });
      }, sid);
      await settle(p, 600);
      const alpha = p.locator(".lc-grid > .lc-pane").first();
      const read = () =>
        p.evaluate(() => {
          const el = document.querySelector(".lc-grid > .lc-pane");
          const chip = el?.querySelector("[data-testid='pane-shared-chip']");
          const head = el?.querySelector(".lc-pane-header-row1");
          return {
            chip: Boolean(chip),
            chipVisible: chip ? chip.getBoundingClientRect().width > 0 : false,
            ended: Boolean(el?.querySelector("[data-testid='refusal-banner']")),
            note: /\[session shared\]/.test(el?.textContent ?? ""),
            followed: /nothing covers a timeout on the last try/.test(el?.textContent ?? ""),
            refused: el?.querySelector("[data-testid='send-refused']")?.textContent ?? null,
            sent: /then commit it/.test(el?.textContent ?? ""),
            kept: el?.querySelector("[data-testid='composer']")?.value ?? null,
            headOver: head ? head.scrollWidth > head.clientWidth + 1 : null,
          };
        });
      const g = await read();
      console.log(`    b610 ${theme} ${platform}: ${JSON.stringify(g)}`);
      if (!g.chip || !g.chipVisible || g.ended || !g.note || !g.followed) throw new Error(`b610: the pane is not shared and live: ${JSON.stringify(g)}`);
      if (g.headOver) throw new Error("b610: the chip pushes the header row past its pane");
      if (theme === "dark") {
        await alpha.locator("[data-testid='pane-shared-chip']").click();
        await settle(p, 400);
        await mustSee(p, "[data-testid='shared-take-back']", "Take back in the chip's popover");
        const words = await p.evaluate(() => document.querySelector("[data-testid='shared-popover']")?.textContent ?? "");
        if (!/Sending a message here takes it back/.test(words)) throw new Error("b610: the popover does not say a send takes it back");
        return;
      }
      await alpha.locator("[data-testid='composer']").first().fill("then commit it");
      await alpha.locator("[data-testid='composer']").first().press("Enter");
      await settle(p, 2500);
      // the taken-back pane takes the last slot (B133), so every pane is read
      const t = await p.evaluate(() => {
        const panes = [...document.querySelectorAll(".lc-grid > .lc-pane")];
        const back = panes.find((el) => /then commit it/.test(el.textContent ?? ""));
        return {
          panes: panes.length,
          chip: panes.some((el) => el.querySelector("[data-testid='pane-shared-chip']")),
          refused: panes.some((el) => el.querySelector("[data-testid='send-refused']")),
          sent: Boolean(back),
          held: Boolean(back?.querySelector("[data-testid='tray-held-item']")),
        };
      });
      console.log(`    b610 part 2 ${theme} ${platform}: ${JSON.stringify(t)}`);
      if (t.chip || t.refused || !t.sent || t.held || t.panes !== 2) throw new Error(`b610 part 2: the send did not take the session back and go: ${JSON.stringify(t)}`);
    },
  });
}

// B909 (report 2026-12-22-1527, D0091): Terminal in the pane's menu opens the user's own terminal on the
// session; the pane lets it go, stays, follows it, and says so - no dead terminal window, no ended card.
await step("85-b909-terminal-takes-the-session", {
  theme: "dark",
  platform: "win",
  width: 1440,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await settle(p, 400);
    const alpha = p.locator(".lc-grid > .lc-pane").first();
    await alpha.getByRole("button", { name: "More actions" }).click();
    await p.getByRole("menuitem", { name: "Terminal" }).click();
    await settle(p, 800);
    const g = await p.evaluate(() => {
      const el = document.querySelector(".lc-grid > .lc-pane");
      return {
        asked: window.__openedInTerminal ?? null,
        chip: Boolean(el?.querySelector("[data-testid='pane-shared-chip']")),
        ended: Boolean(el?.querySelector("[data-testid='refusal-banner']")),
        note: /\[session shared\].*a terminal, your phone/.test(el?.textContent ?? ""),
        box: Boolean(el?.querySelector("[data-testid='composer']")),
      };
    });
    console.log(`    b909: ${JSON.stringify(g)}`);
    if (g.asked?.uuid !== sid || !g.asked?.workingDir) throw new Error(`b909: the terminal was not asked for this session: ${JSON.stringify(g.asked)}`);
    if (!g.chip || g.ended || !g.note || !g.box) throw new Error(`b909: the pane does not follow the session it let go: ${JSON.stringify(g)}`);
  },
});
