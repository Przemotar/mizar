// Gate states: B460 (seen in his shot 2026-11-05): two dollar amounts in a reply were drawn as a formula,
// the words between them losing their spaces. Beside them a real formula stays one.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const AMOUNTS = "About $36/h at this pace, so one hour stays under $40 in all.";
const FORMULA = "The slope here is $2x + 1$ on this line.";
const reply = (id, text) => ({ type: "assistant", message: { id, role: "assistant", model: "claude-fable-5", content: [{ type: "text", text }] } });
const convo = (text) => [
  { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["Read"], mcp_servers: [], plugins: [] },
  { type: "user", origin: { kind: "human" }, message: { role: "user", content: "What does it cost?" } },
  reply("b460", text),
];

for (const [theme, platform, width] of [["dark", "win", 1200], ["light", "mac", 760]]) {
  for (const [name, text, katex] of [["amounts", AMOUNTS, 0], ["formula", FORMULA, 1]]) {
    await step(`460-${name}-${platform}-${theme}`, {
      theme, platform, width,
      drive: async (p) => {
        await spawnAndStream(convo(text), sid)(p);
        await settle(p, 900);
        const g = await p.evaluate(() => ({
          katex: document.querySelectorAll(".katex").length,
          text: document.querySelector("[data-testid='transcript']")?.textContent ?? "",
        }));
        console.log(`    b460 ${name} ${platform}: ${g.katex}`);
        if (g.katex !== katex) throw new Error(`b460: ${g.katex} formulas in "${text}"`);
        if (!katex && !g.text.includes(AMOUNTS)) throw new Error("b460: the sentence lost its words");
      },
    });
  }
}
