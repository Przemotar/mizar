// Gate state: B463 (owner 2026-11-05: "show it like that in Mizar, and keep what we show today"). The
// frames below keep the measured shape of Claude Code's live row. While the row is a sentence, the pane
// shows it in the bright weight; the dot blinks, so every second frame reads nothing and the sentence
// holds; when the row is the counter, it stands beside the verb. B911: all of it is ONE status line - the
// sentence, the step under way, the time - of one height whatever it says; the command under Claude
// Code's row is in the tooltip of its arrow and opens on a click.
// Dark Windows wide, light Mac narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { emit, longConvo, statusLine } from "../helpers.mjs";

const RULE = "─".repeat(100);
const tail = (s) => ["", `✻ Gitifying… (${s}s · ↓ 5.2k tokens)`, "  ⎿  Tip: Run /help for help", "", RULE, "❯ ", RULE, "  ⏵⏵ bypass permissions on (shift+tab to cycle)"];
const sentence = (dot, s) => ["  Ran 1 shell command", "", `${dot} Concatenating the notes in order and checking the line counts`, "  ⎿  $ cat note0.txt note1.txt note2.txt > merged-notes.txt", ...tail(s)];
const counter = (s) => ["  Ran 1 shell command", "", `● Thinking for ${s}s, running 2 shell commands…`, "  ⎿  $ git status --short", ...tail(s)];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  await step(`463-live-sentence-${platform}-${theme}`, {
    theme, platform, width,
    actionGroups: "now", // as the app starts: the step under way is said by the status line alone
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await settle(p, 300);
      const draw = (rows) => p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
      await draw(sentence(" ", 40));
      await settle(p, 900);
      const dark = await statusLine(p, "b463 dot off");
      await draw(sentence("●", 41));
      await settle(p, 600);
      const lit = await statusLine(p, "b463 dot on");
      if (!/^Concatenating the notes/.test(dark.said ?? "")) throw new Error(`b463: the sentence: ${JSON.stringify(dark)}`);
      if (Number(dark.weight) <= 400) throw new Error("b463: a sentence reads like the counter");
      if (lit.said !== dark.said || lit.weight !== dark.weight) throw new Error(`b463: the sentence blinked: ${JSON.stringify(lit)}`);
      if (!/^\$ cat note0/.test(dark.whole ?? "")) throw new Error(`b463: the command under the sentence is not a click away: ${dark.whole}`);
      if (!/^\(4[01]s /.test(dark.time)) throw new Error(`b463: the line's time: ${dark.time}`);
      // B911: a step starts - it joins the sentence in the same line, and the line keeps its height
      await emit(p, sid, [{ type: "assistant", message: { id: "b463_text", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Now the notes." }] } }, { type: "assistant", message: { id: "b463_step", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "tu_b463", name: "Bash", input: { command: "cat note0.txt note1.txt note2.txt > merged-notes.txt" } }] } }], 0);
      await settle(p, 500);
      const both = await statusLine(p, "b463 with a step");
      if (both.said !== dark.said || !/cat note0\.txt/.test(both.step ?? "")) throw new Error(`b463: the sentence and the step are not in one line: ${JSON.stringify(both)}`);
      if (both.w.said < 80 || both.w.step < 80) throw new Error(`b463: the sentence or the step has no room: ${JSON.stringify(both.w)}`);
      if (both.h !== dark.h || lit.h !== dark.h) throw new Error(`b463: the line's height moves: ${[dark.h, lit.h, both.h]}`);
      // B510 (reports 2026-11-08-1351 / -1355): a plugin's pinned status line under the prompt shows in
      // the pane's footer row, shortened to fit, the model and the mode still in place.
      const withMod = sentence("●", 42);
      withMod.splice(withMod.length - 1, 0, "  ⚠ demo-plugin: run: task 5 of 25, fix the review notes of task 2, 0 min; review of task 4 running");
      await draw(withMod);
      await p.waitForSelector("[data-testid='statusline-mod']", { timeout: 6000 }).catch(() => {}); // a fixed wait failed once on a busy machine
      await settle(p, 300);
      const mod = await p.evaluate(() => {
        const el = document.querySelector("[data-testid='statusline-mod']");
        const bar = el?.closest(".lc-pane-status")?.getBoundingClientRect();
        const r = el?.getBoundingClientRect();
        const model = document.querySelector(".lc-pane-status .model-label")?.getBoundingClientRect();
        return el ? { text: el.textContent, inside: r.right <= bar.right + 0.5, modelShown: !!model && model.width > 0 && model.right <= bar.right + 0.5, rows: Math.round(bar.height) } : null;
      });
      console.log(`    b510 ${platform}: ${JSON.stringify(mod)}`);
      if (!mod || !/^⚠ demo-plugin: run: task 5 of 25/.test(mod.text)) throw new Error(`b510: no plugin status in the footer: ${JSON.stringify(mod)}`);
      if (!mod.inside || !mod.modelShown || mod.rows !== 22) throw new Error(`b510: the plugin status pushes the footer: ${JSON.stringify(mod)}`);
    },
  });
  // B466 (report 2026-11-07-0923): a sentence worded like the counter (a counter's first word, a digit)
  // blinked with the dot and the pane jumped with it. Every lit frame must leave the row and the view.
  await step(`466-live-sentence-worded-like-counter-${platform}-${theme}`, {
    theme, platform, width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await settle(p, 300);
      const worded = (dot, s) => ["  Ran 5 shell commands", "", `${dot} Reading § 1 the whole and § 5 the talk module and § 6`, "  ⎿  $ sed -n 21,32p notes.md", ...tail(s)];
      const draw = (rows) => p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
      await draw(worded(" ", 60));
      await settle(p, 900);
      const dark = await statusLine(p, "b466");
      const seen = [];
      for (let i = 0; i < 4; i++) {
        await draw(worded(i % 2 ? " " : "●", 61 + i));
        await settle(p, 500);
        seen.push(await statusLine(p, "b466"));
      }
      if (!/^Reading § 1/.test(dark.said ?? "") || Number(dark.weight) <= 400) throw new Error(`b466: the sentence: ${JSON.stringify(dark)}`);
      if (seen.some((g) => g.said !== dark.said || g.weight !== dark.weight || g.h !== dark.h)) throw new Error(`b466: the row blinked: ${JSON.stringify(seen)}`);
    },
  });
  // B470 (the maintainer's pick 2026-11-07, "a preview on click"): the command under the sentence opens on
  // a click of the line's arrow, shows every row Claude Code drew, stays open as frames pass, and the view
  // stays at the end around it. A new sentence closes it.
  await step(`470-live-detail-opens-${platform}-${theme}`, {
    theme, platform, width,
    drive: async (p) => {
      await spawnAndStream(longConvo("b470", sid), sid)(p);
      await settle(p, 600);
      const wrapped = (dot, s, name = "Checking the changed areas") => ["  Ran 1 shell command", "", `${dot} ${name}`, "  ⎿  $ cd /mock/alpha; sed -n 1,14p CHANGELOG.md | cut -c1-200; pnpm check 2>&1 | tail", "     -12 | cut -c1-170; ls shots | grep -E 'one|two' | head (29s · 15 lines)", "     (ctrl+b to run in background)", ...tail(s)];
      const draw = (rows) => p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
      const read = () => p.evaluate(() => {
        const row = document.querySelector("[data-testid='spinner-row']");
        const el = document.querySelector("[data-testid='live-work-detail']");
        const sc = document.querySelector("[data-testid='transcript']");
        const past = Math.round((row?.getBoundingClientRect().bottom ?? 0) - sc.getBoundingClientRect().bottom);
        return { open: document.querySelector("[data-testid='live-work-toggle']")?.getAttribute("aria-expanded") ?? null, text: el?.textContent ?? null, h: Math.round(row?.getBoundingClientRect().height ?? 0), past, gap: Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight) };
      });
      // B475: each step waits for its own result; fixed sleeps failed once under a loaded gate
      const until = async (ok) => {
        let g = await read();
        for (let i = 0; i < 40 && !ok(g); i++) {
          await settle(p, 100);
          g = await read();
        }
        return g;
      };
      await draw(wrapped(" ", 40));
      const closed = await until((g) => g?.open === "false");
      await p.locator("[data-testid='live-work-toggle']").first().click();
      const opened = await until((g) => g?.open === "true" && g.gap <= 4);
      await draw(wrapped("●", 41));
      await settle(p, 600);
      const held = await read();
      await draw(wrapped(" ", 42, "Reading the next file"));
      const next = await until((g) => g?.open === "false");
      console.log(`    b470 ${platform}: ${JSON.stringify({ closed, opened, held, next })}`);
      if (closed?.open !== "false" || closed.text !== null || closed.h > 24) throw new Error(`b470: closed: ${JSON.stringify(closed)}`);
      if (opened?.open !== "true" || !/head \(29s/.test(opened.text) || /ctrl\+b/.test(opened.text) || opened.h <= closed.h) throw new Error(`b470: opened: ${JSON.stringify(opened)}`);
      if (opened.gap > 4 || opened.past > 0) throw new Error(`b470: the open detail is below the view: ${JSON.stringify(opened)}`);
      if (held?.open !== "true") throw new Error(`b470: a frame closed it: ${JSON.stringify(held)}`);
      if (next?.open !== "false" || next.text !== null || next.h !== closed.h) throw new Error(`b470: a new sentence left it open: ${JSON.stringify(next)}`);
    },
  });
  await step(`463-live-counter-stays-${platform}-${theme}`, {
    theme, platform, width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await settle(p, 300);
      await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + counter(37).join("\r\n")]);
      await settle(p, 900);
      const g = await statusLine(p, "b463 counter");
      if (g.said !== null || g.beside !== "Thinking for 37s, running 2 shell commands" || !/^Gitifying…$/.test(g.verb ?? "")) throw new Error(`b463: the counter changed: ${JSON.stringify(g)}`);
    },
  });
}
