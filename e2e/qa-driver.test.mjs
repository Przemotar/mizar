// B303 - the pure parts of qa-run's per-platform driver, and the UI-channel page's composed reads
// against a fake `/ui/query` (the real one is src/lib/ui-driver.ts: first match, text capped at 400).

import { describe, it, expect } from "vitest";
import {
  CAPTURE_KEY,
  OWNER_PORT,
  TRUNCATED_MARK,
  UiPage,
  auditBundleRefusal,
  bundleIdentifier,
  isBlockTag,
  separatorBetween,
  chooseDriver,
  cropRect,
  lastOfSelector,
  macAuditAppCandidates,
  macAppBinary,
  bundleExecutable,
  macOpenArgs,
  macStopTwin,
  parseLsofPid,
  parsePwKey,
  parseQaArgs,
  parseTextPseudo,
  splitHasText,
  qaKey,
  resolveMacAuditApp,
  splitSelectorList,
  textMatches,
} from "./qa-driver.mjs";

describe("parseQaArgs", () => {
  it("keeps the old defaults, the Windows output dir under TEMP included", () => {
    const a = parseQaArgs([], { env: { TEMP: "C:\\T" }, platform: "win32", now: 7 });
    expect(a).toMatchObject({ port: 1446, cdp: 9333, catalog: "docs/qa/b250/CATALOG.json", only: null, budgetUsd: 5, keep: false, dry: false, app: null, driver: "cdp" });
    expect(a.out).toContain("qa-run-7");
    expect(a.out.startsWith("C:\\T")).toBe(true);
  });
  it("falls back to TMPDIR on macOS, where TEMP is not set", () => {
    expect(parseQaArgs([], { env: { TMPDIR: "/opt/tmp" }, platform: "darwin", now: 1 }).out).toBe("/opt/tmp/qa-run-1");
  });
  it("refuses a flag it does not know, instead of driving the whole catalogue", () => {
    expect(() => parseQaArgs(["--help"], { env: {}, platform: "win32" })).toThrow(/no flag --help/);
    expect(parseQaArgs(["--count-sends", "--real-settings"], { env: {}, platform: "win32" }).only).toBe(null);
  });
  it("reads every flag", () => {
    const a = parseQaArgs(["--port", "1447", "--only", "C01, C02", "--dry", "--keep", "--app", "/opt/A.app", "--budget-usd", "1"], { env: {}, platform: "darwin" });
    expect(a).toMatchObject({ port: 1447, only: ["C01", "C02"], dry: true, keep: true, app: "/opt/A.app", budgetUsd: 1, driver: "ui" });
  });
  it("B855: --fresh-root names where a fresh_folder case makes its folder (none by default)", () => {
    expect(parseQaArgs([], { env: {}, platform: "win32" }).freshRoot).toBe(null);
    expect(parseQaArgs(["--fresh-root", "D:/qa"], { env: {}, platform: "win32" }).freshRoot).toBe("D:/qa");
  });
});

describe("chooseDriver", () => {
  it("CDP on Windows, the UI channel on macOS", () => {
    expect(chooseDriver("win32")).toBe("cdp");
    expect(chooseDriver("darwin")).toBe("ui");
    expect(chooseDriver("darwin", "ui")).toBe("ui");
  });
  it("refuses a --driver that is not the platform's own", () => {
    expect(() => chooseDriver("darwin", "cdp")).toThrow(/does not run on darwin/);
    expect(() => chooseDriver("win32", "ui")).toThrow(/does not run on win32/);
    expect(() => chooseDriver("win32", "nonsense")).toThrow();
    expect(() => parseQaArgs(["--driver", "cdp"], { env: {}, platform: "darwin" })).toThrow();
  });
  it("names the owner's port, which qa-run refuses", () => {
    expect(OWNER_PORT).toBe(1436);
  });
});

describe("keys per platform", () => {
  it("maps the catalogue's names the same way on both platforms", () => {
    for (const p of ["win32", "darwin"]) {
      expect(qaKey("esc", p)).toBe("Escape");
      expect(qaKey("down", p)).toBe("ArrowDown");
      // Claude Code's own line clear is a terminal control character: Ctrl on the Mac too
      expect(qaKey("ctrl-u", p)).toBe("Control+U");
    }
  });
  it("mod- is Cmd on macOS and Ctrl elsewhere", () => {
    expect(qaKey("mod-k", "darwin")).toBe("Meta+K");
    expect(qaKey("mod-k", "win32")).toBe("Control+K");
  });
  it("passes an unknown name through", () => {
    expect(qaKey("PageDown", "darwin")).toBe("PageDown");
  });
  it("the capture shortcut stays Ctrl+Shift+B (its handler checks ctrlKey everywhere)", () => {
    expect(CAPTURE_KEY).toBe("Control+Shift+B");
    expect(parsePwKey(CAPTURE_KEY)).toEqual({ key: "B", modifiers: ["ctrl", "shift"] });
  });
  it("parses Playwright key strings for the /ui/key verb", () => {
    expect(parsePwKey("Enter")).toEqual({ key: "Enter", modifiers: [] });
    expect(parsePwKey("Meta+K")).toEqual({ key: "K", modifiers: ["meta"] });
    expect(parsePwKey("Control++")).toEqual({ key: "+", modifiers: ["ctrl"] });
  });
});

describe("the macOS twin", () => {
  it("looks in this checkout, then in the main one", () => {
    const c = macAuditAppCandidates("/opt/wt", "/opt/main");
    expect(c).toEqual([
      "/opt/wt/src-tauri/target/audit/release/bundle/macos/Mizar Audit.app",
      "/opt/wt/src-tauri/target/release/bundle/macos/Mizar Audit.app",
      "/opt/main/src-tauri/target/audit/release/bundle/macos/Mizar Audit.app",
      "/opt/main/src-tauri/target/release/bundle/macos/Mizar Audit.app",
    ]);
    expect(macAuditAppCandidates("/opt/main", "/opt/main")).toHaveLength(2);
  });
  it("resolves --app first, else the first candidate that exists, always as a real path", () => {
    const has = (set) => (p) => set.includes(p);
    const real = (p) => `${p}#real`;
    const main = "/opt/main/src-tauri/target/release/bundle/macos/Mizar Audit.app";
    expect(resolveMacAuditApp({ launcherDir: "/opt/wt", mainDir: "/opt/main", exists: has([main]), real })).toBe(`${main}#real`);
    expect(resolveMacAuditApp({ flag: "/opt/X.app", launcherDir: "/opt/wt", exists: has([main]), real })).toBe(null);
    expect(resolveMacAuditApp({ flag: "/opt/X.app", launcherDir: "/opt/wt", exists: has(["/opt/X.app"]), real })).toBe("/opt/X.app#real");
    // a relative --app is taken from the working directory, then made real
    expect(resolveMacAuditApp({ flag: "b/X.app", launcherDir: "/opt/wt", cwd: "/opt/a", exists: has(["/opt/a/b/X.app"]), real })).toBe("/opt/a/b/X.app#real");
  });
  it("starts only the audit identity, never the owner's bundle", () => {
    expect(auditBundleRefusal("/opt/Mizar Audit.app", "com.ptarkowski.mizar-audit")).toBe(null);
    expect(auditBundleRefusal("/opt/Mizar.app", "com.ptarkowski.mizar")).toMatch(/refused: .*, not the audit twin/);
    expect(auditBundleRefusal("/opt/X.app", null)).toMatch(/without a readable identifier/);
  });
  it("reads the identifier with plutil from the bundle's Info.plist", () => {
    const seen = [];
    const runner = (cmd, args) => (seen.push([cmd, ...args]), { status: 0, stdout: "com.ptarkowski.mizar-audit\n" });
    expect(bundleIdentifier("/opt/A.app", runner)).toBe("com.ptarkowski.mizar-audit");
    expect(seen[0]).toEqual(["plutil", "-extract", "CFBundleIdentifier", "raw", "/opt/A.app/Contents/Info.plist"]);
    expect(bundleIdentifier("/opt/A.app", () => ({ status: 1, stdout: "" }))).toBe(null);
  });
  it("opens a new instance in the background with the driver armed on its own port", () => {
    expect(macOpenArgs("/opt/A.app", 1447)).toEqual(["-g", "-n", "/opt/A.app", "--env", "LC_AUDIT_DRIVER=1", "--env", "LC_HOOK_PORT=1447", "--env", "CLAUDE_LAUNCHER_BACKGROUND_WINDOW=1"]);
    expect(macOpenArgs("/opt/A.app", 1447, { show: true })).toEqual(["-n", "/opt/A.app", "--env", "LC_AUDIT_DRIVER=1", "--env", "LC_HOOK_PORT=1447"]);
    // B789: an isolated run's sessions read no user settings
    expect(macOpenArgs("/opt/A.app", 1447, { isolate: true }).slice(-2)).toEqual(["--env", "LC_QA_SETTING_SOURCES=project,local"]);
  });
  it("reads one listening pid from lsof, refusing an ambiguous answer", () => {
    expect(parseLsofPid("4242\n")).toBe(4242);
    expect(parseLsofPid("")).toBe(null);
    expect(parseLsofPid("1\n2\n")).toBe(null);
  });
  it("names the twin's binary from its Info.plist (B765: the audit build is claude-launcher-audit)", () => {
    const plist = "<dict>\n\t<key>CFBundleExecutable</key>\n\t<string>claude-launcher-audit</string>\n</dict>";
    expect(bundleExecutable(plist)).toBe("claude-launcher-audit");
    expect(bundleExecutable("")).toBe("claude-launcher");
    expect(macAppBinary("/opt/Mizar Audit.app", () => plist)).toBe("/opt/Mizar Audit.app/Contents/MacOS/claude-launcher-audit");
  });
  it("stops only a pid running the twin's own binary, and waits for it to go", () => {
    const app = "/opt/Mizar Audit.app";
    const sent = [];
    const kill = (p, s) => sent.push([p, s]);
    let polls = 0;
    const alive = () => ++polls < 3; // gone on the third look
    const pauses = [];
    expect(macStopTwin(5, app, { psCommand: () => macAppBinary(app), kill, alive, pause: (ms) => pauses.push(ms) })).toEqual({ stopped: true, reason: "SIGTERM 5" });
    expect(pauses).toEqual([100, 100]);
    const stuck = macStopTwin(7, app, { psCommand: () => macAppBinary(app), kill: () => {}, alive: () => true, pause: () => {}, waitMs: 300 });
    expect(stuck).toEqual({ stopped: false, reason: "SIGTERM 7: still running after 300 ms" });
    const owner = macStopTwin(6, app, { psCommand: () => "/opt/Mizar.app/Contents/MacOS/claude-launcher", kill });
    expect(owner.stopped).toBe(false);
    expect(owner.reason).toMatch(/refused/);
    expect(macStopTwin(null, app, { kill }).stopped).toBe(false);
    expect(sent).toEqual([[5, "SIGTERM"]]);
  });
});

describe("selectors", () => {
  it("splits a selector list at top-level commas only", () => {
    expect(splitSelectorList(`a :text("Yes, and"), b[x='1,2'], c:is(d, e)`)).toEqual([`a :text("Yes, and")`, `b[x='1,2']`, "c:is(d, e)"]);
  });
  it("takes :text() apart", () => {
    expect(parseTextPseudo(`[data-testid=pty-auq-card] :text("Yes")`)).toEqual({ css: "[data-testid=pty-auq-card]", text: "Yes" });
    expect(parseTextPseudo("input")).toEqual({ css: "input", text: null });
  });
  it("writes .last() of a child combinator exactly, and nothing else", () => {
    expect(lastOfSelector(".lc-grid > .lc-pane")).toBe(".lc-grid > :nth-last-child(1 of .lc-pane)");
    expect(lastOfSelector("[data-testid=pty-auq-card]")).toBe(null);
    expect(lastOfSelector(".a > .b .c")).toBe(null);
    // a quoted value may hide a ">" or a space: no rewrite
    expect(lastOfSelector(".a > [title='x > y']")).toBe(null);
  });
  it("puts a newline next to a block or below, a space across a gap, nothing between touching spans", () => {
    expect(isBlockTag("DIV")).toBe(true);
    expect(isBlockTag("span")).toBe(false);
    expect(separatorBetween({ tag: "div" }, { tag: "span" })).toBe("\n");
    const r = (x, y, w = 10, h = 10) => ({ x, y, w, h });
    expect(separatorBetween({ tag: "span", rect: r(0, 0) }, { tag: "span", rect: r(0, 12) })).toBe("\n");
    expect(separatorBetween({ tag: "span", rect: r(0, 0) }, { tag: "span", rect: r(14, 0) })).toBe(" ");
    expect(separatorBetween({ tag: "span", rect: r(0, 0) }, { tag: "span", rect: r(10, 0) })).toBe("");
    expect(separatorBetween({ tag: "span" }, { tag: "span" })).toBe("");
  });
  it("matches text the way :text() does: substring, any case, collapsed whitespace", () => {
    expect(textMatches("yes, and", "  Yes,\n and always")).toBe(true);
    expect(textMatches(/I trust this folder/, "Yes, I trust this folder")).toBe(true);
    expect(textMatches("No", "Yes")).toBe(false);
  });
});

describe("cropRect", () => {
  it("maps a viewport rect into a Retina window shot below its title bar", () => {
    // 800x600 viewport, 2x, a 28 pt title bar
    expect(cropRect({ imgW: 1600, imgH: 1256, viewW: 800, viewH: 600, rect: { x: 10, y: 20, w: 100, h: 50 } })).toEqual({ x: 20, y: 96, w: 200, h: 100 });
  });
  it("clamps to the image and refuses an empty crop", () => {
    expect(cropRect({ imgW: 100, imgH: 100, viewW: 100, viewH: 100, rect: { x: 90, y: 90, w: 50, h: 50 } })).toEqual({ x: 90, y: 90, w: 10, h: 10 });
    expect(cropRect({ imgW: 100, imgH: 100, viewW: 100, viewH: 100, rect: { x: 0, y: 0, w: 0, h: 10 } })).toBe(null);
    expect(cropRect({ imgW: 0, imgH: 100, viewW: 100, viewH: 100, rect: { x: 0, y: 0, w: 5, h: 5 } })).toBe(null);
  });
});

// A fake `/ui/query`: named roots, then `> :nth-child(k)` steps, first match, text capped at 400.
function fakeDom(roots) {
  const textOf = (n) => (typeof n === "string" ? n : (n.text ?? "") + (n.kids ?? []).map(textOf).join(""));
  const resolve = (sel) => {
    const m = /^(.*?)((?: > :nth-child\(\d+\))*)$/.exec(sel);
    let node = roots[m[1]];
    // a string is a text node: it carries text but is no element for :nth-child to count
    for (const k of m[2].matchAll(/:nth-child\((\d+)\)/g)) node = node ? (node.kids ?? []).filter((x) => typeof x !== "string")[Number(k[1]) - 1] : undefined;
    return node;
  };
  const calls = [];
  return {
    calls,
    query: async (sel) => {
      calls.push(sel);
      const n = resolve(sel);
      if (n === undefined) return { ok: false, error: `NOT_FOUND:${sel}` };
      if (n.fail) return { ok: false, error: n.fail };
      const visible = n.visible !== false;
      return { ok: true, tag: n.tag ?? "div", rect: n.rect, matches: n.matches ?? 1, text: textOf(n).trim().slice(0, 400), visible };
    },
  };
}

describe("UiPage composed reads", () => {
  const long = (w) => `${w} `.repeat(120); // 480+ chars: over the cap
  it("returns a short text as the verb gave it", async () => {
    const page = new UiPage({ port: 1 });
    page.drv = fakeDom({ ".x": { kids: ["hello"] } });
    expect(await page.locator(".x").innerText()).toBe("hello");
  });
  it("walks a capped element's visible children, skipping a hidden subtree", async () => {
    const page = new UiPage({ port: 1 });
    page.drv = fakeDom({
      ".pane": {
        kids: [
          { kids: [long("alpha")] },
          { visible: false, kids: [{ visible: false, kids: ["SECRET"] }] }, // display:none
          { visible: false, kids: [{ kids: ["contents-child"] }] }, // display:contents wrapper
          { kids: ["omega tail"] },
        ],
      },
    });
    const t = await page.locator(".pane").innerText();
    expect(t).toContain("alpha alpha");
    expect(t.length).toBeGreaterThan(400);
    expect(t).toContain("contents-child");
    expect(t).toContain("omega tail");
    expect(t).not.toContain("SECRET");
  });
  it("finds the deepest element carrying a text, and clicks it by its structural path", async () => {
    const page = new UiPage({ port: 1 });
    const dom = fakeDom({
      "[data-testid=pty-auq-card]": { kids: [{ kids: ["Do you trust this folder?"] }, { kids: [{ kids: ["Yes, I trust this folder"] }, { kids: ["No, exit"] }] }] },
    });
    const clicked = [];
    page.drv = { ...dom, click: async (sel) => (clicked.push(sel), { ok: true }) };
    await page.locator("[data-testid=pty-auq-card]").last().getByText(/I trust this folder/).first().click({ timeout: 100 });
    expect(clicked).toEqual(["[data-testid=pty-auq-card] > :nth-child(2) > :nth-child(1)"]);
    await page.locator(`[data-testid=auq-modal] :text("No"), [data-testid=pty-auq-card] :text("No")`).last().click({ timeout: 100 });
    expect(clicked[1]).toBe("[data-testid=pty-auq-card] > :nth-child(2) > :nth-child(2)");
  });
  it("turns .last() of a pane into :nth-last-child and chains into it", async () => {
    const page = new UiPage({ port: 1 });
    const typed = [];
    page.drv = {
      query: async (sel) => ({ ok: sel.startsWith(".lc-grid > :nth-last-child(1 of .lc-pane)"), visible: true, text: "" }),
      type: async (sel, text) => (typed.push([sel, text]), { ok: true }),
    };
    await page.locator(".lc-grid > .lc-pane").last().locator("[data-testid=composer]").first().fill("hi", { timeout: 100 });
    expect(typed).toEqual([[".lc-grid > :nth-last-child(1 of .lc-pane) [data-testid=composer]", "hi"]]);
  });
  it("a click that never finds its element throws, as Playwright's does", async () => {
    const page = new UiPage({ port: 1 });
    page.drv = { query: async () => ({ ok: false, error: "NOT_FOUND" }) };
    await expect(page.locator(".nope").click({ timeout: 50 })).rejects.toThrow(/not found/);
    expect(await page.locator(".nope").isVisible()).toBe(false);
  });
  it("aims a locator's key at that element (B341: the capture key reaches the pane it names)", async () => {
    const page = new UiPage({ port: 1 });
    const keys = [];
    const dom = fakeDom({ ".pane .head": { kids: ["alpha"] } });
    page.drv = { ...dom, key: async (key, modifiers, sel) => (keys.push([key, modifiers, sel]), { ok: true }) };
    await page.locator(".pane .head").press(CAPTURE_KEY);
    expect(keys).toEqual([["B", ["ctrl", "shift"], ".pane .head"]]);
  });
  it("sends a key with its modifiers to the focused element", async () => {
    const page = new UiPage({ port: 1 });
    const keys = [];
    page.drv = { key: async (key, modifiers) => (keys.push([key, modifiers]), { ok: true }) };
    await page.keyboard.press(qaKey("ctrl-u", "darwin"));
    expect(keys).toEqual([["U", ["ctrl"]]]);
  });
});

describe("UiPage text: line breaks and the walk's budget", () => {
  it("separates blocks with newlines, as innerText does", async () => {
    const page = new UiPage({ port: 1 });
    page.drv = fakeDom({ ".lc-sidebar": { kids: [{ kids: ["Projects"] }, { kids: ["C01"] }] } });
    expect(await page.locator(".lc-sidebar").innerText()).toBe("Projects\nC01");
  });
  it("keeps loose text nodes: a paragraph with one bold word answers its own text", async () => {
    const page = new UiPage({ port: 1 });
    page.drv = fakeDom({ ".p": { kids: ["Hello ", { kids: ["big"] }, " world"] } });
    expect(await page.locator(".p").innerText()).toBe("Hello big world");
  });
  it("stops walking for line breaks once the soft budget is spent", async () => {
    const page = new UiPage({ port: 1 });
    const dom = fakeDom({ ".list": { kids: Array.from({ length: 900 }, (_, i) => ({ kids: [{ kids: [`r${i}`] }] })) } });
    page.drv = dom;
    const t = await page.locator(".list").innerText();
    expect(t).toContain("r0");
    expect(t).toContain("r899");
    expect(dom.calls.length).toBeLessThan(4100);
  });
});

describe("UiPage review fixes (B303)", () => {
  it("reads inline spans on one line as their own text: the spaces are text nodes", async () => {
    const page = new UiPage({ port: 1 });
    const r = (x) => ({ x, y: 0, w: 40, h: 10 });
    page.drv = fakeDom({ ".st": { kids: [{ tag: "span", rect: r(0), kids: ["working"] }, " ", { tag: "span", rect: r(44), kids: ["3s"] }] } });
    const t = await page.locator(".st").innerText();
    expect(t).toBe("working 3s");
    expect(/working \d/.test(t)).toBe(true);
  });
  it("a column of spans still reads one per line", async () => {
    const page = new UiPage({ port: 1 });
    const r = (y) => ({ x: 0, y, w: 40, h: 10 });
    page.drv = fakeDom({ ".m": { kids: [{ tag: "span", rect: r(0), kids: ["5h"] }, { tag: "span", rect: r(12), kids: ["21%"] }] } });
    expect(await page.locator(".m").innerText()).toBe("5h\n21%");
  });
  it("a child query that fails for any reason but NOT_FOUND throws instead of cutting the text", async () => {
    const page = new UiPage({ port: 1 });
    page.drv = fakeDom({ ".pane": { kids: [{ kids: ["x ".repeat(300)] }, { fail: "NO_UI_RESPONSE" }, { kids: ["newest bubble"] }] } });
    await expect(page.locator(".pane").innerText()).rejects.toThrow(/NO_UI_RESPONSE/);
  });
  it("marks a text the walk could not finish, and notes it for the case", async () => {
    const page = new UiPage({ port: 1 });
    // 2100 children of a capped element: past the per-element child cap
    page.drv = fakeDom({ ".big": { kids: Array.from({ length: 2100 }, (_, i) => ({ kids: [`row${i} `] })) } });
    const t = await page.locator(".big").innerText();
    expect(t.endsWith(TRUNCATED_MARK)).toBe(true);
    expect(page.takeNotes().join(" ")).toMatch(/truncated/);
  });
  it("last() of several matches goes on with the last one, and a text is looked for in all of them", async () => {
    const page = new UiPage({ port: 1 });
    const rows = { 0: ["r0", "C46 old"], 1: ["r1", "C47 mine"], 2: ["r2", "C52 other"] };
    const clicked = [];
    page.drv = {
      query: async (sel, { nth } = {}) => {
        const one = nth === undefined ? Object.values(rows).find(([p]) => p === sel) : Object.values(rows).at(nth);
        if (nth === undefined && sel === "[data-row]") return { ok: true, visible: true, matches: 3, text: "C46 old" };
        return one ? { ok: true, visible: true, matches: 1, text: one[1], path: one[0] } : { ok: false, error: `NOT_FOUND:${sel}` };
      },
      click: async (sel) => (clicked.push(sel), { ok: true }),
    };
    await page.locator("[data-row]").last().click({ timeout: 100 });
    await page.locator('[data-row] :text("C47")').last().click({ timeout: 100 });
    await page.locator('[data-row]:has-text("C46")').last().click({ timeout: 100 });
    expect(clicked).toEqual(["r2", "r1", "r0"]);
    expect(splitHasText('.a:has-text("x y") .b')).toEqual({ css: ".a", text: "x y", rest: " .b" });
    expect(splitHasText(".a .b")).toBeNull();
    expect(page.takeNotes()).toEqual([]);
  });
  it("clicks a control that takes the pointer only on hover, and says so; a covered one stays refused", async () => {
    const page = new UiPage({ port: 1 });
    const forced = [];
    let hoverOnly = true;
    page.drv = {
      query: async () => ({ ok: true, visible: true, matches: 1, text: "Rewind", value: "typed" }),
      click: async (sel, { force }) => (force ? (forced.push(sel), { ok: true }) : { ok: false, error: `OCCLUDED:${sel} by div` }),
      evaluate: async () => ({ ok: true, value: hoverOnly }),
    };
    await page.locator(".chip").click({ timeout: 100 });
    expect(forced).toEqual([".chip"]);
    expect(page.takeNotes().join(" ")).toMatch(/on hover only/);
    hoverOnly = false;
    await expect(page.locator(".chip").click({ timeout: 50 })).rejects.toThrow(/OCCLUDED/);
    expect(await page.locator(".box").inputValue()).toBe("typed");
  });
  it("takes the web view's own shot when Screen Recording is refused", async () => {
    const page = new UiPage({ port: 1, pid: 42 });
    const snaps = [];
    page.windowId = () => 77;
    page.log = () => {};
    page.drv = {
      screenshot: async () => ({ ok: false, error: "SCREEN_RECORDING_DENIED" }),
      snapshot: async (p) => (snaps.push(p), { ok: true }),
    };
    await page.screenshot({ path: "/opt/a.png" });
    await page.screenshot({ path: "/opt/b.png" });
    expect(snaps).toEqual(["/opt/a.png", "/opt/b.png"]);
    await expect(page.screenshot({ path: "/opt/c.png", titleBar: true })).rejects.toThrow(/SCREEN_RECORDING/);
  });
  it("records a last() that fell back to the first of several matches", async () => {
    const page = new UiPage({ port: 1 });
    page.drv = fakeDom({ "[data-testid=pty-auq-card]": { matches: 2, kids: ["Yes"] } });
    expect(await page.locator("[data-testid=pty-auq-card]").last().isVisible()).toBe(true);
    const notes = page.takeNotes();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/2 matches, the FIRST was used/);
    // once per case, not once per poll
    await page.locator("[data-testid=pty-auq-card]").last().isVisible();
    expect(page.takeNotes()).toHaveLength(0);
    page.resetNotes();
    await page.locator("[data-testid=pty-auq-card]").last().isVisible();
    expect(page.takeNotes()).toHaveLength(1);
  });
  it("a box's words are no part of the page's text", async () => {
    const page = new UiPage({ port: 1 });
    page.drv = fakeDom({ ".pane": { kids: [{ kids: ["the bubble"] }, { kids: [{ tag: "textarea", kids: ["back in the box"] }] }] }, ".pane textarea": { tag: "textarea", kids: ["back in the box"] } });
    const t = await page.locator(".pane").innerText();
    expect(t).toContain("the bubble");
    expect(t).not.toContain("back in the box");
  });
  it("a single match is first and last at once: nothing to note", async () => {
    const page = new UiPage({ port: 1 });
    page.drv = fakeDom({ "[data-testid=pty-auq-card]": { kids: ["Yes"] } });
    await page.locator("[data-testid=pty-auq-card]").last().isVisible();
    expect(page.takeNotes()).toEqual([]);
  });
  it("an unknown window id takes the web view's snapshot, never the region fallback (B329)", async () => {
    const page = new UiPage({ port: 1, pid: 42 });
    const shots = [];
    const snaps = [];
    page.windowId = () => null;
    page.drv = {
      screenshot: async (...a) => (shots.push(a), { ok: true }),
      snapshot: async (...a) => (snaps.push(a), { ok: true }),
    };
    await page.screenshot({ path: "/opt/x.png" });
    expect(shots).toEqual([]);
    expect(snaps).toEqual([["/opt/x.png"]]);
    expect(page.takeNotes().join(" ")).toMatch(/no on-screen window for pid 42/);
    // a case that judges the title bar refuses the page-only snapshot
    await expect(page.screenshot({ path: "/opt/y.png", titleBar: true })).rejects.toThrow(/needs the title bar/);
    expect(snaps).toEqual([["/opt/x.png"]]);
    page.windowId = () => 77;
    await page.screenshot({ path: "/opt/x.png", titleBar: true });
    expect(shots).toEqual([["/opt/x.png", 77]]);
  });
});
