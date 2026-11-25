// Gate states: B467 (report 2026-11-06-1251: "sending a message should scroll the session to the end,
// not leave it short of it"). The message is several lines long, so the composer shrinks in the same
// moment the view jumps. Sent while reading a little above the end, and from the end itself.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { longConvo } from "../helpers.mjs";

const TALL = "First line of a longer message.\nSecond line of it.\nThird line of it.\nFourth line of it.\nThe last line of the tall message.";

for (const [theme, platform, name, up] of [
  ["dark", "win", "from-above", 500],
  ["light", "mac", "from-above", 500],
  ["dark", "win", "from-end", 0],
]) {
  await step(`467-send-tall-${name}-${platform}-${theme}`, {
    width: 1000, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream(longConvo("b467", sid), sid)(p);
      await settle(p, 600);
      const sc = p.locator("[data-testid='transcript']").first();
      const box = await sc.boundingBox();
      const composer = p.locator("[data-testid='composer']").first();
      await composer.click({ force: true });
      await composer.fill(TALL);
      await settle(p, 900);
      if (up) {
        await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await p.mouse.wheel(0, -up);
        await settle(p, 900);
      }
      const gap = () => p.evaluate(() => {
        const el = document.querySelector("[data-testid='transcript']");
        return el ? Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) : null;
      });
      const before = await gap();
      await composer.click({ force: true });
      await p.keyboard.press("Enter");
      const seen = [];
      for (const ms of [100, 200, 300, 400, 900]) {
        await settle(p, ms);
        seen.push(await gap());
      }
      const lastLine = await p.evaluate(() => {
        const el = document.querySelector("[data-testid='transcript']");
        const vb = el.getBoundingClientRect();
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let m = null;
        for (let n = walk.nextNode(); n; n = walk.nextNode()) if ((n.textContent ?? "").includes("The last line of the tall message.")) m = n.parentElement;
        if (!m) return null;
        const b = m.getBoundingClientRect();
        return { bottom: Math.round(b.bottom), edge: Math.round(vb.bottom) };
      });
      console.log(`    b467 ${name} ${platform}: ${JSON.stringify({ before, seen, lastLine })}`);
      if (up && !(before > 120)) throw new Error(`b467: the view did not move up first: ${before}`);
      const after = seen[seen.length - 1];
      if (!(after !== null && after <= 4)) throw new Error(`b467: after the send the view is ${after} px above the end`);
      if (!lastLine || lastLine.bottom > lastLine.edge) throw new Error(`b467: the sent message is cut: ${JSON.stringify(lastLine)}`);
    },
  });
}
