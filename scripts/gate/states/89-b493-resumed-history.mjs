// Gate states: B493 (B482's frame-by-frame run, Claude Code 2.1.319's own screen beside the pane) -
// a days-old session resumed from the sidebar's Recent list. Its history holds an answered question,
// thinking that took 44 s (the record's own figure says 2 s), turns closed by `system/turn_duration`,
// Claude Code's recap, and a background command whose notice carries XML escapes and a two-line
// command. Resumed: the question card shows the answer given, the fold says the time Claude Code
// says, each turn ends in its done line (the day in front of the time), the recap is labelled, the
// notice reads `&&` / `2>&1` on one line (the rest opens with the row), and the pane starts idle.
// Real surroundings: the banner, the footer, the sidebar rows. Dark Windows wide (1440) and light
// Mac narrow (760).
// B640 part 3 (2), E11: the history's first paint is its last screen of plain rows, held while he
// types; the list that replaces it after his pause puts the newest row where the first paint had it
// (no jump), at the end. The first paint's own shot: <name>.first-paint.png beside the state's.
import { join } from "node:path";
import { OUT } from "../env.mjs";
import { step, settle } from "../harness.mjs";
import { openRecent } from "../helpers.mjs";

const UUID = "b493-0001-4c1d-9e0a-aaaaaaaaaaaa";
const INIT = `(() => {
  const T0 = Date.now() - 2 * 86400000;
  const at = (s) => new Date(T0 + s * 1000).toISOString();
  const b = (kind, extra) => Object.assign({ kind, text: null, tool_use_id: null, tool_name: null, tool_input: null, tool_result_content: null, is_error: null }, extra);
  const Q = "Which build should alpha ship?";
  const note = [
    "<task-notification>",
    "<task-id>b7x1</task-id>",
    "<status>completed</status>",
    '<summary>Background command "cd /mock/alpha &amp;&amp; node scripts/build.mjs --target beta 2&gt;&amp;1 | tail -5',
    'echo BUILD=$?" completed (exit code 0)</summary>',
    "</task-notification>",
  ].join("\\n");
  window.__mockResumeTranscript = [
    { role: "user", timestamp: at(0), blocks: [b("text", { text: "Plan the beta release for alpha." })] },
    { role: "assistant", timestamp: at(44.8), thinking_duration_ms: 2243, blocks: [b("thinking", { text: "Two builds are possible; ask which one ships." })] },
    { role: "assistant", timestamp: at(46), blocks: [b("tool_use", { tool_use_id: "toolu_q1", tool_name: "AskUserQuestion", tool_input: { questions: [{ question: Q, header: "Build", multiSelect: false, options: [{ label: "gamma", description: "The tested build" }, { label: "delta", description: "The new build" }] }] } })] },
    { role: "user", timestamp: at(80), tool_answers: { [Q]: "gamma" }, blocks: [b("tool_result", { tool_use_id: "toolu_q1", tool_result_content: 'User has answered your questions: "' + Q + '"="gamma". You can now continue with the user\\'s answers in mind.' })] },
    { role: "assistant", timestamp: at(180), turn_duration_ms: 182000, turn_ended_at: at(182), blocks: [b("text", { text: "Plan set: alpha ships the gamma build. I started the beta build in the background." })] },
    { role: "system", subtype: "away_summary", timestamp: at(240), blocks: [b("text", { text: "The beta release of alpha ships the gamma build; the build runs in the background. Next: check its result." })] },
    { role: "user", timestamp: at(300), origin_kind: "task-notification", blocks: [b("text", { text: note })] },
    { role: "assistant", timestamp: at(305), turn_duration_ms: 8000, turn_ended_at: at(308), blocks: [b("text", { text: "The beta build passed." })] },
  ];
  window.__mockResumables = [
    { uuid: "${UUID}", cwd: "projects/alpha", mtime: Math.floor(T0 / 1000) + 308, preview: "Plan the beta release", ai_title: "Beta release plan", context_tokens: 30100, model: "claude-opus-5-5" },
  ];
  window.__mockResumeState = { last_turn_closed: true, last_entry_ts_ms: T0 + 308000, last_message_ts_ms: T0 + 305000, ctx_tokens: 30100, agent_reports: [], finished_tool_use_ids: [], effort: "high", model: "claude-opus-5-5", agents: [], ai_title: "Beta release plan" };
})();`;

const read = (p) =>
  p.evaluate(() => {
    const pane = document.querySelector(".lc-grid > .lc-pane:not([data-minimized])");
    const txt = (sel) => [...(pane?.querySelectorAll(sel) ?? [])].map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim());
    return {
      attn: pane?.getAttribute("data-attn") ?? null,
      answers: txt("[data-testid='auq-answer']"),
      notes: txt("[data-testid='system-note']"),
      recap: txt("[data-testid='recap-label']"),
      bg: txt("[data-testid='background-turn-row'] .lc-fold-label"),
      thinking: (pane?.textContent ?? "").match(/Thought for [^A-Z]{1,8}/g) ?? [],
      model: txt("[data-testid='banner-model']"),
      text: pane?.textContent ?? "",
    };
  });

for (const [theme, width, platform] of [["dark", 1440, "win"], ["light", 760, "mac"]]) {
  await step(`493-b493-resumed-history-${theme}`, {
    theme, width, height: 900, platform,
    extraInit: INIT,
    drive: async (p) => {
      // his typing (input events) holds the list back behind the first paint
      await p.evaluate(() => { window.__typing = setInterval(() => window.dispatchEvent(new Event("input")), 100); });
      await openRecent(p);
      await p.locator("[data-testid='resume-row']").first().click({ force: true });
      const lastRowBottom = () =>
        p.evaluate(() => {
          const pane = document.querySelector(".lc-grid > .lc-pane:not([data-minimized])");
          const rows = [...(pane?.querySelectorAll("[data-testid='transcript'] [data-index]") ?? [])];
          const last = rows.sort((a, b) => Number(a.getAttribute("data-index")) - Number(b.getAttribute("data-index"))).pop();
          const sc = pane?.querySelector("[data-testid='transcript']");
          return { bottom: last ? Math.round(last.getBoundingClientRect().bottom) : null, text: (last?.textContent ?? "").slice(0, 60), fromEnd: sc ? Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight) : null, list: Boolean(pane?.querySelector("[data-testid='virtuoso-item-list']")), firstPaint: Boolean(pane?.querySelector("[data-testid='transcript-last-screen']")) };
        });
      await p.locator(".lc-grid > .lc-pane [data-testid='transcript-last-screen']").first().waitFor({ timeout: 5000 });
      await settle(p, 600);
      const firstPaint = await lastRowBottom();
      await p.screenshot({ path: join(OUT, `493-b493-resumed-history-${theme}.first-paint.png`) });
      await p.evaluate(() => clearInterval(window.__typing));
      await p.locator(".lc-grid > .lc-pane [data-testid='virtuoso-item-list']").first().waitFor({ timeout: 10000 });
      await settle(p, 1200);
      const listed = await lastRowBottom();
      console.log(`    b640 first paint ${theme}: ${JSON.stringify({ firstPaint, listed })}`);
      if (firstPaint.list || !firstPaint.firstPaint) throw new Error(`b640: while he types the pane is not its first paint: ${JSON.stringify(firstPaint)}`);
      if (listed.firstPaint || !listed.list) throw new Error(`b640: after his pause the list did not replace the first paint: ${JSON.stringify(listed)}`);
      if (firstPaint.text !== listed.text || Math.abs((firstPaint.bottom ?? 0) - (listed.bottom ?? 0)) > 2) throw new Error(`b640: the newest row moved when the list replaced the first paint: ${JSON.stringify({ firstPaint, listed })}`);
      if ((firstPaint.fromEnd ?? 99) > 1 || (listed.fromEnd ?? 99) > 1) throw new Error(`b640: the pane is not at its end: ${JSON.stringify({ firstPaint, listed })}`);
      const r = await read(p);
      console.log(`    b493 ${theme}: ${JSON.stringify({ ...r, text: undefined })}`);
      if (!r.answers.some((a) => a.includes("gamma"))) throw new Error(`b493: the answered question reads ${JSON.stringify(r.answers)}, not its answer`);
      if (r.answers.some((a) => /no answer/.test(a))) throw new Error("b493: a question card says 'no answer'");
      if (!r.notes.some((n) => /for 3m 2s · done .+/.test(n))) throw new Error(`b493: no done line for the 3m 2s turn: ${JSON.stringify(r.notes)}`);
      if (!r.thinking.some((t) => /44/.test(t))) throw new Error(`b493: the thinking fold reads ${JSON.stringify(r.thinking)}, not 44 s`);
      // B534: a recap is never a row; this one is followed by a turn, so no card either
      if (r.recap.length !== 0 || r.text.includes("the build runs in the background. Next")) throw new Error(`b534: the recap is drawn in the conversation (${JSON.stringify(r.recap)})`);
      if (/&amp;|&gt;|&lt;/.test(r.text)) throw new Error("b493: an XML escape is printed in the pane");
      if (!r.bg.some((l) => l.includes("&& node") && !l.includes("echo BUILD"))) throw new Error(`b493: the background row is not the decoded first line: ${JSON.stringify(r.bg)}`);
      if (r.attn === "needs-you") throw new Error("b493: the resumed old session reads 'your turn'");
    },
  });
}
