// Gate states: B217 - which pane works, which waits for him (docs/redesign/b217/SPEC.md § 8).
// Moving = working (the header's light, the pane breathes); warm = something new waits (a glow from
// the body's edge, under the content); plain = his to pick up whenever. Every state holds the
// animations at a fixed moment before the shot, so a moving light never makes two runs differ.
//
// The pixel checks on every warm state (SPEC § 8): nothing amber outside the pane box (the 6 px gap
// next to a warm pane equals the gap next to a plain one); no 1 px edge line (no column at the body's
// edge differs from its inward neighbour by more than 8 L*); the muted status-line text keeps 4.5:1
// on the warmest corner pixels at the arrival's peak; at a ~500 px pane the status word overlaps no
// header control.
//
// B241 (owner 2026-10-19, docs/redesign/b241/SPEC.md, the maintainer's pick "fresh eye"): working = the header's
// band only (30 %, 3.5 s; no tint, no breathing); a wait never fades (level 1), the pane he is in
// included, and a pane whose subagents run is never warm; seen = a scroll, press or key in the pane;
// the Open sessions rows carry the same light (a warm row, a working row's band); the band never runs
// under the hidden panel's corner.
import { sid, convo, B30_SCREENS, B14_BG_START, sandboxSubagent } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle } from "../harness.mjs";
import { emit, sessionRowOf } from "../helpers.mjs";

// the app's clock, movable: a pane "works" for 25 s without the gate waiting 25 s (as B88_CLOCK)
const CLOCK = `(() => { const real = Date.now.bind(Date); Date.now = () => real() + (window.__clockOffset || 0); })();`;
const MOTION_OFF = `window.localStorage.setItem("cl-motion-v1", "off");`;
const advance = (p, ms) => p.evaluate((d) => { window.__clockOffset = (window.__clockOffset || 0) + d; }, ms);

const pane = (p, i) => p.locator(".lc-grid > .lc-pane").nth(i);
const pressIn = async (p, i) => {
  await pane(p, i).locator("[data-testid='transcript']").first().click({ position: { x: 40, y: 40 }, force: true });
};
// make pane i the active one (a press in its conversation only marks it seen): its Open sessions row
const goTo = async (p, i) => {
  await (await sessionRowOf(p, i)).click({ force: true });
  await settle(p, 300);
};
const send = async (p, i, text) => {
  const box = pane(p, i).locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await box.fill(text);
  await p.keyboard.press("Enter");
  await settle(p, 300);
};

// The mockup's four panes (docs/redesign/b217/states.mjs): alpha a question, beta working, sandbox
// a background command after its turn, repo finished and seen.
const fourStates = async (p) => {
  await spawnAndStream([
    { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] },
  ], sid)(p);
  for (let k = 0; k < 2; k++) {
    await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B30_SCREENS[0]]);
    await settle(p, 450);
  }
  await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
  await spawnAgent(p, "beta");
  await spawnAgent(p, "sandbox");
  await spawnAgent(p, "repo");
  // B372: a command alone no longer reads "background"; sandbox runs a subagent too
  await sandboxSubagent(p);
  await emit(p, "mock-sess-3", [...convo.slice(0, 4), ...B14_BG_START, convo[convo.length - 1]], 60);
  await emit(p, "mock-sess-4", convo, 60);
  // under --jobs 3 repo's finished turn once still read "working" when it was pressed (the full gate
  // of 2026-10-18); wait for the turn to end, up to 10 s - the checks still fail if it never does
  await p.waitForFunction(() => document.querySelectorAll(".lc-grid > .lc-pane")[3]?.getAttribute("data-attn") !== "working", null, { timeout: 10_000 }).catch(() => {});
  await pressIn(p, 3);
  await settle(p, 800);
  // sandbox: he has looked at it since its turn ended - only its background command runs
  await pressIn(p, 2);
  await settle(p, 300);
  // beta: he sends a message and the turn runs (no result yet)
  await send(p, 1, "Check the repo state, please.");
  await emit(p, "mock-sess-2", convo.slice(0, 3), 60);
  await pressIn(p, 3);
  await settle(p, 1500);
};

// Six panes, three of them warm: the four above, a fifth working, a sixth finished unseen, and
// sandbox's main turn ending unseen once more (warm "your turn" that keeps the slow header light).
const sixStates = async (p) => {
  await fourStates(p);
  await spawnAgent(p, "beta");
  await spawnAgent(p, "sandbox");
  await send(p, 4, "Run the tests, please.");
  await emit(p, "mock-sess-5", convo.slice(0, 3), 60);
  await goTo(p, 1);
  await emit(p, "mock-sess-6", convo, 60);
  await emit(p, "mock-sess-3", convo.slice(6), 60);
  await settle(p, 1500);
};

// A pane that worked 25 s and finished while he was in another one: the arrival plays.
const arrival = async (p) => {
  await spawnAndStream(convo, sid)(p);
  await spawnAgent(p, "beta");
  await send(p, 1, "Run the tests, please.");
  await emit(p, "mock-sess-2", convo.slice(0, 3), 60);
  await settle(p, 900);
  await goTo(p, 0);
  await advance(p, 25_000);
  await settle(p, 900);
  await emit(p, "mock-sess-2", convo.slice(3), 60);
  await settle(p, 900);
  // under load (parallel states) the turn's end can land after settle(): wait for beta to warm up
  await p.waitForFunction(() => document.querySelectorAll(".lc-grid > .lc-pane")[1]?.hasAttribute("data-warm"), null, { timeout: 8000 }).catch(() => {});
};

/** Hold every animation at `ms` (the sweeps mid-pass, the breath at its start); the arrival's own
 *  two at `arriveMs` when given. */
const hold = (p, ms = 1100, arriveMs = null) =>
  p.evaluate(([t, ta]) => {
    for (const a of document.getAnimations()) {
      a.pause();
      a.currentTime = ta !== null && /lc-b217-arrive/.test(a.animationName ?? "") ? ta : t;
    }
  }, [ms, arriveMs]);

const panes = (p) =>
  p.evaluate(() => {
    const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom), w: Math.round(b.width) }; };
    return [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")].map((el) => {
      const row1 = el.querySelector(".lc-pane-header-row1");
      const split = el.querySelector(".lc-pane-split");
      const sig = el.querySelector("[data-testid='pane-signal']");
      const status = el.querySelector(".lc-pane-status");
      const before = split ? getComputedStyle(split, "::before") : null;
      const after = split ? getComputedStyle(split, "::after") : null;
      const header = el.querySelector(".lc-pane-header");
      return {
        agent: el.querySelector("[data-testid='pane-agent-badge']")?.textContent ?? null,
        attn: el.getAttribute("data-attn"),
        why: el.getAttribute("data-attn-why"),
        warm: el.getAttribute("data-warm"),
        warmKind: el.getAttribute("data-warm-kind"),
        settle: el.style.getPropertyValue("--warm-settle"),
        active: el.classList.contains("active"),
        text: sig?.textContent ?? null,
        sigCls: sig?.className ?? null,
        sigBg: sig ? getComputedStyle(sig).backgroundColor : null,
        sigColor: sig ? getComputedStyle(sig).color : null,
        ink: getComputedStyle(el).getPropertyValue("--fg-primary").trim(),
        // B220: the sweep runs on the header's ::before (transform), the arrival on the row itself
        headAnim: row1 ? [getComputedStyle(el.querySelector(".lc-pane-sweep"), "::before").animationName, getComputedStyle(row1).animationName].filter((n) => n && n !== "none").join(", ") || "none" : null,
        headDur: row1 ? [[getComputedStyle(el.querySelector(".lc-pane-sweep"), "::before"), "::before"], [getComputedStyle(row1), ""]].filter(([c]) => c.animationName && c.animationName !== "none").map(([c]) => c.animationDuration).join(", ") || null : null,
        sweepBgPos: row1 ? /90deg/.test(getComputedStyle(row1).backgroundImage) : null,
        breath: before && before.content !== "none" && before.display !== "none" ? before.animationName : null,
        glow: after && after.content !== "none" ? { anim: after.animationName, opacity: after.opacity, shadow: after.boxShadow } : null,
        border: getComputedStyle(el).borderTopColor,
        ring: getComputedStyle(el).boxShadow,
        box: r(el),
        body: r(split),
        head: r(header),
        sig: r(sig),
        // B414: the crumb is display: contents (no box); its end is the fill after the status
        crumb: r(el.querySelector(".lc-pane-header .crumb-fill")),
        status: r(status),
        muted: status ? getComputedStyle(status.querySelector(".label") ?? status).color : null,
        ctrls: [...el.querySelectorAll(".lc-pane-header-row1 > button, .lc-pane-header-row1 > .ctrl, .lc-pane-header-row1 > [role='button'], .lc-pane-header-row1 .mode-compact")]
          .map((c) => r(c))
          .filter((b) => b && b.w > 0),
      };
    });
  });

/**
 * The pixel checks, on a screenshot decoded in the page. `warm` and `plain` are pane records from
 * panes(); `plain` shares the vertical gap with `warm` (the other row of the same column pair).
 */
const pixelChecks = async (p, tag, warm, plain, { contrast = false } = {}) => {
  const png = (await p.screenshot()).toString("base64");
  const res = await p.evaluate(async ([b64, w, pl, wantContrast]) => {
    const img = new Image();
    img.src = "data:image/png;base64," + b64;
    await img.decode();
    const cv = document.createElement("canvas");
    cv.width = img.width;
    cv.height = img.height;
    const ctx = cv.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const px = (x, y) => { const d = ctx.getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]]; };
    const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    const lstar = (c) => { const y = lum(c); return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y; };
    const out = {};
    // 1. nothing amber outside the pane box: the gap beside the warm pane = the gap beside a plain one
    const sideGap = (b) => (b.box.r + 3 < innerWidth - 2 ? b.box.r + 3 : b.box.l - 3);
    let worstGap = 0;
    for (let i = 1; i < 10; i++) {
      const yW = Math.round(w.box.t + ((w.box.b - w.box.t) * i) / 10);
      const yP = Math.round(pl.box.t + ((pl.box.b - pl.box.t) * i) / 10);
      const a = px(sideGap(w), yW), b = px(sideGap(pl), yP);
      worstGap = Math.max(worstGap, ...a.map((v, k) => Math.abs(v - b[k])));
    }
    out.gap = { worst: worstGap };
    // 2. no 1 px edge line: from the body's edge inwards, no step bigger than 8 L*
    let worstStep = 0;
    const midY = Math.round((w.body.t + w.body.b) / 2);
    const midX = Math.round((w.body.l + w.body.r) / 2);
    const steps = [
      (k) => [w.body.l + 1 + k, midY],
      (k) => [w.body.r - 2 - k, midY],
      (k) => [midX, w.body.b - 2 - k],
    ];
    for (const at of steps) {
      for (let k = 0; k < 14; k++) {
        const s = Math.abs(lstar(px(...at(k))) - lstar(px(...at(k + 1))));
        worstStep = Math.max(worstStep, s);
      }
    }
    out.edge = worstStep;
    // 3. the muted status-line text on the warmest corner pixels (rows above and below the glyphs)
    if (wantContrast && w.status && w.muted) {
      const m = w.muted.match(/[\d.]+/g).slice(0, 3).map(Number);
      const muted = /^oklch|^oklab|^color\(/.test(w.muted) ? null : m;
      const fg = muted ?? (() => { const c = document.createElement("canvas").getContext("2d"); c.fillStyle = w.muted; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); })();
      let worst = 99;
      for (const y of [w.status.t + 1, w.status.t + 2, w.status.b - 2, w.status.b - 3]) {
        for (const x of [w.status.l + 2, w.status.l + 20, w.status.l + 40, w.status.r - 3, w.status.r - 20, w.status.r - 40]) {
          const L1 = lum(px(x, y)), L2 = lum(fg);
          worst = Math.min(worst, (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05));
        }
      }
      out.contrast = Math.round(worst * 100) / 100;
    }
    return out;
  }, [png, warm, plain, contrast]);
  console.log(`    ${tag} pixels: ${JSON.stringify(res)}`);
  if (res.gap.worst > 4) throw new Error(`${tag}: amber outside the pane box (the gap differs by ${res.gap.worst})`);
  if (res.edge > 8) throw new Error(`${tag}: an edge line at the body's edge (a ${res.edge.toFixed(1)} L* step)`);
  if (contrast && !(res.contrast >= 4.5)) throw new Error(`${tag}: the status line's muted text at ${res.contrast}:1 on the warm corner`);
};

const by = (list, agent) => list.find((x) => x.agent === agent);
/** B241: the Open sessions rows - the warm fill and the working band. */
const rows = (p) =>
  p.evaluate(() =>
    [...document.querySelectorAll(".lc-sidebar .lc-sb-session")].map((el) => {
      const cs = getComputedStyle(el), b = getComputedStyle(el, "::before");
      return { text: el.textContent, cls: el.className, image: cs.backgroundImage, band: b.content !== "none" && b.display !== "none" ? b.animationName : null, anim: cs.animationName };
    }),
  );
const must = (cond, tag, what, data) => { if (!cond) throw new Error(`${tag}: ${what}: ${JSON.stringify(data)}`); };

// the shape every state shares: working moves, subagent only its header, warm has the glow
const checkKinds = (tag, list) => {
  for (const x of list) {
    if (x.attn === "working") {
      must(x.headAnim === "lc-b217-sweep" && x.headDur === "3.5s" && !x.breath && !x.warm, tag, "working: the header band only (B241: no breathing)", x);
      must(x.sweepBgPos === false, tag, "B220: the sweep is a background layer again (a repaint per frame)", x);
      must(/^working( \d+:\d\d)?$/.test(x.text ?? ""), tag, "working's word", x);
    }
    if (x.attn === "background") {
      must(/lc-b217-sweep/.test(x.headAnim ?? "") && /^5s/.test(x.headDur ?? "") && !x.breath, tag, "subagent: the slow header band, no breath", x);
      // B241: never warm while its subagents run
      // B245: a background command alone reads "background", a subagent "subagent"
      must(!x.why && /^(subagent|background)( \d+:\d\d)? · you can write$/.test(x.text ?? "") && !x.warm, tag, "the background word / no warmth", x);
    }
    if (x.warm) {
      must(x.glow && /inset/.test(x.glow.shadow), tag, "a warm pane without its glow", x);
      must(x.settle === "1", tag, "B241: full strength, no settled level below it", x);
      must(x.warmKind === "question" ? /^question/.test(x.text ?? "") : /^your turn/.test(x.text ?? ""), tag, "the warm pane's word", x);
    } else {
      must(!x.glow, tag, "a glow on a pane that is not warm", x);
    }
    // the word: no pill, the full text colour (error red)
    if (x.text) must(/rgba\(0, 0, 0, 0\)|transparent/.test(x.sigBg ?? "") && !/is-needs-you/.test(x.sigCls ?? ""), tag, "the status word has a pill", x);
  }
  // no frame or ring of its own on a waiting pane: one shadow for every pane that is not an error,
  // and every border neutral (no chroma - the B155 amber frame is gone; ready / active panes keep
  // their stronger neutral line)
  const plain = list.filter((x) => x.attn !== "error");
  must(new Set(plain.map((x) => x.ring)).size <= 1, tag, "a pane has a ring of its own", plain.map((x) => [x.agent, x.ring]));
  const chroma = (c) => { const m = /^oklch\(\s*[\d.]+%?\s+([\d.]+)/.exec(c ?? ""); if (m) return Number(m[1]); const r = (c ?? "").match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0]; return (Math.max(r[0], r[1], r[2]) - Math.min(r[0], r[1], r[2])) / 255; };
  must(plain.every((x) => chroma(x.border) < 0.02), tag, "a pane has a coloured frame", plain.map((x) => [x.agent, x.border]));
};

const gridState = (name, { theme, platform = "win", width = 2048, height = 1112, drive = fourStates, extraInit = "", expect }) =>
  step(name, {
    theme,
    platform,
    width,
    height,
    extraInit: CLOCK + extraInit,
    drive: async (p) => {
      await drive(p);
      const list = await panes(p);
      await hold(p);
      console.log(`    ${name}: ${JSON.stringify(list.map((x) => [x.agent, x.attn, x.why, x.warm, x.warmKind, x.text, x.headAnim, x.breath]))}`);
      checkKinds(name, list);
      await expect(p, list);
    },
  });

for (const theme of ["dark", "light"]) {
  // his PC window, four panes: one question (warm 0.6), one working, one subagent, one seen your turn (plain)
  await gridState(`190-b217-grid-${theme}`, {
    theme,
    expect: async (p, list) => {
      const al = by(list, "AL"), be = by(list, "BE"), sa = by(list, "SA"), re = by(list, "RE");
      must(al && al.warm === "settled" && al.warmKind === "question", "b217-grid", "the question pane", al);
      must(be && be.attn === "working", "b217-grid", "the working pane", be);
      must(sa && sa.attn === "background" && !sa.warm, "b217-grid", "the subagent pane", sa);
      // B250 B21: the seen pane says a quiet "idle" (owner pick 2026-10-19), still with no warmth.
      must(re && re.attn === "quiet" && !re.warm && (re.text ?? "") === "idle", "b217-grid", "the seen your-turn pane is plain", re);
      // B241: the rows carry the panes' light - alpha's warm (and dipping, a question), beta's band
      // (B628: beta works, so its row sits in the "1 working" fold - opened to read it)
      const fold = p.locator("[data-testid='inbox-fold-working'][aria-expanded='false']");
      if ((await fold.count()) > 0) {
        await fold.first().click();
        await settle(p, 200);
      }
      const rs = await rows(p);
      const rowOf = (name) => rs.find((r) => r.text.includes(name));
      must(/gradient/.test(rowOf("alpha")?.image ?? "") && rowOf("alpha")?.anim === "lc-b241-dip", "b217-grid", "the question row is warm and dips", rowOf("alpha"));
      must(rowOf("beta")?.band === "lc-b217-sweep" && !/gradient/.test(rowOf("beta")?.image ?? ""), "b217-grid", "the working row has the band, no warmth", rowOf("beta"));
      must(rowOf("repo") && !/gradient/.test(rowOf("repo").image) && !rowOf("repo").band, "b217-grid", "the seen row is plain", rowOf("repo"));
      // alpha and sandbox share the left column; the right one is beta / repo
      await pixelChecks(p, `b217-grid-${theme}`, al, sa);
    },
  });
  // six panes, three warm at once (a question, two finished turns)
  await gridState(`190-b217-six-${theme}`, {
    theme,
    drive: sixStates,
    expect: async (p, list) => {
      const warm = list.filter((x) => x.warm);
      must(warm.length >= 2, "b217-six", "at least two warm panes (B241: a pane whose command runs is not warm)", list.map((x) => [x.agent, x.attn, x.warm]));
      const plain = list.find((x) => !x.warm && x.attn !== "error" && !x.active);
      for (const w of warm) await pixelChecks(p, `b217-six-${theme}-${w.agent}`, w, plain ?? list.find((x) => !x.warm));
    },
  });
  // the small window: panes about 500 px wide - the status word never shrinks and overlaps no control
  await gridState(`190-b217-small-${theme}`, {
    theme,
    platform: "mac",
    width: 1280,
    height: 800,
    expect: async (p, list) => {
      for (const x of list) {
        if (!x.sig) continue;
        must(x.sig.r <= x.crumb.r + 1, "b217-small", "the status word is cut off by its header", x);
        for (const c of x.ctrls) must(x.sig.r <= c.l || x.sig.l >= c.r, "b217-small", "the status word overlaps a header control", { sig: x.sig, c, agent: x.agent });
      }
      const sa = by(list, "SA");
      if (sa && sa.attn === "background" && !sa.why) {
        const short = await p.evaluate(() => { const t = document.querySelector(".lc-attn-tail"); return t ? [getComputedStyle(t).fontSize, getComputedStyle(t, "::after").content] : null; });
        console.log(`    b217-small tail: ${JSON.stringify(short)} at ${sa.box.w} px`);
      }
      await pixelChecks(p, `b217-small-${theme}`, by(list, "AL"), by(list, "SA"));
    },
  });
}

// the same four panes on a Mac (the grid's corner insets differ) and with the app's Motion off
await gridState("190-b217-grid-mac-dark", {
  theme: "dark",
  platform: "mac",
  width: 1512,
  height: 900,
  expect: async (p, list) => {
    must(by(list, "AL")?.warm === "settled", "b217-grid-mac", "the question pane", by(list, "AL"));
    // Audit 2026-11-20: a card taller than its pane shows its TOP (the question), not its foot.
    const top = await p.evaluate(() => {
      const card = document.querySelector("[data-testid='pty-auq-card']");
      const sc = card?.closest(".lc-stream-view");
      if (!card || !sc) return null;
      return { card: card.getBoundingClientRect().top, view: sc.getBoundingClientRect().top, tall: card.offsetHeight > sc.clientHeight };
    });
    must(top && (!top.tall || top.card >= top.view - 2), "b217-grid-mac", "the tall question card shows its top", top);
    await pixelChecks(p, "b217-grid-mac-dark", by(list, "AL"), by(list, "SA"));
  },
});
await step("190-b217-motion-off-dark", {
  theme: "dark",
  width: 2048,
  height: 1112,
  platform: "win",
  extraInit: CLOCK + MOTION_OFF,
  drive: async (p) => {
    await fourStates(p);
    const list = await panes(p);
    const st = await p.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane")].map((el) => {
      const row1 = el.querySelector(".lc-pane-header-row1");
      const split = el.querySelector(".lc-pane-split");
      const sweep = getComputedStyle(el.querySelector(".lc-pane-sweep"), "::before");
      return { attn: el.getAttribute("data-attn"), head: sweep.display !== "none" && sweep.animationName !== "none" ? sweep.animationName : getComputedStyle(row1).animationName, work: getComputedStyle(row1).getPropertyValue("--lc-work-a").trim(), breath: getComputedStyle(split, "::before").content === "none" ? "none" : getComputedStyle(split, "::before").display, glowAnim: getComputedStyle(split, "::after").animationName };
    }));
    console.log(`    b217-motion-off: ${JSON.stringify(st)}`);
    for (const x of st) {
      must(x.head === "none" && (x.glowAnim === "none"), "b217-motion-off", "an animation runs with Motion off", x);
      if (x.attn === "working") must(x.work === "14%" && x.breath === "none", "b217-motion-off", "working: the still 14 % header", x);
      if (x.attn === "background") must(x.work === "7%", "b217-motion-off", "subagent: the still 7 % header", x);
    }
    must(by(list, "AL")?.warm === "settled", "b217-motion-off", "the question pane", by(list, "AL"));
  },
});

// The arrival (B241): beta worked 25 s and finished while he was in alpha - it fades in and then stays
// at full strength: 3 s and 30 s after the wait began the glow is at 1 (no fade), with the contrast
// check on the warm corner.
for (const [at, theme] of [[3000, "dark"], [3000, "light"], [30_000, "dark"]]) {
  await step(`190-b217-arrive-${at / 1000}s-${theme}`, {
    theme,
    width: 2048,
    height: 1112,
    platform: "win",
    extraInit: CLOCK,
    drive: async (p) => {
      await arrival(p);
      if (at >= 30_000) {
        await advance(p, 29_000);
        // the pane re-reads its clock on a 750 ms tick, which settle() does not track - a fixed wait
        await p.waitForTimeout(1600);
      }
      const list = await panes(p);
      const be = by(list, "BE"), al = by(list, "AL");
      console.log(`    b217-arrive ${at}: ${JSON.stringify([be?.attn, be?.why, be?.warm, be?.text, be?.glow])}`);
      must(be && be.warmKind === "your-turn" && be.settle === "1", "b217-arrive", "beta is warm (your turn), full strength", be);
      await hold(p, 1100, 400);
      const op = await p.evaluate(() => getComputedStyle(document.querySelectorAll(".lc-grid > .lc-pane")[1].querySelector(".lc-pane-split"), "::after").opacity);
      console.log(`    b217-arrive ${at}: glow opacity ${op}`);
      must(Number(op) > 0.99, "b217-arrive", "B241: the glow at full strength (no fade)", op);
      // B830: nothing in the body's bottom bar cuts a band out of the glow
      const strip = await p.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane")[1].querySelectorAll(".lc-pane-input, .lc-pane-status")].map((e) => [e.className, getComputedStyle(e).backgroundColor]));
      must(strip.length >= 2 && strip.every(([, c]) => /rgba\(0, 0, 0, 0\)|transparent/.test(c)), "b830", "the composer's strip hides the glow", strip);
      await pixelChecks(p, `b217-arrive-${at}-${theme}`, be, al, { contrast: true });
    },
  });
}

// A question in the pane he is in (B241): warm there too; he leaves it unanswered: still warm, no
// arrival. Then a finished turn in the active pane: warm until he scrolls in it.
await step("190-b217-question-leave-dark", {
  theme: "dark",
  width: 2048,
  height: 1112,
  platform: "win",
  extraInit: CLOCK,
  drive: async (p) => {
    await fourStates(p);
    await goTo(p, 0);
    // the window has focus (the headless page may not report it): the pane he is in
    await p.evaluate(() => window.dispatchEvent(new Event("focus")));
    await p.waitForTimeout(1600);
    const inIt = by(await panes(p), "AL");
    console.log(`    b217-question in it: ${JSON.stringify([inIt?.active, inIt?.warm, inIt?.text])}`);
    must(inIt && inIt.active && inIt.warm && /^question/.test(inIt.text ?? ""), "b217-question", "B241: the question in the pane he is in is warm", inIt);
    await goTo(p, 3);
    await p.waitForTimeout(1600);
    const left = by(await panes(p), "AL");
    console.log(`    b217-question left: ${JSON.stringify([left?.active, left?.warm, left?.glow])}`);
    must(left && !left.active && left.warm === "settled" && left.glow?.anim !== "lc-b217-arrive", "b217-question", "left unanswered: warm, no arrival", left);
    await hold(p);
  },
});

// B241: "it must stand out until I either scroll there or click the input" - beta finished unseen;
// he goes to it from the sidebar (the active pane now): still warm; a wheel scroll over it: plain.
for (const theme of ["dark", "light"]) {
  await step(`241-scroll-clears-${theme}`, {
    theme,
    width: 2048,
    height: 1112,
    platform: "win",
    extraInit: CLOCK,
    drive: async (p) => {
      await arrival(p);
      await goTo(p, 1);
      await p.evaluate(() => window.dispatchEvent(new Event("focus")));
      await p.waitForTimeout(1600);
      const before = by(await panes(p), "BE");
      console.log(`    b241-scroll before: ${JSON.stringify([before?.active, before?.warm, before?.text])}`);
      must(before && before.active && before.warm, "b241-scroll", "the active pane with an unseen turn is warm", before);
      const rowBefore = (await rows(p)).find((r) => r.text.includes("beta"));
      must(/gradient/.test(rowBefore?.image ?? ""), "b241-scroll", "its sidebar row is warm", rowBefore);
      const b = before.body;
      await p.mouse.move((b.l + b.r) / 2, (b.t + b.b) / 2);
      await p.mouse.wheel(0, -120);
      await p.waitForTimeout(1600);
      const after = by(await panes(p), "BE");
      console.log(`    b241-scroll after: ${JSON.stringify([after?.active, after?.warm, after?.text])}`);
      must(after && !after.warm, "b241-scroll", "a scroll in it picks it up", after);
      const rowAfter = (await rows(p)).find((r) => r.text.includes("beta"));
      must(!/gradient/.test(rowAfter?.image ?? ""), "b241-scroll", "its sidebar row is plain again", rowAfter);
      await hold(p);
    },
  });
}

// B241: with the panel hidden, the working band of the top-left pane starts right of the corner (the
// panel button and the usage), never under it.
await step("241-corner-band-dark", {
  theme: "dark",
  width: 1512,
  height: 900,
  platform: "win",
  extraInit: CLOCK,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await spawnAgent(p, "beta");
    await send(p, 0, "Run the tests, please.");
    await emit(p, "mock-sess-1", convo.slice(0, 3), 60);
    await p.locator("[data-testid='sidebar-toggle']").click();
    await settle(p, 600);
    const g = await p.evaluate(() => {
      const tl = document.querySelector(".lc-pane[data-corner~='tl']");
      const box = tl?.querySelector(".lc-pane-sweep")?.getBoundingClientRect();
      const c = document.querySelector("[data-testid='hidden-sidebar-cluster']")?.getBoundingClientRect();
      return { attn: tl?.getAttribute("data-attn"), band: tl ? getComputedStyle(tl.querySelector(".lc-pane-sweep"), "::before").animationName : null, left: box ? Math.round(box.left) : null, cluster: c ? Math.round(c.right) : null };
    });
    console.log(`    b241-corner: ${JSON.stringify(g)}`);
    must(g.attn === "working" && g.band === "lc-b217-sweep", "b241-corner", "the top-left pane works with its band", g);
    must(g.left !== null && g.cluster !== null && g.left >= g.cluster, "b241-corner", "the band's box starts right of the corner", g);
    await hold(p);
  },
});
