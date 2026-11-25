// Gate states: B526 + B527 (owner 2026-11-18, the maintainer's picks H2 and R2 on the mockup page) + B549. A turn
// ends with three Stop hooks (a command hook with no output, an HTTP hook answering `{}`, the shapes
// Claude Code 2.1.327 writes, and a command hook that printed a line), then Claude Code's recap three
// minutes later. The done line reads "· 1 hook" (B549: the two that succeeded silently are not named)
// and opens that hook's answer (no separate "Hooks (n): a hook produced output" row); the recap
// is a "While you were away" card above the input and nothing in the conversation (B534: no marker).
// Real surroundings: the composer, the bottom stack, the footer. Dark Windows wide, light Mac narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { emit } from "../helpers.mjs";

const RECAP = "We are checking the repository state for the beta release; two files are modified. Decide whether to commit them before the build. (turn off recaps in /config)";
const end = [
  { type: "attachment", attachment: { type: "turn_end_hook", command: "http hook", exitCode: 200, stdout: "{}", stderr: "" } },
  { type: "attachment", attachment: { type: "turn_end_hook", command: "command hook", exitCode: 0, stdout: "saved 3 notes", stderr: "" } },
  { type: "system", subtype: "stop_hook_summary", hookCount: 3, hookInfos: [{ command: "command hook", durationMs: 204 }, { command: "http hook" }, { command: "command hook", durationMs: 31 }], hookErrors: [], preventedContinuation: false, hasOutput: true },
  convo[convo.length - 1],
  { type: "system", subtype: "away_summary", content: RECAP },
];

const read = (p) =>
  p.evaluate(() => {
    const pane = document.querySelector(".lc-grid > .lc-pane:not([data-minimized])");
    const txt = (sel) => [...(pane?.querySelectorAll(sel) ?? [])].map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim());
    return {
      notes: txt("[data-testid='system-note']"),
      hooks: txt("[data-testid='turn-hook-output']"),
      card: txt("[data-testid='recap-away-card']"),
      marker: txt("[data-testid='recap-label']"),
      // B534: the recap's words appear once in the pane - on the card
      inConvo: ((pane?.textContent ?? "").match(/We are checking the repository state/g) ?? []).length !== 1,
      oldRow: (pane?.textContent ?? "").includes("a hook produced output"),
    };
  });

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  await step(`89-b526-hooks-recap-${theme}`, {
    theme,
    platform,
    width,
    height: 860,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, -1), sid)(p);
      // the card is for a recap that came while he was away (B537) - the window loses focus first
      await p.evaluate(() => window.dispatchEvent(new Event("blur")));
      await emit(p, sid, end, 80);
      await settle(p, 900);
      await p.locator("[data-testid='done-line-hooks-toggle']").last().click();
      await settle(p, 400);
      const r = await read(p);
      console.log(`    b526 ${theme}: ${JSON.stringify(r)}`);
      if (r.oldRow) throw new Error("b526: the old 'a hook produced output' row is still drawn");
      if (!r.notes.some((n) => /done .+ · 1 hook$/.test(n))) throw new Error(`b549: the done line does not read '· 1 hook': ${JSON.stringify(r.notes)}`);
      if (r.hooks.join("|") !== "saved 3 notes") throw new Error(`b549: the hooks' answers read ${JSON.stringify(r.hooks)}`);
      if (r.card.length !== 1 || !/^While you were away/i.test(r.card[0]) || /turn off recaps/.test(r.card[0])) throw new Error(`b527: the recap card reads ${JSON.stringify(r.card)}`);
      if (r.marker.length !== 0 || r.inConvo) throw new Error(`b534: the recap is drawn in the conversation too: ${JSON.stringify(r.marker)}`);
    },
  });
}
