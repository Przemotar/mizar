// Gate states: sending: background turns, missing folder, attachments, the tray, folder links.
// Run in this order by scripts/render-audit.mjs; each `step()` is one state.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid, convo } from "../fixtures.mjs";
import { step, ensureSidebar, spawnAgent, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText } from "../helpers.mjs";

// B23 (owner 2026-09-29, "critical"): three worker notifications in a row, each answered with work
// and then prose; the last reply delivers the finished page and its link. The rows stay closed (the
// work folds) and every closing reply shows under its row. Wide dark, narrow light.
const bgNote = (id, summary) => ({
  type: "user",
  origin: { kind: "task-notification" },
  message: { role: "user", content: `<task-notification>
<task-id>${id}</task-id>
<status>completed</status>
<summary>${summary}</summary>
</task-notification>` },
});

const bgTool = (msgId, tuId, name, input, result) => [
  { type: "assistant", message: { id: msgId, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: tuId, name, input }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: tuId, content: result }] } },
];

const bgSay = (msgId, text) => ({ type: "assistant", message: { id: msgId, role: "assistant", model: "claude-fable-5", content: [{ type: "text", text }] } });

const B23_CONVO = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["Read", "Write", "Agent"], mcp_servers: [], plugins: [] },
  bgSay("b1", "Both research waves are running. When they return I will read every report and build one page."),
  bgNote("w2", 'Agent "Benchmark runs wave 2" finished'),
  ...bgTool("b2", "bt1", "Read", { file_path: "C:/mock/alpha/bench/wave-2.md" }, "5 reports"),
  bgSay("b3", "Ten of eleven reports are in. One is still with the first wave."),
  bgNote("w1", 'Agent "Benchmark runs wave 1" finished'),
  bgSay("b4", "All eleven reports are ready. One library drops out: it needs a native build step."),
  bgNote("op", 'Agent "Issue tracker wave" finished'),
  ...bgTool("b5", "bt2", "Read", { file_path: "C:/mock/alpha/bench/issues.md" }, "11 libraries"),
  ...bgTool("b6", "bt3", "Write", { file_path: "C:/mock/alpha/page/index.html", content: "<!doctype html>" }, "File created"),
  bgSay("b7", "The page is ready: https://example.test/shortlist - a comparison table on top, one card per library below."),
];

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`67-b23-background-reply-visible-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(B23_CONVO, sid)(p);
      const rows = await p.locator("[data-testid='background-turn-row']").count();
      if (rows !== 3) throw new Error(`expected 3 background rows, got ${rows}`);
      for (const text of ["Ten of eleven reports are in.", "All eleven reports are ready.", "The page is ready:"]) {
        await mustSeeText(p, text, `the closing reply "${text}" under its closed row`);
      }
      await mustSee(p, "[data-testid='background-turn-hidden']", "the row's count of what it hides");
      if ((await p.getByText("wave-2.md").count()) > 0) throw new Error("the folded work is on screen");
    },
  });
}

// B25 (owner report 2026-09-29): a project whose folder is gone. The spawn is refused before any
// process exists; the pane says so and offers "Remove from the list" / "Pick another folder…", and
// the sidebar row says "folder missing". Both themes, a narrow window.
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`68-b25-missing-folder-${theme}`, {
    theme,
    width,
    extraInit: `window.__mockSpawnError = "MISSING_DIR: this project's folder does not exist: C:/mock/alpha";`,
    drive: async (p) => {
      await spawnAgent(p, "alpha");
      await settle(p, 800);
      await mustSeeText(p, "This project's folder does not exist", "the missing-folder headline");
      await mustSee(p, "[data-testid='missing-dir-remove']", "the Remove from the list button");
      await mustSee(p, "[data-testid='missing-dir-pick']", "the Pick another folder button");
      await ensureSidebar(p);
      await mustSeeText(p, "folder missing", "the sidebar row's status");
    },
  });
}

// B24 (owner report 2026-09-29): a UserPromptSubmit hook refused the message. Claude Code's one
// record (system/informational, preventContinuation) ends the turn: no spinner, the bubble says
// "not sent - blocked by a hook", and the hook's reason is shown whole. Wide dark, narrow light.
const B24_REASON = "LOCK: another live session holds this project (session 5f0c, last seen 2 min ago). Use that session, or wait 5 minutes after it goes quiet and this one takes over. This hook comes from the lock plugin.";

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`69-b24-hook-blocked-prompt-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await box.fill("Hello");
      await p.keyboard.press("Enter");
      await settle(p, 600);
      const evt = { type: "system", subtype: "informational", level: "warning", preventContinuation: true, content: `UserPromptSubmit operation blocked by hook:
[python3 "/opt/hooks/lock-guard.py"]: ${B24_REASON}

Original prompt: Hello` };
      await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(evt)]);
      await settle(p, 3200);
      await mustSee(p, "[data-testid='delivery-blocked']", "the blocked label on the bubble");
      await mustSeeText(p, "wait 5 minutes after it goes quiet", "the hook's reason, not cut");
      if ((await p.locator("[data-testid='delivery-unknown']").count()) > 0) throw new Error("the bubble still says unknown");
      if ((await p.getByText("esc to interrupt").count()) > 0) throw new Error("the pane still spins");
    },
  });
}

// B44 (owner reports 2026-10-01, "critical"): a message with images stayed in Claude Code's input
// line as `[Image #1] [Image #2]<text>`. The placeholders made the row "not the operator's", so it
// became the composer ghost and the pane spun with the long-turn warning. Now: one more Enter
// (T1855), then the bubble says not sent, the amber row offers Send, and nothing spins.
const B44_TEXT = "It loaded after I said ok. Looks like it works, so we can treat the other files the same way.";

const B44_SCREEN = [
  "● Next: copy the project to the fast disk, strip its history, check it, then swap it in.",
  "",
  "─".repeat(100),
  `❯ [Image #1] [Image #2]${B44_TEXT}`,
  "─".repeat(100),
  "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
].join("\r\n");

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`99-b44-stranded-image-send-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await box.fill(B44_TEXT);
      await p.keyboard.press("Enter");
      await settle(p, 300);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B44_SCREEN]);
        await settle(p, 400);
      }
      await p.waitForSelector("[data-testid='delivery-unsent']", { timeout: 9000 }).catch(() => {});
      await mustSee(p, "[data-testid='delivery-unsent']", "the bubble says not sent");
      await mustSee(p, "[data-testid='tui-composer-send']", "the amber row's Send button");
      // under a full gate's load the spinner goes a moment after the bubble's label (it failed once
      // in the 0.1.62 run, green alone): give it up to 4 s, then judge
      await p.getByText("esc to interrupt").first().waitFor({ state: "detached", timeout: 4000 }).catch(() => {});
      if ((await p.getByText("esc to interrupt").count()) > 0) throw new Error("b44: the pane still spins");
      if ((await p.getByText("running a long time").count()) > 0) throw new Error("b44: the long-turn warning is up");
    },
  });
}

// B75 (owner report 2026-10-06): an image sent ALONE stayed in Claude Code's input line as
// `[Image #2]`; its bubble has no words, so the stranded-send join never ran - no extra Enter, no
// "not sent", and the pane spun. Now the same path as B44, and the "not sent" line sits under the
// image (there is no text bubble to carry it). Narrow pane in light, wide in dark.
const B75_PATH = "C:\\tmp\\clip-b75.png";

const B75_SCREEN = [
  "● Next: check the converted model in Blender, then try the first mod.",
  "",
  "─".repeat(100),
  "❯ [Image #2]",
  "─".repeat(100),
  "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
].join("\r\n");

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`126-b75-stranded-image-only-send-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      // The real path: an image pasted into the composer (so the send is witnessed), then Enter.
      await p.evaluate((path) => { window.__mockClipboardImagePath = path; }, B75_PATH);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await box.evaluate((el) => {
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], "clip.png", { type: "image/png" }));
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      await settle(p, 300);
      await p.keyboard.press("Enter");
      await settle(p, 300);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B75_SCREEN]);
        await settle(p, 400);
      }
      await p.waitForSelector("[data-testid='delivery-unsent']", { timeout: 9000 }).catch(() => {});
      await mustSee(p, "[data-testid='delivery-unsent']", "the image says not sent");
      await mustSee(p, "[data-testid='tui-composer-send']", "the amber row's Send button");
      // under a full gate's load the spinner goes a moment after the bubble's label (it failed once
      // in the 0.1.62 run, green alone): give it up to 4 s, then judge
      await p.getByText("esc to interrupt").first().waitFor({ state: "detached", timeout: 4000 }).catch(() => {});
      if ((await p.getByText("esc to interrupt").count()) > 0) throw new Error("b75: the pane still spins");
      if ((await p.getByText("running a long time").count()) > 0) throw new Error("b75: the long-turn warning is up");
    },
  });
}

// B77 (owner 2026-10-07): files dropped on the window - the picture becomes a chip, the archive
// goes into the text as its quoted path, after the words already typed.
for (const [theme, width] of [["dark", 1440], ["light", 700]]) {
  await step(`132-b77-dropped-file-path-in-text-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await p.keyboard.type("Is this the client the server expects?");
      await p.evaluate(() => {
        const ev = new Event("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "dataTransfer", {
          value: {
            types: ["Files", "text/uri-list"],
            files: { length: 2 },
            getData: (t) => (t === "text/uri-list" ? "file:///D:/Downloads/beta%20-%20build%203%20(v150).rar\r\nfile:///D:/shots/login.png" : ""),
          },
        });
        window.dispatchEvent(ev);
      });
      await settle(p, 400);
      const value = await box.inputValue();
      if (!value.endsWith('expects? "D:\\Downloads\\beta - build 3 (v150).rar"')) throw new Error(`b77: the composer reads ${JSON.stringify(value)}`);
    },
  });
}

// B77 (owner report 2026-10-06): a pasted file that is not a picture (a `.rar` with spaces in its
// path) - the message rendered twice, the maintainer's words alone and the maintainer's words plus the path, because Claude
// Code's row was not compared with the paths the bubble remembers. Now one bubble.
const B77_TEXT = "I have version 1.150 of the client, is that the one the server expects?";

const B77_FILE = "D:\\Downloads\\beta - build 3 (v150).rar";

for (const [theme, width] of [["dark", 1440], ["light", 700]]) {
  await step(`128-b77-attached-file-one-bubble-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const content = `${B77_TEXT}\n\n${B77_FILE}`;
      await p.evaluate(([s2, text, file]) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", {
        detail: { sessionId: s2, text, attachmentPaths: [file], msgId: "b77" },
      })), [sid, content, B77_FILE]);
      await settle(p, 300);
      await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(
        { type: "user", origin: { kind: "human" }, message: { role: "user", content: [{ type: "text", text: content }] } },
      )]);
      await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(
        { type: "assistant", message: { id: "b77-a", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Opening the archive to read its version file." }] } },
      )]);
      await settle(p, 600);
      const copies = await p.getByText(B77_TEXT, { exact: false }).count();
      if (copies !== 1) throw new Error(`b77: the message is in the conversation ${copies} times`);
    },
  });
}

// B147 (owner 2026-10-13, measured): a mid-turn message Claude Code later pulled back into its
// input line (`popAll`) stayed in the tray "queued" with no way out. (a) every tray row has Remove;
// (b) after a popAll the tray lets the message go.
const B147_TEXT = "Check the release notes before the tag, the last one listed an internal id";

// B621: a slash command typed while a turn runs waits in Mizar's tray for the turn's end - its own
// label, Edit and Remove, no Send now (the 171 states, both themes)
const B621_RULE = "─".repeat(120);
async function heldCommandRow(p) {
  for (const n of [1, 2, 3]) {
    await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + ["⏺ Bash(pnpm test)", "", `✻ Levitating… (${n}s · ↓ 3.1k tokens · esc to interrupt)`, "", B621_RULE, "❯ ", B621_RULE, "  ⏵⏵ manual mode on · esc to interrupt"].join("\r\n")]);
    await settle(p, 250);
  }
  const box = p.locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await box.fill("/compact");
  await p.keyboard.press("Enter");
  await settle(p, 400);
  const row = p.locator("[data-testid='tray-held-item']").filter({ hasText: "/compact" });
  if ((await row.count()) !== 1) throw new Error("b621: the command does not wait in the tray");
  if (!/after this turn/.test(await row.innerText()) || !/a command - runs when this turn ends/.test((await row.locator(".lc-wait-mark").getAttribute("title")) ?? "")) throw new Error("b621: the held command's label");
  if (await row.getByText("Send now").count()) throw new Error("b621: a held command offers Send now");
  await row.hover(); // C2: the actions show on hover
  await mustSee(p, "[data-testid='tray-held-item'] [data-testid='queued-chip-edit']", "Edit on the held command");
}

await step("171a-b147-tray-remove-dark", {
  width: 1512,
  height: 854,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await p.evaluate(([s2, text]) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", {
      detail: { sessionId: s2, text, attachmentPaths: [], msgId: "b147", midTurn: true },
    })), [sid, B147_TEXT]);
    await settle(p, 400);
    await p.locator("[data-testid='tray-cc-item']").first().hover();
    await mustSee(p, "[data-testid='tray-cc-item'] [data-testid='tray-cc-remove']", "Remove on the tray row");
    if (await p.locator("[data-testid='tray-cc-remove']").first().isDisabled()) throw new Error("b147: Remove is off for a message Claude Code never queued");
    await heldCommandRow(p);
  },
});

await step("171b-b147-popall-leaves-tray-light", {
  theme: "light",
  width: 900,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    const emit = (ev) => p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(ev)]);
    await p.evaluate(([s2, text]) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", {
      detail: { sessionId: s2, text, attachmentPaths: [], msgId: "b147p", midTurn: true },
    })), [sid, B147_TEXT]);
    await settle(p, 300);
    await mustSee(p, "[data-testid='tray-cc-item']", "setup: the message waits in the tray");
    await emit({ type: "queue-operation", operation: "enqueue", content: B147_TEXT });
    await emit({ type: "queue-operation", operation: "popAll", content: B147_TEXT });
    await settle(p, 600);
    if ((await p.locator("[data-testid='tray-cc-item']").count()) > 0) throw new Error("b147: the message is still in the tray after popAll");
    await heldCommandRow(p);
  },
});

// B45 (owner report 2026-10-01): a message sent mid-turn with an attached FOLDER stayed in the tray
// "Claude Code queue · goes in at the next pause" after it went in, and a copy landed in the
// conversation. Claude Code's records carry the folder path; the bubble does not. After the remove
// the tray is empty and the message is in the conversation once, with the "inserted" note.
const B45_TEXT = "Is the backup folder a duplicate, or are these files nowhere else on the drive?";

const B45_FOLDER = "E:\\_backup_2024";

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`100-b45-queued-folder-leaves-tray-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const emit = (ev) => p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify(ev)]);
      await p.evaluate(([s2, text, folder]) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", {
        detail: { sessionId: s2, text: `${text}\n\n${folder}`, attachmentPaths: [folder], msgId: "b45", midTurn: true },
      })), [sid, B45_TEXT, B45_FOLDER]);
      await settle(p, 300);
      await mustSee(p, "[data-testid='tray-cc-item']", "setup: the message waits in the tray");
      const content = `${B45_TEXT}\n\n${B45_FOLDER}`;
      await emit({ type: "queue-operation", operation: "enqueue", content });
      await emit({ type: "queue-operation", operation: "remove", content, reason: "absorbed_mid_turn" });
      await emit({ type: "assistant", message: { id: "b45-a", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Checking that folder against the rest of the drive." }] } });
      await settle(p, 600);
      if ((await p.locator("[data-testid='tray-cc-item']").count()) > 0) throw new Error("b45: the message is still in the tray");
      const copies = await p.getByText(B45_TEXT, { exact: false }).count();
      if (copies !== 1) throw new Error(`b45: the message is in the conversation ${copies} times`);
      await mustSee(p, "[data-testid='inserted-mid-turn-note']", "the inserted-during-the-turn note");
    },
  });
}

// B42 (owner report 2026-10-01): Claude Code's `[Request interrupted by user for tool use]` row (no
// origin) wore a "COMMAND EXPANSION" card. Now a quiet interrupt line between the answer before
// it and the operator's next message.
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`101-b42-interrupt-line-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        ...convo.slice(0, 4),
        { type: "assistant", message: { id: "b42-q", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "toolu_b42", name: "AskUserQuestion", input: { questions: [{ question: "What should happen when the task queue runs out before the goal is met?", header: "Empty queue", multiSelect: false, options: [{ label: "Stop with a note (Recommended)", description: "A short summary and a list of questions." }, { label: "Keep polishing", description: "Add improvement tasks within the plan." }] }] } }] } },
        { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_b42", is_error: true, content: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed." }] } },
        { type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] } },
        { type: "user", origin: { kind: "human" }, message: { role: "user", content: "What questions could there be? I thought the task was clear enough." } },
      ], sid)(p);
      await settle(p, 600);
      // B358 (b): the question row says "You declined the question"; no second line under it says so again
      if ((await p.locator("[data-testid='user-interrupt-line']").count()) > 0) throw new Error("b358 b: a 'Declined by you' line repeats the declined question");
      if ((await p.getByText("command expansion", { exact: false }).count()) > 0) throw new Error("b42: a command expansion card is still drawn");
      await mustSeeText(p, "What questions could there be?", "the operator's next message");
      await mustSeeText(p, "You declined the question", "the question row says it was declined");
      if ((await p.getByText("let's talk about it", { exact: false }).count()) > 0) throw new Error("b42: a declined question claims 'let's talk about it'");
    },
  });
}

// B39 (owner report 2026-09-30): with Claude Code's caret on a multi-select's Submit row the card
// fell back to "The launcher cannot read this menu". Claude Code's real 2.1.287 screen
// (tui-fixtures/auq-ms-caret-on-submit-2.1.287.txt) goes into the hidden terminal: the card shows
// the question and its rows. Both themes, the light one narrow.
const B39_SCREEN = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "auq-ms-caret-on-submit-2.1.287.txt"), "utf8").split("\n---\n")[1].split("\n").join("\r\n");

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`102-b39-multiselect-caret-on-submit-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] },
      ], sid)(p);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B39_SCREEN]);
        await settle(p, 450);
      }
      await p.waitForSelector("[data-testid='pty-auq-option']", { timeout: 8000 }).catch(() => {});
      const rows = await p.locator("[data-testid='pty-auq-option']").count();
      if (rows < 3) throw new Error(`b39: the card shows ${rows} option rows`);
      if (await p.getByText("cannot read this menu", { exact: false }).count()) throw new Error("b39: the card fell back to the raw screen");
      await mustSeeText(p, "Which fruits?", "the question");
    },
  });
}

// B40 (owner report 2026-09-30): the message Claude wrote right before a question was missing. The
// transcript holds nothing while the question waits (measured 2.1.287), and a reply longer than the
// pane starts in the scrollback. Claude Code's real 2.1.287 viewport goes into the hidden terminal
// under 60 more rows of the same reply, so its start scrolls out: the card carries the whole message.
const B40_VIEWPORT = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "auq-long-reply-viewport-2.1.287.txt"), "utf8").split("\n---\n")[1].split("\n");

const B40_ABOVE = ["● Fruits, one per line, with a short note on each:", "", ...Array.from({ length: 60 }, (_, i) => `  note ${i + 1}: a line of the same reply, long enough to scroll the start away`), ""];

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`103-b40-message-above-question-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] },
      ], sid)(p);
      const chunk = "\x1b[2J\x1b[H" + [...B40_ABOVE, ...B40_VIEWPORT].join("\r\n");
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, chunk]);
        await settle(p, 450);
      }
      // B54: the message is a row of the conversation above the card, not a block inside it.
      await p.waitForSelector("[data-testid='pty-auq-pending-row']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-pending-row'] [data-testid='live-reply-fragment']", "Claude's message above the question");
      if ((await p.locator("[data-testid='pty-auq-pending-text']").count()) > 0) throw new Error("b54: the message is still inside the card");
      const text = await p.locator("[data-testid='pty-auq-pending-row'] [data-testid='live-reply-fragment']").innerText();
      if (!/^Fruits, one per line/.test(text.trim())) throw new Error(`b40: the message does not start at its start: ${text.slice(0, 60)}`);
      if (!/Date/.test(text.split(/\n/).filter(Boolean).slice(-3).join(" "))) throw new Error("b40: the message does not run to its end");
      // Audit 2026-11-20: no "type it in the field below" tip while the card has replaced the field.
      if (await p.getByText("type it in the field below").count()) throw new Error("audit: the first-message tip shows under a question card");
    },
  });
}

// B46 (owner request 2026-10-01): a folder path in a reply is a link that opens the folder in the
// system file manager. His shape: an absolute Windows path with spaces and a trailing backslash,
// in a numbered list next to a file path. Both themes, the light one narrow.
const B46_FOLDER = "E:\\2023.09.15 Night trip, setup 1\\lights\\APP v2\\";

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`104-b46-folder-link-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        ...convo.slice(0, 4),
        { type: "assistant", message: { id: "b46-a", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: `The copy is on the fast disk. Check, please:\n\n1. **Does the project open** without a checksum warning.\n2. **Are all 6 images there** and do they look like the original. The original is in \`${B46_FOLDER}\`.\n3. The script that made it is \`scripts/strip-history.py\`.` }] } },
      ], sid)(p);
      await settle(p, 800);
      const kind = await p.locator(`[data-path-chip="${B46_FOLDER.replace(/\\/g, "\\\\")}"]`).first().getAttribute("data-path-kind", { timeout: 1500 }).catch(() => null);
      if (kind !== "folder") throw new Error(`b46: the folder path is not a folder link (kind ${kind})`);
      const title = await p.locator("[data-path-kind='folder']").first().getAttribute("title");
      if (!/Explorer|Finder/.test(title ?? "")) throw new Error(`b46: the folder link does not say where it opens: ${title}`);
      await mustSee(p, "[data-path-kind='file']", "the file path next to it, still a preview link");
    },
  });
}

// B43 (owner report 2026-10-01): the reply Claude Code is printing shows in the pane while it is
// printed, rendered like the rest of the conversation. A Windows screen (bullet `●`, bold as SGR 1)
// goes into the hidden terminal while a turn runs: the fragment shows, with the bold restored.
const B43_SCREEN = [
  "❯ What could the questions be? I thought the task was clear enough.",
  "",
  "● I take the rule of \x1b[1mdeciding on my own\x1b[22m: I settle questions like shrinking the simulation",
  "  grid (to at least 128 cells, with the measurements recorded).",
  "",
  "  1. Blocked tasks do not stop the rest.",
  "  2. Every decision made without you is written down and shown at the next start.",
  "",
  "✻ Contemplating… (26s · ↓ 1.7k tokens)",
  "",
  "─".repeat(80),
  "❯ ",
  "─".repeat(80),
].join("\r\n");

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`105-b43-live-reply-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await box.fill("What could the questions be? I thought the task was clear enough.");
      await p.keyboard.press("Enter");
      await settle(p, 300);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B43_SCREEN]);
        await settle(p, 450);
      }
      await p.waitForSelector("[data-testid='live-reply-fragment']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='live-reply-fragment']", "the reply being printed");
      const bold = await p.locator("[data-testid='live-reply-fragment'] strong").first().innerText({ timeout: 1500 }).catch(() => "");
      if (bold !== "deciding on my own") throw new Error(`b43: the bold Claude Code printed is not restored (got "${bold}")`);
      if ((await p.locator("[data-testid='live-reply-fragment'] ol li").count()) !== 2) throw new Error("b43: the list is not a list");
    },
  });
}
