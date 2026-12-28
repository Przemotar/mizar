// Gate states: B250 A13 / B13 (QA run on Claude Code 2.1.303, cases C04 / C40).
//
// A13: a Write permission card for a 25-line file, the whole prompt on screen (title, path row, both
//      rules); the card shows the file from the open call, titled "Create file long.txt", folded to
//      its first rows with "+13 more lines" (B585 6; the head names the file). B585 second review
//      (A): a TALL Write (C04: title and the file's head scrolled off) is never witnessed - two calls
//      can share the visible tail - so that card keeps the screen's rows (unit tests cover it).
// B13: during `/compact` the spinner row says "Compacting conversation…" (Claude Code's words) and
//      the header "compacting"; after it, the compact card stands alone - no second
//      "Compacted (ctrl+o to see full summary)" row.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, emit } from "../helpers.mjs";

const DASH = "╌".repeat(80);
const init = { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: ["Write", "Bash"], mcp_servers: [], plugins: [] };

const showScreen = async (p, rows) => {
  for (let k = 0; k < 3; k++) {
    await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
    await settle(p, 700);
  }
};

const LONG = Array.from({ length: 25 }, (_, i) => `row ${i + 1}`).join("\n") + "\n";

// The whole prompt on screen: title, path row, the excerpt between its two rules, the question.
const C04 = [
  "─".repeat(80),
  " Create file",
  " long.txt",
  DASH,
  ...Array.from({ length: 25 }, (_, i) => `  ${String(i + 1).padStart(2)} row ${i + 1}`),
  DASH,
  " Do you want to create long.txt?",
  " ❯ 1. Yes",
  "   2. Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)",
  "   3. No",
  "",
  " Esc to cancel · Tab to amend",
];

const PROMPT = "Use the Write tool to create long.txt containing 25 lines, 'row 1' to 'row 25', one per line. Then stop.";

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 640]]) {
  await step(`250-a13-write-card-full-file-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream([
        init,
        { type: "user", message: { role: "user", content: PROMPT } },
        { type: "assistant", message: { id: "msg_a13", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "tu_a13", name: "Write", input: { file_path: "/mock/qa/long.txt", content: LONG } }] } },
      ], sid)(p);
      await showScreen(p, C04);
      await p.waitForSelector("[data-testid='pty-auq-file-title']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-file-title']", "the Write card's file title");
      const title = await p.locator("[data-testid='pty-auq-file-title']").innerText();
      if (!/Create file long\.txt/.test(title) || !/25 lines/.test(title)) throw new Error(`b250-a13: the title reads ${title}`);
      const file = await p.locator("[data-testid='pty-auq-file']").innerText();
      if (!/^\s*1 row 1\b/.test(file) || /row 14\b/.test(file)) throw new Error(`b250-a13: the folded file does not start at row 1: ${file.slice(0, 80)}`);
      const more = await p.locator("[data-testid='pty-auq-file-more']").innerText();
      // B585 (6): the fold says how much it hides; the head names the file.
      if (more !== "+13 more lines") throw new Error(`b250-a13: the control reads ${more}`);
      const head = await p.locator("[data-testid='pty-auq-title']").textContent();
      if (head !== "Permission · Create file") throw new Error(`b250-a13: the head reads ${head}`);
      const headFile = await p.locator("[data-testid='pty-auq-head-file']").textContent();
      if (headFile !== "long.txt") throw new Error(`b585: the head's file reads ${headFile}`);
    },
  });
}

// The same card unfolded: all 25 rows, the control turns back.
await step("250-a13-write-card-unfolded-win-dark", {
  width: 1440, height: 900, theme: "dark", platform: "win",
  drive: async (p) => {
    await spawnAndStream([
      init,
      { type: "user", message: { role: "user", content: PROMPT } },
      { type: "assistant", message: { id: "msg_a13b", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "tu_a13b", name: "Write", input: { file_path: "/mock/qa/long.txt", content: LONG } }] } },
    ], sid)(p);
    await showScreen(p, C04);
    await p.waitForSelector("[data-testid='pty-auq-file-more']", { timeout: 8000 }).catch(() => {});
    await mustSee(p, "[data-testid='pty-auq-file-more']", "the unfold control");
    await p.locator("[data-testid='pty-auq-file-more']").click();
    await settle(p, 250);
    const rows = (await p.locator("[data-testid='pty-auq-file']").innerText()).split("\n").filter(Boolean).length;
    if (rows !== 25) throw new Error(`b250-a13: unfolded shows ${rows} rows`);
  },
});

const WARMUPS = [1, 2, 3].flatMap((n) => [
  { type: "user", message: { role: "user", content: `Warm-up ${n}: reply with the single word ok${n}.` } },
  { type: "assistant", message: { id: `msg_w${n}`, role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: `ok${n}` }] } },
  { type: "result", result: `ok${n}`, total_cost_usd: 0, duration_ms: 1000, session_id: sid },
]);

const sendCompact = async (p) => {
  await p.evaluate((s2) => {
    window.__LC_E2E__ = true;
    window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s2, text: "/compact" } }));
  }, sid);
  // Claude Code is busy (its activity heartbeat); no spinner row has been read off the screen yet.
  for (let k = 0; k < 3; k++) {
    await p.evaluate((s2) => window.__mockEmit("claude-pty-activity:" + s2, {}), sid);
    await settle(p, 150);
  }
};

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 640]]) {
  await step(`250-b13-compacting-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream([init, ...WARMUPS], sid)(p);
      await sendCompact(p);
      await mustSee(p, "[data-testid='spinner-row']", "the spinner row while /compact runs");
      const verb = await p.locator("[data-testid='spinner-row'] .lc-spinner-verb").innerText();
      if (!/^Compacting conversation…/.test(verb)) throw new Error(`b250-b13: the row reads ${verb}`);
      const word = await p.locator("[data-testid='pane-signal']").first().innerText();
      if (!/^Compacting\b/.test(word)) throw new Error(`b250-b13: the header reads ${word}`);
    },
  });

  await step(`250-b13-compacted-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream([init, ...WARMUPS], sid)(p);
      await sendCompact(p);
      await emit(p, sid, [
        { type: "system", subtype: "compact_boundary", content: "Conversation compacted", compactMetadata: { trigger: "manual", preTokens: 44000, postTokens: 2300 } },
        { type: "user", isCompactSummary: true, message: { role: "user", content: "Summary: three warm-up turns, each answered with a single word." } },
        { type: "user", message: { role: "user", content: "<local-command-stdout>Compacted (ctrl+o to see full summary)</local-command-stdout>" } },
      ]);
      await mustSee(p, "[data-testid='compact-card']", "the compact card");
      const pane = await p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");
      if (/ctrl\+o to see full summary/.test(pane)) throw new Error("b250-b13: the 'Compacted (ctrl+o …)' row is drawn after the card");
      // past the last heartbeat's 500 ms busy window: the header is back to its resting word
      // (a real wait: `settle` ends early on a quiet page; the shared clock ticks every 750 ms)
      await p.waitForTimeout(1600);
      const word = await p.locator("[data-testid='pane-signal']").first().innerText();
      if (/compacting|working/i.test(word)) throw new Error(`b250-b13: the header still reads ${word} after the compaction`);
    },
  });
}
