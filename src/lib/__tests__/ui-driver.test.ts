// @vitest-environment jsdom
// T1751 (s832) — the driver channel's DOM half, in jsdom.
//
// What these pin is the honesty contract as much as the behaviour: every verb either acts on an
// element it found, or says by name what it did not find. A driver that reports a click on a
// selector that matched nothing is worse than no driver, because the audit then reads as green.

import { describe, it, expect, beforeEach } from "vitest";
import { runUiDriverCommand, shouldHandleDriverCommand } from "../ui-driver";
import { carriesFiles, fileUriListToPaths } from "../clipboard-files";

function mount(html: string): Document {
  document.body.innerHTML = html;
  return document;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("runUiDriverCommand — selectors", () => {
  it("an unmatched selector is NOT_FOUND, never a silent pass", () => {
    const doc = mount("<div></div>");
    const r = runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='nope']" } }, doc);
    expect(r.ok).toBe(false);
    expect(r.error).toBe("NOT_FOUND:[data-testid='nope']");
  });

  it("a malformed selector says so instead of throwing", () => {
    const doc = mount("<div></div>");
    const r = runUiDriverCommand({ verb: "query", payload: { selector: "[" } }, doc);
    expect(r.ok).toBe(false);
    expect(r.error).toBe("BAD_SELECTOR:[");
  });

  it("`nth` reads one of several matches and answers a path the next verb takes", () => {
    const doc = mount("<ul><li><b>old</b></li><li><b>new</b></li></ul>");
    const last = runUiDriverCommand({ verb: "query", payload: { selector: "li b", nth: -1 } }, doc);
    expect(last).toMatchObject({ ok: true, text: "new", matches: 2 });
    expect(doc.querySelectorAll(last.path!)).toHaveLength(1);
    expect(runUiDriverCommand({ verb: "query", payload: { selector: last.path! } }, doc).text).toBe("new");
    expect(runUiDriverCommand({ verb: "query", payload: { selector: "li b", nth: 2 } }, doc).ok).toBe(false);
  });

  it("a missing selector is refused", () => {
    const doc = mount("<div></div>");
    expect(runUiDriverCommand({ verb: "query", payload: {} }, doc).error).toBe("selector is required");
  });

  it("query reports text, tag and how many elements matched", () => {
    const doc = mount("<span class='x'>first</span><span class='x'>second</span>");
    const r = runUiDriverCommand({ verb: "query", payload: { selector: ".x" } }, doc);
    expect(r.ok).toBe(true);
    expect(r.text).toBe("first");
    expect(r.tag).toBe("span");
    expect(r.matches).toBe(2);
  });

  it("query calls a display:none element not visible", () => {
    const doc = mount("<div id='h' style='display:none'>hidden</div>");
    expect(runUiDriverCommand({ verb: "query", payload: { selector: "#h" } }, doc).visible).toBe(false);
  });
});

describe("runUiDriverCommand — click", () => {
  it("dispatches a bubbling click the app's own handler sees", () => {
    const doc = mount("<div id='root'><button data-testid='go'>Go</button></div>");
    let seen = 0;
    doc.getElementById("root")!.addEventListener("click", () => { seen += 1; });
    const r = runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='go']" } }, doc);
    expect(r.ok).toBe(true);
    expect(seen).toBe(1);
    expect(r.text).toBe("Go");
  });

  it("refuses a disabled control by name rather than reporting a click", () => {
    const doc = mount("<button data-testid='go' disabled>Go</button>");
    const r = runUiDriverCommand({ verb: "click", payload: { selector: "[data-testid='go']" } }, doc);
    expect(r.ok).toBe(false);
    expect(r.error).toBe("DISABLED:[data-testid='go']");
  });
});

describe("runUiDriverCommand — paste (T1855)", () => {
  // 1x1 PNG, the bytes do not matter to the verb - only that they arrive as an image file.
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

  it("delivers the image as a clipboard file item the app's paste handler can read", async () => {
    const doc = mount("<textarea data-testid='composer'></textarea>");
    let got: { kind: string; type: string; bytes: number } | null = null;
    const pending: Promise<void>[] = [];
    doc.querySelector("textarea")!.addEventListener("paste", (e) => {
      const it = [...((e as ClipboardEvent).clipboardData?.items ?? [])][0]!;
      const f = it.getAsFile()!;
      e.preventDefault();
      pending.push(
        f.arrayBuffer().then((b) => {
          got = { kind: it.kind, type: it.type, bytes: b.byteLength };
        }),
      );
    });
    const r = runUiDriverCommand(
      { verb: "paste", payload: { selector: "[data-testid='composer']", imageBase64: PNG } },
      doc,
    );
    await Promise.all(pending);
    expect(r.ok).toBe(true);
    expect(r.handled).toBe(true);
    expect(got).toEqual({ kind: "file", type: "image/png", bytes: atob(PNG).length });
  });

  it("reports handled:false when nothing took the paste", () => {
    const doc = mount("<textarea data-testid='composer'></textarea>");
    const r = runUiDriverCommand(
      { verb: "paste", payload: { selector: "[data-testid='composer']", imageBase64: PNG } },
      doc,
    );
    expect(r.ok).toBe(true);
    expect(r.handled).toBe(false);
  });

  it("T1874: pastes FILES as a file manager copy does (Files + text/uri-list), the composer's file path", () => {
    const doc = mount("<textarea data-testid='composer'></textarea>");
    let seen: { carries: boolean; paths: string[] } | null = null;
    doc.querySelector("textarea")!.addEventListener("paste", (e) => {
      const dt = (e as ClipboardEvent).clipboardData as DataTransfer;
      seen = { carries: carriesFiles(dt), paths: fileUriListToPaths(dt.getData("text/uri-list")) };
      e.preventDefault();
    });
    const r = runUiDriverCommand(
      { verb: "paste", payload: { selector: "[data-testid='composer']", paths: ["C:\\Users\\me\\proj\\notes.txt", "/tmp/a b.md"] } },
      doc,
    );
    expect(r.ok).toBe(true);
    expect(r.handled).toBe(true);
    expect(seen).toEqual({ carries: true, paths: ["C:\\Users\\me\\proj\\notes.txt", "/tmp/a b.md"] });
  });

  it("refuses a missing or broken image by name", () => {
    const doc = mount("<textarea data-testid='composer'></textarea>");
    const sel = "[data-testid='composer']";
    expect(runUiDriverCommand({ verb: "paste", payload: { selector: sel } }, doc).error).toBe(
      "imageBase64 is required",
    );
    expect(runUiDriverCommand({ verb: "paste", payload: { selector: sel, imageBase64: "%%%" } }, doc).error).toBe(
      "imageBase64 is not base64",
    );
  });

  it("query answers a textarea's value, so a probe can see the composer empty", () => {
    const doc = mount("<textarea data-testid='composer'></textarea>");
    (doc.querySelector("textarea") as HTMLTextAreaElement).value = "draft";
    const r = runUiDriverCommand({ verb: "query", payload: { selector: "[data-testid='composer']" } }, doc);
    expect(r.value).toBe("draft");
  });
});

describe("runUiDriverCommand — type", () => {
  it("sets the value through the native setter and fires input (React-controlled inputs)", () => {
    const doc = mount("<textarea data-testid='composer'></textarea>");
    const events: string[] = [];
    doc.querySelector("textarea")!.addEventListener("input", () => events.push("input"));
    const r = runUiDriverCommand(
      { verb: "type", payload: { selector: "[data-testid='composer']", text: "hello" } },
      doc,
    );
    expect(r.ok).toBe(true);
    expect(r.value).toBe("hello");
    expect(events).toEqual(["input"]);
    expect((doc.querySelector("textarea") as HTMLTextAreaElement).value).toBe("hello");
  });

  it("says NOT_TYPEABLE for an element that holds no text", () => {
    const doc = mount("<div data-testid='x'>plain</div>");
    const r = runUiDriverCommand({ verb: "type", payload: { selector: "[data-testid='x']", text: "a" } }, doc);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("NOT_TYPEABLE:div");
  });
});

describe("runUiDriverCommand — key", () => {
  it("sends keydown/keyup with the modifiers it was given", () => {
    const doc = mount("<input data-testid='in' />");
    const seen: Array<{ type: string; key: string; meta: boolean }> = [];
    const el = doc.querySelector("input")!;
    for (const t of ["keydown", "keyup"]) {
      el.addEventListener(t, (e) => {
        const k = e as KeyboardEvent;
        seen.push({ type: t, key: k.key, meta: k.metaKey });
      });
    }
    const r = runUiDriverCommand(
      { verb: "key", payload: { selector: "[data-testid='in']", key: "Enter", modifiers: ["meta"] } },
      doc,
    );
    expect(r.ok).toBe(true);
    expect(seen).toEqual([
      { type: "keydown", key: "Enter", meta: true },
      { type: "keyup", key: "Enter", meta: true },
    ]);
  });

  it("with no selector it addresses the focused element, like a real keystroke", () => {
    const doc = mount("<input data-testid='in' />");
    const el = doc.querySelector("input")! as HTMLInputElement;
    el.focus();
    let hits = 0;
    el.addEventListener("keydown", () => { hits += 1; });
    expect(runUiDriverCommand({ verb: "key", payload: { key: "a" } }, doc).ok).toBe(true);
    expect(hits).toBe(1);
  });

  it("refuses an empty key", () => {
    const doc = mount("<input data-testid='in' />");
    expect(runUiDriverCommand({ verb: "key", payload: { key: "" } }, doc).error).toBe("key is required");
  });
});

describe("runUiDriverCommand — scroll", () => {
  it("moves scrollTop and reports the position it reached", () => {
    const doc = mount("<div data-testid='scroller'>content</div>");
    const el = doc.querySelector("[data-testid='scroller']") as HTMLElement;
    // jsdom has no layout: scrollTop only holds a value we can read back if the element pretends
    // to be scrollable. That is exactly why the geometry assertions live in the live probe.
    Object.defineProperty(el, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(el, "clientHeight", { value: 200, configurable: true });
    let wheels = 0;
    el.addEventListener("wheel", () => { wheels += 1; });
    const r = runUiDriverCommand({ verb: "scroll", payload: { selector: "[data-testid='scroller']", dy: 300 } }, doc);
    expect(r.ok).toBe(true);
    expect(r.scrollHeight).toBe(1000);
    expect(r.clientHeight).toBe(200);
    expect(wheels).toBe(1);
  });
});

// s839 obs 5 — WHO answers a driver command.
//
// The audit reported "the detached window renders the main shell": `/orchestrator/spawn` created
// `detached_<label>_<sid8>`, and `/ui/query` on that label came back with the main shell's DOM.
// The cause was not the route (see window-route.test.ts) but the channel: a JS `listen()` is
// registered on EventTarget::Any, so the main window's bridge heard a command addressed to the
// detached window and answered first. This predicate is the fix, and this is its contract.
describe("shouldHandleDriverCommand — which window may answer", () => {
  it("answers only when the label names THIS window", () => {
    expect(shouldHandleDriverCommand("detached_alpha_abc12345", "detached_alpha_abc12345")).toBe(true);
    expect(shouldHandleDriverCommand("detached_alpha_abc12345", "main")).toBe(false);
    expect(shouldHandleDriverCommand("main", "detached_alpha_abc12345")).toBe(false);
  });

  it("treats a missing label as the main window, never as a broadcast", () => {
    // A broadcast with a bridge in every window is a race whose first answer wins — which is the
    // failure being fixed, not a fallback.
    expect(shouldHandleDriverCommand(undefined, "main")).toBe(true);
    expect(shouldHandleDriverCommand("", "main")).toBe(true);
    expect(shouldHandleDriverCommand("  ", "main")).toBe(true);
    expect(shouldHandleDriverCommand(undefined, "detached_alpha_abc12345")).toBe(false);
    expect(shouldHandleDriverCommand(null, "detached_ptydebug_abc12345")).toBe(false);
  });
});
