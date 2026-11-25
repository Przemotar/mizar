// Gate state: B270 (owner 2026-10-21, in chat: "what does /code-review do? I do not see it in the
// skill hints"). The `/` list now carries Claude Code's own list for the installed version - its
// built-in commands AND bundled skills - captured from its TUI menu (src/generated/
// cc-slash-commands.2.1.308.json), plus the alias Claude Code draws as `/code-review (review)`.
// Typed "rev": /review and /code-review next to /security-review, /ultrareview and a user skill.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

// The rows `slash.rs::cc_builtin_commands` builds from the committed list.
const captured = JSON.parse(readFileSync(join(LAUNCHER, "src", "generated", "cc-slash-commands.2.1.308.json"), "utf8")).commands;
const ROWS = [
  ...captured.flatMap((c) => [
    ...(c.aliases ?? []).map((a) => ({ name: a, kind: "builtin", aliasOf: c.name, description: `(alias of /${c.name}) ${c.description}` })),
    { name: c.name, kind: "builtin", description: c.description },
  ]),
  { name: "pr-review-notes", kind: "skill", description: "Write the review notes for a pull request in the team's format" },
];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 700], ["dark", "mac", 1100]]) {
  await step(`270-slash-bundled-skills-${platform}-${theme}`, {
    theme,
    platform,
    width,
    height: 900,
    drive: async (p) => {
      await p.evaluate((cmds) => {
        window.__mockSlashCommands = cmds;
      }, ROWS);
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await p.keyboard.type("/rev");
      await settle(p, 500);
      await mustSee(p, ".lc-slash-popover", "the slash command popover");
      const pop = p.locator(".lc-slash-popover");
      for (const name of ["/review", "/code-review", "/security-review"]) {
        if ((await pop.getByText(name, { exact: true }).count()) !== 1) throw new Error(`b270: no ${name} row`);
      }
    },
  });
}
