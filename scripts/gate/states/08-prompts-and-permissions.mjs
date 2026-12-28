// Gate states: system prompts, background rows, lists, plugin names, permission prompts, subagent questions, API retry.
// Run in this order by scripts/render-audit.mjs; each `step()` is one state.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid, convo, SUBAGENTS } from "../fixtures.mjs";
import { step, openLaunchOptions, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText, openRecent, dockOf, dockFits } from "../helpers.mjs";

// Owner request 2026-10-01: the system prompt chip lists the *.md files under
// prompts/system-prompts/** (newest version first, the list scrolls), each with an edit pencil,
// and offers "New system prompt…"; the editor writes one. Both themes, the light one narrow.
const SYS_PROMPTS = `window.__mockSystemPrompts = [
  ["v2.1.280", "custom-agent-base.md"], ["v2.1.280", "cchistory-format.md"], ["v2.1.138", "custom-claudemd-only.md"],
  ["v2.1.138", "custom-minimal.md"], ["v2.1.138", "original.md"], ["v2.1.112", "original.md"], ["v2.1.107", "custom.md"],
  ["v2.1.104", "custom.md"], ["v2.1.74", "custom.md"], ["v2.1.74", "original.md"], ["custom", "reviewer-strict.md"], ["", "ab-test-protocol.md"]
].map(([folder, name]) => ({ path: "C:/launcher/prompts/system-prompts/" + (folder ? folder + "/" : "") + name, name, folder, source: "checkout" }));
window.__mockSystemPromptText = "You are a careful reviewer. Read every diff line by line and say what breaks before you say what is nice.";
window.localStorage.setItem("cl.launchOptions.v1", JSON.stringify({ customSystemPrompt: true, customSystemPromptPath: "C:/launcher/prompts/system-prompts/v2.1.138/custom-minimal.md", customSystemPromptMode: "replace" }));`;

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`106-system-prompt-presets-menu-${theme}`, {
    theme,
    width,
    extraInit: `window.localStorage.setItem("cl-launch-options-open-v1", "true"); ${SYS_PROMPTS}`,
    drive: async (p) => {
      await openLaunchOptions(p);
      await p.locator("[aria-label='System prompt menu']").first().click();
      await settle(p, 500);
      const rows = await p.locator("[data-testid='csp-preset-row']").count();
      if (rows !== 12) throw new Error(`presets: expected the 12 files, got ${rows}`);
      const first = await p.locator("[data-testid='csp-preset-row']").first().innerText();
      if (!/custom-agent-base\.md/.test(first)) throw new Error(`presets: the newest version is not first: ${first}`);
      await mustSee(p, "[data-testid='csp-new-prompt']", "New system prompt…");
    },
  });
  await step(`107-system-prompt-editor-${theme}`, {
    theme,
    width,
    extraInit: `window.localStorage.setItem("cl-launch-options-open-v1", "true"); ${SYS_PROMPTS}`,
    drive: async (p) => {
      await openLaunchOptions(p);
      await p.locator("[aria-label='System prompt menu']").first().click();
      await settle(p, 400);
      await p.locator("[data-testid='csp-preset-edit']").nth(3).click();
      await settle(p, 500);
      await mustSee(p, "[data-testid='system-prompt-editor']", "the editor");
      const text = await p.locator("[data-testid='system-prompt-text']").inputValue();
      if (!text.startsWith("You are a careful reviewer")) throw new Error(`editor: the file's text did not load: ${text.slice(0, 40)}`);
    },
  });
}

// B49 (owner report 2026-10-02 14:33): `←` on an empty prompt moved the conversation to Claude Code's
// background as a new session; the pane said nothing, and a later resume ended with a bare
// `exit 1: ` and a control character. Now the pane says what happened (the backend's
// `session_continued` notice) and an ended resume names the refusal. Shown after a conversation,
// in a wide dark pane and a narrow light one.
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`108-b49-background-session-rows-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const notice = { type: "system", subtype: "session_continued", session_id: sid, continued_in: "977dd82a-20c8-40e1-a07e-5e97e8dd42fa" };
      await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(notice)]);
      await p.evaluate((s2) => window.__mockEmit("claude-stream:" + s2, {
        type: "end",
        exit_code: 1,
        tail: [
          "That session is running in the background (977dd82a). Run `claude attach 977dd82a` to",
          " open it, or `claude stop 977dd82a` first to resume it here. Add --fork-session to br",
          "anch off a copy instead.",
        ],
      }), sid);
      await settle(p, 900);
      const txt = await p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");
      if (!/moved this conversation to its background as session 977dd82a/.test(txt)) throw new Error("b49: the pane does not say the conversation moved");
      if (!/runs this session in its background \(job 977dd82a\)/.test(txt)) throw new Error("b49: the ended row does not name the background refusal");
      if (/anch off a copy instead/.test(txt)) throw new Error("b49: the ended row still quotes the wrapped last row");
    },
  });
}

// B48 (owner report 2026-10-02 14:18): a message that began with `/` by accident. Claude Code
// answers `Unknown command` and keeps the text; the pane now does the same - Claude Code's two rows,
// the bubble "unknown command - nothing ran" (B787: it reached Claude Code), no spinner, and the text
// back in the input box. Both themes.
const B48_TEXT = "/How does the fit stretch the image to the edges when I switch between two and three?";

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`110-b48-unknown-command-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.evaluate(([s2, text]) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", {
        detail: { sessionId: s2, text, msgId: "b48" },
      })), [sid, B48_TEXT]);
      await settle(p, 300);
      const emit = (ev) => p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(ev)]);
      await emit({ type: "system", subtype: "informational", level: "warning", content: "Unknown command: /How" });
      await emit({ type: "system", subtype: "informational", level: "warning", content: "Args from unknown skill: does the fit stretch the image to the edges when I switch between two and three?" });
      await settle(p, 700);
      await mustSee(p, "[data-testid='delivery-unknown-command']", "the bubble's not-sent label");
      const box = await p.locator(".lc-pane textarea").first().inputValue();
      if (box !== B48_TEXT) throw new Error(`b48: the input box does not hold the text: "${box.slice(0, 60)}"`);
      const txt = await p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");
      if (!/Unknown command: \/How/.test(txt)) throw new Error("b48: Claude Code's own row is gone");
      if (/esc to interrupt|running a long time/i.test(txt)) throw new Error("b48: the pane still shows a running turn");
    },
  });
}

// B51 (owner report 2026-10-02 23:49): a message that starts with `4.` is drawn as item 4 (it was
// 1), next to a reply whose list runs 1-3 and a later bubble. Both themes, the light one narrow.
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`111-b51-list-keeps-its-number-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        ...convo.slice(0, 1),
        { type: "assistant", message: { id: "b51-a", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Four ways on from here:\n\n1. Fix the connector's reject path.\n2. Re-run the stretch test.\n   2. at the old width\n   3. at the new width\n3. Compare the two frames.\n4. Do it now and open the previous frame's final.\n\n> The last run said:\n> frame 11 has no filter\n\nWhich first?" }] } },
        { type: "user", origin: { kind: "human" }, message: { role: "user", content: "4. Do it now. And open the previous frame's final - frame 11 looked like it had no filter." } },
        { type: "user", origin: { kind: "human" }, message: { role: "user", content: "Point 4, not 1." } },
      ], sid)(p);
      await settle(p, 800);
      const starts = await p.evaluate(() => [...document.querySelectorAll(".lc-pane ol")].map((ol) => ol.getAttribute("start")));
      if (!starts.includes("4")) throw new Error(`b51: no list starts at 4 (lists: ${JSON.stringify(starts)})`);
      // B520 (render corpus): a nested list starting at 2 is a list (it was glued into its parent's
      // line), and the quote keeps its two lines, as Claude Code draws them.
      if (!(await p.evaluate(() => !!document.querySelector(".lc-pane li > ol[start='2']")))) throw new Error("b520: the nested list starting at 2 is not a list");
      if (!(await p.evaluate(() => !!document.querySelector(".lc-pane blockquote br")))) throw new Error("b520: the quote lost its line break");
      // The taller reply moved his bubble under the resting pointer: its hover stamp, caught mid-fade,
      // read as low contrast. The pointer rests in the empty corner.
      await p.mouse.move(2, 890);
      await settle(p, 300);
    },
  });
}

// B53 (owner report 2026-10-05 06:32): the session hit the context limit. Claude Code 2.1.28x
// records `Prompt is too long` (no period, `isApiErrorMessage`); the pane says what Claude Code
// says, under the last tool rows. Both themes, the light one narrow. B622: his next try ends on a
// 529 (dark: Retry) or the usage limit (light: its reset, Resume at reset, Snooze until reset).
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`112-b53-context-limit-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        ...convo.slice(0, 6),
        { type: "assistant", isApiErrorMessage: true, error: "invalid_request", message: { id: "b53-e", role: "assistant", model: "<synthetic>", stop_reason: "stop_sequence", content: [{ type: "text", text: "Prompt is too long" }] } },
      ], sid)(p);
      // B622: then his shorter try (sent from the box) ends on an error a later try can fix (dark) / on
      // the usage limit (light)
      const B622_TRY = "Try again with only the summary of the release notes";
      await p.evaluate(([s2, text]) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s2, text, msgId: "b622-try" } })), [sid, B622_TRY]);
      await settle(p, 300);
      const emit = (ev) => p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(ev)]);
      await emit({ type: "user", message: { role: "user", content: B622_TRY } });
      await emit(theme === "dark"
          ? { type: "assistant", isApiErrorMessage: true, error: "server_error", apiErrorStatus: "529", message: { id: "b622-e", role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment." }] } }
          : { type: "assistant", isApiErrorMessage: true, error: "rate_limit", apiErrorStatus: "429", quotaLimits: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 2 * 3600, rateLimitType: "five_hour" }, message: { id: "b622-e", role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "You've hit your session limit · resets 6:10pm" }] } });
      await settle(p, 800);
      const txt = await p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");
      if (!/Context limit reached · \/compact or \/clear to continue/.test(txt)) throw new Error("b53: the context-limit message is not shown");
      if (/Prompt is too long/.test(txt)) throw new Error("b53: the bare 'Prompt is too long' is still drawn");
      // B622: actions only under the newest turn end; the context limit (final) has none
      const acts = await p.locator("[data-testid='api-error-actions']").count();
      if (acts !== 1) throw new Error(`b622: ${acts} action rows (one expected, under the newest error)`);
      if (theme === "dark") {
        await mustSee(p, "[data-testid='api-error-retry']", "Retry under the 529");
      } else {
        await mustSee(p, "[data-testid='api-error-resume']", "Resume at reset");
        await mustSee(p, "[data-testid='api-error-snooze']", "Snooze until reset");
        if (await p.locator("[data-testid='api-error-retry']").count()) throw new Error("b622: a usage limit offers Retry");
        const reset = await p.locator("[data-testid='api-error-reset']").innerText();
        if (!/^Session limit · resets .+\(in (1 h 59 min|2 h)\)$/.test(reset)) throw new Error(`b622: the reset line reads "${reset}"`);
      }
    },
  });
}

// B57 (owner report 2026-10-05 13:16): he typed `/setup`, Claude Code ran the plugin's
// `/plugin:setup` and recorded that name. The bubble says what ran, once. Both themes.
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`113-b57-plugin-command-name-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 1), sid)(p);
      await p.evaluate((s2) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", {
        detail: { sessionId: s2, text: "/setup", msgId: "b57" },
      })), sid);
      await settle(p, 300);
      const emit = (ev) => p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(ev)]);
      await emit({ type: "user", message: { role: "user", content: "<command-message>plugin:setup</command-message>\n<command-name>/plugin:setup</command-name>" } });
      await settle(p, 700);
      const bubbles = await p.evaluate(() => [...document.querySelectorAll(".lc-pane [data-testid='user-bubble'], .lc-pane .lc-user-bubble")].map((e) => e.textContent?.trim()));
      const txt = await p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");
      if (!txt.includes("/plugin:setup")) throw new Error(`b57: the bubble does not name the command that ran (bubbles ${JSON.stringify(bubbles)})`);
      if ((txt.match(/\/plugin:setup/g) ?? []).length !== 1) throw new Error("b57: the command shows more than once");
      if (/command-name/.test(txt)) throw new Error("b57: the raw invocation XML is drawn");
    },
  });
}

// B52 (owner reports 2026-10-03 00:06, 2026-10-05 06:57): the live reply without the STREAMING
// badge, and a tool summary row (`● Reading 1 file… (ctrl+o to expand)`, its bullet blinking) is
// not mirrored as a reply in any frame. Frame 1: a reply being printed; frames 2-3: the reply has
// landed and the next tool group runs, bullet on then off. Both themes.
const B52_REPLY = [
  "❯ Check the tidy tests, please.",
  "",
  "● First I look at the \x1b[1mtest file\x1b[22m and the two cases that failed yesterday.",
  "",
  "✻ Recombobulating… (12s · ↓ 0.4k tokens)",
  "",
  "─".repeat(80),
  "❯ ",
  "─".repeat(80),
];

const b52Tools = (bullet) => [
  "❯ Check the tidy tests, please.",
  "",
  "● First I look at the test file and the two cases that failed yesterday.",
  "",
  `${bullet} Reading 1 file… (ctrl+o to expand)`,
  "",
  "✻ Recombobulating… (14s · ↓ 0.5k tokens)",
  "",
  "─".repeat(80),
  "❯ ",
  "─".repeat(80),
];

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`114-b52-live-reply-no-badge-no-tool-rows-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await box.fill("Check the tidy tests, please.");
      await p.keyboard.press("Enter");
      await settle(p, 300);
      const paint = async (lines) => {
        for (let k = 0; k < 2; k++) {
          await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, lines.join("\r\n")]);
          await settle(p, 450);
        }
      };
      await paint(B52_REPLY);
      await p.waitForSelector("[data-testid='live-reply-fragment']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='live-reply-fragment']", "the reply being printed");
      if ((await p.locator("[data-testid='live-reply-marker']").count()) > 0) throw new Error("b52: the STREAMING badge is drawn");
      if (/streaming/i.test(await p.locator("[data-testid='live-reply-fragment']").innerText())) throw new Error("b52: the word STREAMING is drawn");
      // The reply lands in the transcript; the next tool group runs with its bullet blinking.
      const emit = (ev) => p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(ev)]);
      await emit({ type: "user", origin: { kind: "human" }, message: { role: "user", content: "Check the tidy tests, please." } });
      await emit({ type: "assistant", message: { id: "b52-a", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "First I look at the **test file** and the two cases that failed yesterday." }] } });
      // B62: the landed reply, collapsed to its one-liner, reads as text - no Markdown asterisks.
      const oneLiner = await p.locator("button[title*='intermediate message']").first().innerText({ timeout: 1500 }).catch(() => "");
      if (/\*\*/.test(oneLiner)) throw new Error(`b62: the collapsed one-liner shows Markdown: "${oneLiner}"`);
      for (const bullet of ["●", " ", "●"]) {
        await paint(b52Tools(bullet));
        const live = await p.locator("[data-testid='live-reply-fragment']").count();
        if (live > 0) {
          const t = await p.locator("[data-testid='live-reply-fragment']").innerText();
          throw new Error(`b52: a frame with the bullet "${bullet}" mirrors "${t.slice(0, 60)}"`);
        }
      }
    },
  });
}

// B55 (owner reports 2026-10-05 06:56, 10:47): Claude Code 2.1.289's dangerous-rm prompt, MEASURED
// live (bypass mode). The card shows who asks, the command in its mono block, the description,
// the reason and the auto-deny countdown - the 89x26 screen goes into the hidden terminal as drawn,
// the title row says a subagent asks. Both themes, the light one narrow.
const B55_SCREEN = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "permission-dangerous-rm-2.1.289.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n")
  .map((l) => (l === " Bash command" ? " Bash command · from the general-purpose agent" : l));

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`115-b55-permission-whole-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      for (let k = 0; k < 3; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + B55_SCREEN.join("\r\n")]);
        await settle(p, 700);
      }
      await p.waitForSelector("[data-testid='pty-auq-command']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-command']", "the command");
      const cmd = await p.locator("[data-testid='pty-auq-command']").innerText();
      if (cmd.trim() !== "rm -f /tmp_probe_b55.txt; echo done") throw new Error(`b55: the command box holds "${cmd.trim()}"`);
      await mustSee(p, "[data-testid='pty-auq-reason']", "the reason");
      await mustSee(p, "[data-testid='pty-auq-autodeny']", "the auto-deny countdown");
      await mustSeeText(p, "Remove file and echo done", "the description");
      await mustSeeText(p, "from the general-purpose agent", "who asks");
    },
  });
}

// B366 (report 2026-10-23-1826): Claude Code 2.1.310's dangerous-rm prompt, MEASURED live (89x30,
// bypass mode). The command rows carry a `│ ` gutter that the card printed as part of the command;
// with a command taller than the terminal the title scrolled off and the card lost the command, the
// reason and the countdown. Dark: the wrapped command, no gutter. Light, narrow: the tall one, the
// command cut at the top (…), the reason and the countdown kept.
const b366Screen = (name) => readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", name), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n");
for (const [theme, width, name] of [["dark", 1440, "permission-dangerous-rm-long-2.1.310.txt"], ["light", 900, "permission-dangerous-rm-tall-2.1.310.txt"]]) {
  await step(`366-b366-permission-gutter-and-cut-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      // B585 (23) + second review (A): the tall prompt's call is open in the transcript, but the
      // screen never showed its head - two commands can share the visible tail - so the card keeps
      // the screen: the command cut at the top (…), the head without a tool name.
      const b366Rows = Array.from({ length: 36 }, (_, k) => `x${k} = sum(range(${3 + 7 * k}))`);
      const b366Call = {
        type: "assistant",
        message: { id: "msg_b366", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "tu_b366", name: "Bash", input: { command: `S=/tmp_probe_b366_none; python -c "\n${b366Rows.join("\n")}\nprint('ok')\n" && rm -rf $S && echo done`, description: "Run the single probe command unchanged" } }] },
      };
      await spawnAndStream(theme === "light" ? [...convo.slice(0, 4), b366Call] : convo.slice(0, 4), sid)(p);
      const lines = b366Screen(name);
      for (let k = 0; k < 3; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + lines.join("\r\n")]);
        await settle(p, 700);
      }
      await p.waitForSelector("[data-testid='pty-auq-command']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-command']", "the command");
      const cmd = await p.locator("[data-testid='pty-auq-command']").innerText();
      console.log(`    b366 ${theme}: ${JSON.stringify(cmd.slice(0, 80))}`);
      if (/│/.test(cmd)) throw new Error("b366: the command box still carries the │ gutter");
      if (!/rm -rf \$S && echo done\s*$/.test(cmd)) throw new Error(`b366: the command's end is missing: ${cmd.slice(-60)}`);
      if (theme === "light") {
        const head = await p.locator("[data-testid='pty-auq-title']").textContent();
        if (head !== "Permission") throw new Error(`b585 second review (A): the cut prompt's head reads ${head}`);
        if (!cmd.startsWith("…")) throw new Error("b366: the cut command does not say it is cut");
      }
      const clock = await p.locator("[data-testid='pty-auq-autodeny']").textContent();
      if (!/^auto-deny \d+:\d\d$/.test(clock ?? "")) throw new Error(`b585 (23): the head's countdown reads ${clock}`);
      await mustSee(p, "[data-testid='pty-auq-reason']", "the reason");
      await mustSee(p, "[data-testid='pty-auq-autodeny']", "the auto-deny countdown");
      const opts = await p.evaluate(() => [...document.querySelectorAll("[data-testid='pty-auq-card'] [data-testid^='pty-auq-option']")].map((o) => o.textContent?.trim()));
      console.log(`    b366 ${theme} options: ${JSON.stringify(opts)}`);
    },
  });
}

// B70 (cc-update 2.1.291): three subagents ask at once; Claude Code's title row ends with `1 of 3`
// (MEASURED at 120 columns; the row's padding is cut here so it fits the hidden terminal, as Claude
// Code itself draws it at a narrower width). The card names the subagent and carries the count next
// to it, beside the fold button it can crowd. Both themes, the light one narrow.
const B70_SCREEN = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "permission-stacked-subagents-2.1.291.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n")
  .map((l) => l.replace(/^( Bash command · from the general-purpose agent)\s+(1 of 3)\s*$/, "$1      $2"))
  .map((l) => (/^[╌─]{20,}/.test(l) ? l.slice(0, 80) : l));

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`125-b70-permission-stack-count-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      for (let k = 0; k < 3; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + B70_SCREEN.join("\r\n")]);
        await settle(p, 700);
      }
      await p.waitForSelector("[data-testid='pty-auq-stack']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-stack']", "the stack count");
      const count = (await p.locator("[data-testid='pty-auq-stack']").innerText()).trim();
      if (!/^2 more permissions wait/.test(count)) throw new Error(`b70: the count reads "${count}"`);
      await mustSeeText(p, "from the general-purpose agent", "who asks");
      const title = `${await p.locator("[data-testid='pty-auq-title']").textContent()} · ${await p.locator("[data-testid='pty-auq-tag']").textContent()}`;
      if (title !== "Permission · Bash command") throw new Error(`b70: the title reads "${title}"`);
      // B236 (F40): the critic saw this card ghosted - a frame of its entry fade (the app reaches full
      // opacity). The shot waits for the card's animations to end, and the card must then be opaque.
      await p.waitForFunction(() => {
        const c = document.querySelector("[data-testid='pty-auq-card']");
        return c && c.getAnimations({ subtree: true }).every((a) => a.playState !== "running");
      }, null, { timeout: 4000 }).catch(() => {});
      const alpha = await p.evaluate(() => {
        let o = 1;
        for (let n = document.querySelector("[data-testid='pty-auq-card']"); n && n.nodeType === 1; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
        return o;
      });
      if (alpha < 0.99) throw new Error(`b236-f40: the active permission card stays ghosted (opacity ${alpha})`);
    },
  });
}

// B90 (cc-update 2.1.295): the plain Bash prompt now carries a "Tip: auto mode ..." row above the
// description and a fourth option, "Yes, and switch to auto mode · auto mode handles these prompts
// for you". The card shows the description without the tip and option 3 with its hint as its own
// line. MEASURED screen (probe, 120 columns); rule rows cut so they fit the hidden terminal.
const B90_SCREEN = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "permission-bash-2.1.295.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n")
  .map((l) => (/^[╌─]{20,}/.test(l) ? l.slice(0, 80) : l));

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`136-b90-permission-auto-mode-option-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      for (let k = 0; k < 3; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + B90_SCREEN.join("\r\n")]);
        await settle(p, 700);
      }
      await p.waitForSelector("[data-testid='pty-auq-command']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-command']", "the command");
      await mustSeeText(p, 'Write "probe" into probe-note.txt', "the description");
      const card = await p.locator("[data-testid='pty-auq-card']").first().innerText();
      if (/Tip: auto mode/.test(card)) throw new Error("b90: the auto-mode tip reached the card");
      const options = await p.locator("[data-testid='pty-auq-option']").allInnerTexts();
      console.log(`    b90 options: ${JSON.stringify(options)}`);
      if (options.length !== 4) throw new Error(`b90: expected 4 options, saw ${options.length}`);
      if (!/^\s*\S*\s*Yes, and switch to auto mode/m.test(options[2]) || / · auto mode handles/.test(options[2])) {
        throw new Error(`b90: option 3 still carries its hint in the label: ${options[2]}`);
      }
      if (!/auto mode handles these prompts for you/.test(options[2])) throw new Error("b90: option 3 lost its hint");
    },
  });
}

// B250 A1 / A2 (QA run on 2.1.303): the Bash prompt's footer is a bare `Esc to cancel`. The card is
// a permission card (title, command, description; no Tip, no "Chat about this", `No` without the
// footer as its description). The narrow light variant clicks a row the mock terminal never moves
// to: the stopped action's notice offers "Try again". Rule rows cut so they fit the hidden terminal.
const b250Screen = (name) =>
  readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", name), "utf8")
    .split("\n---\n")[1].replace(/\n$/, "").split("\n")
    .map((l) => (/^[╌─]{20,}/.test(l) ? l.slice(0, 80) : l));
const B250_BASH = b250Screen("permission-bash-2.1.303.txt");
const B250_EDIT = b250Screen("permission-edit-2.1.303.txt");

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`250-a1-bash-permission-2-1-303-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      for (let k = 0; k < 3; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + B250_BASH.join("\r\n")]);
        await settle(p, 700);
      }
      await p.waitForSelector("[data-testid='pty-auq-command']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-command']", "the command");
      const title = `${await p.locator("[data-testid='pty-auq-title']").textContent()} · ${await p.locator("[data-testid='pty-auq-tag']").textContent()}`;
      if (title !== "Permission · Bash command") throw new Error(`b250-a1: the title reads "${title}"`);
      await mustSeeText(p, 'Append "one" to note-b.txt', "the description");
      const card = await p.locator("[data-testid='pty-auq-card']").first().innerText();
      if (/Tip: auto mode|Chat about this|╌/.test(card)) throw new Error("b250-a1: the Tip, the exit row or a rule reached the card");
      const options = await p.locator("[data-testid='pty-auq-option']").allInnerTexts();
      if (options.length !== 4) throw new Error(`b250-a1: expected 4 options, saw ${options.length}`);
      if (/Esc to cancel/.test(options[3])) throw new Error("b250-a1: the footer is option 4's description");
      if (theme === "light") {
        // A2: the mock terminal never moves its caret, so the action stops - with a way forward.
        await p.locator("[data-testid='pty-auq-option']").nth(3).click();
        await p.waitForSelector("[data-testid='pty-auq-retry']", { timeout: 9000 }).catch(() => {});
        await mustSee(p, "[data-testid='pty-auq-retry']", "Try again on the stopped action");
      }
    },
  });
  // B250 A12: the Edit prompt's excerpt without CC's `╌` rules, its - / + rows in the diff colours.
  await step(`250-a12-edit-permission-excerpt-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      for (let k = 0; k < 3; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + B250_EDIT.join("\r\n")]);
        await settle(p, 700);
      }
      await p.waitForSelector("[data-testid='pty-auq-file']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-file']", "the file excerpt");
      const file = await p.locator("[data-testid='pty-auq-file']").innerText();
      if (/╌/.test(file)) throw new Error("b250-a12: a rule row is in the excerpt");
      await mustSee(p, "[data-testid='pty-auq-file'] [data-diff='del']", "the removed row");
      await mustSee(p, "[data-testid='pty-auq-file'] [data-diff='add']", "the added row");
    },
  });
}

// B105 (owner 2026-10-09, his screenshot): a table drawn with box-drawing characters in a reply.
// The bundled mono font has no box-drawing glyphs, so the frames fell back to another font: gaps in
// every vertical and a drifting right edge. The block now uses a monospace that has both, at its
// own line height: measured here, a frame glyph is exactly as wide as a letter in the font in use.
const B105_TABLE = [
  "┌──────────────────┬──────────────────────┬──────────────────────────────────┐",
  "│ Layout           │ Modules (24 slots)   │ What for                         │",
  "├──────────────────┼──────────────────────┼──────────────────────────────────┤",
  "│ A: writing desk  │ keys + dial +        │ notes, Claude Code, an editor,   │",
  "│ (default)        │ knobs + rollers      │ scrolling logs and timelines     │",
  "├──────────────────┼──────────────────────┼──────────────────────────────────┤",
  "│ B: audio mixer   │ keys + sliders +     │ app volume, playback, editing    │",
  "│                  │ dial                 │                                  │",
  "└──────────────────┴──────────────────────┴──────────────────────────────────┘",
].join("\n");

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`138-b105-box-table-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        ...convo.slice(0, 1),
        { type: "assistant", message: { id: "msg_b105", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Proposed layout:\n\n```text\n" + B105_TABLE + "\n```\n\nThe program detects which modules are connected." }] } },
      ], sid)(p);
      await mustSee(p, "pre[data-box-drawing='true']", "the box-drawn table block");
      const g = await p.evaluate(() => {
        const pre = document.querySelector("pre[data-box-drawing='true']");
        const cs = getComputedStyle(pre);
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.font = `${cs.fontSize} ${cs.fontFamily}`;
        return { family: cs.fontFamily, lineHeight: cs.lineHeight, white: cs.whiteSpace, frame: ctx.measureText("─").width, letter: ctx.measureText("M").width, bar: ctx.measureText("│").width };
      });
      console.log(`    b105: ${JSON.stringify(g)}`);
      if (g.white !== "pre") throw new Error("b105: the table block wraps");
      if (Math.abs(g.frame - g.letter) > 0.01 || Math.abs(g.bar - g.letter) > 0.01) throw new Error(`b105: a frame glyph is not one letter wide in the font in use: ${JSON.stringify(g)}`);
    },
  });
}

// B55 (owner report 2026-10-05 06:56): a subagent's permission prompt (MEASURED, 2.1.289) stays in
// the terminal while a turn result arrives - which clears a card with no question id. The prompt
// is still waiting, so the card is back within a second or two. Both themes.
const B55_SUB_SCREEN = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "permission-subagent-rm-2.1.289.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n");

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`117-b55-subagent-permission-stays-${theme}`, {
    theme,
    width,
    // B159: this state waits on the PTY screen's poll interval, which settle() does not track - fixed waits.
  drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      for (let k = 0; k < 3; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + B55_SUB_SCREEN.join("\r\n")]);
        await p.waitForTimeout(700);
      }
      await mustSee(p, "[data-testid='pty-auq-command']", "the subagent's prompt");
      // a turn result arrives while the prompt waits
      await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify({ type: "result", result: "", duration_ms: 1000, session_id: sid, usage: { input_tokens: 1, output_tokens: 1 } })]);
      await p.waitForTimeout(2600);
      await mustSee(p, "[data-testid='pty-auq-command']", "the prompt's card, back while it still waits");
      await mustSeeText(p, "from the general-purpose agent", "who asks");
    },
  });
}

// B58 (owner report 2026-10-05 16:07): a multi-select question of a two-question form with his own
// text typed into "Type something" (MEASURED, 2.1.289). The card shows the row ticked with his
// text, and Claude Code's `Next` row is not drawn as that row's description. Both themes.
const B58_SCREEN = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "auq-ms-next-typed-2.1.289.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n");

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`118-b58-own-text-next-row-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] },
      ], sid)(p);
      for (let k = 0; k < 3; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + B58_SCREEN.join("\r\n")]);
        await settle(p, 700);
      }
      await p.waitForSelector("[data-testid='pty-auq-option']", { timeout: 8000 }).catch(() => {});
      await mustSeeText(p, "Pick yourself", "his own text on its row");
      const rows = await p.locator("[data-testid='pty-auq-option']").allInnerTexts();
      const own = rows.find((r) => r.includes("Pick yourself")) ?? "";
      if (/\bNext\b/.test(own)) throw new Error(`b58: Claude Code's Next row is drawn as the description: ${JSON.stringify(own)}`);
    },
  });
}

// B64 (owner report 2026-10-05 20:22): a question card in a short pane with two helpers running. The
// panel steps aside while the question waits, so the card reaches the status bar; the bar stays. When
// the question is gone, the panel is back. Both themes. B911: with a message waiting, only that message
// stays under the question - no helper, nothing about them in the head, nothing to fold.
for (const [theme, width, height] of [["dark", 1440, 700], ["light", 1100, 640]]) {
  await step(`123-b64-subagents-yield-to-question-${theme}`, {
    theme,
    width,
    height,
    extraInit: SUBAGENTS,
    // B159: this state waits on the PTY screen's poll interval, which settle() does not track - fixed waits.
  drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const screen = async (rows) => {
        for (let k = 0; k < 3; k++) {
          await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
          await p.waitForTimeout(700);
        }
      };
      const ask = async (what) => {
        await screen(B58_SCREEN);
        await p.waitForSelector("[data-testid='pty-auq-option']", { timeout: 8000 }).catch(() => {});
        await mustSee(p, "[data-testid='pty-auq-option']", what);
      };
      const before = await dockFits(p, "b64 before");
      if (before.rows.length !== 2) throw new Error(`b64: the helpers before the question: ${JSON.stringify(before.rows)}`);
      await ask("the question card");
      const under = await dockOf(p);
      if (under.there) throw new Error(`b64: the panel still takes room under the question: ${JSON.stringify(under)}`);
      await mustSee(p, ".lc-pane-status", "the status bar, which stays");
      // The question goes away: the panel comes back.
      await screen(["● Done.", "", "❯ "]);
      await p.waitForTimeout(1500);
      const back = await dockFits(p, "b64 back");
      if (back.rows.length !== 2 || back.folded) throw new Error(`b64: the panel did not come back as it was after the question: ${JSON.stringify(back)}`);
      // a message parked, then the question again (the shot): of the panel only that message is left
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await box.fill("ask about the nightly run");
      await p.keyboard.press("Meta+Shift+Enter");
      await p.waitForTimeout(300);
      const both = await dockFits(p, "b64 with a message");
      if (both.sum !== "2 helpers work · 1 message waits" || both.rows.map((r) => r.is).join() !== "dock-helper,dock-helper,parked") throw new Error(`b64: the panel with a message: ${JSON.stringify(both)}`);
      await ask("the question card, for the shot");
      const only = await dockOf(p);
      console.log(`    b64 under the question: ${JSON.stringify(only)}`);
      if (!only.there || only.sum !== "1 message waits" || only.rows.map((r) => r.is).join() !== "parked") throw new Error(`b64: not only the waiting message under the question: ${JSON.stringify(only)}`);
      if (only.faults.length) throw new Error(`b64: the panel under the question: ${only.faults.join("; ")}`);
      if (!(await p.locator("[data-testid='dock-toggle']").isDisabled())) throw new Error("b64: the waiting message can be folded away under a question");
    },
  });
}

// B69 (cc-update 2.1.291): the record carrying a thinking block also carries `thinkingDurationMs`
// (Claude Code 2.1.287+); the fold says "Thought for 7 s" next to its label, as the terminal does,
// beside the preview it can crowd. Both themes, the light one narrow.
const b69Convo = convo.map((e, i) => (i === 1 ? { ...e, thinkingDurationMs: 6723 } : e));

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`124-b69-thinking-duration-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(b69Convo, sid)(p);
      if (!(await p.locator("[data-testid='thinking-duration']").count())) {
        const group = p.locator("[data-testid='nc-group'] button").first();
        if (await group.count()) await group.click();
        await settle(p, 500);
      }
      await mustSee(p, "[data-testid='thinking-duration']", "the thinking time on the fold");
      const label = (await p.locator("[data-testid='thinking-duration']").first().textContent())?.trim();
      if (label !== "Thought for 7 s") throw new Error(`b69: the fold says ${JSON.stringify(label)}, not "Thought for 7 s"`);
    },
  });
}

// B56 (owner report 2026-10-05 13:16): Claude Code retrying a failed API call draws
// `✻ API error · Retrying in 0s · attempt 2/7` in place of its spinner; the pane's spinner row
// carries it, in red, under the verb it had. Both themes, the light one narrow.
const b56Screen = (row) => ["❯ /plugin:setup", "", row, "", "─".repeat(80), "❯ ", "─".repeat(80)].join("\r\n");

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`116-b56-api-error-retry-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await box.fill("Set the project up, please.");
      await p.keyboard.press("Enter");
      await settle(p, 300);
      const paint = async (row) => {
        for (let k = 0; k < 2; k++) {
          await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, b56Screen(row)]);
          await settle(p, 450);
        }
      };
      await paint("✻ Forging… (27s · esc to interrupt)");
      await paint("✻ API error · Retrying in 0s · attempt 2/7");
      await p.waitForSelector("[data-testid='spinner-api-retry']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='spinner-api-retry']", "Claude Code's retry row");
      const t = await p.locator("[data-testid='spinner-api-retry']").innerText();
      if (!/attempt 2\/7/.test(t)) throw new Error(`b56: the retry row says "${t}"`);
    },
  });
}

// B49 + B50 (owner reports 2026-10-02): resuming a session Claude Code keeps in its background asks
// nothing (the spawn attaches), and the bar's `msg` age is known at once - it printed `?` until
// the first send. The resume list, the click, and the resumed pane's bar, both themes.
const B50_RESUME = `window.__mockResumables = [
  { uuid: "977dd82a-20c8-40e1-a07e-5e97e8dd42fa", mtime: Math.floor(Date.now()/1000) - 420, preview: "compare the three stacks", ai_title: "Star artefact diagnosis", cwd: "projects/alpha", sessionNumber: 3 },
];
window.__mockLiveness = { live: true, kind: "background", detail: "Claude Code runs this session in its background (job 977dd82a); resuming opens it here with \`claude attach\`, and its running work goes on.", pid: 50684, tmux_socket: null, tmux_session: null };
window.__mockResumeState = { last_turn_closed: true, last_entry_ts_ms: Date.now() - 60000, last_message_ts_ms: Date.now() - 7 * 60000, ctx_tokens: 330000, agent_reports: [], finished_tool_use_ids: [], effort: "medium", model: "claude-opus-5[1m]", agents: [] };`;

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`109-b50-resumed-msg-age-${theme}`, {
    theme,
    width,
    extraInit: B50_RESUME,
    drive: async (p) => {
      await openRecent(p);
      await p.locator("[data-testid='resume-row']").first().click({ force: true });
      await settle(p, 900);
      if ((await p.locator("[data-testid='recent-all-dialog']").count()) > 0) throw new Error("b50: the list stays over the session it opened");
      if ((await p.locator("[data-testid='resume-takeover-dialog']").count()) > 0) throw new Error("b49: a background session asked to be taken over");
      // B229: the msg field shows at every width (it no longer folds away in a narrow pane).
      if (!(await p.locator(".lc-pane-status .f-msg").first().isVisible())) throw new Error(`b50: the msg field is not visible in a ${width} px window`);
      const msg = (await p.locator(".lc-pane-status .f-msg").first().textContent() ?? "").replace(/\s+/g, " ");
      if (!/7m/.test(msg)) throw new Error(`b50: the resumed pane's msg age is not the last message's: "${msg}"`);
    },
  });
}
