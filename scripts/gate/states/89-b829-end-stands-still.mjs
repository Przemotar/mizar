// Gate state B829 (his report 3.12: "look how the pane jumps"; the clip: a finished pane's conversation
// moved 14 px up and down several times a second, for good). Virtuoso, asked for its last row, scrolls
// again for as long as a row's size keeps changing after each scroll, and its last row stops short of
// the conversation's end; the app pins the end; each pin moves the mounted rows, whose heights (whole
// pixels then, rounded by where the row stood) changed again - two owners of the scroll, for ever.
// Rows are measured in fractions since B806, which took that trigger away; here every row's measured
// height wavers by a fraction at each read, the worst a row can do, and the pane must come to rest.
import { step, settle } from "../harness.mjs";

const history = [];
for (let i = 0; i < 120; i++) {
  history.push({ role: "user", blocks: [{ kind: "text", text: `Step ${i}: check the module and list what changed` }], timestamp: null });
  history.push({ role: "assistant", blocks: [{ kind: "text", text: [`Checked step ${i}.`, "", "- the parser", "- the store", "- the view"].join("\n") }], timestamp: null });
}
const snapshot = [{ agentId: "alpha", label: "alpha", overrides: {}, sessionUuid: "b829-0001-4c1d-9e0a-aaaaaaaaaaaa", workingDir: "projects/alpha", tabId: "tab-b829-0" }];
const INIT = `
window.__mockPtyHostStatus = { detached: true };
window.__mockResumeTranscript = ${JSON.stringify(history)};
window.localStorage.setItem("cl-restore-on-start-v1", "true");
window.localStorage.setItem("claude-launcher:last-tabs", ${JSON.stringify(JSON.stringify(snapshot))});
(() => {
  const real = window.getComputedStyle.bind(window);
  let n = 0;
  window.getComputedStyle = (el, pseudo) => {
    const cs = real(el, pseudo);
    if (pseudo || !el?.dataset?.index) return cs;
    const off = (n++ % 2 ? 0.4 : 0) + 0.1;
    return new Proxy(cs, { get: (t, k) => (k === "height" ? parseFloat(t.height) + off + "px" : typeof t[k] === "function" ? t[k].bind(t) : t[k]) });
  };
})();`;

await step("89-b829-end-stands-still-dark", {
  theme: "dark",
  width: 1400,
  extraInit: INIT,
  drive: async (p) => {
    await settle(p, 6000);
    const moves = await p.evaluate(
      () =>
        new Promise((res) => {
          const el = document.querySelector("[data-testid='transcript']");
          const tops = [];
          const t0 = performance.now();
          const look = () => {
            const last = [...el.querySelectorAll("[data-index]")].at(-1)?.getBoundingClientRect().bottom ?? 0;
            const y = Math.round(last - el.getBoundingClientRect().bottom);
            if (tops.at(-1) !== y) tops.push(y);
            if (performance.now() - t0 < 2000) requestAnimationFrame(look);
            else res(tops);
          };
          requestAnimationFrame(look);
        }),
    );
    console.log(`    b829: the last row against the view's end over 2 s: ${moves.slice(0, 12).join(" ")} (${moves.length - 1} moves)`);
    if (moves.length > 1) throw new Error(`b829: the resting conversation moved ${moves.length - 1} time(s) in 2 s`);
  },
});

// B834 (found with B829): five panes at their end, a whole turn's records arriving at once in each - a
// pane he is not typing in stopped following (the list's own correction moved it up, and only the pane
// with the cursor knew that for the page's move), so the new reply stayed below its view.
const SESSIONS = [
  { agentId: "alpha", dir: "projects/alpha" },
  { agentId: "beta", dir: "projects/beta" },
  { agentId: "sandbox", dir: "C:/mock/sandbox" },
  { agentId: "repo", dir: "projects/workspace" },
  { agentId: "alpha", dir: "projects/alpha" },
];
const five = SESSIONS.map((s, i) => ({ agentId: s.agentId, label: s.agentId, overrides: {}, sessionUuid: `b834-000${i}-4c1d-9e0a-aaaaaaaaaaaa`, workingDir: s.dir, tabId: `tab-b834-${i}` }));
const turn = [];
for (let k = 0; k < 12; k++) {
  turn.push({ type: "assistant", message: { id: `msg_b834_t${k}`, role: "assistant", content: [{ type: "tool_use", id: `toolu_b834_${k}`, name: k % 3 ? "Bash" : "Edit", input: k % 3 ? { command: `node check.mjs ${k}`, description: `Check part ${k}` } : { file_path: `/mock/alpha/part${k}.ts`, old_string: "a\nb\nc", new_string: "a\nd\ne\nf" } }] } });
  turn.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_b834_${k}`, content: "ok\n".repeat(6) }] } });
}
turn.push({ type: "assistant", message: { id: "msg_b834_end", role: "assistant", content: [{ type: "text", text: ["All parts checked.", "", ...Array.from({ length: 14 }, (_, i) => `- part ${i}: fine, nothing to change`), "", "The last line of the reply."].join("\n") }] } });
turn.push({ type: "system", subtype: "turn_duration", durationMs: 45000 });

await step("89-b834-a-burst-keeps-the-end-dark", {
  theme: "dark",
  width: 2048,
  height: 1104,
  extraInit: INIT.slice(0, INIT.indexOf("(() =>")).replace(JSON.stringify(JSON.stringify(snapshot)), JSON.stringify(JSON.stringify(five))),
  drive: async (p) => {
    await settle(p, 6000);
    // four turns: one burst lost a pane's end about every other time
    for (let round = 0; round < 4; round++) {
      const lines = turn.map((r) => JSON.stringify(r).replaceAll("b834_", `b834_r${round}_`));
      for (let n = 1; n <= five.length; n++) for (const l of lines) await p.evaluate(([n2, line]) => window.__mockEmit("claude-stream:mock-sess-" + n2, { type: "stdout", line }), [n, l]);
      await settle(p, 1800);
      const gaps = await p.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane [data-testid='transcript']")].map((e) => Math.round(e.scrollHeight - e.scrollTop - e.clientHeight)));
      console.log(`    b834: px below the view in each pane after turn ${round + 1}: ${gaps.join(" ")}`);
      if (gaps.length !== five.length || gaps.some((g) => g > 1)) throw new Error(`b834: a pane lost the end of its conversation: ${gaps.join(" ")}`);
    }
  },
});
