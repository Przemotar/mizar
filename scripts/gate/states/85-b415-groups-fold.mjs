// Gate states: B415 (owner's pick 2026-11-01, report 2026-11-01-1741: "shouldn't these actions be
// collapsed by default rather than expanded - do we have this in the options?"). The groups of the
// turn that runs stay open; once it ends they fold to their summary line; Settings > Conversation
// has "Action groups: One line (the default, B935) / Folded when done / Always open"; a group toggled by hand keeps the maintainer's choice; a
// reader up in the turn keeps the line he reads when its groups fold.
//
//   85-b415-running-*   a finished turn's group folded above the running turn's open group
//   85-b415-midturn-*   a user row landed mid-turn: the turn's earlier group stays open with the next one
//   85-b415-done-*      the turn ended: its group folded, the earlier group he opened by hand open
//   85-b415-always-*    "Always open": both finished groups open
//   85-b415-keep-*      read part-way up a running turn of twelve groups; the end folds them, the line stays
//   85-b415-setting-*   the setting's row in Settings > Conversation
// Dark Windows wide, light Mac narrow (a narrow pane: 760 px).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { emit, mustSee } from "../helpers.mjs";

const M = "claude-opus-5-5";
/** He sends the next prompt from the composer: the send starts the turn (in the mock, records alone
 *  do not - the pane reads the turn from Claude Code's screen, which the mock does not draw). */
const send = async (p, text) => {
  const composer = p.locator("[data-testid='composer']").first();
  await composer.click({ force: true });
  await composer.fill(text);
  await p.keyboard.press("Enter");
  await settle(p, 600);
};
const bash = (msg, id, command) => ({ type: "assistant", message: { id: msg, role: "assistant", model: M, content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
const res = (id, content) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });
const say = (msg, text) => ({ type: "assistant", message: { id: msg, role: "assistant", model: M, content: [{ type: "text", text }] } });
const done = { type: "result", result: "done", total_cost_usd: 0, duration_ms: 6000, session_id: sid, usage: { input_tokens: 900, output_tokens: 60 } };

/** Turn 2: two commands, the second still running. */
const PROMPT2 = "Run the tests and the linter.";
const TURN2_RUNNING = [
  bash("m2a", "tu_b415_1", "pnpm test --run src/lib"),
  res("tu_b415_1", "Test Files  12 passed (12)\n     Tests  148 passed (148)"),
  bash("m2b", "tu_b415_2", "pnpm lint"),
];
const TURN2_END = [res("tu_b415_2", "0 problems"), say("m2c", "Tests and lint are green."), done];

const groups = (p) =>
  p.evaluate(() =>
    [...document.querySelectorAll("[data-testid='nc-group-header']")].map((h) => ({
      expanded: h.getAttribute("aria-expanded"),
      text: (h.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 50),
    })),
  );
const expect = (got, want, what) => {
  const e = got.map((g) => g.expanded);
  if (JSON.stringify(e) !== JSON.stringify(want)) throw new Error(`b415 ${what}: groups ${JSON.stringify(e)}, want ${JSON.stringify(want)} (${JSON.stringify(got)})`);
};

const VARIANTS = [
  ["dark", "win", 1440],
  ["light", "mac", 760],
];

for (const [theme, platform, width] of VARIANTS) {
  await step(`85-b415-running-${platform}-${theme}`, {
    theme,
    platform,
    width,
    actionGroups: "done",
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await send(p, PROMPT2);
      await emit(p, sid, TURN2_RUNNING, 80);
      await settle(p, 500);
      const g = await groups(p);
      console.log(`    b415 running ${platform}: ${JSON.stringify(g)}`);
      expect(g, ["false", "true"], "a running turn next to a finished one");
    },
  });

  // review fix 1: a user row landing mid-turn (a message Claude Code delivers between tool calls)
  // does not fold the turn's earlier group while the turn still runs
  await step(`85-b415-midturn-${platform}-${theme}`, {
    theme,
    platform,
    width,
    actionGroups: "done",
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await send(p, PROMPT2);
      await emit(p, sid, [...TURN2_RUNNING, res("tu_b415_2", "0 problems")], 80);
      await emit(p, sid, [{ type: "user", origin: { kind: "human" }, message: { role: "user", content: "Also check the docs build." } }, bash("m2d", "tu_b415_3", "pnpm docs:build"), bash("m2e", "tu_b415_4", "pnpm docs:lint")], 80); // B484: two steps, so the group keeps its header
      await settle(p, 2200);
      const g = await groups(p);
      console.log(`    b415 midturn ${platform}: ${JSON.stringify(g)}`);
      expect(g, ["false", "true", "true"], "a user row landing mid-turn");
    },
  });

  await step(`85-b415-done-${platform}-${theme}`, {
    theme,
    platform,
    width,
    actionGroups: "done",
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await send(p, PROMPT2);
      await emit(p, sid, TURN2_RUNNING, 80);
      await settle(p, 400);
      // he opens the finished turn's group by hand while the second turn runs
      await p.locator("[data-testid='nc-group-header']").first().click();
      await settle(p, 300);
      await emit(p, sid, TURN2_END, 80);
      // the turn's end is taken once it has stayed ended for the grace (lib/live-groups.ts, 1.5 s)
      await settle(p, 2200);
      const g = await groups(p);
      console.log(`    b415 done ${platform}: ${JSON.stringify(g)}`);
      expect(g, ["true", "false"], "after the turn's end (his hand-opened group stays open)");
      await mustSee(p, "[data-testid='nc-group-summary']", "the folded group's summary line");
      // following the end, the end stays the end
      const gap = await p.evaluate(() => {
        const el = document.querySelector("[data-testid='transcript']");
        return el ? Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) : null;
      });
      if (gap === null || gap > 24) throw new Error(`b415: the pane following the end was left ${gap} px above it after the fold`);
    },
  });

  await step(`85-b415-always-${platform}-${theme}`, {
    theme,
    platform,
    width,
    actionGroups: "open",
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await send(p, PROMPT2);
      await emit(p, sid, [...TURN2_RUNNING, ...TURN2_END], 80);
      await settle(p, 2200);
      const g = await groups(p);
      console.log(`    b415 always ${platform}: ${JSON.stringify(g)}`);
      expect(g, ["true", "true"], "'Always open'");
    },
  });

  await step(`85-b415-setting-${platform}-${theme}`, {
    theme,
    platform,
    width: Math.max(width, 1000),
    actionGroups: "now",
    drive: async (p) => {
      await p.keyboard.press(platform === "mac" ? "Meta+Comma" : "Control+Comma");
      await settle(p, 400);
      await p.locator("[data-testid='settings-screen'] nav button", { hasText: "Conversation" }).first().click();
      await settle(p, 300);
      const radios = () =>
        p.evaluate(() => [...document.querySelectorAll("[data-testid='action-groups-choice'] [role='radio']")].map((r) => `${r.textContent}:${r.getAttribute("aria-checked")}`));
      const before = await radios();
      console.log(`    b415 setting ${platform}: ${JSON.stringify(before)}`);
      if (JSON.stringify(before) !== JSON.stringify(["One line:true", "Folded when done:false", "Always open:false"])) throw new Error(`b415: the setting row reads ${JSON.stringify(before)}`);
    },
  });
}

/** A running turn of twelve groups, each three commands, with a line of narration between them. */
const LONG_TURN = (() => {
  const out = [];
  for (let g = 0; g < 12; g++) {
    out.push(say(`k${g}t`, `Package ${g + 1}: checking its build, its tests and its size.`));
    for (let c = 0; c < 3; c++) {
      const id = `tu_k${g}_${c}`;
      out.push(bash(`k${g}_${c}`, id, `pnpm --filter pkg-${g + 1} ${["build", "test --run", "size"][c]}`));
      out.push(res(id, "ok"));
    }
  }
  out.push(say("k_last", "Every package builds, tests green, and stays under its size budget."));
  return out;
})();

for (const [theme, platform, width] of VARIANTS) {
  await step(`85-b415-keep-${platform}-${theme}`, {
    theme,
    platform,
    width,
    height: 760,
    actionGroups: "done",
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await send(p, "Walk the twelve packages and check each one.");
      await emit(p, sid, LONG_TURN, 30);
      await settle(p, 600);
      // he reads part-way up the running turn: the narration of package 3 near the top of the view
      // (enough of the turn below it that the folded turn still fills the view under that line)
      const sc = p.locator("[data-testid='transcript']").first();
      const box = await sc.boundingBox();
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await p.mouse.wheel(0, -200);
      await settle(p, 300);
      await p.evaluate(() => {
        const el = document.querySelector("[data-testid='transcript']");
        const line = [...el.querySelectorAll("*")].find((e) => e.childElementCount === 0 && (e.textContent ?? "").startsWith("Package 3:"));
        if (line) el.scrollTop += line.getBoundingClientRect().top - el.getBoundingClientRect().top - 40;
      });
      await settle(p, 500);
      const at = () =>
        p.evaluate(() => {
          const el = document.querySelector("[data-testid='transcript']");
          const line = [...el.querySelectorAll("*")].find((e) => e.childElementCount === 0 && (e.textContent ?? "").startsWith("Package 3:"));
          return line ? Math.round(line.getBoundingClientRect().top - el.getBoundingClientRect().top) : null;
        });
      const before = await at();
      const openBefore = (await groups(p)).filter((g) => g.expanded === "true").length;
      await emit(p, sid, [done], 0);
      await settle(p, 2400);
      const after = await at();
      const g = await groups(p);
      console.log(`    b415 keep ${platform}: line ${before} -> ${after}; open groups ${openBefore} -> ${g.filter((x) => x.expanded === "true").length}`);
      if (openBefore < 3) throw new Error(`b415: the running turn's groups were not open while it ran (${openBefore})`);
      if (g.some((x) => x.expanded !== "false")) throw new Error(`b415: a group stayed open after the turn's end: ${JSON.stringify(g)}`);
      if (before === null || after === null || Math.abs(after - before) > 2) throw new Error(`b415: the line he reads moved ${before} -> ${after} when the groups folded`);
    },
  });
}
