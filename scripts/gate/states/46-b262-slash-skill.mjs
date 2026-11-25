// Gate state: B262 (owner 2026-10-21, in chat: "when I run e.g. /boost:which I do not see the
// action of the skill being started" - "it should be there; why not now? It worked before"). A
// skill run from the `/` menu: Claude Code writes the invocation row
// (`<command-message>` / `<command-name>` / `<command-args>`), then an isMeta row with the skill's
// body, then the reply. The pane must show the typed command and a "Loaded skill" row, as it does
// for a skill the model calls.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { emit } from "../helpers.mjs";

const init = { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: ["Skill"], mcp_servers: [], plugins: [] };

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 640]]) {
  await step(`262-slash-skill-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    drive: async (p) => {
      await p.evaluate(() => {
        window.__mockSlashCommands = [{ name: "/boost:which", description: "(boost) Recommend which boost command fits the work at hand", source: "plugin" }];
      });
      await spawnAndStream([init], sid)(p);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await box.fill("/boost:which the release notes");
      await p.keyboard.press("Escape");
      await p.keyboard.press("Enter");
      await settle(p, 500);
      await emit(p, sid, [
        { type: "user", message: { role: "user", content: "<command-message>boost:which</command-message>\n<command-name>/boost:which</command-name>\n<command-args>the release notes</command-args>" } },
        { type: "user", isMeta: true, message: { role: "user", content: [{ type: "text", text: "Base directory for this skill: /opt/alpha/boost/skills/which\n\nThe owner asks whether one of the boost commands is worth running now." }] } },
        { type: "assistant", message: { id: "msg_b262", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "None of the boost commands fits this yet: the notes are short." }] } },
        { type: "result", result: "done", total_cost_usd: 0, duration_ms: 3000, session_id: sid },
      ], 80);
      await settle(p, 800);
      const pane = await p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");
      console.log(`    b262 ${platform}: typed=${/\/boost:which/.test(pane)} loaded=${/Loaded skill\s*boost:which/i.test(pane)} body=${/Base directory/.test(pane)}`);
      if (!/\/boost:which/.test(pane)) throw new Error("b262: the typed command is not in the pane");
      if (!/Loaded skill\s*boost:which/i.test(pane)) throw new Error("b262: no 'Loaded skill boost:which' row");
      if (/Base directory for this skill/.test(pane)) throw new Error("b262: the skill's body is drawn as text");
    },
  });
}
