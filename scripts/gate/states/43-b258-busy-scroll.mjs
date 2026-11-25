// Gate state: B258 (owner report 2026-10-19 21:40, on 0.1.61: "the mouse wheel does not scroll the
// window, something lags badly and the scrollbars move by themselves"). A pane in a long turn keeps
// adding tool rows (one every 200 ms here, as his clip shows); he turns the wheel up to read. The
// view must go where the wheel takes it and stay there while rows keep arriving below, and a second
// turn of the wheel must move it again.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, spawnAgent, settle } from "../harness.mjs";
import { longConvo, emit } from "../helpers.mjs";

const startRows = (p, sessions = [sid]) =>
  p.evaluate((ss) => {
    let n = 0;
    window.__b258 = window.setInterval(() => {
      n += 1;
      for (const s2 of ss) {
        const id = `tu_b258_${s2}_${n}`;
        const out = (ev) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line: JSON.stringify(ev) });
        out({ type: "assistant", message: { id: `msg_b258_${s2}_${n}`, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id, name: "Bash", input: { command: `node tools/test/run.mjs --case ${n}`, description: `Run case ${n}` } }] } });
        out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `case ${n}: ok\n`.repeat(3) }] } });
      }
    }, 200);
  }, sessions);

const stopRows = (p) => p.evaluate(() => window.clearInterval(window.__b258));

// The wheel scrolls smoothly; under a slowed, busy CPU its animation outlives a fixed wait, and the
// rest of it read as "the view moved by itself" (the 0.1.68 gate). Read once the view has stopped:
// two reads 150 ms apart that agree (at most 5 s).
const still = async (p) => {
  let last = await where(p);
  for (let i = 0; i < 33; i++) {
    await p.waitForTimeout(150);
    const now = await where(p);
    if (now && last && now.top === last.top) return now;
    last = now;
  }
  return last;
};

const where = (p) =>
  p.evaluate(() => {
    const el = document.querySelector("[data-testid='transcript']");
    return el ? { top: Math.round(el.scrollTop), gap: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) } : null;
  });

for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`258-busy-pane-wheel-${platform}-${theme}`, {
    width: 1512, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream([
        ...longConvo("b258", sid),
        { type: "user", origin: { kind: "human" }, message: { role: "user", content: "Run every case again and tell me which fail." } },
      ], sid)(p);
      await startRows(p);
      await settle(p, 1200);
      const sc = p.locator("[data-testid='transcript']").first();
      const box = await sc.boundingBox();
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let k = 0; k < 3; k++) {
        await p.mouse.wheel(0, -300);
        await p.waitForTimeout(60);
      }
      const a = await still(p);
      // rows keep arriving below for two seconds; the reading position must not move
      await p.waitForTimeout(2000);
      const b = await where(p);
      await p.mouse.wheel(0, -300);
      const c = await still(p);
      await stopRows(p);
      await settle(p, 400);
      console.log(`    b258 ${platform}: ${JSON.stringify({ a, b, c })}`);
      if (!a || !(a.gap > 500)) throw new Error(`b258: the wheel did not take the view up: ${JSON.stringify(a)}`);
      if (Math.abs(b.top - a.top) > 4) throw new Error(`b258: the view moved by itself while rows arrived: ${a.top} -> ${b.top}`);
      if (!(c.top < b.top - 100)) throw new Error(`b258: a second wheel turn did not move the view: ${b.top} -> ${c.top}`);
    },
  });
}

// His screen: four panes, every one of them working, and the machine busy (his agent had just started
// 48 game runs on 32 cores): the CPU is slowed 6x for the measured part. The wheel goes to the
// top-left pane.
await step("258-busy-four-panes-wheel-win-dark", {
  width: 2000, height: 1066, theme: "dark", platform: "win",
  drive: async (p) => {
    const cdp = await p.context().newCDPSession(p);
    const ask = { type: "user", origin: { kind: "human" }, message: { role: "user", content: "Run every case again and tell me which fail." } };
    await spawnAndStream([...longConvo("b258a", sid), ask], sid)(p);
    const others = ["beta", "repo", "sandbox"];
    for (const name of others) await spawnAgent(p, name);
    const sessions = [sid, "mock-sess-2", "mock-sess-3", "mock-sess-4"];
    for (const [i, s] of sessions.slice(1).entries()) await emit(p, s, [...longConvo(`b258${"bcd"[i]}`, s), ask], 0);
    await settle(p, 800);
    const panes = await p.locator("[data-testid='transcript']").count();
    if (panes !== 4) throw new Error(`b258: ${panes} panes open, 4 expected`);
    await startRows(p, sessions);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    await p.waitForTimeout(1200);
    const sc = p.locator("[data-testid='transcript']").first();
    const box = await sc.boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let k = 0; k < 3; k++) {
      await p.mouse.wheel(0, -300);
      await p.waitForTimeout(60);
    }
    const a = await still(p);
    await p.waitForTimeout(2000);
    const b = await where(p);
    await p.mouse.wheel(0, -300);
    const c = await still(p);
    const othersAtEnd = await p.evaluate(() =>
      [...document.querySelectorAll("[data-testid='transcript']")].slice(1).map((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)),
    );
    await stopRows(p);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await settle(p, 400);
    console.log(`    b258 four panes: ${JSON.stringify({ a, b, c, othersAtEnd })}`);
    if (!a || !(a.gap > 500)) throw new Error(`b258: the wheel did not take the view up: ${JSON.stringify(a)}`);
    if (Math.abs(b.top - a.top) > 4) throw new Error(`b258: the view moved by itself while rows arrived: ${a.top} -> ${b.top}`);
    if (!(c.top < b.top - 100)) throw new Error(`b258: a second wheel turn did not move the view: ${b.top} -> ${c.top}`);
    if (othersAtEnd.some((g) => g > 40)) throw new Error(`b258: a pane nobody scrolled left its end: ${othersAtEnd}`);
  },
});
