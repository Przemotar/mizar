// T1751 (s832) — the client side of the in-app UI driver channel.
//
// Every probe that wants to drive the RUNNING app on macOS goes through here. It posts to the
// launcher's own localhost server (the same port the orchestrator routes use), and the app turns
// each command into a real DOM event inside its webview. Nothing touches the OS cursor or the
// keyboard, so the owner keeps his machine while an audit runs, and the window may sit behind
// others.
//
// The channel answers only when the app was started with `--audit-driver` (or LC_AUDIT_DRIVER=1);
// otherwise every call comes back `UI_DRIVER_DISABLED` and a probe must SKIP, never pass.

import path from "node:path";
import { authHeaders, controlToken, missingTokenReason } from "./control-token.mjs";

const DEFAULT_PORT = 1436;

export class UiDriver {
  /**
   * `label` addresses ONE webview for every verb (s836 point 16). Omitted = the main window, which
   * is what the app's bridges now enforce on their side too (s839 obs 5: before that fix the main
   * window answered commands addressed to a detached one, and an audit read the main shell's DOM
   * as the detached window's).
   */
  constructor(port = DEFAULT_PORT, label = null) {
    this.port = port;
    this.label = label;
  }

  /** The same channel, pointed at another window. `drv.forWindow(labels[1]).query(sel)`. */
  forWindow(label) {
    return new UiDriver(this.port, label);
  }

  async call(verb, payload = {}) {
    if (this.label && payload.label === undefined) payload = { ...payload, label: this.label };
    let res;
    try {
      res = await fetch(`http://127.0.0.1:${this.port}/ui/${verb}`, {
        method: "POST",
        // s839: every /ui/* verb needs the launcher's per-launch token (a 0600 file only the
        // desktop user can read). Without it the app answers 403 UNAUTHORIZED, which a probe must
        // report as a SKIP - never as a pass, and never by calling unauthenticated.
        headers: authHeaders(this.port, { "Content-Type": "application/json" }),
        body: JSON.stringify(payload),
      });
    } catch (err) {
      return { ok: false, error: `TRANSPORT:${err?.message ?? String(err)}` };
    }
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return { ok: false, error: `NON_JSON:${text.slice(0, 120)}`, status: res.status };
    }
    // The HTTP status and the body's own `ok` must agree; report the status so a caller can tell
    // "the app refused" (403) from "the element was not there" (422).
    return { status: res.status, ...body, ok: body.ok ?? res.ok };
  }

  /** Is the channel armed? Returns {armed, verbs, windows}. Never throws. */
  async health() {
    const r = await this.call("health");
    // `windows` is the live label list (s839 obs 6) — a probe that drives a detached window reads
    // its label from here instead of guessing it from the log.
    if (r.driver === "armed") return { armed: true, verbs: r.verbs, windows: r.windows ?? [] };
    if (r.error === "UNAUTHORIZED") {
      return {
        armed: false,
        reason: controlToken(this.port)
          ? "the launcher refused the token this client holds"
          : missingTokenReason(this.port),
      };
    }
    if (r.error === "UI_DRIVER_DISABLED") {
      return {
        armed: false,
        reason:
          "the app was not started with --audit-driver (or LC_AUDIT_DRIVER=1), so it exposes no driver surface",
      };
    }
    return { armed: false, reason: r.error ?? `unexpected answer: ${JSON.stringify(r).slice(0, 120)}` };
  }

  /** `nth` (0 = the first, -1 = the last) reads one of several matches and answers its `path`. */
  query(selector, { nth } = {}) {
    return this.call("query", nth === undefined ? { selector } : { selector, nth });
  }
  /** `force` clicks an element a pointer could not reach (hidden, covered); default: refused by name. */
  click(selector, { force = false } = {}) {
    return this.call("click", force ? { selector, force: true } : { selector });
  }
  /** The value of one JavaScript expression in the page (a promise is waited for): `{ ok, value }`. */
  evaluate(expression) {
    return this.call("eval", { expression });
  }
  type(selector, text) {
    return this.call("type", { selector, text });
  }
  key(key, modifiers = [], selector) {
    return this.call("key", selector ? { key, modifiers, selector } : { key, modifiers });
  }
  scroll(selector, dy) {
    return this.call("scroll", { selector, dy });
  }
  resize(w, h) {
    return this.call("resize", { w, h });
  }
  /**
   * A window shot by `windowId` (a CGWindowID): `screencapture -l`, the window even when it is
   * behind others. B341: the app refuses a shot without one (SCREEN_REGION_REFUSED) - a screen
   * region photographs whatever is on top of the window. No id: use `snapshot` below.
   */
  screenshot(out, windowId) {
    // B418 (8): the app takes an absolute `out` only; a relative one is resolved here.
    return this.call("screenshot", { out: path.resolve(out), window_id: windowId });
  }
  /**
   * B329: the web view's own snapshot (macOS WKWebView): the page only, no title bar, no Screen
   * Recording. It paints a twin the WindowServer does not composite - on another Space, behind the
   * owner's full-screen window - where a window shot comes back one flat colour.
   */
  snapshot(out) {
    return this.call("screenshot", { out: path.resolve(out), source: "webview" });
  }
  /**
   * B349 (a): the native macOS traffic lights of the window, read off its NSWindow: each button's
   * frame in window-content points (top-left origin), the title bar height, the window frame, full
   * screen, and `check` - the app's own verdict that their centres sit on the header line.
   * Off macOS: `501 NOT_ON_THIS_PLATFORM`. `lightsVerdict(answer)` turns the answer into a result.
   */
  trafficLights() {
    return this.call("traffic-lights");
  }
}

/**
 * B349 (a): one `traffic-lights` answer as a probe result: `pass` / `fail` / `skip` and a line that
 * says why. A skip where there is nothing to measure (another platform, a full-screen or non-main
 * window) or where this client may not ask (no token: UNAUTHORIZED; an unarmed app:
 * UI_DRIVER_DISABLED - a probe SKIPs those, see `call` / the header); anything else that is not a
 * measured pass fails.
 */
export function lightsVerdict(answer) {
  const err = String(answer?.error ?? "");
  if (err.startsWith("NOT_ON_THIS_PLATFORM")) return { state: "skip", detail: err };
  if (err === "UNAUTHORIZED" || err === "UI_DRIVER_DISABLED") return { state: "skip", detail: err };
  if (!answer?.ok || !answer.check) return { state: "fail", detail: err || `no check in ${String(JSON.stringify(answer)).slice(0, 160)}` };
  const { verdict, problems = [], skipped_because, expected_centre_y } = answer.check;
  const centres = (answer.buttons ?? []).map((b) => `${b.name} ${b.centre_y ?? "-"}`).join(", ");
  if (verdict === "pass") return { state: "pass", detail: `centres ${centres} on ${expected_centre_y}` };
  if (verdict === "skipped") return { state: "skip", detail: skipped_because ?? "skipped" };
  return { state: "fail", detail: problems.join("; ") || `verdict ${verdict}` };
}
