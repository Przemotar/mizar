// Gate states: B479 (owner 2026-11-07: "when I go into a subagent, the chip at the top should show
// the files changed by THAT subagent"). alpha's session wrote six files (the chip `± 6 files`); its
// subagent wrote two. Inside the subagent's view the header chip counts the subagent's two (framed in
// the subagent accent, its tooltip says so); Esc back to the session brings `6 files` back; the chip
// clicked inside the subagent opens the Changes view on "This subagent". Real surroundings: the
// header's other chips, the subagent strip, both themes, dark Windows wide (1440) and light Mac narrow
// (760).
import { step, spawnAgent, settle } from "../harness.mjs";
import { mustSee, mustSeeText } from "../helpers.mjs";
import { SUBAGENTS } from "../fixtures.mjs";

const SID = "mock-sess-1";
const W = "C:/mock/alpha/";

const tu = (id, name, input) => ({ type: "assistant", message: { id: "m_" + id, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id, name, input }] } });
const ok = (id) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "The file has been updated." }] } });

const SESSION_FILES = ["src/routes/users.ts", "src/lib/cache.ts", "src/app.ts", "test/users.test.ts", "package.json", "docs/cache.md"];
const EVENTS = [
  { type: "system", subtype: "init", session_id: SID, model: "claude-fable-5", tools: ["Bash", "Read", "Edit", "Write", "Agent"], mcp_servers: [], plugins: [] },
  { type: "user", message: { role: "user", content: "Move the user lookup onto a small cache and have a worker run the smoke batch." } },
  ...SESSION_FILES.flatMap((p, i) => [tu("e" + i, "Edit", { file_path: W + p, old_string: "legacy", new_string: "cache\nwrap" }), ok("e" + i)]),
  { type: "assistant", message: { id: "m_done", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Done: the route reads through the cache. The worker fixed the smoke batch's two files." }] } },
  { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 9200, session_id: SID, usage: { input_tokens: 3100, output_tokens: 210 } },
];

const f = (path, status, added, removed) => ({ path, status, added, removed, too_large: false, binary: false, before_source: status === "A" ? "none" : "git", also_changed_by: [] });
const SESSION_ANSWER = { files: SESSION_FILES.map((p, i) => f(p, "M", 60 + i * 4, 3)), since: "2026-11-07T13:20:00.000Z", has_backups: true, outside: 0, reason: null };
const SUB_FILES = [{ ...f("scripts/smoke/batch-3.mjs", "M", 2, 1), before_source: "transcript" }, f("scripts/smoke/fixtures/run.json", "A", 9, 0)];
const SUB_ANSWER = { files: SUB_FILES, since: "2026-11-07T13:24:00.000Z", has_backups: false, outside: 0, reason: null };
const SUB_DIFF = {
  path: "scripts/smoke/batch-3.mjs", status: "M", added: 2, removed: 1, more_rows: 0, too_large: false, binary: false, before_source: "transcript",
  hunks: [[
    { t: "ctx", old: 11, new: 11, text: "export async function runBatch(cases) {" },
    { t: "del", old: 12, new: null, text: "  for (const c of cases) await run(c);" },
    { t: "add", old: null, new: 12, text: "  const results = await Promise.all(cases.map(run));" },
    { t: "add", old: null, new: 13, text: "  return results.filter((r) => !r.ok);" },
    { t: "ctx", old: 13, new: 14, text: "}" },
  ]],
};

/** The subagent's transcript (the backend's shape): the brief, two file calls, its reply. */
const SUB_TRANSCRIPT = {
  messages: [
    { role: "user", blocks: [{ kind: "text", text: "Run the launcher smoke batch 3, fix what fails, report." }], timestamp: "2026-11-07T13:24:00Z" },
    { role: "assistant", blocks: [{ kind: "tool_use", tool_name: "Edit", tool_use_id: "se1", tool_input: { file_path: W + "scripts/smoke/batch-3.mjs", old_string: "  for (const c of cases) await run(c);", new_string: "  const results = await Promise.all(cases.map(run));\n  return results.filter((r) => !r.ok);" } }], timestamp: "2026-11-07T13:24:10Z" },
    { role: "user", blocks: [{ kind: "tool_result", tool_use_id: "se1", text: "The file has been updated." }], timestamp: "2026-11-07T13:24:11Z" },
    { role: "assistant", blocks: [{ kind: "tool_use", tool_name: "Write", tool_use_id: "sw1", tool_input: { file_path: W + "scripts/smoke/fixtures/run.json", content: "{\n  \"cases\": 12\n}\n" } }], timestamp: "2026-11-07T13:24:20Z" },
    { role: "user", blocks: [{ kind: "tool_result", tool_use_id: "sw1", text: "File created successfully." }], timestamp: "2026-11-07T13:24:21Z" },
    { role: "assistant", blocks: [{ kind: "text", text: "Smoke batch 3 passes: the runner now waits for every case and returns the failures." }], timestamp: "2026-11-07T13:24:30Z" },
  ],
  path: "/mock/agent-agent1.jsonl", model: "claude-opus-5-5", effort: "medium",
  description: "Launcher smoke batch 3 worker", agent_type: "general-purpose", last_activity_ms: Date.now() - 2000,
};

const init = `${SUBAGENTS}
window.__mockSubagentTranscript = ${JSON.stringify(SUB_TRANSCRIPT)};
window.__mockChanges = ${JSON.stringify({ session: SESSION_ANSWER, turn: SESSION_ANSWER })};
window.__mockSubagentChanges = ${JSON.stringify({ agent1: SUB_ANSWER, agent2: SUB_ANSWER })};
window.__mockChangeFiles = ${JSON.stringify({ "subagent:agent1:scripts/smoke/batch-3.mjs": SUB_DIFF })};`;

const setup = async (p) => {
  await spawnAgent(p, "alpha");
  await settle(p, 300);
  const lines = EVENTS.map((ev) => JSON.stringify(ev));
  for (let i = 0; i < lines.length; i += 6) {
    await p.evaluate(([sid, ls]) => { for (const line of ls) window.__mockEmit("claude-stream:" + sid, { type: "stdout", line }); }, [SID, lines.slice(i, i + 6)]);
    await settle(p, 120);
  }
  await settle(p, 800);
};

const chip = (p) =>
  p.evaluate(() => {
    const el = document.querySelector("[data-testid='changes-chip']");
    return el ? { text: el.textContent ?? "", scope: el.getAttribute("data-scope"), title: el.getAttribute("title") ?? "" } : null;
  });
const expectChip = async (p, files, scope, tag) => {
  const c = await chip(p);
  if (!c || !c.text.includes(`${files} files`) || c.scope !== scope) throw new Error(`b479 ${tag}: the chip reads ${JSON.stringify(c)}, expected ${files} files (${scope})`);
  return c;
};
const enterSubagent = async (p) => {
  await p.locator("[data-testid='panel-agent-row']").first().click({ force: true });
  await settle(p, 900);
  await mustSee(p, "[data-testid='subagent-viewer']", "the subagent's view");
};
const escape = async (p) => {
  await p.keyboard.press("Escape");
  await settle(p, 500);
};
/** The header row runs past nothing (the chip beside the others, at this width). */
const noOverflow = async (p, tag) => {
  const over = await p.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("[data-pane-tab] .lc-pane-header-row1, [data-testid='changes-view'], .lc-ch-head")) {
      if (el.scrollWidth > el.clientWidth + 1) out.push({ cls: el.className || el.getAttribute("data-testid"), sw: el.scrollWidth, cw: el.clientWidth });
    }
    return out;
  });
  if (over.length) throw new Error(`${tag}: horizontal overflow ${JSON.stringify(over)}`);
};

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  // In the subagent: its two files; back in the session: six again; back in: two.
  await step(`479-subagent-changes-chip-${platform}-${theme}`, {
    theme, platform, width,
    extraInit: init,
    drive: async (p) => {
      await setup(p);
      await expectChip(p, 6, "session", "the session before the subagent");
      await enterSubagent(p);
      const c = await expectChip(p, 2, "subagent", "inside the subagent");
      if (!/subagent/i.test(c.title)) throw new Error(`b479: the chip's tooltip does not say it is the subagent's: "${c.title}"`);
      await escape(p);
      if ((await p.locator("[data-testid='subagent-viewer']").count()) > 0) throw new Error("b479: Esc left the subagent's view open");
      await expectChip(p, 6, "session", "after closing the subagent");
      await enterSubagent(p);
      await expectChip(p, 2, "subagent", "inside the subagent again");
      await noOverflow(p, `b479 ${platform} ${theme}`);
    },
  });
  // The chip clicked inside the subagent: the Changes view on "This subagent"; Esc back to it.
  await step(`479-subagent-changes-chip-view-${platform}-${theme}`, {
    theme, platform, width,
    extraInit: init,
    drive: async (p) => {
      await setup(p);
      await enterSubagent(p);
      await expectChip(p, 2, "subagent", "inside the subagent");
      // audit pick 1 (2026-11-20): in the narrow pane the chip gives way before the status word, so it
      // may be out of sight; this step checks the view itself (dispatchEvent reaches a hidden chip)
      await p.locator("[data-testid='changes-chip']").first().dispatchEvent("click");
      await settle(p, 700);
      await mustSee(p, "[data-testid='changes-view'] [data-testid='changes-scope-subagent']", "the view on This subagent");
      await mustSeeText(p, "2 files changed by this subagent", "the subagent's headline");
      const rows = await p.locator("[data-testid='changes-file']").count();
      const folded = (await p.locator("[data-testid='changes-picker']").count()) > 0;
      if (!folded && rows !== 2) throw new Error(`b479: ${rows} rows in the subagent's list, expected 2`);
      await mustSee(p, "[data-testid='changes-diff'] [data-testid='nc-diff']", "the subagent's file diff");
      await noOverflow(p, `b479 view ${platform} ${theme}`);
      await escape(p);
      if ((await p.locator("[data-testid='changes-view']").count()) > 0) throw new Error("b479: Esc did not close the Changes view");
      await mustSee(p, "[data-testid='subagent-viewer']", "the subagent's view after the Changes view closed");
      await expectChip(p, 2, "subagent", "back in the subagent");
      // and open again for the shot
      await p.locator("[data-testid='changes-chip']").first().dispatchEvent("click");
      await settle(p, 700);
      await mustSee(p, "[data-testid='changes-view']", "the Changes view again");
    },
  });
}
