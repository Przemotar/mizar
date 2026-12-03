// Gate states: B651 (the maintainer 25.11: what is "work"?) - the spend card and the Inbox
// name a session by the agent that owns the work, not by its folder's last segment. Real surroundings:
// one pane (alpha); outside Mizar a benchmark in a folder no project holds that beta's session started
// ("test · beta"), a session in gamma's worktree ("gamma"), a temp copy whose folder ends with alpha
// ("test · alpha", not alpha's), and a folder nobody owns ("delta · outside"). The rate runs ~3x the
// usual pace, so the card names the row that drives it. Checks: the five rows by name, one line each,
// the driver line, everything inside the 260 px sidebar, the Inbox row of the benchmark named
// "test · beta". Both themes, Windows and Mac.
import { step, ensureSidebar, settle, spawnAgent } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const HOUR = 3600000;

const AGENTS = `window.__mockAgents = ["alpha", "beta", "gamma"].map((id) => ({ id, label: id, working_dir: "projects/" + id, locked: false, default_model: "opus-4-8", default_permission: "on", default_effort: "auto" }));`;

/** The usage answer of his plan: no 5-hour figure, 7d at 38 % (the rate row shows). */
const USAGE =
  "localStorage.setItem('cl-usage-api-v1', 'true'); window.__mockUsageQuota = { available: true, reason: null, five_hour_pct: null, five_hour_resets_at: null, seven_day_pct: 38, seven_day_resets_at: new Date(Date.now() + 4.1 * 24 * 3600000).toISOString(), age_seconds: 20, stale: false };";

/** 24 finished hours at $29 over 60 active minutes each: the usual pace is $29/h. */
const HISTORY = `(() => {
  const h0 = Math.floor(Date.now() / ${HOUR}) * ${HOUR};
  const rows = Array.from({ length: 24 }, (_, i) => ({ hourMs: h0 - (i + 1) * ${HOUR}, usd: 29, activeMinutes: 60 }));
  window.localStorage.setItem("lc-spend-hours", JSON.stringify(rows));
})();`;

/** The benchmark is live on the machine: Rust's spawned_by names beta's session as its starter. */
const MACHINE = `window.__mockMachineSessions = [
  { session_uuid: "bench-1", pid: 9001, cwd: "/mock/.wt/bw-9f/work", status: "busy", name: "work", kind: "interactive", entrypoint: "sdk-cli", started_at: Date.now() - 20 * 60000, title: null, state: "working", spawned_by_cwd: "projects/beta" },
];`;

/** [session, cwd, $/h]; the pane's session is mock-sess-1. */
const SPEND = [
  ["bench-1", "/mock/.wt/bw-9f/work", 60],
  ["mock-sess-1", "projects/alpha", 20],
  ["wt-1", "/mock/repo/projects/gamma/.claude/worktrees/fix-1", 8],
  ["tmp-1", "D:/dev/AppData/Local/Temp/cc/ab12/alpha", 5],
  ["other-1", "/mock/scratch/delta", 2],
];

const feed = (p) =>
  p.evaluate((spend) => {
    const now = Date.now();
    const batch = [];
    for (const [session, cwd, perHour] of spend) {
      const project = cwd.split("/").pop();
      const out = Math.round(((perHour / 30) * 1e6) / 25);
      for (let ago = 60, i = 0; ago >= 0; ago -= 2, i++) {
        batch.push({
          session_id: session,
          project,
          cwd,
          api_call_id: `${session}-${i}`,
          at_ms: now - ago * 60000,
          model: "claude-opus-5-5",
          input_tokens: 0,
          output_tokens: out,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
          cache_creation_1h: 0,
          subagent: false,
        });
      }
    }
    window.__mockEmit("lc-machine-usage", batch);
  }, SPEND);

const readCard = (p) =>
  p.evaluate(() => {
    const card = [
      ...document.querySelectorAll(
        "[data-testid='sidebar-limits'] [data-testid='rate-card']",
      ),
    ].find((c) => getComputedStyle(c).display !== "none");
    const side = document
      .querySelector("aside.lc-sidebar")
      ?.getBoundingClientRect();
    if (!card || !side) return null;
    const cr = card.getBoundingClientRect();
    const driver = card.querySelector("[data-testid='rate-card-driver']");
    return {
      rows: [...card.querySelectorAll("[data-testid='rate-card-row']")].map(
        (r) => ({
          name: r.querySelector(".nm")?.textContent ?? "",
          oneLine:
            Math.round(r.querySelector(".nm").getBoundingClientRect().height) <=
            17,
        }),
      ),
      driver: driver?.textContent ?? null,
      driverClipped: !!driver && driver.scrollWidth > driver.clientWidth + 1,
      inside:
        cr.left >= side.left - 1 &&
        cr.right <= side.right + 1 &&
        cr.top >= side.top,
      inbox:
        document.querySelector(
          "[data-testid='outside-session-row'][data-session-id='bench-1'] .lc-sb-session-agent",
        )?.textContent ?? null,
    };
  });

for (const [theme, platform, width] of [
  ["dark", "win", 1000],
  ["light", "mac", 1512],
]) {
  const name = `83-b651-owner-names-${theme}-${platform}`;
  await step(name, {
    theme,
    platform,
    width,
    height: 860,
    extraInit: [AGENTS, USAGE, HISTORY, MACHINE].join("\n"),
    drive: async (p) => {
      await spawnAgent(p, "alpha");
      await ensureSidebar(p);
      await settle(p, 600);
      const row = "[data-testid='meter-rate']";
      await mustSee(p, row, "the rate row");
      await mustSee(
        p,
        "[data-testid='outside-session-row'][data-session-id='bench-1']",
        "the benchmark's Inbox row",
      );
      await feed(p);
      await settle(p, 1800);
      await p.hover(row);
      await settle(p, 400);
      const g = await readCard(p);
      console.log(`    b651 ${name}: ${JSON.stringify(g)}`);
      if (!g) throw new Error("b651: the card did not open on hover");
      const want = [
        "test · beta",
        "alpha",
        "gamma",
        "test · alpha",
        "delta · outside",
      ];
      const names = g.rows.map((r) => r.name);
      if (
        names.length !== want.length ||
        want.some((w, i) => !names[i].startsWith(w))
      )
        throw new Error(`b651: the card's rows: ${JSON.stringify(names)}`);
      if (g.rows.some((r) => !r.oneLine))
        throw new Error(`b651: a row wraps: ${JSON.stringify(names)}`);
      if (
        !/^Most of it: test · beta \$\d+(\.\d)?\/h of \$\d+(\.\d)?\/h$/.test(
          g.driver ?? "",
        ) ||
        g.driverClipped
      )
        throw new Error(
          `b651: the driver line reads ${JSON.stringify(g.driver)}`,
        );
      if (!g.inside) throw new Error("b651: the card leaves the sidebar");
      if (g.inbox !== "test · beta")
        throw new Error(
          `b651: the benchmark's Inbox row is named ${JSON.stringify(g.inbox)}`,
        );
    },
  });
}
