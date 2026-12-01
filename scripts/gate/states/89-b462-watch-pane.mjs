// Gate states: B462 (the maintainer's pick 2026-11-05, variant 1 of docs/redesign/b462/mockups.html). A click on a
// row of "Elsewhere on this machine" opens a watching pane in the grid beside a working pane: the
// Watching tag, the conversation, no input box, Take over in the foot; armed it reads "after this turn"
// with Now and Cancel; closing the pane leaves the session alone. Take over turns it into a working
// pane in the same place. Both themes, Mac and Windows, a narrow window.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle, ensureSidebar } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const MOCK = `(() => {
  const now = Date.now(), M = 60000, block = (text) => [{ kind: "text", text }];
  window.__mockMachineSessions = [
    { session_uuid: "bbbbbbbb-0000-4000-8000-000000000001", pid: 501, cwd: "/mock/repo/projects/alpha/.claude/worktrees/phone_1", status: "busy", state: "working", name: "alpha-1", kind: "interactive", entrypoint: "sdk-cli", started_at: now - 67 * M, title: "Reset the fader module and keep the second dial in the same pass over the whole board" },
  ];
  window.__mockResumeTranscript = [
    { role: "user", blocks: block("Reset the fader module and keep the second dial working"), timestamp: null },
    { role: "assistant", blocks: [{ kind: "tool_use", tool_use_id: "tu_w1", tool_name: "Read", tool_input: { file_path: "src/hub/fader.ts" } }], timestamp: null },
    { role: "user", blocks: [{ kind: "tool_result", tool_use_id: "tu_w1", tool_result_content: "1	export function reset() {}", is_error: false }], timestamp: null },
    { role: "assistant", blocks: block("The reset clears both dials, so the second one loses its value. I will reset only the fader."), timestamp: null },
    { role: "assistant", blocks: [{ kind: "tool_use", tool_use_id: "tu_w2", tool_name: "Bash", tool_input: { command: "pnpm test hub/fader" } }], timestamp: null },
  ];
})();`;

const open = async (p) => {
  await ensureSidebar(p);
  await settle(p, 1200);
  await p.locator("[data-testid='outside-session-row']").first().click({ position: { x: 20, y: 10 } });
  await settle(p, 800);
  await mustSee(p, "[data-testid='watch-pane']", "the watching pane");
};
const inFrame = async (p) => {
  const g = await p.evaluate(() => {
    const pane = document.querySelector("[data-testid='watch-pane']")?.getBoundingClientRect();
    const foot = document.querySelector("[data-testid='watch-foot']");
    const b = [...(foot?.querySelectorAll("button") ?? [])].map((x) => x.getBoundingClientRect());
    return {
      tag: document.querySelector("[data-testid='watch-tag']")?.textContent,
      // B503: drawn as a working pane draws it - his message, the reply, the tool rows - and a locked box
      steps: (() => {
        const feed = document.querySelector("[data-testid='watch-feed']");
        const t = feed?.textContent ?? "";
        return [/Reset the fader module/.test(t), /The reset clears both dials/.test(t), /fader\.ts/.test(t), /pnpm test hub\/fader/.test(t)].filter(Boolean).length;
      })(),
      locked: document.querySelector("[data-testid='watch-input']")?.getAttribute("aria-disabled") === "true",
      input: !!document.querySelector("[data-testid='watch-pane'] textarea, [data-testid='watch-pane'] [contenteditable]"),
      buttonsOut: b.some((r) => r.right > (pane?.right ?? 0) + 0.5),
      overflow: !!foot && foot.scrollWidth > foot.clientWidth + 1,
      // the window's own buttons sit in this corner: the tag and the close button stay clear of them
      covered: ["watch-tag", "watch-close"].some((id) => {
        const el = document.querySelector(`[data-testid='${id}']`);
        const r = el?.getBoundingClientRect();
        const hit = r && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !hit || !(el === hit || el.contains(hit));
      }),
    };
  });
  console.log(`    b462: ${JSON.stringify(g)}`);
  if (g.tag !== "Watching" || g.steps !== 4 || !g.locked) throw new Error(`b462/b503: the pane: ${JSON.stringify(g)}`);
  if (g.covered) throw new Error("b462: the window's buttons cover the pane's header");
  if (g.input) throw new Error("b462: a watching pane takes no input");
  if (g.buttonsOut || g.overflow) throw new Error(`b462: the foot does not fit: ${JSON.stringify(g)}`);
};

for (const [theme, platform, width] of [["dark", "win", 2048], ["light", "mac", 1000]]) {
  await step(`462-watch-pane-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    extraInit: MOCK,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await open(p);
      await inFrame(p);
    },
  });
  await step(`462-watch-pane-armed-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    extraInit: MOCK,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await open(p);
      await p.locator("[data-testid='watch-foot'] [data-testid='outside-session-take-over']").click();
      await settle(p, 300);
      await mustSee(p, "[data-testid='watch-foot'] [data-testid='outside-session-now']", "Now in the foot");
      const text = await p.locator("[data-testid='watch-foot']").innerText();
      if (!/after this turn/.test(text)) throw new Error(`b462: the armed foot says: ${text}`);
      await inFrame(p);
    },
  });
}

await step("462-watch-pane-closes-and-takes-over-dark", {
  width: 1500, height: 900, theme: "dark", platform: "win",
  extraInit: MOCK,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await open(p);
    await p.locator("[data-testid='watch-close']").click();
    await settle(p, 400);
    if (await p.locator("[data-testid='watch-pane']").count()) throw new Error("b462: the pane stayed");
    await mustSee(p, "[data-testid='outside-session-row']", "the session's row, untouched");
    await p.evaluate(() => { window.__mockMachineSessions[0].status = "idle"; });
    await p.locator("[data-testid='outside-session-row']").first().click({ position: { x: 20, y: 10 } });
    await settle(p, 800);
    const before = await p.locator("[data-testid='watch-pane']").getAttribute("data-slot");
    await p.waitForTimeout(4500);
    await p.locator("[data-testid='watch-foot'] [data-testid='outside-session-take-over']").click();
    await settle(p, 1500);
    if (await p.locator("[data-testid='watch-pane']").count()) throw new Error("b462: the watching pane stayed after Take over");
    const panes = await p.locator(".lc-grid > .lc-pane").count();
    console.log(`    b462 take over: slot ${before}, panes ${panes}`);
    if (panes !== 2) throw new Error(`b462: ${panes} panes after Take over`);
  },
});
