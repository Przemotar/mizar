// Gate states B870 (what a tester met, 16.12): a row of work opened at the conversation's end stays
// under the pointer (it was thrown up by the height of its contents), and a pane minimized at its end
// among four comes back at its end (it came back in the middle: parked for a moment at an older,
// taller size, its scroll was cut).
import { step, settle, spawnAndStream, spawnAgent } from "../harness.mjs";
import { longConvo } from "../helpers.mjs";
import { sid } from "../fixtures.mjs";

const tool = (id, name, input) => [
  { type: "assistant", message: { id: "m" + id, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id, name, input }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "line one\nline two\nline three" }] } },
];
const work = [
  { type: "user", origin: { kind: "human" }, message: { role: "user", content: "Look at the files" } },
  ...[1, 2, 3, 4, 5, 6].flatMap((i) => (i % 2 ? tool("t" + i, "Read", { file_path: `/mock/alpha/src/f${i}.ts` }) : tool("t" + i, "Bash", { command: `git log -${i}` }))),
  { type: "assistant", message: { id: "end", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "All six looked at." }], stop_reason: "end_turn" } },
  { type: "result", subtype: "success", is_error: false, duration_ms: 1000, num_turns: 1, result: "ok", session_id: sid },
];
/** Pixels between alpha's view and its end; null = alpha is not on screen. */
const fromEnd = (p) =>
  p.evaluate(() => {
    const t = [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized]) [data-testid='transcript']")].find((x) => /alpha answer|All six/.test(x.textContent));
    return t ? Math.round(t.scrollHeight - t.clientHeight - t.scrollTop) : null;
  });

await step("90-b870-opened-row-stays-dark", {
  theme: "dark",
  width: 1400,
  height: 900,
  drive: async (p) => {
    await spawnAndStream([...longConvo("alpha", sid), ...work], sid)(p);
    await settle(p, 1500);
    const head = p.locator("[data-testid='nc-group-header']").last();
    const y = async () => Math.round((await head.boundingBox()).y);
    if ((await head.getAttribute("aria-expanded")) === "true") await head.click();
    await settle(p, 800);
    if ((await fromEnd(p)) > 1) throw new Error(`b870: the view is ${await fromEnd(p)} px from its end before the click`);
    const before = await y();
    const b = await head.boundingBox();
    await p.mouse.click(b.x + 40, b.y + b.height / 2);
    for (let i = 0; i < 10; i++) {
      await p.waitForTimeout(60);
      if (Math.abs((await y()) - before) > 2) throw new Error(`b870: the opened row went from ${before} to ${await y()}`);
    }
    if ((await head.getAttribute("aria-expanded")) !== "true") throw new Error("b870: the row did not open");
    // back at the end by his own wheel, the view follows it again
    await p.mouse.wheel(0, 4000);
    await settle(p, 600);
    if ((await fromEnd(p)) > 1) throw new Error(`b870: ${await fromEnd(p)} px from the end after his wheel down`);
  },
});

await step("90-b870-minimized-keeps-its-end-dark", {
  theme: "dark",
  width: 1600,
  height: 900,
  drive: async (p) => {
    await spawnAndStream([...longConvo("alpha", sid), ...work], sid)(p);
    for (const a of ["beta", "sandbox", "repo"]) await spawnAgent(p, a);
    await settle(p, 1500);
    if ((await fromEnd(p)) > 1) throw new Error(`b870: alpha is ${await fromEnd(p)} px from its end before the minimize`);
    await p.locator(".lc-grid > .lc-pane:not([data-minimized]) [data-testid='pane-minimize']").first().click({ force: true });
    await settle(p, 1200);
    if ((await fromEnd(p)) !== null) throw new Error("b870: the minimized pane is not alpha");
    await p.locator("[data-dock-tab], [data-testid='sidebar-open-sessions'] .lc-sb-session[data-minimized='1']").first().click();
    await settle(p, 1500);
    if ((await fromEnd(p)) !== 0) throw new Error(`b870: alpha came back ${await fromEnd(p)} px from its end`);
  },
});
