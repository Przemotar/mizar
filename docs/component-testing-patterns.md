# Component testing patterns (claude-launcher)

Reusable recipes for testing this app's React components under vitest + jsdom +
`@testing-library/react`. Distilled from the s264 coverage sweep (27 new frontend test
files). Use these to extend coverage to the remaining components without re-discovering
the setup each time. Every test file starts with `// @vitest-environment jsdom`.

## 1. Pure props-in render (tool widgets, message renderers)
Most `tools/*ToolUI` + content renderers take `{ input, result }` (or similar) and render
through `ToolHeader` / `MessageResponse`. No store, no tauri. Just render and assert.
- Assert via `container.textContent` when the value is split across spans/Prism tokens
  (e.g. `expect(container.textContent).toContain("ls -la")`), `getByText` for whole nodes.
- Examples: `BashToolUI`, `AgentToolUI`, `Grep/Glob/WebFetch/WebSearch/TodoWrite`, `CodeBlock`.

## 2. Markdown / throttled renderers → async findBy*
`claude/Markdown` runs `useThrottledText(…, 100)`, so the DOM appears a tick after mount.
Use `await findByText(...)`, not `getByText`. (`AgentToolUI` success result + `Markdown` tests.)

## 3. Store-backed components → seed the Zustand store
`useTabsStore` / `useAgentsStore` / `useMessageStyleStore` are real stores; seed with
`useTabsStore.setState({ ... })` in `beforeEach`. Store actions like `setActive` /
`setSidebarMode` / `updateOverrides` are sync `set(...)` calls — after `fireEvent.click`,
assert `useTabsStore.getState().<field>`. Examples: `TabStrip`, `SidebarTabs`, `MiniMap`,
`SessionSettings` (Dropdown interaction), `GridLayout` (mock `PaneShell` to a stub).

## 4. tauri-coupled components → mock the API modules
The repo convention (cf. `AssistantTextMessage`, `ResumeList`, `ObservabilityPanel` tests):
```ts
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
// or a lib wrapper:
vi.mock("@/lib/tauri", () => ({ listResumableSessions: vi.fn().mockResolvedValue([]) }));
```
A broad `invoke → []` mock satisfies several mount effects at once (`AgentSidebar` has 6).
Examples: `PaneInput` (send-gating; needs a `tab.session`), `ResumeModal`, `AgentSidebar`.

## 5. Event-driven components → capture the listener with vi.hoisted, inject via act()
For components that `listen(...).then(cb)` and render on events (`PaneStatusline`,
`AskUserQuestionModal`):
```ts
const h = vi.hoisted(() => ({ cb: null as ((e: unknown) => void) | null }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((_n, cb) => { h.cb = cb; return Promise.resolve(() => {}); }),
}));
// after render:
act(() => h.cb?.({ payload: { type: "stdout", line: JSON.stringify(streamEvent) } }));
```
Also use `vi.hoisted` for spies referenced inside a `vi.mock` factory (hoisting puts the
mock above plain `const` declarations → "cannot access before initialization"; `vi.hoisted`
fixes it — cf. `CodeBlock` copy spy).

## 6. Module-private helpers → export + test through the component
`computePtyKeys` (AskUserQuestionModal), `resolve_cli_model` / `build_base_args` /
`permission_args` (Rust `lib.rs`) were extracted/exported specifically so the logic is
unit-testable in one place. Prefer this over asserting through a heavy render. (Mirrors the
sibling session's "export pure helper + test" sweep.)

## Remaining / harder (deferred)
- **Radix `DropdownMenu` controls** (`HeaderDropdown` trigger is testable; `DisplayControls`
  / open-menu options live in a `Portal` and Radix's pointer-event open is finicky under jsdom
  — needs `@radix-ui` test setup or userEvent with pointer support).
- **`Messages`** (react-virtuoso virtualization doesn't lay out in jsdom).
- **xterm components** (`PtyLiveStatus` / `XTerminal` need a real canvas/DOM).
- **Trivial presentational** (`SystemTextMessage`, `MessageRow`, `ToolUseLoader`,
  `FallbackToolUseRejectedMessage`) — no logic to guard; low value.
- **Dead-path** (`PermissionModal` / `PermissionPrompt` — NO-GO per KNOWN_ISSUES skip-mode).
