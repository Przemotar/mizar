// Gate states: B414 (report 2026-11-01-1544). With 7-8 panes on the grid a top-right pane (440 px,
// the window's own buttons in its header on Windows) showed the grip, the wakeup chip
// ('16:04 · 19 min') and the controls, and nothing of the crumb: the agent's badge and name had
// shrunk to zero. Owner: the agent's icon and name must always show, they matter most.
// The name is the last thing to go: the session title and the status shrink first, and the wakeup
// chip folds to its alarm icon and fire time (then to the icon) before the name is touched.
import { sid, convo, DOCK_VISIBLE } from "../fixtures.mjs";
import { step, spawnAndStream, spawnAgent, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const WAKEUP = `window.__mockWakeup = { tool_use_id: "toolu_b414", state: "pending", scheduled_at_ms: Date.now() - 5 * 60000, fire_at_ms: Date.now() + 19 * 60000, reason: "Check the build.", prompt: "Check the build and report.", last_model_call_ms: Date.now() - 30000 };`;

// The window's minimum is 720 px, so the narrow panes come from a grid, as in his shot: Windows
// 880 px with two panes (the right one ~435 px with the caption buttons in its row), Windows 1320
// with three, Mac 900 with three (~295 px each). Every pane carries the wakeup chip.
const GRIDS = [["dark", "win", 880, ["beta"]], ["light", "win", 1320, ["beta", "repo"]], ["dark", "mac", 900, ["beta", "repo"]]];
for (const [theme, platform, width, more] of GRIDS) {
  await step(`79-b414-narrow-header-name-${platform}-${width}-${theme}`, {
    theme,
    platform,
    width,
    height: 760,
    extraInit: DOCK_VISIBLE + WAKEUP,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      for (const name of more) await spawnAgent(p, name);
      await settle(p, 600);
      await p.waitForSelector("[data-testid='wakeup-chip']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='wakeup-chip']", "the wakeup chip");
      const panes = await p.evaluate(() => [...document.querySelectorAll(".lc-pane .lc-pane-header-row1")].map((head) => {
        const r = (n) => (n ? n.getBoundingClientRect() : null);
        const badge = r(head.querySelector("[data-testid='pane-agent-badge']"));
        const name = head.querySelector(".agent");
        const row = r(head);
        return {
          width: Math.round(row.width),
          badge: badge && { w: badge.width, inside: badge.left >= row.left && badge.right <= row.right },
          name: name && { w: name.getBoundingClientRect().width, full: name.scrollWidth, text: name.textContent },
          overflow: head.scrollWidth - head.clientWidth,
          // what the row holds, for the failure message: item:width, padding, gap
          parts: (() => {
            const cs = getComputedStyle(head);
            const items = [];
            const walk = (el) => { for (const c of el.children) { if (getComputedStyle(c).display === "contents") walk(c); else if (getComputedStyle(c).display !== "none") items.push(`${String(c.getAttribute("data-testid") ?? c.className?.baseVal ?? c.className).slice(0, 18) || c.tagName}:${Math.round(c.getBoundingClientRect().width)}`); } };
            walk(head);
            return `pad ${cs.paddingLeft}/${cs.paddingRight} gap ${cs.columnGap} | ${items.join(" ")}`;
          })(),
        };
      }));
      if (panes.length !== 1 + more.length) throw new Error(`b414: ${panes.length} panes, expected ${1 + more.length}`);
      for (const m of panes) {
        const at = `pane ${m.width}px`;
        if (!m.badge || m.badge.w < 14 || !m.badge.inside) throw new Error(`b414: ${at}: the agent's badge is squeezed or outside the row (${JSON.stringify(m.badge)})`);
        // the whole name, or its first ~5 letters with an ellipsis; never zero
        const minName = Math.min(m.name?.full ?? 0, 34);
        if (!m.name || m.name.w < minName - 0.5) throw new Error(`b414: ${at}: the agent's name is ${m.name?.w ?? 0}px of ${m.name?.full ?? 0} ('${m.name?.text}')`);
        if (m.overflow > 1) throw new Error(`b414: ${at}: the header row overflows by ${m.overflow}px (${m.parts})`);
      }
    },
  });
}

// B531 (his screenshot 2026-11-18, a top-right pane ~745 px on Windows: "± 20 files +1635 −71" and
// "remote" showed, the pane's own buttons did not): the controls (minimize, pop out, full window, ⋯,
// close) outrank the changes chip and the remote mark; those give way first. Every pane carries both.
const fileRow = (i) => ({ path: `src/part-${i}.ts`, status: "M", added: 80, removed: 3, too_large: false, binary: false, before_source: "backup", also_changed_by: [] });
const CHANGES = { files: Array.from({ length: 20 }, (_, i) => fileRow(i)), since: "2026-11-18T10:00:00.000Z", has_backups: true, outside: 0, reason: null };
// the chip counts the session's own Write / Edit calls inside its folder (lib/session-changes.ts)
const body = Array.from({ length: 80 }, (_, i) => `export const v${i} = ${i};`).join("\n");
const WRITES = Array.from({ length: 20 }, (_, i) => [
  { type: "assistant", message: { id: `msg_w${i}`, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: `tu_w${i}`, name: "Write", input: { file_path: `C:/mock/alpha/src/part-${i}.ts`, content: body } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `tu_w${i}`, content: "File created successfully" }] } },
]).flat();
const BUSY_HEADER = `window.__mockRemoteControl = true; window.__mockChanges = ${JSON.stringify({ session: CHANGES, turn: CHANGES })};`;
for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "win", 1180], ["dark", "mac", 1180]]) {
  await step(`79-b531-header-controls-first-${platform}-${width}-${theme}`, {
    theme,
    platform,
    width,
    height: 760,
    extraInit: DOCK_VISIBLE + BUSY_HEADER,
    drive: async (p) => {
      await spawnAndStream([...convo.slice(0, 4), ...WRITES], sid)(p);
      await spawnAgent(p, "beta");
      await settle(p, 900);
      const rows = await p.evaluate(() => [...document.querySelectorAll(".lc-pane .lc-pane-header-row1")].map((head) => {
        const cs = getComputedStyle(head);
        const r = head.getBoundingClientRect();
        const contentRight = r.right - parseFloat(cs.paddingRight);
        const box = (sel) => { const n = head.querySelector(sel); if (!n || getComputedStyle(n).display === "none") return null; const b = n.getBoundingClientRect(); return b.width ? { l: Math.round(b.left), r: Math.round(b.right) } : null; };
        return {
          width: Math.round(r.width),
          contentRight: Math.round(contentRight),
          close: box("button[aria-label='Close session']"),
          more: box("button[aria-label='More actions']"),
          chip: box("[data-testid='changes-chip']"),
          mark: box("[data-testid='pane-remote-mark']"),
          overflow: head.scrollWidth - head.clientWidth,
        };
      }));
      console.log(`    b531 ${platform} ${width}: ${JSON.stringify(rows)}`);
      for (const m of rows) {
        const at = `pane ${m.width}px`;
        if (!m.close || m.close.r > m.contentRight + 1) throw new Error(`b531: ${at}: the close button is hidden or past the row (${JSON.stringify(m)})`);
        if (!m.more || m.more.r > m.contentRight + 1) throw new Error(`b531: ${at}: the ⋯ button is hidden or past the row (${JSON.stringify(m)})`);
        if (m.overflow > 1) throw new Error(`b531: ${at}: the header row overflows by ${m.overflow}px`);
      }
      // the wide pane still shows the chip (it gives way only when room runs out)
      if (!rows.some((m) => m.chip)) throw new Error(`b531: no pane shows the changes chip at all: ${JSON.stringify(rows)}`);
    },
  });
}
