// Gate state B906: Enter while the session still starts. It did nothing and said nothing; the message waits
// in the tray ("once started"), the box is free, and it goes by itself, once, when the session is there.
import { join } from "node:path";
import { OUT } from "../env.mjs";
import { step, settle, ensureSidebar } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

await step("94-b906-send-while-starting-dark", {
  theme: "dark",
  width: 1200,
  height: 800,
  extraInit: "window.__mockSpawnHeld = true;",
  drive: async (p) => {
    const pinnedHere = await ensureSidebar(p);
    await p.locator("[data-testid='project-row'][data-agent-id='alpha']").first().click({ force: true });
    if (pinnedHere) await p.locator("[data-testid='sidebar-toggle']").first().click();
    await p.waitForFunction(() => Boolean(window.__mockSpawnRelease), null, { timeout: 5000 });
    await p.keyboard.type("Look at the failing test in the parser"); // no click: the new pane has the keyboard
    await p.keyboard.press("Enter");
    await mustSee(p, "[data-testid='tray-held-item']", "the message waiting for the start");
    await settle(p, 400);
    const held = await p.evaluate(() => ({
      row: document.querySelector("[data-testid='tray-held-item']").innerText.replace(/\s+/g, " "),
      box: document.querySelector("[data-testid='composer']").value,
      cover: document.querySelector("[data-testid='spawning-overlay']").innerText,
    }));
    console.log(`    b906: ${JSON.stringify(held)}`);
    if (!/once started/.test(held.row) || held.box !== "" || !/Enter sends it once/.test(held.cover)) throw new Error(`b906: ${JSON.stringify(held)}`);
    await p.screenshot({ path: join(OUT, "94-b906-send-while-starting-held.png") });
    await p.evaluate(() => window.__mockSpawnRelease());
    await p.waitForFunction(() => !document.querySelector("[data-testid='tray-held-item']"), null, { timeout: 8000 });
    await settle(p, 800);
    const bubbles = await p.evaluate(() => document.querySelector(".lc-pane").innerText.split("Look at the failing test in the parser").length - 1);
    if (bubbles !== 1) throw new Error(`b906: the message stands ${bubbles} times after the start`);
  },
});

// the same in a pane that comes back with its history: the quiet cover, the box in view
const past = [
  { role: "user", blocks: [{ kind: "text", text: "Audit the release notes" }], timestamp: null },
  { role: "assistant", blocks: [{ kind: "text", text: "The notes miss the two fixes of this week." }], timestamp: null },
];
await step("94-b906-send-while-resuming-dark", {
  theme: "dark",
  width: 1200,
  height: 800,
  extraInit: `window.__mockSpawnHeld = true;
window.__mockPtyHostStatus = { detached: true };
window.__mockResumeTranscript = ${JSON.stringify(past)};
window.localStorage.setItem("cl-restore-on-start-v1", "true");
window.localStorage.setItem("claude-launcher:last-tabs", ${JSON.stringify(JSON.stringify([{ agentId: "alpha", label: "alpha", overrides: {}, sessionUuid: "b906-0001-4c1d-9e0a-aaaaaaaaaaaa", workingDir: "projects/alpha", tabId: "tab-b906" }]))});`,
  drive: async (p) => {
    await p.waitForFunction(() => Boolean(window.__mockSpawnRelease), null, { timeout: 8000 });
    await p.waitForSelector("[data-testid='spawning-quiet']", { timeout: 8000 }); // it comes after a grace (600 ms)
    const box = p.locator("[data-testid='composer']").first();
    await box.fill("Add the first fix");
    await box.press("Enter");
    await settle(p, 400);
    const held = await p.evaluate(() => ({ row: document.querySelector("[data-testid='tray-held-item']")?.innerText.replace(/\s+/g, " ") ?? null, box: document.querySelector("[data-testid='composer']").value }));
    console.log(`    b906: ${JSON.stringify(held)}`);
    if (!/once started/.test(held.row ?? "") || held.box !== "") throw new Error(`b906: ${JSON.stringify(held)}`);
    await p.evaluate(() => window.__mockSpawnRelease());
    await p.waitForFunction(() => !document.querySelector("[data-testid='tray-held-item']"), null, { timeout: 8000 });
    await settle(p, 800);
    const bubbles = await p.evaluate(() => document.querySelector(".lc-pane").innerText.split("Add the first fix").length - 1);
    if (bubbles !== 1) throw new Error(`b906: the message stands ${bubbles} times after the start`);
  },
});
