// Gate states: delivery, overscroll, live reply, subagent viewer, background chip, sign-in, settings messages.
// Run in this order by scripts/render-audit.mjs; each `step()` is one state.
import { sid, convo, BATCH12, SUBAGENTS, B14_BG_START } from "../fixtures.mjs";
import { step, assertEqualComposers, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText } from "../helpers.mjs";

// T1762 / card L21 — the ONE state the launcher is allowed to draw about a message it cannot
// confirm. The mock's `write_session` resolves and nothing ever echoes the text back, which is
// exactly the shape of the owner's s842 obs 22 (the write returned, Claude Code never got it); the
// bubble must stop pretending and say so.
await step("44-t1762-delivery-unknown-dark", {
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    const box = p.locator("[data-testid='composer']").first();
    await box.click({ force: true });
    await box.fill("did this reach the session at all?");
    await p.keyboard.press("Enter");
    // The grace period is 2.5 s (DELIVERY_GRACE_MS): below it the launcher says nothing.
    await settle(p, 1000);
    if ((await p.locator("[data-testid='delivery-unknown']").count()) !== 0) {
      throw new Error("the launcher labelled a message unknown BEFORE its grace period");
    }
    await settle(p, 2200);
    await mustSee(p, "[data-testid='delivery-unknown']", "the unknown-delivery line (L21)");
  },
});

// T1769 point 6 (owner, s845 15:59): the stream could be scrolled past its own last message, so a
// large empty band sat between "done" and the input box. This state MEASURES the band: with the
// view scrolled to the very end, the distance from the bottom of the last rendered row to the
// bottom of the scrollable content must be the intended breathing room, not a screenful.
//
// It is a gate, not a photograph: the drive throws with the measured number, so a regression names
// its own size.
const OVERSCROLL_BUDGET_PX = 40;

 // the 28 px margin the container reserves, plus a row of slack
await step("45-t1769-no-overscroll-band-dark", {
  drive: async (p) => {
    // A conversation LONGER than the viewport: a short one legitimately sits at the top of the
    // pane with space below it, which is not the defect and must not be "fixed".
    await spawnAndStream([convo[0], ...Array.from({ length: 6 }, () => [...convo.slice(1), ...BATCH12.slice(1)]).flat()], sid)(p);
    await settle(p, 400);
    const band = await p.evaluate(() => {
      const el = document.querySelector("[data-testid='transcript']");
      if (!el) return null;
      el.scrollTop = el.scrollHeight;
      const rows = [...el.querySelectorAll("[data-index]")];
      if (rows.length === 0) return null;
      const elBottom = el.getBoundingClientRect().bottom;
      const lastBottom = Math.max(...rows.map((r) => r.getBoundingClientRect().bottom));
      return {
        gapToViewportBottom: Math.round(elBottom - lastBottom),
        scrollHeight: Math.round(el.scrollHeight),
        clientHeight: Math.round(el.clientHeight),
        overflows: el.scrollHeight > el.clientHeight + 1,
        rows: rows.length,
      };
    });
    if (!band) throw new Error("no transcript rows to measure the over-scroll band on");
    console.log(`    over-scroll band: ${JSON.stringify(band)}`);
    if (!band.overflows) {
      throw new Error("the fixture no longer overflows the pane, so this state measures nothing");
    }
    if (band.gapToViewportBottom > OVERSCROLL_BUDGET_PX) {
      throw new Error(
        `at the end of the stream the last message sits ${band.gapToViewportBottom}px above the bottom ` +
          `(budget ${OVERSCROLL_BUDGET_PX}px) - that empty band is T1769 point 6`,
      );
    }
  },
});

// T1769 point 3: the subagents panel folded to its one counted line, and open again beside it.
await step("46-t1769-subagents-collapsed-dark", {
  extraInit: `${SUBAGENTS}\nwindow.localStorage.setItem("claude-launcher:subagents-collapsed", "1");`,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await mustSee(p, "[data-testid='subagent-strip-collapsed']", "the folded subagents line");
    const line = await p.locator("[data-testid='subagents-fold']").first().innerText();
    if (!/SUBAGENTS/i.test(line) || !/done/i.test(line)) {
      throw new Error(`the folded line does not carry its counts: ${line}`);
    }
    // The shot is of the FOLD; that it opens again is pinned by the component test (the click
    // would photograph the open panel instead of the one line this state exists to show).
    if ((await p.locator("[data-testid='panel-agent-row']").count()) !== 0) {
      throw new Error("the folded panel is still rendering its rows");
    }
  },
});

// T1769 point 8: the jump-to-end control, in both shipped themes. It must be absent at the end and
// present one screen above it - a control that is always there is the opposite of "delikatny".
for (const theme of ["dark", "light"]) {
  const n = theme === "dark" ? "47" : "48";
  await step(`${n}-t1769-jump-to-end-${theme}`, {
    ...(theme === "light" ? { theme } : {}),
    drive: async (p) => {
      // B155: the pane is taller without the top bar; the end control shows only MORE than one screen
      // from the end (transcript-scroll: distance > clientHeight), and six rounds were 701 px of
      // scroll in a 776 px pane - so the fixture is twelve rounds now.
      await spawnAndStream([convo[0], ...Array.from({ length: 12 }, () => [...convo.slice(1), ...BATCH12.slice(1)]).flat()], sid)(p);
      if ((await p.locator("[data-testid='jump-to-end']").count()) !== 0) {
        throw new Error("the jump-to-end control is on screen while the stream IS at its end");
      }
      await p.evaluate(() => {
        const el = document.querySelector("[data-testid='transcript']");
        if (!el) return;
        el.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true })); // the reader's hand (B834)
        el.scrollTop = 0;
      });
      await settle(p, 400);
      await mustSee(p, "[data-testid='jump-to-end']", "the jump-to-end control (T1769 point 8)");
    },
  });
}

// T1764 (card L19) — the live reply fragment, and the swap. The fragment's real source is the
// hidden terminal buffer, which needs a PTY and a model turn; here it is fed through the probe
// seam (`lc-probe-live-reply`, double-gated, dispatched by nothing in the app) so the gate can
// photograph the state and assert the swap without spending a turn.
const LIVE_FRAGMENT =
  "The sea is salty because water continuously erodes rocks and minerals on land, dissolving salts";

const LIVE_FULL =
  "The sea is salty because water continuously erodes rocks and minerals on land, dissolving salts " +
  "like sodium and chloride that get carried to the ocean by rivers and streams.";

for (const theme of ["dark", "light"]) {
  const n = theme === "dark" ? "49" : "50";
  await step(`${n}-t1764-live-reply-fragment-${theme}`, {
    ...(theme === "light" ? { theme } : {}),
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.evaluate(() => { window.__LC_E2E__ = true; });
      // A turn is open (the operator just sent something) and the terminal has begun printing.
      await p.evaluate((sessId) => {
        window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: sessId, text: "why is the sea salty?" } }));
      }, sid);
      await p.evaluate(([sessId, text]) => {
        window.dispatchEvent(new CustomEvent("lc-probe-live-reply", { detail: { sessionId: sessId, text } }));
      }, [sid, LIVE_FRAGMENT]);
      await settle(p, 300);
      await mustSee(p, "[data-testid='live-reply-fragment']", "the live reply fragment (L19)");
      // B52: no STREAMING badge under it.
      if ((await p.locator("[data-testid='live-reply-marker']").count()) > 0) throw new Error("b52: the STREAMING badge is back");
      // B108: it wears the landed prose's look - behind the rule, no bullet.
      const look = await p.evaluate(() => { const el = document.querySelector("[data-testid='live-reply-fragment']"); return { rule: el.classList.contains("lc-nc-msg"), bullet: el.textContent.includes("●") }; });
      if (!look.rule || look.bullet) throw new Error(`b108: the live reply is not drawn like the reply it turns into: ${JSON.stringify(look)}`);
    },
  });
}

// The swap itself, asserted rather than photographed: the transcript row lands and the fragment is
// gone in the same state the rendered block appears.
await step("51-t1764-live-reply-swapped-dark", {
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await p.evaluate(() => { window.__LC_E2E__ = true; });
    await p.evaluate((sessId) => {
      window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: sessId, text: "why is the sea salty?" } }));
    }, sid);
    await p.evaluate(([sessId, text]) => {
      window.dispatchEvent(new CustomEvent("lc-probe-live-reply", { detail: { sessionId: sessId, text } }));
    }, [sid, LIVE_FRAGMENT]);
    await settle(p, 250);
    await mustSee(p, "[data-testid='live-reply-fragment']", "the fragment BEFORE the row");
    await p.evaluate(([sessId, text]) => {
      window.dispatchEvent(new CustomEvent("lc-probe-stream-line", {
        detail: {
          sessionId: sessId,
          line: JSON.stringify({ type: "assistant", message: { id: "l19_row", role: "assistant", model: "claude-haiku-4-5", content: [{ type: "text", text }] } }),
        },
      }));
    }, [sid, LIVE_FULL]);
    await settle(p, 400);
    if ((await p.locator("[data-testid='live-reply-fragment']").count()) !== 0) {
      throw new Error("the fragment is STILL on screen after the transcript row landed (no swap)");
    }
    const body = await p.locator("[data-testid='transcript']").first().innerText();
    if (!body.includes("carried to the ocean by rivers and streams")) {
      throw new Error("the transcript row did not render in the fragment's place");
    }
  },
});

// B108 (owner 2026-10-09, his screenshot next to Claude Code): the streamed reply and the landed
// reply look the same - Claude Code draws them alike. Measured across the swap in a narrow light
// pane: the text starts at the same x, behind the same rule, and the landed row does not fade again.
await step("51b-b108-live-reply-same-look-light", {
  theme: "light",
  width: 900,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await p.evaluate(() => { window.__LC_E2E__ = true; });
    await p.evaluate((sessId) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: sessId, text: "why is the sea salty?" } })), sid);
    await p.evaluate(([sessId, text]) => window.dispatchEvent(new CustomEvent("lc-probe-live-reply", { detail: { sessionId: sessId, text } })), [sid, LIVE_FRAGMENT]);
    await settle(p, 400);
    const measure = (sel) => p.evaluate((s) => {
      const box = [...document.querySelectorAll(s)].pop();
      const para = box?.querySelector("p") ?? box;
      // B843: the room between the reply's last line and the spinner's words under it
      const last = [...(box?.querySelectorAll("p, li") ?? [])].at(-1) ?? box;
      const spin = document.querySelector("[data-testid='spinner-line']");
      const gap = box && spin ? Math.round(spin.getBoundingClientRect().top - last.getBoundingClientRect().bottom) : null;
      return box ? { x: Math.round(para.getBoundingClientRect().left), rule: getComputedStyle(box).borderLeftWidth, cls: box.className, gap } : null;
    }, sel);
    const live = await measure("[data-testid='live-reply-fragment']");
    await p.evaluate(([sessId, text]) => window.dispatchEvent(new CustomEvent("lc-probe-stream-line", { detail: { sessionId: sessId, line: JSON.stringify({ type: "assistant", message: { id: "b108_row", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text }] } }) } })), [sid, LIVE_FULL]);
    await settle(p, 400);
    const landed = await measure("[data-testid='nc-prose']");
    console.log(`    b108: ${JSON.stringify({ live, landed })}`);
    if (!live || !landed) throw new Error("b108: the fragment or the landed row is missing");
    if (Math.abs(live.x - landed.x) > 1 || live.rule !== landed.rule) throw new Error(`b108: the reply moves or changes its look when it lands: ${JSON.stringify({ live, landed })}`);
    if (live.gap === null || Math.abs(live.gap - landed.gap) > 1) throw new Error(`b843: the reply jumps as it lands (the room under it): ${JSON.stringify({ live, landed })}`);
    // B205 (owner 2026-10-14): no vertical rule left of the agent's prose.
    if (landed.rule !== "0px") throw new Error(`b205: the prose has a left rule again: ${JSON.stringify(landed)}`);
  },
});

// B3 (owner screenshot, 2026-09-28): a mixed 5-pane grid - one tall pane on the left, a 2x2 block on
// the right - at the owner's 2048x1112 window with the content-width cap on. Every right-hand pane is
// SHORT (< SHORT_PANE_PX), and the short-pane rule pinned the statusline to 20 px while the capped
// column lets it wrap to a second line (branch first, then ctx / cr / msg / model / effort / perms):
// the second line fell below the pane edge and the pane's `overflow: hidden` cut it off. The check
// is geometric, so it needs a real layout engine - this gate, not jsdom.
await step("52-b3-five-pane-mixed-footer-dark", {
  width: 2048,
  height: 1112,
  extraInit: `window.__mockGitStatus = { branch: "fix/pane-footer-stays-inside-mixed-grid", modified: 3, added: 0, is_worktree: false };`,
  drive: async (p) => {
    // The sidebar row itself: `spawnAgent` matches by text, and once a pane shows the name it can
    // hit the pane header instead of opening a second session of the same project.
    for (const a of ["alpha", "repo", "beta", "sandbox", "alpha"]) {
      await p.locator(`[data-testid='project-row'][data-agent-id='${a}']`).click();
      await settle(p, 400);
    }
    await settle(p, 600);
    for (let i = 1; i <= 5; i++) {
      for (const ev of convo.slice(0, 4)) {
        await p.evaluate(([s, line]) => window.__mockEmit("claude-stream:" + s, { type: "stdout", line }), ["mock-sess-" + i, JSON.stringify(ev)]);
      }
    }
    await settle(p, 1200);
    const panes = await p.evaluate(() =>
      [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")].map((el) => {
        const r = el.getBoundingClientRect();
        const status = el.querySelector(".lc-pane-status");
        const s = status?.getBoundingClientRect();
        const input = el.querySelector(".lc-pane-input")?.getBoundingClientRect();
        // The lowest painted piece of the footer: its own box, or a wrapped line spilling out of it.
        const parts = status ? [status, ...status.children] : [];
        const footerBottom = Math.max(...parts.map((n) => n.getBoundingClientRect().bottom));
        return {
          slot: el.getAttribute("data-slot"),
          spanRows: el.getAttribute("data-span-rows"),
          short: el.hasAttribute("data-short"),
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          statusBottom: s ? Math.round(s.bottom) : null,
          footerBottom: Number.isFinite(footerBottom) ? Math.round(footerBottom) : null,
          statusOverflow: status ? status.scrollHeight - status.clientHeight : null,
          inputBottom: input ? Math.round(input.bottom) : null,
          fields: status ? status.querySelectorAll(":scope > .part").length : 0,
        };
      }),
    );
    console.log(`    panes: ${JSON.stringify(panes)}`);
    if (panes.length !== 5) throw new Error(`expected 5 visible panes, got ${panes.length}`);
    if (!panes.some((x) => x.spanRows === "2")) throw new Error("no pane spans both rows - not the mixed layout this state is for");
    if (!panes.some((x) => x.short)) throw new Error("no pane is short at this size - the state no longer reproduces B3's shape");
    for (const x of panes) {
      // B131 P7: a pane with no reply yet has no ctx / msg fields - the bar itself must still be there.
      if (x.statusBottom === null) throw new Error(`pane ${x.slot}: no statusline rendered`);
      if (x.footerBottom > x.bottom) {
        throw new Error(`pane ${x.slot}: the footer ends at y=${x.footerBottom}, below the pane's edge at y=${x.bottom} (clipped)`);
      }
      if (x.statusOverflow > 1) throw new Error(`pane ${x.slot}: the statusline's content is ${x.statusOverflow}px taller than its box`);
    }
    // Composers line up across a row: panes that share a bottom edge share a composer bottom.
    const byBottom = new Map();
    for (const x of panes) byBottom.set(x.bottom, [...(byBottom.get(x.bottom) ?? []), x]);
    for (const [edge, row] of byBottom) {
      const ys = row.map((x) => x.inputBottom);
      if (Math.max(...ys) - Math.min(...ys) > 1) {
        throw new Error(`panes ending at y=${edge}: composers end at ${ys.join(" / ")} - not aligned`);
      }
    }
    await assertEqualComposers(p, "b29");
  },
});

// L004 finding 9 (owner 2026-09-28): the subagent viewer in a pane - the brief from the main session
// is a "Task from the main session" card (not the operator's blue bubble). B264: no Normal / Debug
// usage switch anywhere (the mode is gone).
await step("55-l004-subagent-viewer-dark", {
  extraInit: `${SUBAGENTS}
window.__mockSubagentTranscript = {
  messages: [
    { role: "user", blocks: [{ kind: "text", text: "Run the launcher smoke batch 3 and report." }], timestamp: "2026-09-24T10:00:00Z" },
    { role: "assistant", blocks: [{ kind: "text", text: "Starting the smoke batch." }], timestamp: "2026-09-24T10:00:01Z" },
    { role: "assistant", blocks: [{ kind: "tool_use", tool_name: "Bash", tool_use_id: "tb1", tool_input: { command: "pnpm vitest run", description: "Run the tests" } }], timestamp: "2026-09-24T10:00:02Z" },
    { role: "user", blocks: [{ kind: "tool_result", tool_use_id: "tb1", text: "212 passed" }], timestamp: "2026-09-24T10:00:30Z" },
    { role: "assistant", blocks: [{ kind: "text", text: "All 212 test files passed." }], timestamp: "2026-09-24T10:00:31Z" },
  ],
  path: "/mock/agent-agent1.jsonl", model: "claude-opus-5-5", effort: "medium",
  description: "Launcher smoke batch 3 worker", agent_type: "general-purpose", last_activity_ms: Date.now() - 2000,
};`,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await p.locator("[data-testid='panel-agent-row']").first().click({ force: true });
    await settle(p, 800);
    await mustSee(p, "[data-testid='subagent-brief']", "the brief as a task card");
    const g = await p.evaluate(() => ({
      viewerModeSwitch: document.querySelectorAll("[data-testid^='subagent-mode-']").length,
      headerModeSwitch: document.querySelectorAll("[data-testid='mode-debug']").length,
      briefInBubble: [...document.querySelectorAll("[data-testid='subagent-conversation'] *")].some(
        (el) => el.children.length === 0 && el.closest("[data-testid='subagent-brief']") === null && /Run the launcher smoke batch 3/.test(el.textContent ?? ""),
      ),
    }));
    console.log(`    subagent: ${JSON.stringify(g)}`);
    if (g.viewerModeSwitch !== 0) throw new Error("the viewer bar still draws its own mode switch");
    // B264: the Normal / Debug usage mode is gone - no mode switch in the header either.
    if (g.headerModeSwitch !== 0) throw new Error("the pane header still draws the mode switch");
    if (g.briefInBubble) throw new Error("the brief is also drawn as a message");
  },
});

// B63 (owner 2026-10-05): a subagent that has worked past the viewer's 200-line window - the window
// starts mid-work, line 1 (the brief) is not in it; the backend sends the brief on its own. The
// task card still opens the view, drawn once. Both themes.
for (const [theme, width] of [["dark", 1440], ["light", 1000]]) {
  await step(`122-b63-subagent-brief-past-window-${theme}`, {
    theme,
    width,
    extraInit: `${SUBAGENTS}
window.__mockSubagentTranscript = {
  messages: [
    { role: "assistant", blocks: [{ kind: "text", text: "Layer 3 next: the skills, one by one." }], timestamp: "2026-10-05T10:20:00Z" },
    { role: "assistant", blocks: [{ kind: "tool_use", tool_name: "Bash", tool_use_id: "tb63", tool_input: { command: "ls skills", description: "List the skills" } }], timestamp: "2026-10-05T10:20:02Z" },
    { role: "user", blocks: [{ kind: "tool_result", tool_use_id: "tb63", text: "boot\\nclose\\ninterview" }], timestamp: "2026-10-05T10:20:03Z" },
  ],
  path: "/mock/agent-agent1.jsonl", model: "claude-fable-5-1", effort: "high",
  description: "Zero-base subtraction pass", agent_type: "general-purpose", last_activity_ms: Date.now() - 2000,
  brief: "You run a zero-base SUBTRACTION review of one agent's home and write verdicts for its owner. You are a single agent: do not spawn subagents. Start with the method files, measure, then go layer by layer.",
};`,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.locator("[data-testid='panel-agent-row']").first().click({ force: true });
      await settle(p, 800);
      await mustSee(p, "[data-testid='subagent-brief']", "the task card, though line 1 is past the window");
      const text = await p.locator("[data-testid='subagent-brief']").innerText();
      if (!/zero-base SUBTRACTION review/.test(text)) throw new Error(`b63: the card says "${text.slice(0, 80)}"`);
      await mustSeeText(p, "Layer 3 next: the skills, one by one.", "the window's own first row, under the card");
    },
  });
}

const b14Check = async (p) => {
  // His case: a long conversation followed to its end, so the spinner row is the stream's last row.
  const filler = Array.from({ length: 14 }, (_, i) => ({ type: "assistant", message: { id: `b14_f${i}`, role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: `Step ${i + 1}: checked the module, the tests and the build output; nothing to change here, moving on to the next part of the bundle.` }] } }));
  await spawnAndStream([...convo.slice(0, 4), ...filler, ...B14_BG_START], sid)(p);
  await p.evaluate((sessId) => {
    window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: sessId, text: "build it and tell me when it is done" } }));
  }, sid);
  await settle(p, 600);
  await mustSee(p, "[data-testid='background-chip']", "the background chip");
  await mustSee(p, "[data-testid='spinner-row']", "the live spinner row");
  const g = await p.evaluate(() => {
    const box = (sel) => document.querySelector(sel)?.getBoundingClientRect() ?? null;
    return { chip: box("[data-testid='background-chip']"), spin: box("[data-testid='spinner-row']"), input: box(".lc-input-line") };
  });
  const { chip, spin, input } = g;
  const overlap = chip.left < spin.right && spin.left < chip.right && chip.top < spin.bottom && spin.top < chip.bottom;
  if (overlap) throw new Error(`the chip overlaps the spinner row (chip ${Math.round(chip.top)}-${Math.round(chip.bottom)}, spinner ${Math.round(spin.top)}-${Math.round(spin.bottom)})`);
  if (Math.abs(chip.left - input.left) > 1.5) throw new Error(`the chip is off the column: left ${Math.round(chip.left)} vs the input box ${Math.round(input.left)}`);
};

await step("56-b14-background-chip-in-column-dark", {
  width: 1600,
  height: 900,
  drive: b14Check,
});

await step("57-b14-background-chip-narrow-light", { width: 760, height: 800, theme: "light", drive: b14Check });

// B15 (owner screenshot, 2026-09-29): a message he TYPED (7 lines) rendered as a folded
// "Pasted text · 7 lines" block, because every composer send reaches Claude Code as a paste and CC
// wraps long input in <pasted_content>. B85 (owner, 2026-10-09): a text he really PASTED - his
// report: a one-line dictation of ~1 300 chars - is his message too; a paste never folds. Typed
// words, a pasted one-line dictation and a pasted log, one after the other, in one pane.
const b85Check = async (p) => {
  await spawnAndStream(convo.slice(0, 4), sid)(p);
  const typed = ["Stan only in the ledger - what is the ledger?", "Tasks: written out only for the current milestone,", "at most 12 open per project - that is too few,", "I would not set such a limit, 12 tasks can be done in 3h.", "And if we want autonomy, e.g. for a week,", "it has to be more than that", "and without a limit IMO"].join("\n");
  const dictation = Array.from({ length: 14 }, (_, i) => `sentence ${i + 1} of a long dictated question about memory use in the browser.`).join(" ");
  const log = Array.from({ length: 6 }, (_, i) => `2026-09-29 12:${10 + i}:00 INFO build step ${i + 1} finished`).join("\n");
  const send = async (id, text, viaPaste) => {
    if (viaPaste) {
      // through the composer's real paste handler, as he does it
      await p.locator("textarea").first().click();
      await p.evaluate((t) => {
        const ta = document.querySelector("textarea");
        const dt = new DataTransfer();
        dt.setData("text/plain", t);
        ta.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }, text);
    }
    await p.evaluate(([sessId, t, msgId]) => {
      window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: sessId, text: t, attachmentPaths: [], msgId } }));
    }, [sid, text, id]);
    await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [sid, JSON.stringify({ type: "user", message: { role: "user", content: `<pasted_content id="${id}">\n${text}\n</pasted_content id="${id}">` } })]);
  };
  await send("b15a", typed, false);
  await send("b85a", dictation, true);
  await send("b85b", log, true);
  await settle(p, 700);
  const blocks = await p.locator("[data-testid='pasted-text-block']").count();
  if (blocks !== 0) throw new Error(`b85: a paste never folds, saw ${blocks} Pasted text block(s)`);
  const body = await p.locator("[data-testid='transcript']").first().innerText();
  for (const needle of ["and without a limit IMO", "sentence 14 of a long dictated question", "build step 6 finished"]) {
    if (!body.includes(needle)) throw new Error(`b85: not drawn as text: ${needle}`);
  }
};

await step("58-b15-typed-vs-pasted-dark", { width: 1300, height: 900, drive: b85Check });

await step("58b-b85-pasted-narrow-light", { width: 760, height: 900, theme: "light", drive: b85Check });

// Owner 2026-09-29 (review finding copy-4): the experiment switch "Actions: Card / Current" left the
// pane's mode popover. B72: the popover, renamed View settings, carries the pane's Sounds and alerts;
// B264: and only that (the mode's feature checkboxes went with the mode). The light one in a narrow
// window.
for (const [name, theme, width] of [["60-mode-popover-no-experiments-dark", "dark", undefined], ["127-b72-view-settings-sounds-light", "light", 700]]) {
await step(name, {
  theme,
  ...(width ? { width } : {}),
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    // in a pane the popover opens from the ⋯ menu's "View settings…" (B72; was "Session settings")
    await p.locator("button[aria-label='More actions']").first().click();
    await settle(p, 300);
    await p.getByText("View settings…", { exact: true }).first().click();
    await settle(p, 400);
    await mustSee(p, "[data-testid='view-settings-popover']", "the view settings popover");
    await mustSee(p, "[data-testid='pane-sounds']", "the pane's Sounds and alerts switch (B72)");
    if ((await p.locator("[data-testid='view-settings-popover'] input[type='checkbox']").count()) !== 1) {
      throw new Error("b264: View settings holds more than the pane's Sounds and alerts");
    }
    // B72: in a narrow pane the popover ran out of the pane on the left (the pane clipped it)
    const inside = await p.locator("[data-testid='view-settings-popover']").first().evaluate((el) => {
      const pane = el.closest(".lc-pane")?.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return !pane || (r.left >= pane.left && r.right <= pane.right);
    });
    if (!inside) throw new Error("b72: the View settings popover leaves its pane");
  },
});
}

// R04 (pre-release review 2026-09-29): Claude Code installed but not signed in. The gate names the
// one command that works and offers a re-check; the old one opened a login view that took no input.
await step("61-r04-sign-in-gate-dark", {
  extraInit: `window.__mockAuth = { authenticated: false, error: "Claude Code is installed but not signed in." };`,
  drive: async (p) => {
    await mustSee(p, "[data-testid='auth-gate']", "the sign-in gate");
    const cmd = (await p.locator("[data-testid='auth-login-command']").first().innerText()).trim();
    if (cmd !== "claude auth login") throw new Error(`the gate shows "${cmd}", not the sign-in command`);
    await mustSee(p, "[data-testid='auth-recheck']", "the re-check button");
    // B848: Mizar's own Sign in is the first step, the command the fallback
    await mustSee(p, "[data-testid='auth-sign-in']", "the Sign in button");
  },
});

// B848: after Sign in - the browser wait, its Cancel, the command still there.
await step("61b-b848-sign-in-waiting-dark", {
  extraInit: `window.__mockAuth = { authenticated: false, error: "Claude Code is installed but not signed in." };`,
  drive: async (p) => {
    await mustSee(p, "[data-testid='auth-sign-in']", "the Sign in button");
    await p.locator("[data-testid='auth-sign-in']").click();
    await mustSee(p, "[data-testid='auth-signing']", "the browser wait");
    await mustSee(p, "[data-testid='auth-sign-in-cancel']", "the sign-in's Cancel");
    await mustSee(p, "[data-testid='auth-login-command']", "the terminal command");
  },
});

await step("62-r04-sign-in-gate-light", {
  theme: "light",
  extraInit: `window.__mockAuth = { authenticated: false, error: "Claude Code is installed but not signed in." };`,
  drive: async (p) => {
    await mustSee(p, "[data-testid='auth-gate']", "the sign-in gate");
  },
});

// The conversation style on one conversation. Owner 2026-09-29 (evening): New is the one style
// (v0.1.17 kept Classic by mistake). State 63 draws New; state 64 guards that a stored "classic"
// from v0.1.17 or earlier renders New too.
for (const stored of ["new", "classic"]) {
  await step(`${stored === "new" ? "63-conversation-style-new" : "64-stored-classic-style-renders-new"}-dark`, {
    width: 1300,
    height: 900,
    extraInit: `window.localStorage.setItem("claude-launcher:conversation-style", "${stored}");`,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      const grouped = await p.getByText("Read StreamView.tsx · ran git").count();
      if (!grouped) throw new Error("the New style's grouped action header is not on screen");
    },
  });
}

// Owner 2026-09-29 (evening): Settings > Messages carried the New style's own settings. B264 (owner
// 2026-10-21): its last rows went (row density, "Usage details inline", "Show hooks and reminders
// in Normal"), and the tab with them. The nav holds the other tabs only. Both themes.
for (const theme of ["dark", "light"]) {
  await step(`66-settings-no-messages-tab-${theme}`, {
    theme,
    drive: async (p) => {
      await p.keyboard.press("Control+Comma");
      await p.waitForSelector("[data-testid='settings-screen'] nav button", { timeout: 8000 }).catch(() => {});
      await settle(p, 200);
      const tabs = await p.locator("[data-testid='settings-screen'] nav button").allInnerTexts();
      console.log(`    b264 settings tabs: ${JSON.stringify(tabs)}`);
      if (tabs.some((t) => /Messages/.test(t))) throw new Error(`b264: the Messages tab is still there: ${JSON.stringify(tabs)}`);
      if (tabs.length < 4) throw new Error(`b264: the settings nav lost more than the Messages tab: ${JSON.stringify(tabs)}`);
    },
  });
}
