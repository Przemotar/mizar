// Gate states: motion, composer after a question, launch options, readme hero, survey, feedback, project menu.
// Run in this order by scripts/render-audit.mjs; each `step()` is one state.
import { sid, convo, SUBAGENTS, DOCK_VISIBLE, B14_BG_START, B129_RECENT } from "../fixtures.mjs";
import { step, spawnAgent, openLaunchOptions, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText, B61_REPO, emit, longConvo } from "../helpers.mjs";

// B103 (owner 2026-10-09, all eight approved): motion where state changes, nothing while reading.
// Each surface is caught DURING its motion (the computed animation), next to what it lives with:
// history that must stay still, a new reply that fades in, a tool row he opens, a code block's
// Copied morph, a menu, the side panel in and out, and the question card.
const animOf = (p, sel) => p.evaluate((s) => { const el = document.querySelector(s); return el ? getComputedStyle(el).animationName : null; }, sel);


for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`140-b103-motion-${theme}`, {
    theme,
    width,
    extraInit: B61_REPO(null),
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await settle(p, 800);
      const g = {};
      g.historyFades = await p.locator(".lc-msg-enter").count();
      // (2) a new reply arrives: on a PTY pane it is first the live fragment (B108), which fades in;
      // the landed row then takes its place without a second fade
      await p.evaluate(() => { window.__LC_E2E__ = true; });
      await p.evaluate((sessId) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: sessId, text: "show me the diff" } })), sid);
      await p.evaluate((sessId) => window.dispatchEvent(new CustomEvent("lc-probe-live-reply", { detail: { sessionId: sessId, text: "Done. The diff to commit:" } })), sid);
      await settle(p, 60);
      g.reply = await animOf(p, "[data-testid='live-reply-fragment']");
      await emit(p, sid, [{ type: "assistant", message: { id: "msg_b103", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Done. The diff to commit:\n\n```ts\nexport const motion = true;\n```" }] } }], 0);
      await settle(p, 60);
      g.landedFades = await p.locator(".lc-msg-enter").count();
      await settle(p, 900);
      // (8) the Copied confirmation
      // the OS clipboard needs a focused headless window; the morph is what is checked here
      await p.evaluate(() => { navigator.clipboard.writeText = async () => {}; });
      // a click on the element itself: with the turn still running the landed reply is a folded
      // intermediate message (its button hidden, B115) - the morph is what this checks, not the layout
      await p.locator("button[title='Copy code to clipboard']").last().evaluate((el) => el.click());
      await settle(p, 40);
      g.copied = await animOf(p, "button[data-copied] .lc-swap-in");
      // (7) a tool row he opens
      await p.locator(".lc-nc-act[aria-expanded='false']").first().click({ force: true });
      await settle(p, 40);
      g.reveal = await animOf(p, "[data-testid='reveal'].is-growing");
      await settle(p, 500);
      // (6) a menu (the pane's ... menu; every Radix menu shares the rule)
      await p.locator("button[aria-label='More actions']").first().click();
      await settle(p, 40);
      g.menu = await animOf(p, "[data-radix-menu-content]");
      await p.keyboard.press("Escape");
      await settle(p, 300);
      // (3) the side panel opens and closes
      await p.locator("[data-testid='statusline-branch']").first().click();
      await settle(p, 60);
      g.panelIn = await animOf(p, "[data-testid='side-stack']");
      await settle(p, 500);
      // a narrow pane shows the panel over the conversation: there its scrim is the way out
      if (await p.locator("[data-testid='side-stack-scrim']").count()) await p.locator("[data-testid='side-stack-scrim']").first().click({ position: { x: 20, y: 200 } });
      else await p.locator("[data-testid='statusline-branch']").first().click();
      await settle(p, 40);
      g.panelOut = await animOf(p, "[data-testid='side-stack'][data-leaving]");
      g.scrimOut = await animOf(p, "[data-testid='side-stack-scrim'].is-leaving");
      await settle(p, 500);
      g.panelGone = (await p.locator("[data-testid='side-stack']").count()) === 0;
      // (5) a working helper has its row in the bottom panel (its sweep went with B911)
      await emit(p, sid, [
        { type: "assistant", message: { id: "b103_agent", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "toolu_b103", name: "Agent", input: { subagent_type: "general-purpose", description: "Scan the test logs", run_in_background: true } }] } },
        { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_b103", content: "Async agent launched successfully" }] } },
      ]);
      await settle(p, 800);
      g.helper = await p.locator("[data-testid='dock-helper'] .name").first().innerText({ timeout: 2000 }).catch(() => null);
      // (1) the question card arrives
      await emit(p, sid, [{ type: "assistant", message: { id: "b103_q", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "tu_b103q", name: "AskUserQuestion", input: { questions: [{ question: "Commit the two files?", header: "Commit", multiSelect: false, options: [{ label: "Commit", description: "one commit, both files" }, { label: "Not yet", description: "keep them staged" }] }] } }] } }], 0);
      await settle(p, 60);
      g.card = await animOf(p, "[data-testid='pty-auq-card']");
      await settle(p, 600);
      console.log(`    b103: ${JSON.stringify(g)}`);
      const want = { historyFades: 0, reply: "lc-msg-in", landedFades: 0, copied: "lc-swap-in", reveal: "lc-reveal", menu: "lc-pop-in", panelIn: "lc-slide-in", panelOut: "lc-slide-out", panelGone: true, helper: "Scan the test logs", card: "lc-ask-in" };
      const off = Object.entries(want).filter(([k, v]) => g[k] !== v);
      if (off.length) throw new Error(`b103: ${off.map(([k, v]) => `${k}=${g[k]} (want ${v})`).join(", ")}`);
    },
  });
}

// B103 (4): minimizing sends a ghost of the pane into its dock chip - caught mid-flight, two panes.
await step("140b-b103-dock-flight-dark", {
  width: 1440,
  extraInit: DOCK_VISIBLE,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await p.keyboard.press("Control+Shift+T");
    await settle(p, 600);
    await p.locator(".lc-grid > .lc-pane:not([data-minimized]) [data-testid='pane-minimize']").first().click({ force: true });
    await settle(p, 90);
    const g = await p.evaluate(() => {
      const ghost = document.querySelector("[data-testid='dock-ghost']");
      return { ghost: Boolean(ghost), anims: ghost ? ghost.getAnimations().length : 0, chip: Boolean(document.querySelector("[data-testid='dock-chip']")) };
    });
    await settle(p, 800);
    const left = await p.locator("[data-testid='dock-ghost']").count();
    console.log(`    b103 dock: ${JSON.stringify({ ...g, left })}`);
    if (!g.ghost || g.anims < 1 || !g.chip) throw new Error(`b103: no flight into the dock: ${JSON.stringify(g)}`);
    if (left !== 0) throw new Error("b103: the ghost stayed behind after its flight");
  },
});

// B103 with Settings > Motion: Off - every one of these is instant: no ghost, the panel goes at once,
// and a new reply's enter has no length.
await step("140c-b103-motion-off-dark", {
  width: 1440,
  extraInit: `window.localStorage.setItem("cl-motion-v1", "off");` + B61_REPO(null),
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await emit(p, sid, [{ type: "assistant", message: { id: "msg_off", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "A reply with motion off." }] } }], 0);
    await settle(p, 60);
    const replyDur = await p.evaluate(() => { const el = document.querySelector(".lc-msg-enter"); return el ? parseFloat(getComputedStyle(el).animationDuration) : 0; });
    await p.locator("[data-testid='statusline-branch']").first().click();
    await settle(p, 400);
    await p.locator("[data-testid='statusline-branch']").first().click();
    await settle(p, 40);
    const panelLeft = await p.locator("[data-testid='side-stack']").count();
    await p.keyboard.press("Control+Shift+T");
    await settle(p, 600);
    await p.locator(".lc-grid > .lc-pane:not([data-minimized]) [data-testid='pane-minimize']").first().click({ force: true });
    await settle(p, 90);
    const ghost = await p.locator("[data-testid='dock-ghost']").count();
    console.log(`    b103 off: ${JSON.stringify({ replyDur, panelLeft, ghost })}`);
    if (replyDur > 0.001 || panelLeft !== 0 || ghost !== 0) throw new Error(`b103: motion with Motion Off: ${JSON.stringify({ replyDur, panelLeft, ghost })}`);
  },
});

// B106 (owner 2026-10-09, his 5-pane screenshot): the row handle's hover line ran across the tall
// left pane. Five panes in his ~2000 px window: the row handle starts right of the full-height pane,
// hovered so the line shows where it is drawn.
await step("141-b106-row-handle-extent-dark-2048", {
  width: 2048,
  height: 1112,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    for (let i = 0; i < 4; i++) {
      await p.keyboard.press("Control+Shift+T");
      await settle(p, 400);
    }
    await settle(p, 600);
    const g = await p.evaluate(() => {
      const grid = document.querySelector(".lc-grid").getBoundingClientRect();
      const h = document.querySelector(".lc-splitter-h");
      const tall = document.querySelector(".lc-grid > .lc-pane[data-span-rows='2']")?.getBoundingClientRect();
      const r = h?.getBoundingClientRect();
      return { panes: document.querySelectorAll(".lc-grid > .lc-pane").length, handleLeft: r ? Math.round(r.left - grid.left) : null, tallRight: tall ? Math.round(tall.right - grid.left) : null, handleY: r ? r.top + r.height / 2 : 0, handleX: r ? r.left + r.width / 2 : 0 };
    });
    console.log(`    b106: ${JSON.stringify(g)}`);
    if (g.panes !== 5 || g.tallRight === null) throw new Error(`b106: expected 5 panes with one full-height: ${JSON.stringify(g)}`);
    if (g.handleLeft === null || g.handleLeft < g.tallRight - 8) throw new Error(`b106: the row handle starts over the full-height pane: ${JSON.stringify(g)}`);
    await p.mouse.move(g.handleX, g.handleY);
    await settle(p, 300);
  },
});

// B107 (owner 2026-10-09, screenshot): text typed, a question card comes and goes - the input box
// must come back as tall as its text, not one line with the message scrolled inside it.
await step("142-b107-composer-after-question-dark", {
  width: 1440,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 1), sid)(p);
    const box = p.locator("textarea").first();
    await box.fill("one line\ntwo lines\nthree lines\nfour lines\nfive lines");
    await settle(p, 200);
    const before = await box.evaluate((el) => el.getBoundingClientRect().height);
    await emit(p, sid, [{ type: "assistant", message: { id: "b107_q", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "tu_b107", name: "AskUserQuestion", input: { questions: [{ question: "Go on?", header: "Go", multiSelect: false, options: [{ label: "Yes", description: "go on" }, { label: "No", description: "stop" }] }] } }] } }]);
    await settle(p, 500);
    // B911: what he writes stays where it is under a question, at its height
    await mustSee(p, "[data-testid='pty-auq-card']", "the question card");
    const under = await p.locator("textarea").first().evaluate((el) => ({ h: el.getBoundingClientRect().height, v: el.value.split("\n").length }));
    if (under.v !== 5 || Math.abs(under.h - before) > 2) throw new Error(`b107: the question took the box or its text away: ${JSON.stringify({ before, ...under })}`);
    await emit(p, sid, [{ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b107", content: "User has answered your questions: \"Go on?\"=\"Yes\"." }] } }]);
    await settle(p, 800);
    await mustSee(p, "textarea", "the input box, back");
    const after = await p.locator("textarea").first().evaluate((el) => ({ h: el.getBoundingClientRect().height, sh: el.scrollHeight, v: el.value.split("\n").length }));
    console.log(`    b107: ${JSON.stringify({ before, ...after })}`);
    if (after.v !== 5) throw new Error("b107: the typed text did not survive the card");
    if (after.h < before - 2 || after.sh > after.h + 2) throw new Error(`b107: the box came back shorter than its text: ${JSON.stringify({ before, ...after })}`);
  },
});

// B112 (owner 2026-10-09: "the first 5 minutes - do all you described"; "do as you recommend"):
// the first-run page with NO project, as a stranger meets it - the maintainer's pick of three variants "Steps"
// (2026-10-12): the page says the three steps, no welcome dialog over it. His width, and narrow light.
const B627_FOLDERS = `window.__mockRecentFolders = [
  { path: "/mock/projects/alpha", sessions: 14, last_ms: Date.now() - 2 * 3600e3 },
  { path: "/mock/projects/beta-service-with-a-long-folder-name", sessions: 3, last_ms: Date.now() - 26 * 3600e3 },
  { path: "/mock/projects/gamma", sessions: 1, last_ms: Date.now() - 4 * 86400e3 },
  { path: "/opt/work/delta", sessions: 2, last_ms: Date.now() - 20 * 86400e3 },
];`;
for (const [theme, width] of [["dark", 2048], ["light", 900]]) {
  await step(`144-b112-first-run-steps-${theme}-${width}`, {
    theme,
    width,
    height: width > 1500 ? 1112 : 900,
    // B627: his width meets the folders Claude Code worked in recently; the narrow one has none
    extraInit: `window.__mockAgents = [];` + (width > 1500 ? B627_FOLDERS : ""),
    drive: async (p) => {
      await settle(p, 600);
      await mustSee(p, "[data-testid='empty-add-project']", "the way to add a first project");
      await mustSee(p, "[data-testid='first-run-steps']", "the three steps");
      if (width > 1500) {
        const rows = await p.locator("[data-testid='first-run-folder-row']").count();
        const label = (await p.locator("[data-testid='first-run-add-checked']").textContent()) ?? "";
        if (rows !== 4 || label !== "Add 2 projects") throw new Error(`b627: ${rows} folder rows, button "${label}"`);
      } else if ((await p.locator("[data-testid='first-run-folders']").count()) > 0) {
        throw new Error("b627: folders offered with none found");
      }
      if ((await p.getByText("Welcome to Mizar").count()) > 0) throw new Error("b112: the welcome dialog opened over the steps page");
      // B236 (F4): with no projects the sidebar's footer still sits at the bottom of the window
      const foot = await p.evaluate(() => { const f = document.querySelector(".lc-foot"); const b = f?.getBoundingClientRect(); return b && b.width > 0 ? Math.round(innerHeight - b.bottom) : null; });
      if (foot === null && width > 1200) throw new Error("b236-f4: no sidebar footer");
      if (foot !== null && Math.abs(foot) > 2) throw new Error(`b236-f4: the sidebar footer floats ${foot} px above the bottom`);
    },
  });
}

// B112, the maintainer's pick "Folded" (2026-10-12): the launch options are one plain summary line that opens to
// his short chips (one line, inside the sidebar) and folds back; the open state is remembered.
for (const [state, theme] of [["folded", "dark"], ["open", "dark"], ["open", "light"]]) {
  await step(`145-b112-launch-options-${state}-${theme}`, {
    theme,
    width: 1440,
    extraInit: state === "open" ? `window.localStorage.setItem("cl-launch-options-open-v1", "true");` : "",
    drive: async (p) => {
      await settle(p, 500);
      await openLaunchOptions(p);
      if (state === "folded") {
        await mustSee(p, "[data-testid='launch-chips-folded']", "the folded launch options");
        const h = await p.locator("[data-testid='launch-chips-folded']").evaluate((el) => el.getBoundingClientRect().height);
        if (h > 30) throw new Error(`b112: the folded line takes ${h}px`);
        return;
      }
      await mustSee(p, "[data-testid='dsp-chip']", "the permissions option");
      const g = await p.evaluate(() => {
        const chips = ["dsp-chip", "csp-chip", "worktree-chip"].map((t) => document.querySelector(`[data-testid='${t}']`));
        const side = document.querySelector("[data-testid='launch-chips']").getBoundingClientRect();
        return { text: chips.map((c) => c.textContent), right: Math.max(...chips.map((c) => c.getBoundingClientRect().right)), sideRight: side.right, rows: chips.map((c) => c.getBoundingClientRect().top).sort((a, b) => a - b).filter((t, i, a) => i === 0 || t - a[i - 1] > 6).length };
      });
      const widths = await p.evaluate(() => ["dsp-chip", "csp-chip", "worktree-chip"].map((t) => Math.round(document.querySelector(`[data-testid='${t}']`).closest("[data-testid='launch-chips'] > *")?.getBoundingClientRect().width ?? 0)).concat([Math.round(document.querySelector("[data-testid='launch-chips']").getBoundingClientRect().width)]));
      console.log(`    b112 chips open: ${JSON.stringify(g)} widths ${JSON.stringify(widths)}`);
      if (g.right > g.sideRight + 1) throw new Error(`b112: a chip runs out of the sidebar: ${JSON.stringify(g)}`);
      if (g.rows !== 1) throw new Error("b112: the opened chips are not one line (his B20 / T1877 pick)");
    },
  });
}

// B113's README hero (147-readme-hero) moved to 88-readme-shots.mjs with the other README pictures (B442).

// B118 (owner report 2026-10-12 00:19): a subagent's SendMessage to the main session arrives as a
// `queue-operation` enqueue holding an `<agent-message from="…">` envelope. It is drawn on the
// agent's side with the sender named - not his blue bubble, no raw tags - next to his own bubble
// and a reply, in a narrow pane and a wide one.
const B118_BODY = "Commit id correction: the restoring commit is 5d06045, not 0ea8b97. HEAD builds.";

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`148-b118-agent-message-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await emit(p, sid, [
        { type: "queue-operation", operation: "enqueue", content: `<agent-message from="a1437a00d608c6824">\n${B118_BODY}\n</agent-message>` },
        { type: "assistant", message: { id: "b118-a", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "Noted - the registration is back in HEAD, so nothing to redo." }] } },
      ]);
      await settle(p, 600);
      await mustSee(p, "[data-testid='agent-message']", "the subagent's message row");
      const g = await p.evaluate(() => {
        const row = document.querySelector("[data-testid='agent-message']");
        const pane = row?.closest(".lc-pane")?.getBoundingClientRect();
        const r = row?.getBoundingClientRect();
        return {
          head: document.querySelector("[data-testid='agent-message-head']")?.textContent,
          tags: document.body.innerText.includes("<agent-message"),
          inBubble: !!row?.closest(".lc-user-msg"),
          leftSide: r && pane ? r.left - pane.left < pane.width / 3 : null,
        };
      });
      console.log(`    b118: ${JSON.stringify(g)}`);
      if (g.head !== "Message from helper a1437a00") throw new Error(`b118: the sender is not named: ${g.head}`);
      if (g.tags || g.inBubble || !g.leftSide) throw new Error(`b118: drawn as his bubble or with raw tags: ${JSON.stringify(g)}`);
      await mustSeeText(p, B118_BODY.slice(0, 40), "the message body");
    },
  });
}

// B125 (owner report 2026-10-12 09:34): Claude Code's one-key rating under a running turn. A row
// above the composer, next to the subagents panel it can collide with; a click sends that one key.
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`149-b125-session-survey-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.evaluate(() => { window.__LC_E2E__ = true; });
      await p.evaluate((sessId) => window.dispatchEvent(new CustomEvent("lc-probe-survey", { detail: { sessionId: sessId, survey: {
        question: "How is Claude doing this session? (optional)",
        choices: [{ key: "1", label: "Bad" }, { key: "2", label: "Fine" }, { key: "3", label: "Good" }, { key: "0", label: "Dismiss" }],
      } } })), sid);
      await settle(p, 400);
      await mustSee(p, "[data-testid='session-survey']", "the rating row");
      const g = await p.evaluate(() => {
        const row = document.querySelector("[data-testid='session-survey']")?.getBoundingClientRect();
        const box = document.querySelector(".lc-pane textarea, .lc-pane [contenteditable='true']")?.getBoundingClientRect();
        return { rowBottom: row?.bottom, composerTop: box?.top, buttons: document.querySelectorAll("[data-testid='session-survey'] button").length };
      });
      console.log(`    b125: ${JSON.stringify(g)}`);
      if (g.buttons !== 4) throw new Error(`b125: ${g.buttons} buttons, want 4`);
      if (g.composerTop != null && g.rowBottom > g.composerTop) throw new Error(`b125: the row overlaps the composer: ${JSON.stringify(g)}`);
      await p.locator("[data-testid='session-survey-3']").click();
      const sent = await p.evaluate(() => window.__sentKeys ?? []);
      if (JSON.stringify(sent) !== JSON.stringify(["3"])) throw new Error(`b125: Good sent ${JSON.stringify(sent)}, want ["3"]`);
    },
  });
}

// B794 (cc-update 2.1.334): the transcript-share question - Yes is `y`, then a Tab of its own (Claude Code
// takes that Tab only as a keypress by itself); No and Don't ask again are one key each.
await step("149-b794-share-question-dark", {
  theme: "dark",
  width: 1200,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await p.evaluate(() => { window.__LC_E2E__ = true; });
    await p.evaluate((sessId) => window.dispatchEvent(new CustomEvent("lc-probe-survey", { detail: { sessionId: sessId, survey: {
      question: "Can Anthropic look at your session transcript to help us improve Claude Code?",
      choices: [{ key: "y", label: "Yes", keys: ["y", "\t"] }, { key: "n", label: "No" }, { key: "d", label: "Don't ask again" }],
    } } })), sid);
    await settle(p, 400);
    await mustSee(p, "[data-testid='session-survey']", "the share question");
    await p.locator("[data-testid='session-survey-y']").click();
    await settle(p, 400);
    const sent = await p.evaluate(() => window.__sentKeys ?? []);
    if (JSON.stringify(sent) !== JSON.stringify(["y", "\t"])) throw new Error(`b794: Yes sent ${JSON.stringify(sent)}, want ["y","\\t"] as two writes`);
  },
});

// B117 (owner report 2026-10-12 00:00: "we have no UI for feedback"): Claude Code 2.1.296's
// `/feedback` as a card in the composer's place - the drafts picker (dark 1440) and a draft's review
// (light 900). Neutral drafts. Send is the review's Enter and nothing else; a discard asks twice.
const B117_DRAFTS = {
  kind: "drafts",
  note: "Drafts live only on this machine and are never sent without you. Unsent drafts expire after 30 days.",
  rows: [
    { pos: 0, label: "Pane title flickers when a subagent finishes", meta: "idea · 19m", group: "This session", selected: true, isNew: false },
    { pos: 1, label: "Release script kept going after a refused commit…", meta: "bug · 12d · C:\\work\\alpha", group: "Other sessions", selected: false, isNew: false },
    { pos: 2, label: "Write new feedback", meta: "", group: "Other sessions", selected: false, isNew: true },
  ],
};

const B117_REVIEW = {
  kind: "review",
  sendSelected: true,
  fields: [
    { name: "Type", value: "bug" },
    { name: "Title", value: "Release script kept going after a refused commit" },
    { name: "Area", value: "" },
    { name: "Failure mode", value: "stopping short" },
    { name: "Task", value: "shell" },
    { name: "Send transcript", value: "yes · sends this conversation to Anthropic from C:\\work\\alpha" },
  ],
  details: "- What happened: the chained script ran the tag step after the commit hook refused.\n- Repro: a commit hook that fails, then `a; b; c`.",
  notes: [
    "Environment info (win32 x64, v2.1.296, claude-opus-5-5, effort high) and 3 API request ids are always attached.",
    "We may use these reports to debug related issues and improve Claude Code. Turn off Claude-drafted feedback anytime in /config.",
  ],
};

for (const [theme, width, screen] of [["dark", 1440, B117_DRAFTS], ["light", 900, B117_REVIEW]]) {
  await step(`150-b117-feedback-${screen.kind}-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.evaluate(() => { window.__LC_E2E__ = true; });
      await p.evaluate(([sessId, s]) => window.dispatchEvent(new CustomEvent("lc-probe-feedback-tui", { detail: { sessionId: sessId, screen: s } })), [sid, screen]);
      await settle(p, 500);
      await mustSee(p, "[data-testid='feedback-tui-card']", "the /feedback card");
      if (screen.kind === "drafts") {
        if ((await p.locator("[data-testid='feedback-tui-row']").count()) !== 3) throw new Error("b117: the drafts picker does not list 3 rows");
        // the second draft: one row down from the caret, then Enter (two writes)
        await p.locator("[data-testid='feedback-tui-row']").nth(1).click();
        await p.locator("[data-testid='feedback-tui-discard-row']").first().click();
        await settle(p, 400);
        const sent = await p.evaluate(() => window.__sentKeys ?? []);
        if (JSON.stringify(sent) !== JSON.stringify(["\u001b[B", "\r"])) throw new Error(`b117: open sent ${JSON.stringify(sent)}; one Discard click must send nothing`);
      } else {
        await p.locator("[data-testid='feedback-tui-send']").click();
        await settle(p, 200);
        const sent = await p.evaluate(() => window.__sentKeys ?? []);
        if (JSON.stringify(sent) !== JSON.stringify(["\r"])) throw new Error(`b117: Send sent ${JSON.stringify(sent)}`);
        await mustSeeText(p, "Release script kept going after a refused commit", "the draft's title");
        // B236 F8 (owner 2026-10-19): a commit button drawn inside a pane is the neutral primary;
        // honey stays in floating dialogs. B585 (13): exactly one such button (Send to Anthropic), no
        // honey. (The pointer leaves the button it just clicked, so the hover fill is not what is read.)
        await p.mouse.move(1, 1);
        await settle(p, 200);
        const commit = await p.evaluate(() => {
          const s = document.createElement("span");
          s.style.color = "var(--fg-primary)";
          document.querySelector("[data-testid='feedback-tui-card']")?.appendChild(s);
          const primary = getComputedStyle(s).color;
          s.remove();
          return [...document.querySelectorAll("[data-testid='feedback-tui-card'] .lc-ask-btn")].map((b) => ({ text: b.textContent, bg: getComputedStyle(b).backgroundColor, img: getComputedStyle(b).backgroundImage, primary }));
        });
        const neutral = commit.filter((c) => c.bg === c.primary && c.img === "none");
        if (neutral.length !== 1 || !/Send to Anthropic/.test(neutral[0].text) || commit.some((c) => /gradient/.test(c.img))) throw new Error(`b585-13: the card's commit buttons: ${JSON.stringify(commit)}`);
      }
    },
  });
}

// B149 (owner reports 2026-10-13 11:34 + 11:35): the /feedback screens after Continue - how much
// history (dark, his Mac width), the summary to submit (light, narrow), the thank-you screen (dark).
// Each button is the key Claude Code names in its own footer.
const B149_SCREENS = [
  ["history", "dark", 1512, {
    kind: "history",
    question: "How much session history should we include?",
    options: [
      { pos: 0, label: "This session only", selected: true },
      { pos: 1, label: "This session + the last 24 hours", selected: false },
      { pos: 2, label: "This session + the last 7 days", selected: false },
    ],
  }, "[data-testid='feedback-tui-choice'] >> nth=2", ["\u001b[B\u001b[B", "\r"]],
  ["confirm", "light", 900, {
    kind: "confirm",
    title: "This report will include:",
    items: [
      { name: "Your feedback / bug description", value: "The pane title flickers when a subagent finishes. Steps: open two panes, start a subagent in one, watch the other." },
      { name: "Environment info", value: "darwin, xterm-256color, v2.1.296" },
      { name: "Git repo metadata", value: "main, 0000000 @ https://example.com/alpha.git" },
      { name: "Session transcript", value: "this session only" },
      { name: "Recent error messages", value: "up to the last 100 since you launched Claude Code (may include file paths)" },
    ],
    notes: ["We may use these to debug related issues and improve Claude Code."],
  }, "[data-testid='feedback-tui-change']", ["\u001b[D"]],
  ["done", "dark", 1512, {
    kind: "done",
    title: "Thank you for your report!",
    id: "00000000-aaaa-bbbb-cccc-000000000000",
    notes: [],
    canOpenIssue: true,
  }, "[data-testid='feedback-tui-back']", ["\u001b"]],
];

for (const [kind, theme, width, screen, click, keys] of B149_SCREENS) {
  await step(`169-b149-feedback-${kind}-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.evaluate(() => { window.__LC_E2E__ = true; });
      await p.evaluate(([sessId, s]) => window.dispatchEvent(new CustomEvent("lc-probe-feedback-tui", { detail: { sessionId: sessId, screen: s } })), [sid, screen]);
      await settle(p, 500);
      await mustSee(p, `[data-testid='feedback-tui-card'][data-screen='${kind}']`, `the /feedback ${kind} card`);
      if (await p.locator("[data-testid='pty-auq-unreadable']").count()) throw new Error("b149: the unreadable-menu card is up too");
      await p.locator(click).click();
      await settle(p, 300);
      const sent = await p.evaluate(() => window.__sentKeys ?? []);
      if (JSON.stringify(sent) !== JSON.stringify(keys)) throw new Error(`b149 ${kind}: sent ${JSON.stringify(sent)}, want ${JSON.stringify(keys)}`);
    },
  });
}

// B726 (report 2026-11-30-2255, 2.1.332): /chrome's dialog - unnumbered choices, Esc to close - as a
// card in the pane's composer slot, never only in the raw terminal. A choice moves Claude Code's caret
// and presses Enter; Close is its Esc. A narrow pane in light, a wide one in dark.
const B726_CHROME = {
  title: "Claude in Chrome",
  body: ["Let Claude use your Chrome browser: open sites, fill forms, take", "screenshots, and read console logs and network requests.", "Status:     ○not enabled in this session", "Extension:  ✓ installed", "By default: ○off"],
  after: ["For one session, start with claude --chrome or claude --no-chrome.", "Learn more: https://code.claude.com/docs/en/chrome"],
  options: [
    { pos: 0, label: "Manage permissions", selected: true },
    { pos: 1, label: "Reconnect extension", selected: false },
    { pos: 2, label: "Turn on by default", selected: false },
  ],
  footer: "↑/↓ to navigate · Enter to select · Esc to close",
};
const B738_ARTIFACTS = {"title": "Artifacts", "body": [], "after": ["↓ 380 more"], "options": [{"pos": 0, "label": "Alpha phrasebook", "selected": true, "value": "★ · private · 1w ago"}, {"pos": 1, "label": "Beta trip plan", "selected": false, "value": "private · 3h ago"}, {"pos": 2, "label": "Gamma essay", "selected": false, "value": "public · 1d ago"}], "footer": "c to copy url · d to delete · Enter to attach · Esc to close", "artifacts": true};
const B737_IMPORT = {"title": "Import to Claude Code", "body": ["Found 3 importable items from Tool A, Tool B.", "What do you want to import?"], "after": [], "options": [{"pos": 0, "label": "[Tool A] AGENTS.md (global)", "selected": true, "checked": true}, {"pos": 1, "label": "[Tool B] GEMINI.md (global)", "selected": false, "checked": true}, {"pos": 2, "label": "[Tool A] MCP server \"alpha\" (global)", "selected": false, "checked": false, "detail": "/opt/alpha/bin/alpha-mcp"}], "footer": "↑/↓ to navigate · Space to toggle · Enter to confirm · Esc to cancel", "toggle": true, "enterLabel": "Confirm"};
const B730_SLIDER = {"title": "Auto-compact window", "body": ["Current setting for Haiku 5.5: auto", "Auto-compact runs as the context nears this size, or your model's maximum context window if that is smaller.", "Window: auto"], "after": [], "options": [{"pos": 0, "label": "auto", "selected": true}, {"pos": 1, "label": "100k", "selected": false}, {"pos": 2, "label": "200k", "selected": false}, {"pos": 3, "label": "300k", "selected": false}, {"pos": 4, "label": "400k", "selected": false}, {"pos": 5, "label": "500k", "selected": false}, {"pos": 6, "label": "600k", "selected": false}, {"pos": 7, "label": "700k", "selected": false}, {"pos": 8, "label": "800k", "selected": false}, {"pos": 9, "label": "900k", "selected": false}, {"pos": 10, "label": "1m", "selected": false}], "footer": "←/→ to adjust · Enter to apply · Esc to cancel", "axis": "horizontal"};
const B729_ADD_DIR = {"title":"Add directory to workspace","body":["Claude Code will be able to read files in this directory and make edits when auto-accept edits is on."],"after":[],"options":[],"footer":"Enter to add · Esc to cancel","enterLabel":"Add","input":{"label":"Directory path","placeholder":"../other-project"}};
const B728_PASSES = {"title":"Guest passes","body":["3 left","https://claude.ai/referral/mock","Share a free week of Claude Code with friends."],"after":[],"options":[],"footer":"Enter to copy link · Esc to close","enterLabel":"Copy link"};
// B727: a made-up QR in block characters (the real one carries a link) and the panel's own wording.
const B727_MOBILE = {"title": "Claude on mobile", "body": ["Scan to download the Claude app:", "█▀▀▀▀▀█ ▄▀▄ ▀▄█ █▀▀▀▀▀█", "█ ███ █ ▀█▄▀▄ ▀ █ ███ █", "█ ▀▀▀ █ ▄ ▀█▀▄▄ █ ▀▀▀ █", "▀▀▀▀▀▀▀ █ ▀ █▄▀ ▀▀▀▀▀▀▀", "▄▀█ ▀▄▀▀▄█▀ ▄▀▄▄▀ █ ▀▄", "█▀▀▀▀▀█ ▀▄▄█▀▄ ▄▀▀█▄▀", "█ ███ █ █▀▄ ▀▄▀█▄ ▀█▀", "█ ▀▀▀ █ ▄▀█▀▀▄ ▄█▀ ▄▄", "▀▀▀▀▀▀▀ ▀ ▀▀ ▀▀ ▀ ▀▀", "Then run /rc to continue this session from your phone"], "after": [], "options": [], "footer": "Esc to close"};
for (const [theme, width] of [["dark", 1512], ["light", 900]]) {
  await step(`170-b726-chrome-dialog-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.evaluate(() => { window.__LC_E2E__ = true; });
      await p.evaluate(([sessId, s]) => window.dispatchEvent(new CustomEvent("lc-probe-dialog-tui", { detail: { sessionId: sessId, screen: s } })), [sid, B726_CHROME]);
      await settle(p, 500);
      await mustSee(p, "[data-testid='dialog-tui-card']", "the /chrome dialog card");
      await mustSeeText(p, "Extension:  ✓ installed", "the dialog's status rows");
      if ((await p.locator("[data-testid='dialog-tui-option']").count()) !== 3) throw new Error("b726: the card does not list 3 choices");
      await p.locator("[data-testid='dialog-tui-option']").nth(2).click();
      await settle(p, 300);
      let sent = await p.evaluate(() => window.__sentKeys ?? []);
      if (JSON.stringify(sent) !== JSON.stringify(["\u001b[B\u001b[B", "\r"])) throw new Error(`b726: the third choice sent ${JSON.stringify(sent)}`);
      // Claude Code draws the choice's effect; until then the card takes no second action (B911)
      const chosen = { ...B726_CHROME, body: B726_CHROME.body.map((l) => l.replace("○off", "●on")), options: B726_CHROME.options.map((o) => ({ ...o, selected: o.pos === 2 })) };
      await p.evaluate(([sessId, s]) => window.dispatchEvent(new CustomEvent("lc-probe-dialog-tui", { detail: { sessionId: sessId, screen: s } })), [sid, chosen]);
      await settle(p, 500);
      await mustSeeText(p, "By default: ●on", "the choice's effect");
      await p.evaluate(() => { window.__sentKeys = []; });
      await p.locator("[data-testid='dialog-tui-close']").click();
      await settle(p, 200);
      sent = await p.evaluate(() => window.__sentKeys ?? []);
      if (JSON.stringify(sent) !== JSON.stringify(["\u001b"])) throw new Error(`b726: Close sent ${JSON.stringify(sent)}`);
      // B727: an info panel (2.1.332's /mobile: a QR code, "Esc to close") - no choices, the code square
      await p.evaluate(([sessId, s]) => window.dispatchEvent(new CustomEvent("lc-probe-dialog-tui", { detail: { sessionId: sessId, screen: s } })), [sid, B727_MOBILE]);
      await settle(p, 400);
      await mustSeeText(p, "Then run /rc to continue this session from your phone", "the /mobile panel");
      if (await p.locator("[data-testid='dialog-tui-option']").count()) throw new Error("b727: an info panel shows choices");
      await p.evaluate(() => { window.__sentKeys = []; });
      await p.locator("[data-testid='dialog-tui-close']").click();
      await settle(p, 200);
      sent = await p.evaluate(() => window.__sentKeys ?? []);
      if (JSON.stringify(sent) !== JSON.stringify(["\u001b"])) throw new Error(`b727: Close sent ${JSON.stringify(sent)}`);
      // B728: an Enter-and-Esc panel (2.1.332's /passes) - one button named by its footer, which is Enter
      await p.evaluate(([sessId, s]) => window.dispatchEvent(new CustomEvent("lc-probe-dialog-tui", { detail: { sessionId: sessId, screen: s } })), [sid, B728_PASSES]);
      await settle(p, 400);
      await mustSee(p, "[data-testid='dialog-tui-enter']", "the /passes Copy link button");
      await p.evaluate(() => { window.__sentKeys = []; });
      await p.locator("[data-testid='dialog-tui-enter']").click();
      await settle(p, 200);
      sent = await p.evaluate(() => window.__sentKeys ?? []);
      if (JSON.stringify(sent) !== JSON.stringify(["\r"])) throw new Error(`b728: Copy link sent ${JSON.stringify(sent)}`);
      // B729: /add-dir's path field - typed in the card, Add types it into Claude Code's field, then Enter
      await p.evaluate(([sessId, s]) => window.dispatchEvent(new CustomEvent("lc-probe-dialog-tui", { detail: { sessionId: sessId, screen: s } })), [sid, B729_ADD_DIR]);
      await settle(p, 400);
      await mustSee(p, "[data-testid='dialog-tui-input']", "the /add-dir path field");
      await p.locator("[data-testid='dialog-tui-input']").fill("C:/mock/beta");
      await p.evaluate(() => { window.__sentKeys = []; });
      await p.locator("[data-testid='dialog-tui-enter']").click();
      await settle(p, 400);
      sent = await p.evaluate(() => window.__sentKeys ?? []);
      if (JSON.stringify(sent) !== JSON.stringify(["C:/mock/beta", "\r"])) throw new Error(`b729: Add sent ${JSON.stringify(sent)}`);
      // B730: /autocompact's slider - its stops in a row; 300k is three to the right of auto: Right x3, Enter
      await p.evaluate(([sessId, s]) => window.dispatchEvent(new CustomEvent("lc-probe-dialog-tui", { detail: { sessionId: sessId, screen: s } })), [sid, B730_SLIDER]);
      await settle(p, 400);
      if ((await p.locator("[data-testid='dialog-tui-option']").count()) !== 11) throw new Error("b730: the slider does not show 11 stops");
      await p.evaluate(() => { window.__sentKeys = []; });
      await p.locator("[data-testid='dialog-tui-option']").nth(3).click();
      await settle(p, 400);
      sent = await p.evaluate(() => window.__sentKeys ?? []);
      if (JSON.stringify(sent) !== JSON.stringify(["\u001b[C\u001b[C\u001b[C", "\r"])) throw new Error(`b730: 300k sent ${JSON.stringify(sent)}`);
      // B737: a Space-toggle panel (/import) - the third box, unchecked: Down x2, Space; Confirm is Enter
      await p.evaluate(([sessId, s]) => window.dispatchEvent(new CustomEvent("lc-probe-dialog-tui", { detail: { sessionId: sessId, screen: s } })), [sid, B737_IMPORT]);
      await settle(p, 400);
      if ((await p.locator("[data-testid='dialog-tui-option'][data-checked]").count()) !== 3) throw new Error("b737: the import card does not show 3 boxes");
      await p.evaluate(() => { window.__sentKeys = []; });
      await p.locator("[data-testid='dialog-tui-option']").nth(2).click();
      await settle(p, 400);
      sent = await p.evaluate(() => window.__sentKeys ?? []);
      if (JSON.stringify(sent) !== JSON.stringify(["\u001b[B\u001b[B", " "])) throw new Error(`b737: the third box sent ${JSON.stringify(sent)}`);
      // B738: the artifact browser - Copy URL beside the second artifact: Down, then Claude Code's c
      await p.evaluate(([sessId, s]) => window.dispatchEvent(new CustomEvent("lc-probe-dialog-tui", { detail: { sessionId: sessId, screen: s } })), [sid, B738_ARTIFACTS]);
      await settle(p, 400);
      if ((await p.locator("[data-testid='dialog-tui-copy']").count()) !== 3) throw new Error("b738: the browser does not show 3 Copy URL buttons");
      await p.evaluate(() => { window.__sentKeys = []; });
      await p.locator("[data-testid='dialog-tui-copy']").nth(1).click();
      await settle(p, 400);
      sent = await p.evaluate(() => window.__sentKeys ?? []);
      if (JSON.stringify(sent) !== JSON.stringify(["\u001b[B", "c"])) throw new Error(`b738: Copy URL sent ${JSON.stringify(sent)}`);
    },
  });
}

for (const [layout, theme] of [["sessions", "dark"], ["sessions", "light"]]) {
  await step(`153-b129-sidebar-${layout}-${theme}`, {
    theme,
    width: 2048,
    height: 1112,
    extraInit: B129_RECENT,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      // B509 (report 2026-11-09-2133): a session opened beside a pane must not blank that pane's
      // transcript. Every frame while a session arrives: the conversation rows each pane that holds
      // one draws inside its view (alpha narrows when beta opens; beta, his case, halves in height
      // when sandbox opens under it). The FLIP scales a resized pane, and rows measured under that
      // transform (getBoundingClientRect) came out scaled: the list mounted no row for a while, jumped
      // to its top, and kept wrong heights after the move (measured in the real WebView2, B509). So a
      // pane whose width stays must also keep its content height.
      const sampleRows = () => p.evaluate(() => {
        const panes = [...document.querySelectorAll(".lc-grid > .lc-pane")].filter((el) => el.querySelector("[data-item-index]"));
        const sizes = () => panes.map((pane) => { const v = pane.querySelector("[data-testid='transcript']"); return { w: v.clientWidth, sh: v.scrollHeight }; });
        const s = (window.__b509 = { frames: [], stop: false, before: sizes(), sizes });
        const tick = () => {
          s.frames.push(panes.map((pane) => {
            const view = pane.querySelector("[data-testid='transcript']");
            const vr = view?.getBoundingClientRect();
            let rows = 0;
            for (const el of view?.querySelectorAll("[data-item-index]") ?? []) {
              const r = el.getBoundingClientRect();
              if (vr && r.height > 0 && r.bottom > vr.top && r.top < vr.bottom) rows += 1;
            }
            // the FLIP holds a resized pane's content invisible for the first part of its move: an
            // empty view nobody can see is not a blank pane
            let shown = 1;
            for (let n = view; n && n !== pane.parentElement; n = n.parentElement) shown *= Number(getComputedStyle(n).opacity);
            return shown < 0.05 ? -1 : rows;
          }));
          if (!s.stop) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const checkRows = async (what) => {
        await settle(p, 600);
        const { frames, before, after } = await p.evaluate(() => { const s = window.__b509; s.stop = true; return { frames: s.frames, before: s.before, after: s.sizes() }; });
        const blank = frames.filter((f) => f.some((n) => n === 0)).length;
        const drift = before.map((b, i) => (b.w === after[i].w ? after[i].sh - b.sh : 0));
        console.log(`    b509 ${what}: ${frames[0]?.length ?? 0} pane(s) with rows, ${frames.length} frames, ${blank} with a pane drawing no row; content height drift ${JSON.stringify(drift)}`);
        if (blank > 0) throw new Error(`b509 ${what}: a pane's transcript drew no row in ${blank} of ${frames.length} frames`);
        if (drift.some((d) => Math.abs(d) > 2)) throw new Error(`b509 ${what}: a pane of the same width changed its content height by ${JSON.stringify(drift)} px (rows measured under the move's scale)`);
      };
      await sampleRows();
      await spawnAgent(p, "beta");
      await checkRows("beta opens");
      await p.evaluate((ls) => { for (const line of ls) window.__mockEmit("claude-stream:mock-sess-2", { type: "stdout", line }); }, longConvo("beta", "mock-sess-2").map((ev) => JSON.stringify(ev)));
      await settle(p, 1500);
      await sampleRows();
      await spawnAgent(p, "sandbox");
      await checkRows("sandbox opens");
      await settle(p, 600);
      await p.locator(".lc-grid > .lc-pane:not([data-minimized]) [data-testid='pane-minimize']").last().click({ force: true });
      await settle(p, 800);
      const g = await p.evaluate(() => {
        const aside = document.querySelector("aside.lc-sidebar")?.getBoundingClientRect();
        const past = document.querySelector("[data-testid='sidebar-recent']").getBoundingClientRect();
        const foot = document.querySelector(".lc-foot").getBoundingClientRect();
        return {
          width: aside ? Math.round(aside.width) : null,
          dock: document.querySelectorAll("[data-testid='pane-dock']").length,
          minimizedInPanel: document.querySelectorAll("[data-minimized='1'][data-testid='sidebar-session-row']").length,
          openRows: document.querySelectorAll("[data-testid='sidebar-session-row']").length,
          // B911: what stands on the panel's floor has no gap in it or under it
          gaps: [Math.round(foot.top - past.bottom), Math.round(innerHeight - foot.bottom)],
        };
      });
      console.log(`    b129 ${layout}: ${JSON.stringify(g)}`);
      if (g.dock !== 0) throw new Error("b129: the dock strip is still drawn under the grid");
      if (g.minimizedInPanel !== 1) throw new Error(`b129: the minimized session is not in the panel (${g.minimizedInPanel})`);
      if (g.openRows !== 3) throw new Error(`b129: ${g.openRows} open-session rows, want 3`);
      if (g.gaps.some((x) => x < -1 || x > 2)) throw new Error(`b121: a gap under the past conversations or the foot: ${JSON.stringify(g.gaps)}`);
    },
  });
}

// B152 (owner 2026-10-13): right-click a project row - Project settings / Remove from list. Both
// themes at his Mac window; the menu sits at the pointer, inside the window.
for (const theme of ["dark", "light"]) {
  await step(`175-b152-project-menu-${theme}`, {
    theme,
    width: 1512,
    height: 900,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const rowEl = p.locator("[data-testid='project-row']").nth(1);
      await rowEl.click({ button: "right" });
      await settle(p, 300);
      await mustSee(p, "[data-testid='project-row-menu']", "the project row's menu");
      const inWindow = await p.evaluate(() => {
        const r = document.querySelector("[data-testid='project-row-menu']")?.getBoundingClientRect();
        return r ? r.right <= innerWidth && r.bottom <= innerHeight : false;
      });
      if (!inWindow) throw new Error("b152: the menu leaves the window");
    },
  });
}

// B157 (owner 2026-10-13, a shot of two panes): the composer had a different height in a wide and a
// narrow pane, and its "+" sat off-centre. Every pane's box is measured: one height, "+" centred.
await step("176-b157-composer-heights-dark", {
  width: 1512,
  height: 900,
  extraInit: SUBAGENTS,
  drive: async (p) => {
    await spawnAndStream([...convo.slice(0, 4), ...B14_BG_START], sid)(p);
    await spawnAgent(p, "beta");
    await spawnAgent(p, "sandbox");
    await settle(p, 900);
    const boxes = await p.evaluate(() =>
      [...document.querySelectorAll(".lc-input-field")].map((f) => {
        const box = f.parentElement.getBoundingClientRect();
        const plus = f.parentElement.querySelector("[data-testid='composer-plus'] svg")?.getBoundingClientRect();
        return {
          h: Math.round(box.height),
          w: Math.round(box.width),
          plusOff: plus ? Math.round((plus.top + plus.height / 2) - (box.top + box.height / 2)) : null,
        };
      }),
    );
    console.log(`    b157 composers: ${JSON.stringify(boxes)}`);
    const hs = new Set(boxes.map((b) => b.h));
    if (hs.size > 1) throw new Error(`b157: composer heights differ: ${JSON.stringify(boxes)}`);
    if (boxes.some((b) => b.plusOff !== null && Math.abs(b.plusOff) > 1)) throw new Error(`b157: the + is off-centre: ${JSON.stringify(boxes)}`);
  },
});
