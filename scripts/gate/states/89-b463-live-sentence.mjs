// Gate state: B463 (owner 2026-11-05: "show it like that in Mizar, and keep what we show today"). The
// frames below keep the measured shape of Claude Code's live row. While the row is a sentence, the pane
// shows it in the bright weight with its detail under it; the dot blinks, so every second frame reads
// nothing and the sentence holds; when the row is the counter, the quiet line of today comes back.
// Dark Windows wide, light Mac narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { longConvo } from "../helpers.mjs";

const RULE = "─".repeat(100);
const tail = (s) => ["", `✻ Gitifying… (${s}s · ↓ 5.2k tokens)`, "  ⎿  Tip: Run /help for help", "", RULE, "❯ ", RULE, "  ⏵⏵ bypass permissions on (shift+tab to cycle)"];
const sentence = (dot, s) => ["  Ran 1 shell command", "", `${dot} Concatenating the notes in order and checking the line counts`, "  ⎿  $ cat note0.txt note1.txt note2.txt > merged-notes.txt", ...tail(s)];
const counter = (s) => ["  Ran 1 shell command", "", `● Thinking for ${s}s, running 2 shell commands…`, "  ⎿  $ git status --short", ...tail(s)];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  await step(`463-live-sentence-${platform}-${theme}`, {
    theme, platform, width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await settle(p, 300);
      const draw = (rows) => p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
      const read = () => p.evaluate(() => {
        const el = document.querySelector("[data-testid='live-work']");
        const corner = document.querySelector("[data-testid='live-work-detail'] .lc-live-detail-corner");
        return el ? { text: el.textContent, weight: getComputedStyle(el).fontWeight, size: getComputedStyle(el).fontSize, under: el.nextElementSibling?.textContent ?? null, corner: corner ? getComputedStyle(corner, "::before").content : null } : null;
      });
      await draw(sentence(" ", 40));
      await settle(p, 900);
      const dark = await read();
      await draw(sentence("●", 41));
      await settle(p, 600);
      const lit = await read();
      console.log(`    b463 ${platform}: ${JSON.stringify({ dark, lit })}`);
      if (!/^Concatenating the notes/.test(dark?.text ?? "") || !/^\$ cat note0/.test(dark?.under ?? "")) throw new Error(`b463: the sentence: ${JSON.stringify(dark)}`);
      if (Number(dark.weight) <= 400) throw new Error("b463: a sentence reads like the counter");
      // B544 (the maintainer's pick A, 2026-11-19): Claude Code's corner before the line, not in its text
      if (dark.corner !== '"⎿"') throw new Error(`b544: no ⎿ before the sub-line: ${dark.corner}`);
      if (dark.size !== "13px") throw new Error(`b469: the sentence is not at the spinner's size: ${dark.size}`);
      if (lit?.text !== dark.text) throw new Error(`b463: the sentence blinked: ${JSON.stringify(lit)}`);
      // B499 (report 2026-11-09-0905): the row's dot sits in the spinner asterisk's column and its
      // words line up with the spinner's verb, as in Claude Code's gutter; the dot blinks.
      const cols = await p.evaluate(() => {
        const x = (sel) => { const e = document.querySelector(sel); return e ? Math.round(e.getBoundingClientRect().left) : null; };
        const dot = document.querySelector("[data-testid='live-work-dot']");
        return { dot: x("[data-testid='live-work-dot']"), star: x(".lc-spinner-asterisk"), words: x("[data-testid='live-work']"), verb: x(".lc-spinner-verb"), anim: dot ? getComputedStyle(dot).animationName : null };
      });
      if (cols.dot === null || Math.abs(cols.dot - cols.star) > 1 || Math.abs(cols.words - cols.verb) > 1) throw new Error(`b499: the live row is off the spinner's columns: ${JSON.stringify(cols)}`);
      if (cols.anim !== "lc-live-blink") throw new Error(`b499: the dot does not blink: ${JSON.stringify(cols)}`);
      // B510 (reports 2026-11-08-1351 / -1355): a plugin's pinned status line under the prompt shows in
      // the pane's footer row, shortened to fit, the model and the mode still in place.
      const withMod = sentence("●", 42);
      withMod.splice(withMod.length - 1, 0, "  ⚠ demo-plugin: run: task 5 of 25, fix the review notes of task 2, 0 min; review of task 4 running");
      await draw(withMod);
      await settle(p, 600);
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
      const read = () => p.evaluate(() => {
        const el = document.querySelector("[data-testid='live-work']");
        return el ? { text: el.textContent, weight: getComputedStyle(el).fontWeight } : null;
      });
      await draw(worded(" ", 60));
      await settle(p, 900);
      const dark = await read();
      const seen = [];
      for (let i = 0; i < 4; i++) {
        await draw(worded(i % 2 ? " " : "●", 61 + i));
        await settle(p, 500);
        seen.push(await read());
      }
      console.log(`    b466 ${platform}: ${JSON.stringify({ dark, seen })}`);
      if (!/^Reading § 1/.test(dark?.text ?? "") || Number(dark.weight) <= 400) throw new Error(`b466: the sentence: ${JSON.stringify(dark)}`);
      if (seen.some((g) => g?.text !== dark.text || g?.weight !== dark.weight)) throw new Error(`b466: the row blinked: ${JSON.stringify(seen)}`);
    },
  });
  // B470 (the maintainer's pick 2026-11-07, "a preview on click"): the line under the sentence opens on a click, shows
  // every row Claude Code drew, stays open as frames pass, and the view stays at the end around it.
  await step(`470-live-detail-opens-${platform}-${theme}`, {
    theme, platform, width,
    drive: async (p) => {
      await spawnAndStream(longConvo("b470", sid), sid)(p);
      await settle(p, 600);
      const wrapped = (dot, s, name = "Checking the changed areas") => ["  Ran 1 shell command", "", `${dot} ${name}`, "  ⎿  $ cd /mock/alpha; sed -n 1,14p CHANGELOG.md | cut -c1-200; pnpm check 2>&1 | tail", "     -12 | cut -c1-170; ls shots | grep -E 'one|two' | head (29s · 15 lines)", "     (ctrl+b to run in background)", ...tail(s)];
      const draw = (rows) => p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
      const read = () => p.evaluate(() => {
        const el = document.querySelector("[data-testid='live-work-detail']");
        const sc = document.querySelector("[data-testid='transcript']");
        return el ? { text: el.textContent, open: el.getAttribute("aria-expanded"), h: Math.round(el.getBoundingClientRect().height), gap: Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight) } : null;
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
      await p.locator("[data-testid='live-work-detail']").first().click();
      const opened = await until((g) => g?.open === "true" && g.gap <= 4);
      await draw(wrapped("●", 41));
      await settle(p, 600);
      const held = await read();
      await draw(wrapped(" ", 42, "Reading the next file"));
      const next = await until((g) => g?.open === "false");
      console.log(`    b470 ${platform}: ${JSON.stringify({ closed, opened, held, next })}`);
      if (closed?.open !== "false" || closed.h > 20) throw new Error(`b470: closed: ${JSON.stringify(closed)}`);
      if (opened?.open !== "true" || !/head \(29s/.test(opened.text) || /ctrl\+b/.test(opened.text) || opened.h <= closed.h) throw new Error(`b470: opened: ${JSON.stringify(opened)}`);
      if (opened.gap > 4) throw new Error(`b470: the open detail is below the view: ${opened.gap}`);
      if (held?.open !== "true") throw new Error(`b470: a frame closed it: ${JSON.stringify(held)}`);
      if (next?.open !== "false") throw new Error(`b470: a new sentence left it open: ${JSON.stringify(next)}`);
    },
  });
  await step(`463-live-counter-stays-${platform}-${theme}`, {
    theme, platform, width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await settle(p, 300);
      await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + counter(37).join("\r\n")]);
      await settle(p, 900);
      const g = await p.evaluate(() => {
        const el = document.querySelector("[data-testid='live-work']");
        return el ? { text: el.textContent, weight: getComputedStyle(el).fontWeight } : null;
      });
      console.log(`    b463 counter ${platform}: ${JSON.stringify(g)}`);
      if (g?.text !== "Thinking for 37s, running 2 shell commands" || Number(g.weight) > 400) throw new Error(`b463: the counter changed: ${JSON.stringify(g)}`);
    },
  });
}
