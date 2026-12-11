// Gate states B842 (the kind of B762 / B744 / B763 / B801 / B806: after a restart the panes that go
// back to their running sessions blink). What 89-b762 does not look at: there the sessions are at rest
// and their project's session is ready at once. Here they do what running sessions do - a spinner, a
// record while the history is read, an attach that takes a second. Every step restores through the
// app's own start (EmptyState's restore) and is recorded after each painted frame. (All four
// were red before B842.)
import { step, settle } from "../harness.mjs";

const AGENTS = [["alpha", "projects/alpha"], ["beta", "projects/beta"], ["sandbox", "C:/mock/sandbox"], ["repo", "projects/workspace"], ["alpha", "projects/alpha"]];
const text = (role, t) => ({ role, blocks: [{ kind: "text", text: t }], timestamp: null });
const NEWEST = "The notes miss the two fixes of this week.";
const steps = (n) => Array.from({ length: n }, (_, i) => [
  text("user", `Step ${i}: check the module and list what changed`),
  text("assistant", [`Checked step ${i}.`, "", "- the parser", "- the store", "- the view"].join("\n")),
]).flat();
const LONG = [...steps(60), text("user", "Audit the release notes"), text("assistant", NEWEST)];

const SPINNER = ["⏺ Working on it", "", "✻ Blanching… (42s · ↓ 1.2k tokens)", "", "─".repeat(80), "❯ ", "─".repeat(80), "  ? for shortcuts"];

/** The start of the app: `panes` sessions that live on in their hosts. `screen[n]` = what session n's
 *  terminal shows (its host's backlog, as a re-attach replays it). */
const start = ({ panes = 1, history = LONG, readMs = 300, attachMs = 0, closed = true, screen = {}, extra = "" }) => `
window.__mockPtyHostStatus = { detached: true };
window.__mockResumeTranscriptDelayMs = ${readMs};
window.__mockSpawnDelayMs = ${attachMs};
window.__mockResumeTranscript = ${JSON.stringify(history)};
window.__mockResumeState = { last_turn_closed: ${closed}, last_entry_ts_ms: null, agent_reports: [], finished_tool_use_ids: [], effort: null, model: null, agents: [] };
window.localStorage.setItem("cl-restore-on-start-v1", "true");
window.localStorage.setItem("claude-launcher:last-tabs", ${JSON.stringify(JSON.stringify(AGENTS.slice(0, panes).map(([agentId, workingDir], i) => ({ agentId, label: agentId, overrides: {}, sessionUuid: `b842-000${i}-4c1d-9e0a-aaaaaaaaaaaa`, workingDir, tabId: `tab-b842-${i}` }))))});
(() => {
  const real = window.__TAURI_INTERNALS__.invoke;
  const screens = ${JSON.stringify(screen)};
  window.__TAURI_INTERNALS__.invoke = (cmd, args, o) => {
    if (cmd === "read_session_backlog") {
      const rows = screens[String(args?.sessionId ?? args?.session_id ?? "").replace("mock-sess-", "")];
      return Promise.resolve({ data: rows ? "\\x1b[2J\\x1b[H" + rows.join("\\r\\n") : "", last_seq: 1, cols: 120, rows: 40 });
    }
    return real(cmd, args, o);
  };
})();
${extra}
window.__b842 = [];
(() => {
  const t0 = performance.now();
  // where el's top stands in the pane's view; null when he does not see it (out of the view, hidden,
  // or under the restore's cover)
  const y = (pane, el) => {
    const v = pane.querySelector("[data-testid='transcript']").getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (!r.height || r.bottom <= v.top || r.top >= v.bottom || !el.checkVisibility({ visibilityProperty: true })) return null;
    const cover = pane.querySelector(".lc-restore-cover");
    if (cover && !cover.contains(el)) {
      const k = cover.getBoundingClientRect();
      const mid = (r.top + r.bottom) / 2;
      if (mid > k.top && mid < k.bottom) return null;
    }
    return r.top - v.top;
  };
  const first = (pane, els) => { for (const el of els) { const at = y(pane, el); if (at !== null) return at; } return null; };
  const words = (pane, s) => first(pane, [...pane.querySelectorAll("p, li, div")].filter((e) => e.children.length === 0 && (e.textContent ?? "").includes(s)));
  const look = () => {
    const t = Math.round(performance.now() - t0);
    const panes = [...document.querySelectorAll(".lc-pane:not([data-minimized])")].map((p) => {
      const view = p.querySelector("[data-testid='transcript']");
      return view && {
        loading: !!p.querySelector("[data-testid='resume-loading']"),
        card: !!p.querySelector("[data-testid='spawning-overlay']:not([data-leaving])"),
        drawn: !!p.querySelector("[data-testid='transcript-last-screen'] [data-index], [data-testid='virtuoso-item-list'] > [data-index]"),
        last: !!p.querySelector("[data-testid='transcript-last-screen']"),
        cover: !!p.querySelector(".lc-restore-cover"),
        newest: words(p, ${JSON.stringify(NEWEST.slice(0, 20))}),
        spinner: first(p, p.querySelectorAll("[data-testid='spinner-presence']")),
        live: words(p, "A record of the running turn"),
      };
    }).filter(Boolean);
    window.__b842.push({ t, panes });
  };
  // after the paint: what a layout effect or a resize observer settles inside the frame is not seen
  const mc = new MessageChannel();
  mc.port1.onmessage = look;
  const tick = () => { mc.port2.postMessage(0); if (performance.now() - t0 < 20000) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
})();`;

/** Each pane's recorded frames. */
const recorded = async (p) => {
  const frames = await p.evaluate(() => window.__b842);
  const n = Math.max(0, ...frames.map((f) => f.panes.length));
  return Array.from({ length: n }, (_, i) => frames.filter((f) => f.panes[i]).map((f) => ({ t: f.t, ...f.panes[i] })));
};
const wait = (p, ms) => p.waitForTimeout(ms); // a fixed time: the recording runs on
const span = (list) => `${list.length} frame(s), +${list[0].t} to +${list.at(-1).t} ms`;
const opts = (init, drive) => ({ theme: "dark", width: 1400, extraInit: start(init), drive });

// 1. The session goes on while its history is still read: one record lands in the pane. The loading
// state showed only while the pane had no message, so that record took it away: the pane stood bare,
// then with that line alone, then the whole history came in above it.
await step("89-b842-record-while-loading-dark", opts({
  readMs: 1500,
  closed: false,
  extra: `setTimeout(function emit() {
    if (!document.querySelector("[data-testid='resume-loading']")) return setTimeout(emit, 50);
    setTimeout(() => window.__mockEmit("claude-stream:mock-sess-1", { type: "stdout", line: JSON.stringify({ type: "assistant", message: { id: "msg_b842", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "A record of the running turn." }] } }) }), 400);
  }, 50);`,
}, async (p) => {
  await settle(p, 1000);
  await wait(p, 3500);
  const [seq] = await recorded(p);
  const from = seq.findIndex((f) => f.loading);
  const to = seq.findIndex((f) => f.newest !== null);
  if (from < 0 || to < from || !seq.some((f) => f.live !== null)) throw new Error("b842: set-up - no loading state, history or record");
  const gone = seq.slice(from, to).filter((f) => !f.loading && !f.card);
  if (gone.length) throw new Error(`b842: the loading state was gone before the history came: ${span(gone)}, ${gone.filter((f) => f.live === null).length} of them bare`);
}));

// 2. The attach takes a second (the panes attach one after another) and the read of a long history
// longer. The pane said 'Loading session history', then the 'Starting the session' card, then
// 'Loading session history' again, then the session.
await step("89-b842-two-loading-states-dark", opts({ readMs: 2500, attachMs: 1800 }, async (p) => {
  await settle(p, 1000);
  await wait(p, 4000);
  const [seq] = await recorded(p);
  const phases = seq.map((f) => (f.card ? "starting" : f.loading ? "loading" : f.newest !== null ? "session" : "bare")).filter((s, i, a) => s !== a[i - 1]);
  console.log(`    b842 phases: ${phases.join(" -> ")}`);
  if (!phases.includes("session")) throw new Error("b842: set-up - the history never came");
  if (phases.indexOf("loading", phases.indexOf("starting")) > phases.indexOf("starting") && phases.includes("starting")) throw new Error(`b842: the pane changed its loading state back and forth: ${phases.join(" -> ")}`);
}));

// 3. And the card stayed over a history drawn already, until the next tick of the shared clock.
await step("89-b842-card-over-history-dark", opts({ panes: 5, readMs: 1500, attachMs: 1200 }, async (p) => {
  await settle(p, 1000);
  await wait(p, 4000);
  const covered = (await recorded(p)).map((seq) => seq.filter((f) => f.card && f.drawn)).map((l, i) => ({ i, l, ms: l.length ? l.at(-1).t - l[0].t : 0 }));
  const bad = covered.filter((c) => c.ms > 120);
  if (bad.length) throw new Error(`b842: 'Starting the session' covered a drawn history: ${bad.map((c) => `pane ${c.i} ${c.ms} ms`).join(", ")}`);
}));

// 4. The session works: its spinner row stands under the newest line. The row's 8 px top margin fell
// out of the list's footer, so the list's measured total missed it and the newest line and the spinner
// jumped 8 px as the list took over from the last screen.
await step("89-b842-spinner-dark", opts({
  closed: false,
  screen: { 1: SPINNER },
  extra: `let b842s = 42; setInterval(() => { b842s++; window.__mockEmit("session:mock-sess-1", { type: "data", seq: b842s, chunk: "\\x1b[3;1H✻ Blanching… (" + b842s + "s · ↓ 1.2k tokens)\\x1b[K" }); }, 1000);`,
}, async (p) => {
  await settle(p, 1000);
  await wait(p, 4000);
  const [seq] = await recorded(p);
  const from = seq.findIndex((f) => f.last && f.newest !== null && f.spinner !== null);
  if (from < 0) throw new Error("b842: set-up - no spinner on the last screen");
  const rest = seq.slice(from);
  const gone = rest.filter((f) => f.spinner === null);
  const range = (k) => { const v = rest.map((f) => f[k]).filter((x) => x !== null); return Math.round(Math.max(...v) - Math.min(...v)); };
  const ys = rest.map((f) => f.spinner).filter((x) => x !== null);
  const off = Math.round(Math.abs(ys.at(-1) - ys[0]));
  console.log(`    b842 spinner: gone in ${gone.length} frame(s), ${off} px from where it began; the newest line moved ${range("newest")} px`);
  // (the spinner itself may pass 8 px lower for a few frames while the last screen's cover is up)
  if (gone.length > 3 || off > 2 || range("newest") > 2) throw new Error(`b842: the working row went (${gone.length} frame(s)) and ended ${off} px off, the newest line moved ${range("newest")} px, as the list took over`);
}));
