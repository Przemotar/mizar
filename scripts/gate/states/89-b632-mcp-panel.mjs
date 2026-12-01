// Gate states: B632 (T3 plan K12) - the MCP servers tab adds and removes through Claude Code's own
// `claude mcp add / get / remove` (mocked as the CLI answers on 2.1.332, mock names).
//  - 632-mcp-add-*: /mcp in alpha's composer, Add a server, an HTTP server with a header for the
//    shared project scope - the shot is the filled form above the list. Then Add server: the CLI is
//    given exactly the form's fields, its words show above the list, the list holds the new one.
//  - 632-mcp-remove-*: Remove on alpha - the inline question names the scope `claude mcp get` gave;
//    the shot is that question. Both themes; dark also at a narrow window, where nothing may scroll
//    sideways.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, dialogAtRest } from "../helpers.mjs";

const fail = (what, data) => {
  throw new Error(`b632: ${what}: ${JSON.stringify(data)}`);
};

const MCP = `window.__mockMcp = {
  servers: [
    { name: "alpha", url: "node ./alpha-server.js --root /mock/alpha", transport: null, status: "✘ Failed to connect — CONNECTION_CLOSED: Connection closed" },
    { name: "beta-docs", url: "https://mcp.example.invalid/v1/docs/mcp", transport: "HTTP", status: "✔ Connected" },
    { name: "gamma", url: "npx gamma-server", transport: null, status: "⏸ Pending approval (run \`claude\` to approve)" },
    { name: "claude.ai Notes", url: "https://notes.example.invalid/mcp", transport: null, status: "✔ Connected" },
  ],
  scopes: {
    alpha: { scope_label: "Local config (private to you in this project)", removable_scope: "local", error: null },
    "beta-docs": { scope_label: "User config (available in all your projects)", removable_scope: "user", error: null },
    gamma: { scope_label: "Project config (shared via .mcp.json)", removable_scope: "project", error: null },
  },
};`;

const openMcp = async (p) => {
  await spawnAndStream(convo, sid)(p);
  const box = p.locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await box.fill("/mcp");
  await settle(p, 200);
  await p.keyboard.press("Enter");
  await settle(p, 600);
  await mustSee(p, "[data-testid='cc-inspector']", "the Claude Code configuration dialog");
  await dialogAtRest(p);
  await mustSee(p, "[data-testid='mcp-server-row']", "the MCP server rows");
};

/** Nothing in the dialog's body is wider than the body (no sideways scroll at this width). */
const noSideways = (p) =>
  p.evaluate(() => {
    const b = document.querySelector("[data-testid='cc-inspector-body']");
    const wide = [...(b?.querySelectorAll("*") ?? [])]
      .filter((e) => e.getBoundingClientRect().right > b.getBoundingClientRect().right + 1 && e.getClientRects().length)
      .map((e) => e.getAttribute("data-testid") ?? e.className);
    return { overflow: b ? b.scrollWidth - b.clientWidth : -1, wide: wide.slice(0, 5) };
  });

for (const [theme, width] of [["dark", 1512], ["light", 1512], ["dark", 760]]) {
  const tag = `${theme}${width < 1000 ? "-narrow" : ""}`;
  await step(`632-mcp-add-${tag}`, {
    theme,
    width,
    height: 949,
    extraInit: MCP,
    drive: async (p) => {
      await openMcp(p);
      await p.locator("[data-testid='mcp-add-open']").click();
      await settle(p, 200);
      await p.locator("[data-testid='mcp-add-name']").fill("delta");
      await p.locator("[data-testid='mcp-add-type-http']").click();
      await p.locator("[data-testid='mcp-add-target']").fill("https://mcp.example.invalid/delta/mcp");
      await p.locator("[data-testid='mcp-add-extra']").fill("X-Api-Key: mock-key");
      await p.locator("[data-testid='mcp-add-scope-project']").click();
      await settle(p, 200);
      const s = await noSideways(p);
      if (s.overflow > 0 || s.wide.length) fail("the add form runs past the dialog", s);
      const ready = await p.locator("[data-testid='mcp-add-submit']").isEnabled();
      if (!ready) fail("Add server is not offered for a complete form", {});
      if (width < 1000) return; // the shot: the filled form at a narrow window
      // the round trip runs once per theme pair (dark); light is the shot of the filled form
      if (theme === "light") return;
      await p.locator("[data-testid='mcp-add-submit']").click();
      await p.waitForSelector("[data-testid='mcp-notice']", { timeout: 5000 }).catch(() => {});
      await settle(p, 400);
      const g = await p.evaluate(() => ({
        writes: window.__mcpWrites ?? [],
        notice: document.querySelector("[data-testid='mcp-notice']")?.textContent ?? null,
        names: [...document.querySelectorAll("[data-testid='mcp-server-row'] .lc-mcp-name")].map((n) => n.textContent),
        form: Boolean(document.querySelector("[data-testid='mcp-add-form']")),
      }));
      console.log(`    b632 add ${tag}: ${JSON.stringify(g)}`);
      const w = g.writes[0];
      if (g.writes.length !== 1 || w.cmd !== "add") fail("claude mcp add was not asked exactly once", g.writes);
      if (JSON.stringify(w.spec) !== JSON.stringify({ name: "delta", transport: "http", scope: "project", target: "https://mcp.example.invalid/delta/mcp", args: [], env: [], headers: ["X-Api-Key: mock-key"] })) fail("the CLI was not given the form's fields", w.spec);
      if (!/^Added http MCP server delta/.test(g.notice ?? "")) fail("Claude Code's words do not show", g.notice);
      if (!g.names.includes("delta") || g.form) fail("the list was not read again after the add", g);
    },
  });
  await step(`632-mcp-remove-${tag}`, {
    theme,
    width,
    height: 949,
    extraInit: MCP,
    drive: async (p) => {
      await openMcp(p);
      await p.locator("[data-testid='mcp-server-row']").first().locator("[data-testid='mcp-remove']").click();
      await mustSee(p, "[data-testid='mcp-remove-yes']", "the remove question");
      const g = await p.evaluate(() => {
        const c = document.querySelector("[data-testid='mcp-remove-confirm']");
        const row = c?.closest("[data-testid='mcp-server-row']")?.getBoundingClientRect();
        const btns = [...(c?.querySelectorAll("button") ?? [])].map((b) => b.getBoundingClientRect());
        return {
          text: c?.textContent ?? null,
          inside: Boolean(row) && btns.every((b) => b.right <= row.right + 1 && b.left >= row.left - 1),
          writes: window.__mcpWrites ?? [],
          pending: document.querySelectorAll("[data-testid='mcp-status'].is-pending").length,
        };
      });
      console.log(`    b632 remove ${tag}: ${JSON.stringify(g)}`);
      if (!/Remove alpha from Local config \(private to you in this project\)\?/.test(g.text ?? "")) fail("the question does not name the scope Claude Code gave", g.text);
      if (!g.inside) fail("the question's buttons leave the row", g);
      if (g.writes.length) fail("something was written before his yes", g.writes);
      if (g.pending !== 1) fail("the pending project server has no pending chip", g);
      const s = await noSideways(p);
      if (s.overflow > 0 || s.wide.length) fail("the remove question runs past the dialog", s);
    },
  });
}
