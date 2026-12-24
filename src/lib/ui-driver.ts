// T1751 (s832) — the DOM half of the UI driver channel.
//
// One pure function turns a driver command into a REAL DOM event on a REAL element, so an audit
// of the running app costs the owner nothing: no cursor taken, no focus stolen, the window may sit
// behind others. The Rust half (`src-tauri/src/ui_driver.rs`) owns the transport and the flag gate.
//
// Pure on purpose: `document` is a parameter, so every behaviour below is testable in jsdom -- the
// thing an OS-input driver can never be.
//
// Honesty rule, same as the rest of the e2e surface: nothing reports a success it did not observe.
// A selector that matched nothing comes back `ok: false` with `NOT_FOUND:<selector>`; a verb that
// does not apply to the element it found says which element it found.

export type UiDriverVerb = "click" | "type" | "key" | "scroll" | "query" | "paste";

export interface UiDriverCommand {
  verb: UiDriverVerb;
  payload: Record<string, unknown>;
}

export interface UiDriverAnswer {
  ok: boolean;
  error?: string;
  /** trimmed textContent of the element the command addressed (capped) */
  text?: string;
  rect?: { x: number; y: number; w: number; h: number };
  visible?: boolean;
  /** `type` echoes the value it left behind; `scroll` echoes the position it reached */
  value?: string;
  scrollTop?: number;
  scrollHeight?: number;
  clientHeight?: number;
  scrollWidth?: number;
  clientWidth?: number;
  /** how many elements the selector matched (1 unless the page is ambiguous) */
  matches?: number;
  /** `paste`: the app called preventDefault, i.e. it took the clipboard content itself */
  handled?: boolean;
  tag?: string;
  /** `query` with `nth`: a selector that names this very element, for the verb that follows */
  path?: string;
}

/**
 * s839 obs 5 — WHICH window answers a driver command.
 *
 * The Rust side addresses one webview with `emit_to(label, …)`, but a JS `listen()` registers on
 * `EventTarget::Any`, and an Any listener receives events emitted at every target. So with a
 * detached window open, BOTH bridges saw the same command and the main window — the one that is
 * always mounted and always fast — answered first: `/ui/query` on a detached label came back with
 * the MAIN SHELL's DOM, and the audit concluded the detached window renders the main shell. It was
 * the instrument, not the window. This predicate is the filter that makes the label mean what the
 * README says it means.
 *
 * No label = the main window, exactly as documented ("Without a `label` the command still goes to
 * the main window, as before") — not a broadcast whose first answer wins.
 */
export const MAIN_WINDOW_LABEL = "main";

export function shouldHandleDriverCommand(
  target: string | undefined | null,
  windowLabel: string,
): boolean {
  const wanted = typeof target === "string" ? target.trim() : "";
  return wanted ? wanted === windowLabel : windowLabel === MAIN_WINDOW_LABEL;
}

const TEXT_CAP = 400;

function fail(error: string): UiDriverAnswer {
  return { ok: false, error };
}

function describe(el: Element): UiDriverAnswer {
  const rect = el.getBoundingClientRect();
  // jsdom has no layout engine, so every rect is 0x0 there. `visible` is therefore computed from
  // the style too, and a test that needs real geometry has to run against the real window.
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  const hiddenByStyle =
    style?.display === "none" || style?.visibility === "hidden" || style?.opacity === "0";
  return {
    ok: true,
    tag: el.tagName.toLowerCase(),
    text: (el.textContent ?? "").trim().slice(0, TEXT_CAP),
    rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
    visible: !hiddenByStyle && (rect.width > 0 || rect.height > 0),
    // Geometry rides on EVERY answer because the defect class it settles (a pane that scrolls
    // sideways) is invisible to a screenshot and unavailable in jsdom, which has no layout.
    scrollTop: el.scrollTop,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  };
}

function find(doc: Document, selector: unknown): Element | string {
  if (typeof selector !== "string" || !selector.trim()) return "selector is required";
  let all: NodeListOf<Element>;
  try {
    all = doc.querySelectorAll(selector);
  } catch {
    return `BAD_SELECTOR:${selector}`;
  }
  if (all.length === 0) return `NOT_FOUND:${selector}`;
  return all[0]!;
}

/** The element's place in the document as a selector no other element matches. */
function pathOf(el: Element): string {
  const steps: string[] = [];
  for (let at: Element | null = el; at; at = at.parentElement) {
    const above: Element | null = at.parentElement;
    steps.unshift(above ? `:nth-child(${[...above.children].indexOf(at) + 1})` : at.tagName.toLowerCase());
  }
  return steps.join(" > ");
}

/**
 * React's controlled inputs listen to the NATIVE value setter, not to `el.value = x` -- assigning
 * directly updates the DOM and leaves React's state behind, so the next render wipes it. This is
 * the standard workaround: call the prototype setter, then dispatch `input`.
 */
function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
}

/** What a mouse click moves focus to: the nearest focusable ancestor (or the element itself). */
const FOCUSABLE =
  "button, input, select, textarea, a[href], [tabindex], [contenteditable=''], [contenteditable='true']";

/** A short name for the element a click hit instead of its target: tag, test id or first class. */
function nameOf(el: Element): string {
  const tid = el.getAttribute("data-testid");
  const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/)[0] : "";
  return `${el.tagName.toLowerCase()}${tid ? `[data-testid=${tid}]` : cls ? `.${cls}` : ""}`;
}

/**
 * B341 review S2: can a real pointer click `el` at its centre? Refused by name when it cannot:
 * `NOT_VISIBLE` (display none / visibility hidden, or no box) and `OCCLUDED` (another element sits
 * on the centre, e.g. a dialog's overlay). `force` skips the check. The geometry part needs a
 * layout engine: jsdom has none (no `elementFromPoint`, every rect 0x0), so there only the style
 * part runs. An element whose centre is outside the viewport is scrolled into view first, as a
 * user (or Playwright) would.
 */
function clickBlocker(el: Element, doc: Document, win: Window & typeof globalThis, selector: string): string | null {
  const style = win.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return `NOT_VISIBLE:${selector}`;
  if (typeof doc.elementFromPoint !== "function") return null;
  let r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0 || el.getClientRects().length === 0) return `NOT_VISIBLE:${selector} (no box)`;
  const centreOut = (rr: DOMRect) => {
    const cx = rr.x + rr.width / 2;
    const cy = rr.y + rr.height / 2;
    return cx < 0 || cy < 0 || cx >= win.innerWidth || cy >= win.innerHeight;
  };
  if (centreOut(r)) {
    (el as HTMLElement).scrollIntoView?.({ block: "nearest", inline: "nearest" });
    r = el.getBoundingClientRect();
    if (centreOut(r)) return `NOT_VISIBLE:${selector} (outside the viewport)`;
  }
  const at = () => doc.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  let hit = at();
  if (hit !== el && !el.contains(hit)) {
    // scrolled out of its own list: its centre lies in the window, under what stands beside the list
    (el as HTMLElement).scrollIntoView?.({ block: "nearest", inline: "nearest" });
    r = el.getBoundingClientRect();
    hit = at();
  }
  if (!hit) return `OCCLUDED:${selector} (nothing at its centre)`;
  if (hit !== el && !el.contains(hit)) return `OCCLUDED:${selector} by ${nameOf(hit)}`;
  return null;
}

/**
 * B341: the sequence a real primary-button mouse click dispatches, at the element's centre.
 *
 * A bare `el.click()` sends `click` only, and much of the app acts earlier: a pane activates on
 * pointerdown (PaneShell's onPointerDownCapture), a Radix menu opens on pointerdown. So the driver
 * fires what a browser fires: pointerover/enter, mouseover/enter, pointerdown, mousedown, focus,
 * pointerup, mouseup, click. As in a browser, a cancelled pointerdown suppresses the compatibility
 * mouse events (mousedown/mouseup) but not the click, a cancelled mousedown keeps focus where it
 * was, and a press on content nothing focusable holds blurs the focused element.
 *
 * Returns an error when the click could not complete: an element its own pointerdown or mousedown
 * removed from the document (review S1) is not reported as clicked.
 */
function dispatchRealClick(el: Element, win: Window & typeof globalThis, selector: string): string | null {
  const r = el.getBoundingClientRect();
  const clientX = r.x + r.width / 2;
  const clientY = r.y + r.height / 2;
  const base = { clientX, clientY, screenX: clientX, screenY: clientY, view: win };
  const mouse = (type: string, init: MouseEventInit = {}) =>
    new win.MouseEvent(type, { bubbles: true, cancelable: true, composed: true, ...base, button: 0, ...init });
  // A webview without PointerEvent still has React's pointer listeners: a MouseEvent named
  // `pointerdown` reaches them, with the pointer fields defined on it.
  const pointer = (type: string, init: MouseEventInit = {}): Event => {
    const pinit = { bubbles: true, cancelable: true, composed: true, ...base, button: 0, pointerId: 1, pointerType: "mouse", isPrimary: true, width: 1, height: 1, ...init };
    if (typeof win.PointerEvent === "function") return new win.PointerEvent(type, pinit);
    const ev = new win.MouseEvent(type, pinit);
    for (const [k, v] of Object.entries({ pointerId: 1, pointerType: "mouse", isPrimary: true })) {
      Object.defineProperty(ev, k, { value: v });
    }
    return ev;
  };
  const enter = { bubbles: false, cancelable: false };
  const detached = (phase: string) => `DETACHED_ON_${phase}:${selector} (the element left the document; nothing was clicked)`;

  el.dispatchEvent(pointer("pointerover"));
  el.dispatchEvent(pointer("pointerenter", enter));
  el.dispatchEvent(mouse("mouseover"));
  el.dispatchEvent(mouse("mouseenter", enter));

  const down = pointer("pointerdown", { buttons: 1 });
  el.dispatchEvent(down);
  if (!el.isConnected) return detached("POINTERDOWN");
  const compat = !down.defaultPrevented;
  // Focus is mousedown's default action: no mousedown (or a cancelled one), no focus move.
  let focusAllowed = compat;
  if (compat) {
    const md = mouse("mousedown", { buttons: 1, detail: 1 });
    el.dispatchEvent(md);
    if (!el.isConnected) return detached("MOUSEDOWN");
    focusAllowed = !md.defaultPrevented;
  }
  if (focusAllowed) {
    const doc = el.ownerDocument;
    const target = el.closest(FOCUSABLE) as HTMLElement | null;
    if (target) {
      if (target !== doc.activeElement) target.focus?.();
    } else if (doc.activeElement && doc.activeElement !== doc.body) {
      // A press on plain content (a transcript row) takes focus away from the composer.
      (doc.activeElement as HTMLElement).blur?.();
    }
  }
  el.dispatchEvent(pointer("pointerup", { buttons: 0 }));
  if (compat) el.dispatchEvent(mouse("mouseup", { buttons: 0, detail: 1 }));
  el.dispatchEvent(mouse("click", { buttons: 0, detail: 1 }));
  return null;
}

/** Execute one command against a document. The only entry point; the bridge does nothing else. */
export function runUiDriverCommand(cmd: UiDriverCommand, doc: Document): UiDriverAnswer {
  const p = cmd.payload ?? {};
  const win = doc.defaultView;
  if (!win) return fail("no window for this document");

  if (cmd.verb === "key") {
    // `key` may address the focused element instead of a selector -- that is how a real keystroke
    // behaves, and how Enter reaches a composer that was just typed into.
    const target =
      p.selector === undefined ? doc.activeElement ?? doc.body : find(doc, p.selector);
    if (typeof target === "string") return fail(target);
    const key = typeof p.key === "string" ? p.key : "";
    if (!key) return fail("key is required");
    const mods = Array.isArray(p.modifiers) ? (p.modifiers as string[]) : [];
    const init: KeyboardEventInit = {
      key,
      code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
      bubbles: true,
      cancelable: true,
      ctrlKey: mods.includes("ctrl"),
      shiftKey: mods.includes("shift"),
      altKey: mods.includes("alt"),
      metaKey: mods.includes("meta") || mods.includes("cmd"),
    };
    target.dispatchEvent(new win.KeyboardEvent("keydown", init));
    target.dispatchEvent(new win.KeyboardEvent("keyup", init));
    return { ...describe(target), matches: 1 };
  }

  const found = find(doc, p.selector);
  if (typeof found === "string") return fail(found);
  const el = found;
  const matches = doc.querySelectorAll(String(p.selector)).length;

  switch (cmd.verb) {
    case "query":
      // `nth` (0 = the first, -1 = the last) reads one of several matches; every other verb takes the first
      if (typeof p.nth === "number") {
        const one = [...doc.querySelectorAll(String(p.selector))].at(p.nth);
        if (!one) return fail(`NOT_FOUND:${String(p.selector)} at ${p.nth}`);
        return { ...describe(one), matches, path: pathOf(one) };
      }
      // An input's content is its value, not its textContent - a probe asking "did the composer
      // empty?" needs the value.
      if (el instanceof win.HTMLInputElement || el instanceof win.HTMLTextAreaElement) {
        return { ...describe(el), matches, value: el.value };
      }
      return { ...describe(el), matches };

    case "paste": {
      // T1855 (s850): an image on the clipboard, pasted into `selector` - the path a human Ctrl+V
      // of a screenshot takes (the app's own onPaste reads `clipboardData.items`). The clipboard
      // object is a minimal DataTransfer shape, so the verb behaves the same in jsdom and WebView2.
      //
      // T1874 (s852): `paths` instead pastes FILES the way a file manager copy arrives - `Files`
      // plus a `text/uri-list` of `file:` URIs - so the composer's file-attachment path (chips,
      // then the send) can be driven without the OS clipboard.
      if (Array.isArray(p.paths)) {
        const paths = p.paths.filter((x): x is string => typeof x === "string" && x.length > 0);
        if (paths.length === 0) return fail("paths is empty");
        const toUri = (path: string) => {
          const fwd = path.replace(/\\/g, "/");
          return `file://${fwd.startsWith("/") ? "" : "/"}${fwd.split("/").map(encodeURIComponent).join("/").replace(/^\/([A-Za-z])%3A/, "/$1:")}`;
        };
        const files = paths.map((path) => new win.File([], path.split(/[\\/]/).pop() ?? "file"));
        const uriList = paths.map(toUri).join("\r\n");
        const clipboardData = {
          items: files.map((f) => ({ kind: "file", type: "", getAsFile: () => f })),
          files,
          types: ["Files", "text/uri-list"],
          getData: (t: string) => (t === "text/uri-list" ? uriList : ""),
        };
        (el as HTMLElement).focus?.();
        const ev = new win.Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: clipboardData });
        el.dispatchEvent(ev);
        return { ...describe(el), matches, handled: ev.defaultPrevented };
      }
      const b64 = typeof p.imageBase64 === "string" ? p.imageBase64 : "";
      if (!b64) return fail("imageBase64 is required");
      const mime = typeof p.mime === "string" && p.mime ? p.mime : "image/png";
      let bytes: Uint8Array<ArrayBuffer>;
      try {
        bytes = Uint8Array.from(win.atob(b64), (c) => c.charCodeAt(0));
      } catch {
        return fail("imageBase64 is not base64");
      }
      const file = new win.File([bytes], "paste.png", { type: mime });
      const clipboardData = {
        items: [{ kind: "file", type: mime, getAsFile: () => file }],
        files: [file],
        types: ["Files"],
        getData: () => "",
      };
      (el as HTMLElement).focus?.();
      const ev = new win.Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "clipboardData", { value: clipboardData });
      el.dispatchEvent(ev);
      return { ...describe(el), matches, handled: ev.defaultPrevented };
    }

    case "click": {
      if (el instanceof win.HTMLElement && (el as HTMLButtonElement).disabled) {
        return fail(`DISABLED:${String(p.selector)}`);
      }
      const selector = String(p.selector);
      // `force: true` clicks an element a pointer could not reach (hidden, covered) - by request only.
      const blocked = p.force === true ? null : clickBlocker(el, doc, win, selector);
      if (blocked) return fail(blocked);
      const broken = dispatchRealClick(el, win, selector);
      if (broken) return fail(broken);
      return { ...describe(el), matches };
    }

    case "type": {
      const text = typeof p.text === "string" ? p.text : "";
      if (el instanceof win.HTMLInputElement || el instanceof win.HTMLTextAreaElement) {
        el.focus();
        setNativeValue(el, text);
        el.dispatchEvent(new win.Event("input", { bubbles: true }));
        el.dispatchEvent(new win.Event("change", { bubbles: true }));
        return { ...describe(el), matches, value: el.value };
      }
      if ((el as HTMLElement).isContentEditable) {
        (el as HTMLElement).focus();
        (el as HTMLElement).textContent = text;
        el.dispatchEvent(new win.Event("input", { bubbles: true }));
        return { ...describe(el), matches, value: text };
      }
      return fail(`NOT_TYPEABLE:${el.tagName.toLowerCase()} (${String(p.selector)})`);
    }

    case "scroll": {
      const dy = typeof p.dy === "number" ? p.dy : 0;
      const before = el.scrollTop;
      el.scrollTop = before + dy;
      // Both events: a `wheel` for handlers that read the gesture, a `scroll` for handlers that
      // read the position. The launcher's transcript uses the second, the mini-map the first.
      el.dispatchEvent(new win.WheelEvent("wheel", { deltaY: dy, bubbles: true, cancelable: true }));
      el.dispatchEvent(new win.Event("scroll", { bubbles: false }));
      return {
        ...describe(el),
        matches,
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      };
    }

    default:
      return fail(`UNKNOWN_VERB:${String((cmd as { verb: string }).verb)}`);
  }
}
