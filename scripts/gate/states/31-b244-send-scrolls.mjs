// Gate states: B244 - sending a message brings the conversation to its end (owner 2026-10-19: "when I
// send a message in a session it should scroll me to the bottom of the session right away"). Read
// further up a long conversation, then send: the view lands at the end, where the sent message is.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { longConvo } from "../helpers.mjs";

for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`244-send-scrolls-${platform}-${theme}`, {
    width: 1512, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream(longConvo("b244", sid), sid)(p);
      await settle(p, 600);
      const sc = p.locator("[data-testid='transcript']").first();
      const box = await sc.boundingBox();
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await p.mouse.wheel(0, -2400);
      await settle(p, 600);
      const gap = () => p.evaluate(() => {
        const el = document.querySelector("[data-testid='transcript']");
        return el ? Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) : null;
      });
      const up = await gap();
      const composer = p.locator("[data-testid='composer']").first();
      await composer.click({ force: true });
      await composer.fill("A follow-up from further up.");
      await p.keyboard.press("Enter");
      await settle(p, 900);
      const after = await gap();
      const sentVisible = await p.evaluate(() => {
        const el = document.querySelector("[data-testid='transcript']");
        const vb = el.getBoundingClientRect();
        const m = [...el.querySelectorAll("*")].find((e) => e.childElementCount === 0 && (e.textContent ?? "").includes("A follow-up from further up."));
        if (!m) return false;
        const b = m.getBoundingClientRect();
        return b.top >= vb.top - 1 && b.bottom <= vb.bottom + 1;
      });
      console.log(`    b244 ${platform}: ${JSON.stringify({ up, after, sentVisible })}`);
      if (!(up > 400)) throw new Error(`b244: the view did not move up first: ${up}`);
      if (!(after !== null && after <= 4)) throw new Error(`b244: after the send the view is ${after} px above the end`);
      if (!sentVisible) throw new Error("b244: the sent message is not in view");
    },
  });
}
