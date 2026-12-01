// Gate states: B337 (Mac scenarios round 2, S3) - a session resumed from the sidebar's Recent list
// showed "new session" in its pane header and no title in its Open sessions row, although its
// transcript has `ai-title` records (the Recent row showed the title), and it read "working" for
// 4+ minutes while Claude Code sat idle at its prompt. The resume state here is the measured case
// that read as a turn left open: a history whose last act was a local command (`/effort`), which
// writes `user` records and no `system/turn_duration`. Resumed, idle, titled: the header and the
// row name the session, and with no spinner after the resume the pane settles out of "working".
// Dark wide, light narrow (~760).
import { step, ensureSidebar, settle } from "../harness.mjs";

const TITLE = "Release audit and the test pass";
const INIT = `window.__mockResumables = [
  { uuid: "b337-0001-4c1d-9e0a-aaaaaaaaaaaa", cwd: "projects/alpha", mtime: Math.floor(Date.now() / 1000) - 420, preview: "audit the release", ai_title: ${JSON.stringify(TITLE)}, context_tokens: 41200, model: "claude-opus-5-5" },
];
window.__mockResumeState = { last_turn_closed: false, last_entry_ts_ms: Date.now() - 60000, last_message_ts_ms: Date.now() - 7 * 60000, ctx_tokens: 41200, agent_reports: [], finished_tool_use_ids: [], effort: "medium", model: "claude-opus-5-5", agents: [], ai_title: ${JSON.stringify(TITLE)} };`;

// paneActivityStore RESUME_QUIET_MS (8 s) plus a margin: the resumed pane holds busy that long
// without a heartbeat, then settles.
const QUIET_WAIT_MS = 9000;

const read = (p) =>
  p.evaluate(() => {
    const pane = document.querySelector(".lc-grid > .lc-pane:not([data-minimized])");
    return {
      header: pane?.querySelector(".session-title")?.textContent?.trim() ?? null,
      attn: pane?.getAttribute("data-attn") ?? null,
      rows: [...document.querySelectorAll("[data-testid='sidebar-session-row']")].map((r) => (r.textContent ?? "").replace(/\s+/g, " ").trim()),
    };
  });

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`337-b337-resume-titled-idle-${theme}`, {
    theme, width, height: 900,
    extraInit: INIT,
    drive: async (p) => {
      await ensureSidebar(p);
      await p.locator(".lc-sb-recent [data-testid='resume-row']").first().click({ force: true });
      await settle(p, 900);
      // B628 (his variant 2): Open sessions folds working panes under "N working" - open it to read the row
      const fold = p.locator("[data-testid='inbox-fold-working'][aria-expanded='false']");
      if (await fold.count()) await fold.first().click();
      await settle(p, 300);
      const early = await read(p);
      console.log(`    b337 ${theme} at resume: ${JSON.stringify(early)}`);
      if (early.header !== TITLE) throw new Error(`b337: the resumed pane's header reads ${JSON.stringify(early.header)}, not the session's title`);
      if (!early.rows.some((r) => r.includes(TITLE))) throw new Error(`b337: no Open sessions row names the resumed session: ${JSON.stringify(early.rows)}`);
      // the restored "last turn open" reads as working at first, so the check below is not vacuous
      if (early.attn !== "working") throw new Error(`b337: the resumed pane did not start as working (${JSON.stringify(early.attn)}); the settle check would prove nothing`);
      // a real wait: `settle` returns as soon as the page is idle, and this is a clock
      await p.waitForTimeout(QUIET_WAIT_MS);
      await settle(p, 300);
      const late = await read(p);
      console.log(`    b337 ${theme} ${QUIET_WAIT_MS} ms later: ${JSON.stringify(late)}`);
      if (late.attn === "working") throw new Error("b337: the resumed idle pane still reads working with no turn on screen");
      if (late.header !== TITLE) throw new Error(`b337: the title went away: ${JSON.stringify(late.header)}`);
    },
  });
}
