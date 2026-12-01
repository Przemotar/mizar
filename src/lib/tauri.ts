// The launcher's IPC surface - every `invoke` / `listen` wrapper, re-exported from `lib/ipc/`
// (B83: one module per domain, this file was 1400 lines). Import from HERE: 100+ tests mock
// `@/lib/tauri`, and a direct import of an `ipc/` module would slip past those mocks.
export * from "./ipc/observability";
export * from "./ipc/mizar-mod";
export * from "./ipc/repo";
export * from "./ipc/changes";
export * from "./ipc/diagnostics";
export * from "./ipc/report";
export * from "./ipc/projects";
export * from "./ipc/github";
export * from "./ipc/sessions";
export * from "./ipc/resume";
export * from "./ipc/claude-code";
export * from "./ipc/files";
export * from "./ipc/usage";
export * from "./ipc/statusline-feed";
export * from "./ipc/machine-usage";
export * from "./ipc/window";
export * from "./ipc/events";
export * from "./ipc/spawn-policy";
