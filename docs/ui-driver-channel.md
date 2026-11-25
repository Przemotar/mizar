# The UI driver channel — driving the app without taking the machine (T1751, s832)

## The rule

**A smoke, an audit or any scripted interaction with the launcher ON A MACHINE SOMEBODY IS USING
runs through this channel and nothing else. Synthetic OS input — Quartz mouse/keyboard events on
macOS, `SendInput` on Windows — is for an unattended machine only.**

The reason is not tidiness. Synthetic input takes the cursor and the keyboard focus for the whole
run: the owner cannot type, his clicks land inside the script's window, and the cursor is left
wherever the last event put it. The s832 production smoke worked exactly that way and the first
thing the owner asked afterwards was whether it could be done without taking the cursor. It can.

## What it is

The launcher already runs a localhost HTTP server on `127.0.0.1:1436` (the Claude Code permission
hook plus the `/orchestrator/*` control surface). When the app is ARMED it also answers `/ui/<verb>`:

```
HTTP /ui/click  ->  Rust (ui_driver.rs)  ->  Tauri event "lc:ui-driver"
                                         ->  webview bridge (UiDriverBridge.tsx)
                                         ->  runUiDriverCommand() dispatches a real DOM event
                                         ->  invoke("ui_driver_result") -> the HTTP caller wakes
```

No CDP is involved — which matters because on macOS the Tauri webview is WKWebView and speaks none.
No OS input is involved either, so the window can sit behind other windows for the whole run.

## The three gates

1. **The process.** `--audit-driver` in argv, or `LC_AUDIT_DRIVER=1` in the environment. Read once
   at startup and logged as a warning when armed. Without it every `/ui/*` request is refused
   `403 UI_DRIVER_DISABLED` — a normal launch has no driver surface.
2. **The caller (s839).** Every `/ui/*` verb needs this launch's control token, in
   `X-Launcher-Token`. Reads included: `query` returns the owner's DOM and `screenshot` photographs
   his window, so there is no read here that leaks nothing. Arming is a MODE, not an
   authentication — while an audit runs, the surface that can click inside his app must still be
   reachable only by something that can read a `0600` file. `e2e/control-token.mjs` resolves it;
   without it the answer is `403 UNAUTHORIZED` and a probe SKIPs.
3. **The webview.** The frontend bridge asks `ui_driver_enabled` and attaches its listener only on
   `true`. Nothing in the app dispatches driver events itself.

Arming it:

```
LC_AUDIT_DRIVER=1 open -a "Claude Launcher"
node e2e/smoke-mac.mjs --no-spawn     # the macOS gate, now with DOM assertions
```

## The verbs

`health · query · click · type · key · scroll` (the webview executes these) and
`resize · screenshot` (the Rust half — a webview can neither resize its own OS window nor
photograph it). Full table with the bodies and the answers: `e2e/README.md § The UI driver channel`.

## What it refuses to fake

- an unmatched selector answers `NOT_FOUND:<selector>`, a malformed one `BAD_SELECTOR:<selector>`;
- a disabled control answers `DISABLED:<selector>` rather than reporting a click;
- a webview that never answered is `NO_UI_RESPONSE`, never a silent pass;
- `screenshot` on a non-macOS host is `NOT_IMPLEMENTED:<reason>`.

`e2e/smoke-mac.mjs` additionally plants a positive (it asks for an element that cannot exist and
fails the run if that answers ok) and reads the cursor position through Quartz before and after the
DOM step: if the cursor moved, the run used OS input somewhere and the point was lost.

## What the first live run taught (s832, on the installed .app)

Three things the design did not predict, each now handled in code rather than in a person's memory:

1. **`resize` answered before the window had resized.** `set_size` returns immediately, so reading
   `outer_size` reported the PREVIOUS size and the probe printed "resized to 720" next to the old
   width. The verb now polls until the OS agrees (1.5 s ceiling) and reports `ok: false` with
   `NOT_RESIZED` if it never does.
2. **`screencapture` is a per-process privilege.** With the display awake, the probe process
   captures the launcher's window happily while the LAUNCHER process gets "could not create image
   from window" for the same window id - the app holds no Screen Recording grant. So the channel's
   `screenshot` is best-effort, and `smoke-mac.mjs` falls back to capturing the window itself,
   stating WHICH process took the shot. (The same message appears for a different reason when the
   display is asleep: a full-screen capture then comes back solid black.)
3. **A written PNG is not a photograph.** A window captured while the app sits in the background,
   or while the screen is locked, comes back as ONE flat colour - and a blank 2880x1800 PNG is
   ~99 KB, so the file size gives nothing away. The probe now samples 400 pixels and refuses to
   call a 1-colour image a pass; it SKIPs with the precondition (bring the window to the front).

## Where the code lives

| piece | file |
|---|---|
| transport, flag gate, `resize`, `screenshot` | `src-tauri/src/ui_driver.rs` |
| the route on the existing server | `src-tauri/src/hooks.rs` (`/ui/` branch) |
| the DOM half (pure, unit-tested) | `src/lib/ui-driver.ts` |
| the listener | `src/components/UiDriverBridge.tsx` |
| the probe client | `e2e/ui-driver-client.mjs` |
| the live gate that uses it | `e2e/smoke-mac.mjs` step 6 |
