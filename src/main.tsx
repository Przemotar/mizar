// B449: FIRST, before any module body runs (imports are hoisted): the page refuses one DOM listener type
// that makes Blink wake the main thread per loop iteration (lib/react-root-listeners.ts).
import "./lib/react-root-listeners.boot";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";
import "./shell.css";
import "./components/ui/ui.css";
import "./components/shell/window.css";
import "./components/pane/pane.css";
import "./components/sidebar/sidebar.css";
import "./components/pane-input/composer.css";
import "./components/prompts/ask/ask-card.css";
import "./components/claude/messages.css";
import "./components/dock/dock.css";
import { describeError, installCrashLog, writeInfoToAppLog, writeToAppLog } from "./lib/crash-log";
import { installSlowMoments } from "./lib/slow-moments";
import { startFlightRecorder } from "./lib/flight-recorder";
import { startViewHealth } from "./lib/view-health";
import { startStartupTrace } from "./lib/startup-trace";
import { windowReady } from "./lib/ipc/window";
import { whenFirstPainted } from "./lib/first-paint";
import { useTabsStore } from "./stores/tabsStore";
import { usePaneActivityStore } from "./stores/paneActivityStore";
import { refreshModelCatalog, watchModelCatalog } from "./lib/model-catalog";
import { migrateGlobalSpawnDefaults } from "./lib/default-model";
import { dropRemovedPrefs } from "./lib/removed-prefs";
import "@xterm/xterm/css/xterm.css";

// T290 swap: Inter body+display + JetBrains Mono data + Instrument Serif (optional brand)
import "@fontsource-variable/inter/index.css";
import "@fontsource-variable/jetbrains-mono/index.css";
import "@fontsource/instrument-serif/index.css";
import { isMacPlatform, isWindowsPlatform } from "./lib/platform-keys";

// B250 B23: the platform on <html>, before the first render, so CSS that differs per platform
// (the bundled flag-emoji face, `theme/flag-emoji.css`) applies to every window and every portal.
document.documentElement.dataset.platform = isMacPlatform() ? "mac" : isWindowsPlatform() ? "win" : "other";

// ErrorBoundary — session 107 fix: white-screen-on-crash prevention. Without this,
// any uncaught render error puts webview into blank state. With this, user sees
// the error string + can copy/paste do issue tracker.
class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("ErrorBoundary caught:", error, info);
    // T1805: the crash goes into the app log too, so it survives the window being killed.
    writeToAppLog("error-boundary", `${describeError(error)}
component stack:${info.componentStack ?? " (none)"}`);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: 24,
            fontFamily: "monospace",
            fontSize: 13,
            color: "var(--fallback-fg)",
            background: "var(--fallback-bg)",
            height: "100vh",
            overflow: "auto",
          }}
        >
          <h1 style={{ color: "var(--fallback-error)", marginTop: 0 }}>Render error</h1>
          <p style={{ color: "var(--fallback-muted)" }}>
            Something broke in the UI. Copy the details below and report it.
          </p>
          <pre style={{ background: "var(--fallback-code-bg)", padding: 12, borderRadius: 8, whiteSpace: "pre-wrap" }}>
            {String(this.state.error)}
            {"\n\n"}
            {this.state.error.stack ?? "(no stack)"}
          </pre>
          <button
            onClick={() => this.setState({ error: null })}
            style={{ marginTop: 12, padding: "6px 12px", background: "var(--fallback-action)", color: "var(--fallback-action-fg)", border: "none", borderRadius: 6, cursor: "pointer", fontWeight: 590 }}
          >
            Try again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// s703: honest non-Tauri detection — the notice lives in components/app/NonTauriNotice.tsx (kept out
// of this entry module so tests can import it without triggering the render side-effect below).
import { NonTauriNotice } from "./components/app/NonTauriNotice";

const isTauriRuntime = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
if (isTauriRuntime) installCrashLog(window);
// B642: the flight recorder (dev and his build:exe copy only; nothing in a public installer).
if (isTauriRuntime) startFlightRecorder();
// B403: the moments the window stalls go to the app log (folded, at most one line per 5 s).
if (isTauriRuntime)
  installSlowMoments(
    window,
    () => {
      const tabs = useTabsStore.getState().tabs;
      const byTab = usePaneActivityStore.getState().byTab;
      const t = Date.now();
      const busy = tabs.filter((x) => {
        const a = byTab[x.tabId];
        return Boolean(a && a.lastActivityTs > a.lastEndTurnTs && t - a.lastActivityTs < 10_000);
      }).length;
      return { panes: tabs.length, busy, sessions: tabs.filter((x) => x.session).length, hidden: document.hidden };
    },
    writeInfoToAppLog,
  );
// T1810: read the installed Claude Code's model catalog, so a model it shipped after this build
// shows with its name, window, effort and price.
if (isTauriRuntime) void refreshModelCatalog();
// B180: and again whenever the window comes back, so a Claude Code update shows without a relaunch.
if (isTauriRuntime) watchModelCatalog();
// T1877: the global model / effort default is gone; an old stored one is dropped once, recorded.
migrateGlobalSpawnDefaults();
// B264: the stored values of removed settings go (lib/removed-prefs.ts).
dropRemovedPrefs();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      {isTauriRuntime ? <App /> : <NonTauriNotice />}
    </ErrorBoundary>
  </React.StrictMode>
);
// B624: the view's history (ready, freezes) in every build; after the first frame, so `ready` is it.
if (isTauriRuntime) requestAnimationFrame(() => startViewHealth());
// B762: what each restored pane shows, frame by frame, for the first seconds (changes only, then stops)
if (isTauriRuntime) startStartupTrace((line) => writeInfoToAppLog(line));
// B762: the window is created hidden on the dark background; it shows once the page has painted
if (isTauriRuntime) whenFirstPainted(document.getElementById("root") as HTMLElement, () => void windowReady().catch(() => {}));
