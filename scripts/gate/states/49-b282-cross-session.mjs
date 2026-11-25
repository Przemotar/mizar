// Gate state: B282 (owner 2026-10-22, in chat with a screenshot: "maybe cross-session messages should
// have custom rendering and show that it is a message sent from another session to this one?").
// Another Claude Code session's message arrives as a `queue-operation` enqueue and an `isMeta`
// `peer` user record, both holding a `<cross-session-message>` wrapper. Drawn as one card per
// message on the agent's side: "Message from session <name>", the mode badge, the body as Markdown,
// no raw tags, never his blue bubble - next to his own bubble and a reply. The second message has no
// name, so its head falls back to a short form of the channel address.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText, emit } from "../helpers.mjs";

// The address as Claude Code writes it on Windows (the value, after JSON decoding: `uds:\\.\pipe\…`).
const FROM_A = String.raw`uds:\\.\pipe\LOCAL\cc-msg-0123456789abcdef0123456789abcdef`;
const FROM_B = String.raw`uds:\\.\pipe\LOCAL\cc-msg-fedcba9876543210fedcba9876543210`;
const BODY_A =
  "New mail in your inbox: a **third task** for this run (a short market scan). Read it with the `inbox` / `read` tools and add it to your current run.";
const BODY_B = "Build is green on `main` - you can rebase now.";
const WRAP = (from, attrs, body) => `<cross-session-message from="${from}"${attrs}>\n${body}\n</cross-session-message>`;
const A = WRAP(FROM_A, ' from-name="alpha-ab" from-mode="bypass"', BODY_A);
const B = WRAP(FROM_B, ' from-mode="default"', BODY_B);
const peer = (from, name, mode, body, text) => ({
  type: "user",
  isMeta: true,
  origin: { kind: "peer", from, name, fromMode: mode, body },
  message: { role: "user", content: [{ type: "text", text: `Another Claude session sent a message:\n${text}` }] },
});

for (const [theme, platform, width] of [["dark", "mac", 1440], ["light", "mac", 900], ["dark", "win", 1440]]) {
  await step(`282-cross-session-message-${platform}-${theme}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await emit(p, sid, [
        // his own bubble, for contrast
        { type: "user", origin: { kind: "human" }, message: { role: "user", content: [{ type: "text", text: "Pick up the mail when it comes and keep going." }] } },
        { type: "queue-operation", operation: "enqueue", content: A, timestamp: new Date().toISOString() },
        peer(FROM_A, "alpha-ab", "bypass", BODY_A, A),
        { type: "assistant", message: { id: "b282-a", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "Read the mail - the market scan is added as the third task of this run." }] } },
        peer(FROM_B, undefined, "default", BODY_B, B),
      ]);
      await settle(p, 600);
      await mustSee(p, "[data-testid='cross-session-message']", "the cross-session message card");
      const g = await p.evaluate(() => {
        const rows = [...document.querySelectorAll("[data-testid='cross-session-message']")];
        return {
          count: rows.length,
          heads: rows.map((r) => r.querySelector("[data-testid='cross-session-message-sender']")?.textContent),
          modes: rows.map((r) => r.querySelector("[data-testid='cross-session-message-mode']")?.textContent ?? null),
          tags: document.body.innerText.includes("<cross-session-message"),
          address: document.body.innerText.includes("cc-msg-0123456789"),
          inBubble: rows.some((r) => !!r.closest(".lc-user-msg")),
          leftSide: rows.every((r) => {
            const pane = r.closest(".lc-pane")?.getBoundingClientRect();
            const b = r.getBoundingClientRect();
            return pane ? b.left - pane.left < pane.width / 3 : false;
          }),
          code: rows[0]?.querySelectorAll("code").length ?? 0,
        };
      });
      console.log(`    b282: ${JSON.stringify(g)}`);
      if (g.count !== 2) throw new Error(`b282: expected two cards (one per delivery), got ${g.count}`);
      if (g.heads[0] !== "Message from session alpha-ab" || g.heads[1] !== "Message from session cc-msg-fedcb…")
        throw new Error(`b282: the senders are not named: ${JSON.stringify(g.heads)}`);
      if (g.modes[0] !== "bypass" || g.modes[1] !== "default") throw new Error(`b282: mode badges: ${JSON.stringify(g.modes)}`);
      if (g.tags || g.address || g.inBubble || !g.leftSide || g.code < 2)
        throw new Error(`b282: drawn as his bubble, with raw tags or the address, or without Markdown: ${JSON.stringify(g)}`);
      await mustSeeText(p, "Build is green on", "the second message body");
    },
  });
}
