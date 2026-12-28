// Gate states B866 (a tester's first minute): after a click on a project the focus stayed on the
// project's button, so the first words were lost and each space opened one more session; and the new
// session's row pushed the Projects list down under the pointer, so the next click hit another one (B911: the
// list stands on the panel's floor, nothing above it can move it).
import { step, settle, spawnAndStream } from "../harness.mjs";
import { convo, sid } from "../fixtures.mjs";

const row = (p, id) => p.locator(`[data-testid='project-row'][data-agent-id='${id}']`);
const panes = (p) => p.locator(".lc-grid > .lc-pane").count();
const box = (p) => p.locator(".lc-grid > .lc-pane.active textarea.lc-input-text");

await step("90-b866-type-at-once-dark", {
  theme: "dark",
  extraInit: "window.__mockSpawnDelayMs = 1500;",
  drive: async (p) => {
    await row(p, "alpha").click();
    await p.keyboard.type("a b c"); // at once, the session still starting
    await settle(p, 300);
    const typed = await box(p).inputValue();
    if (typed !== "a b c") throw new Error(`b866: the box holds "${typed}" after "a b c" was typed`);
    if ((await panes(p)) !== 1) throw new Error(`b866: ${await panes(p)} sessions after one click and two spaces`);
  },
});

await step("90-b866-projects-stand-still-dark", {
  theme: "dark",
  drive: async (p) => {
    const at = async (id) => Math.round((await row(p, id).boundingBox()).y);
    const before = await at("beta");
    await row(p, "alpha").click();
    await settle(p, 600);
    if ((await at("beta")) !== before) throw new Error(`b866: the list moved from ${before} to ${await at("beta")} under the pointer (the first session)`);
    await row(p, "beta").click();
    await settle(p, 600);
    if ((await at("beta")) !== before) throw new Error(`b866: the list moved under the pointer (the second session)`);
    await p.mouse.move(700, 400);
    await settle(p, 400);
    const listed = await p.locator("[data-testid='session-inbox'] .lc-row:visible").count();
    if (listed !== 2) throw new Error(`b866: ${listed} sessions listed once the pointer left`);
    // B911: the projects stand on the panel's floor, so the sessions above never push them
    if ((await at("beta")) !== before) throw new Error(`b866: the projects moved from ${before} to ${await at("beta")} once the pointer left`);
  },
});

// a pane that arrives never takes the keyboard out of a box he is typing in
await step("90-b866-keeps-his-box-dark", {
  theme: "dark",
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await box(p).click();
    await p.keyboard.type("half a ");
    // from outside the keyboard: the click's own focus change is what the row would do
    await row(p, "beta").evaluate((e) => e.click());
    await p.keyboard.type("sentence");
    await settle(p, 300);
    const first = await p.locator(".lc-grid > .lc-pane textarea.lc-input-text").first().inputValue();
    if (first !== "half a sentence") throw new Error(`b866: his box holds "${first}"`);
  },
});
