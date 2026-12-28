// @vitest-environment jsdom
//
// T1827 - cold start. Measured on the release audit build (e2e/coldstart-probe.mjs): the project
// list waited for `auth_check` (a `claude --version` spawn) behind a "Checking Claude
// authorization..." screen, ~350 ms of every start between the first paint and the first clickable
// project. Pinned here: with the check still pending, the project list is already on screen and no
// checking screen is; a check that fails still puts the sign-in modal up.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";

const auth: { resolve: ((v: unknown) => void) | null } = { resolve: null };

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => {
    if (cmd === "auth_check") return new Promise((ok) => (auth.resolve = ok));
    if (cmd === "list_agents") return Promise.resolve([{ id: "api", label: "api", working_dir: "/p/api", locked: false }]);
    return Promise.resolve(null);
  },
  Channel: class {},
  transformCallback: () => 0,
  convertFileSrc: (p: string) => p,
  isTauri: () => false,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  once: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}));

// The whole shell mounts here, so the window API and ResizeObserver answer like inert stubs.
const inert: object = new Proxy({}, { get: (_t, k) => (k === "then" ? undefined : () => Promise.resolve(() => {})) });
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => inert, Window: class {} }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => inert, WebviewWindow: class {} }));
// A dynamic `import("@tauri-apps/api/event")` in the shell reaches the real module; its
// `listen` needs the runtime's callback registry.
(window as unknown as { __TAURI_INTERNALS__: object }).__TAURI_INTERNALS__ = {
  transformCallback: () => 0,
  invoke: () => Promise.resolve(null),
  metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
};
(window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: object }).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener: () => {},
};
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

vi.hoisted(() => window.localStorage.setItem("lc.projectsOpen", "true")); // the user keeps the projects open
import App from "../App";

// B155: below 1200 px the sidebar unpins itself (jsdom's window is 1024 px wide) - this case is about
// the pinned sidebar's project row, so the window is his Mac width.
Object.defineProperty(window, "innerWidth", { configurable: true, value: 1512 });

afterEach(() => {
  cleanup();
  auth.resolve = null;
});

describe("the shell does not wait for the auth check", () => {
  it("THE CASE: the project row is clickable while auth_check is still pending", async () => {
    render(<App />);
    await waitFor(() => expect(document.querySelector("[data-agent-id]")).not.toBeNull());
    expect(auth.resolve).not.toBeNull(); // the check was asked for and has not answered
    expect(screen.queryByText(/Checking Claude authorization/)).toBeNull();
  });

  it("a failed check still shows the sign-in modal over the shell", async () => {
    render(<App />);
    await waitFor(() => expect(auth.resolve).not.toBeNull());
    auth.resolve!({ authenticated: false, error: "Not authenticated" });
    await waitFor(() => expect(screen.getByText("Sign in to Claude Code")).toBeTruthy());
    expect(document.querySelector("[data-agent-id]")).not.toBeNull();
  });
});
