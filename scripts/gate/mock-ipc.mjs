// The Tauri mock (`window.__TAURI_INTERNALS__`), injected into every page before the app code.

// ---------- Tauri mock (runs in page before app code) ----------
export const MOCK = `
(() => {
  const agents = [
    { id: "alpha", label: "alpha", working_dir: "projects/alpha", locked: false, default_model: "opus-4-8", default_permission: "on", default_effort: "auto" },
    { id: "repo", label: "repo", working_dir: "projects/workspace", locked: false, default_model: "opus-4-8", default_permission: "on", default_effort: "auto" },
    { id: "beta", label: "beta", working_dir: "projects/beta", locked: false, default_model: "sonnet-4-6", default_permission: "on", default_effort: "auto" },
    { id: "gamma", label: "gamma", working_dir: "projects/gamma", locked: true, locked_reason: "Status: on-hold", default_model: "opus-4-8", default_permission: "on", default_effort: "auto" },
    // s672: one user-added project so Project settings renders the rename/remove path too.
    { id: "sandbox", label: "sandbox", working_dir: "C:/mock/sandbox", locked: false, user_added: true, default_model: "opus-4-8", default_permission: "on", default_effort: "auto" },
  ];
  let cbId = 0;
  const listeners = []; // {event, handlerId}
  window.__mockListeners = listeners;
  window.__mockUnhandled = [];
  window.__mockEmit = (eventName, payload) => {
    let n = 0;
    for (const l of listeners) {
      if (l.event === eventName && typeof window["_" + l.handlerId] === "function") {
        window["_" + l.handlerId]({ event: eventName, id: l.handlerId, payload });
        n++;
      }
    }
    return n;
  };
  let sessionCounter = 0;
  // Perf A: the panes re-read their subagents (and git status, wakeup) when Rust's watcher says a
  // session's files changed. A state that changes the mock's answers says so with this: every
  // mock session, its subagents included.
  window.__mockFilesChanged = () => {
    const ids = Array.from({ length: sessionCounter }, (_, i) => "mock-sess-" + (i + 1));
    return window.__mockEmit("projects-changed", { sessions: ids, subagents: ids });
  };
  const invokeMap = {
    auth_check: () => window.__mockAuth ?? ({ authenticated: true }),
    // B18: a path is a link only once found; in the mock every named path exists except a pattern.
    preview_path_exists: (args) => !(window.__mockMissingPaths ?? []).includes(args?.path),
    // Owner 2026-10-01: the system prompt chip's files; a state sets them, otherwise there are none.
    list_system_prompts: () => window.__mockSystemPrompts ?? [],
    read_system_prompt: () => window.__mockSystemPromptText ?? "",
    list_agents: () => window.__mockAgents ?? agents,
    // macOS's switch for Mizar's notifications: "on", "off", "unasked"; null on Windows
    banner_permission: () => window.__mockBannerPermission ?? null,
    // B433: the config's Remote Control key (the Settings switch's first position).
    remote_control_default: () => window.__mockRemoteControlDefault ?? false,
    remote_control_default_set: (args) => (window.__mockRemoteControlDefault = args?.on === true),
    mark_session_remote_control: () => true,
    // B25: a state may make the spawn refuse (the backend's error string, prefix and all).
    spawn_session: (args) => {
      if (window.__mockSpawnError) throw window.__mockSpawnError;
      const made = () => ({ session_id: "mock-sess-" + (++sessionCounter), agent_id: args.agentId, working_dir: "C:/mock/" + args.agentId, spawned_at: new Date().toISOString(), effort: window.__mockSpawnEffort ?? null, remote_control: window.__mockRemoteControl ?? false });
      // B183 (21, 22): a spawn the state releases by hand - ready, or failed with the given text.
      if (window.__mockSpawnHeld) return new Promise((res, rej) => { window.__mockSpawnRelease = (err) => (err ? rej(err) : res(made())); });
      // B640: a spawn that takes as long as a real attach (scripts/perf/restore.mjs)
      if (window.__mockSpawnDelayMs) return new Promise((res) => setTimeout(() => res(made()), window.__mockSpawnDelayMs));
      return made();
    },
    // B183 (22): a worktree spawn's first step; held until the state calls __mockWorktreeDone().
    create_worktree_for_agent: (args) => {
      const path = "C:/mock/" + args?.agentId + "-wt";
      return window.__mockWorktreeHeld ? new Promise((res) => { window.__mockWorktreeDone = () => res(path); }) : path;
    },
    // B634: the worktree setup command - held until the state calls __mockSetupRelease(result); its
    // run id is kept so the state can send its output lines (worktree-setup-line)
    run_worktree_setup: (args) => {
      window.__mockSetupRunId = args?.runId;
      window.__mockSetupCalls = [...(window.__mockSetupCalls ?? []), { dir: args?.dir, command: args?.command }];
      return new Promise((res) => { window.__mockSetupRelease = res; });
    },
    cleanup_worktree: (args) => {
      window.__mockCleanups = [...(window.__mockCleanups ?? []), args?.dir];
      return { removed: true, branch_deleted: true, kept_because: null };
    },
    // B250 M2 / B14: a state can make the write fail the way the backend refuses it.
    write_session: () => {
      if (window.__mockWriteError) throw window.__mockWriteError;
      return null;
    },
    // B125: a state can read back the keys a click sent.
    pty_send_keys: (args) => { (window.__sentKeys ||= []).push(args?.keys); return null; },
    // B639: a close that takes as long as his backend's (claude stop + claude rm; scripts/perf/close-focus.mjs)
    // I0015: __mockCloseFail makes the close fail (the "Failed to close" notice)
    close_session: () => (window.__mockCloseFail ? Promise.reject(window.__mockCloseFail) : window.__mockCloseDelayMs ? new Promise((res) => setTimeout(() => res(null), window.__mockCloseDelayMs)) : null),
    // B230: a project's .mizar.json, kept in memory when a state turns it on (window.__mockProjectFiles)
    read_file: (args) => {
      const f = window.__mockProjectFiles;
      if (!f) return null;
      const key = args.agentId + "/" + args.subPath;
      if (!(key in f)) throw new Error("No such file");
      return f[key];
    },
    write_file: (args) => {
      if (window.__mockProjectFiles) window.__mockProjectFiles[args.agentId + "/" + args.subPath] = args.contents;
      return null;
    },
    // B227: the registry of sessions this launcher runs (Recent leaves them out)
    list_active_sessions: () => window.__mockActiveSessions ?? [],
    list_resumable_sessions: (args) => (window.__mockResumables || []).filter((r) => Object.values(args || {}).includes(r.cwd)),
    search_sessions: () => [],
    read_prompts_library: () => [],
    list_worktrees: () => [],
    // B78: a state may set the menu's commands.
    list_slash_commands: () => window.__mockSlashCommands ?? [],
    // T1760 (s845): the Debug usage states need a real observability stream - sizes, usage records
    // and tool results - so the mode is photographed with data, not with an empty panel.
    get_observability_log: () => window.__mockObservability ?? [],
    get_context_load_text: () => window.__mockContextLoadText ?? null,
    list_observability_sessions: () => [],
    read_usage_log_recent: () => [],
    // B691: the profiler's snapshot; a state sets window.__mockProfilerSnapshot (a function of now)
    profiler_snapshot: () => (typeof window.__mockProfilerSnapshot === "function" ? window.__mockProfilerSnapshot(Date.now()) : { supported: true, note: null, sampled_at_ms: Date.now(), cost_ms: 0, launcher_pid: 0, recorder: true, ring_minutes: 10, processes: [], ring: [], native_windows: null }),
    // B691.7: the page's memory by part; a state sets window.__mockPageMemory (Windows) or leaves it (the Mac's answer)
    profiler_page_memory: (args) => (window.__mockPageMemory ? { ...window.__mockPageMemory, collected: !!args?.collect } : { supported: false, note: "the window's memory by part is read through WebView2's DevTools channel, which only Windows has", collected: false, took_ms: 0, nodes: null, documents: null, listeners: null, js_used_kb: null, js_total_kb: null, embedder_kb: null, backing_kb: null }),
    perf_sample: () => window.__mockPerfSample ?? { supported: false, note: "not mocked in this state", sampled_at_ms: Date.now(), sample_cost_ms: 0, launcher_pid: 0, processes: [] },
    perf_save_snapshot: () => "/mock/perf/snapshot.json",
    get_runtime_diagnostics: () => ({ launcher_version: "0.1.1", platform: "windows", claude_binary_found: true, claude_binary_path: "C:/mock/claude.exe", cwd: "C:/mock", config_paths: [], agent_count: 4 }),
    // R36: the report dialog. A real window capture needs the desktop; the gate says so instead.
    report_dir: () => (window.__mockInstalledCopy ? { dir: "C:/mock/AppData/claude-launcher/reports", in_checkout: false } : { dir: "C:/mock/claude-launcher/reports", in_checkout: true }),
    // B350: macOS "Open the window filling the screen" (Rust stores it; a state may preset it).
    window_fill_get: () => window.__mockWindowFill ?? false,
    window_fill_set: (args) => ((window.__mockWindowFill = !!args?.on), window.__mockWindowFill),
    // B419 (4): "Let local tools start sessions that skip permissions" (Rust stores it; off by default).
    external_bypass_get: () => window.__mockExternalBypass ?? false,
    external_bypass_set: (args) => ((window.__mockExternalBypass = !!args?.on), window.__mockExternalBypass),
    // B607: a state may set __mockCapture() (a Promise of PNG bytes) for a capture that works.
    report_capture: () => {
      if (window.__mockCapture) return window.__mockCapture();
      throw new Error(window.__mockCaptureError ?? "no window capture in the render gate");
    },
    // B183 (23): a saved report (the dialog turns into its result).
    write_report: (args) => {
      window.__mockLastReport = args; // B691.8: a state reads what was written
      const dir = "C:/mock/claude-launcher/reports/";
      const stem = args?.stem ?? "report";
      const n = args?.shots?.length ?? 0;
      const png_paths = Array.from({ length: n }, (_, k) => dir + stem + (n === 1 ? "" : "-" + (k + 1)) + ".png");
      return { md_path: dir + stem + ".md", png_paths };
    },
    // B81: a stand-in clip frame drawn on a canvas (the gate has no window to record).
    report_record_clip: () => new Promise((resolve) => {
      const c = document.createElement("canvas");
      c.width = 640; c.height = 360;
      const g = c.getContext("2d");
      g.fillStyle = "#1b1d22"; g.fillRect(0, 0, 640, 360);
      g.fillStyle = "#2a2d34"; g.fillRect(24, 300, 300, 30);
      g.fillStyle = "#c9ccd3"; g.font = "16px sans-serif"; g.fillText("2 in background · Start the dev server · 53:57", 34, 320);
      c.toBlob((b) => b.arrayBuffer().then(resolve), "image/png");
    }),
    read_agent_claude_md_info: () => null,
    // B155: the footer's account avatar (neutral initials).
    claude_account: () => window.__mockAccount ?? null,
    // B553: the version the session's own process runs (Claude Code's registry).
    session_cc_version: () => window.__mockCcVersion ?? null,
    // B206: a sign-in stays open (the browser step) unless a state supplies its outcome.
    account_sign_in: () => window.__mockSignIn ?? new Promise(() => {}),
    account_sign_in_cancel: () => true,
    // B158: a session's artifacts (the Rust filter's shape) and the local-page preview permission.
    session_artifacts: () => window.__mockArtifacts ?? { records: [], plan: null, plan_at: null },
    // B872: the folder's other sessions: [{ session_id, records }]
    earlier_artifacts: () => window.__mockEarlierArtifacts ?? [],
    // B430: the Changes view. A state sets __mockChanges = { session: {...}, turn: {...} } (the Rust
    // answer's shape) and __mockChangeFiles = { "<scope>:<path>": <session_change_file's answer, with hunks> }.
    // B479: with agentId, one subagent's own changes: __mockSubagentChanges = { "<agent id>": <answer> }
    // and __mockChangeFiles["subagent:<agent id>:<path>"].
    // B609: the view crashed and came back (a state sets __mockCrashNote = { at, failure, action })
    take_crash_note: () => window.__mockCrashNote ?? null,
    session_changes: (args) =>
      (args?.agentId ? window.__mockSubagentChanges?.[args.agentId] : window.__mockChanges?.[args?.scope]) ?? { files: [], since: null, has_backups: !args?.agentId, outside: 0, reason: null },
    session_change_file: (args) =>
      (args?.agentId ? window.__mockChangeFiles?.["subagent:" + args.agentId + ":" + args?.path] : null) ?? window.__mockChangeFiles?.[args?.scope + ":" + args?.path] ?? window.__mockChangeFiles?.["session:" + args?.path] ?? { path: args?.path, status: "M", hunks: [], added: 0, removed: 0, more_rows: 0, too_large: false, binary: false, before_source: "backup" },
    allow_artifact_preview: (args) => ({ token: args.path, path: args.path }),
    release_artifact_previews: () => 0,
    read_quota_state: () => null,
    // s837 point 18: the subagent tray is a rendered state like any other, and until now the gate
    // never drew it — so the s836/s837 column work (model + effort) had no render coverage.
    // B373: __mockSubagentsBySession lists them for one parent session only (the busy-run perf state).
    list_subagents: (args) => window.__mockSubagentsBySession?.[args?.parentSessionId] ?? window.__mockSubagents ?? [],
    subagent_usage: () => window.__mockSubagentUsage ?? null,
    // the command answers { level, from_model } since s845 L14 (a bare string read as "unknown")
    cc_default_effort: () => ({ level: "medium", from_model: null }),
    // L12 (s844): the four commands the batch's states read. Each has a null-shaped default, so a
    // state that does not set its mock renders the honest "nothing known" branch rather than
    // crashing on an unhandled command.
    read_usage_quota: () => window.__mockUsageQuota ?? null,
    // B374: a pending ScheduleWakeup of the session (unset = none, the old unhandled null).
    session_wakeup: () => window.__mockWakeup ?? null,
    // B297: Claude Code's own statusline readings (the shim's files). A state sets
    // window.__mockStatuslineReadings = [reading, ...]; the newest with limits feeds the gauges.
    cc_statusline_readings: () => window.__mockStatuslineReadings ?? [],
    // B452: every session's API calls on the machine (the transcripts); unset = no such feed (null),
    // so the rate stays on the statusline path the B398 states feed.
    machine_usage_recent: () => window.__mockMachineUsage ?? null,
    read_resume_state: () => window.__mockResumeState ?? { last_turn_closed: true, last_entry_ts_ms: null, agent_reports: [], finished_tool_use_ids: [], effort: null, model: null, agents: [] },
    // B710: the rewind mark the reader keeps until Claude Code's next message
    note_rewind: () => null,
    // B749: __mockResumeTranscriptDelayMs holds the read as a real disk read and IPC would
    read_resume_transcript: () =>
      window.__mockResumeTranscriptDelayMs
        ? new Promise((res) => setTimeout(() => res(window.__mockResumeTranscript ?? []), window.__mockResumeTranscriptDelayMs))
        : (window.__mockResumeTranscript ?? []),
    // B640: the restore asks whether sessions outlive the launcher (a state may say they do)
    pty_host_status: () => window.__mockPtyHostStatus ?? null,
    // B276: the /resume dialog's per-row stats (turns, model, size); none by default.
    resume_session_stats: () => window.__mockResumeStats ?? [],
    // mizar-running-list: the first line of each session's last message (unset = none known)
    session_last_lines: (args) => (args?.items ?? []).map(([, uuid]) => ({ uuid, line: window.__mockLastLines?.[uuid] ?? null, last_request_ms: window.__mockLastRequests?.[uuid] ?? null })),
    // B276: Claude Code's settings default model (null = unread, as before).
    cc_default_model: () => window.__mockCcDefaultModel ?? null,
    backfill_observability_from_transcript: () => 0,
    probe_session_liveness: () => window.__mockLiveness ?? { live: false, kind: "none", detail: "No process on this machine holds this session id.", pid: null, tmux_socket: null, tmux_session: null },
    attach_tmux_session: () => "tmux -L claude-successor attach-session -t succ-1",
    // B909: the user's terminal attaches, so the pane's own attach is let go (MEASURED 2.1.326, B518)
    open_session_in_terminal: (args) => {
      window.__openedInTerminal = args;
      setTimeout(() => window.__mockEmit("claude-stream:" + args.uuid, { type: "end", exit_code: 0, tail: ["❯ ", "Session opened in another window"] }), 50);
      return true;
    },
    // B3: the pane statusline's branch half. Null by default, so every older state renders as it did.
    git_status_dir: () => window.__mockGitStatus ?? null,
    // R32: a first-run / failure surface can be asked for per state; unset = the old unhandled null.
    claude_install_status: () => window.__mockClaudeInstall ?? null,
    install_claude_code: () => { window.__installClaudeCalls = (window.__installClaudeCalls ?? 0) + 1; return null; },
    // B627: the first run's recent folders (none unless a state sets them) and Claude Code's version row
    cc_recent_folders: () => window.__mockRecentFolders ?? [],
    cc_update_check: () => window.__mockCcUpdate ?? { installed: "2.1.332", channel: "latest", available: "2.1.332", error: null },
    cc_update_run: () => {
      window.__ccUpdateRuns = (window.__ccUpdateRuns ?? 0) + 1;
      const was = window.__mockCcUpdate?.installed ?? "2.1.332";
      const now = window.__mockCcUpdate?.available ?? was;
      window.__mockCcUpdate = { ...(window.__mockCcUpdate ?? {}), installed: now, available: now, channel: "latest", error: null };
      return { ok: true, summary: "Successfully updated from " + was + " to version " + now, installed: now };
    },
    // B632: Claude Code's MCP servers as claude mcp list / get / add / remove would answer (a state
    // sets window.__mockMcp; the writes are counted, never applied anywhere but this list)
    cc_mcp_servers: () => ({ servers: window.__mockMcp?.servers ?? [], error: null }),
    cc_mcp_get: (a) => (window.__mockMcp?.scopes ?? {})[a.name] ?? { scope_label: "claude.ai", removable_scope: null, error: null },
    cc_mcp_add: (a) => {
      (window.__mcpWrites ??= []).push({ cmd: "add", spec: a.spec, workingDir: a.workingDir });
      const m = (window.__mockMcp ??= { servers: [] });
      m.servers = [...(m.servers ?? []), { name: a.spec.name, url: a.spec.target, transport: a.spec.transport === "stdio" ? null : a.spec.transport.toUpperCase(), status: "✔ Connected" }];
      return { ok: true, message: "Added " + a.spec.transport + " MCP server " + a.spec.name + " to " + a.spec.scope + " config" };
    },
    cc_mcp_remove: (a) => {
      (window.__mcpWrites ??= []).push({ cmd: "remove", name: a.name, scope: a.scope });
      if (window.__mockMcp) window.__mockMcp.servers = window.__mockMcp.servers.filter((s) => s.name !== a.name);
      return { ok: true, message: "Removed MCP server " + a.name + " from " + a.scope + " config" };
    },
    live_model_catalog: () => window.__mockLiveCatalog ?? null,
    // B690: the deps-folder warning (null: a normal start)
    launch_warning: () => window.__mockLaunchWarning ?? null,
    // B697: the performance recorder (unset: built in, so Settings shows no switch - the old shots)
    recording_get: () => window.__mockRecording ?? { built_in: true, on: true },
    recording_set: (a) => { window.__recordingSet = a.on; return null; },
    // R56: a build behind its source (the update chip and the rebuild panel) per state.
    newer_copy_waits: () => window.__mockNewerCopy ?? false,
    build_freshness: () => {
      if (window.__mockFreshnessError) throw new Error(window.__mockFreshnessError);
      return window.__mockFreshness ?? null;
    },
    update_channels: () => window.__mockChannels ?? null,
    // B630: the channel the app asks with; a beta answer when a state gives one
    update_check: (args) => {
      (window.__updateChecks ||= []).push(args?.channel ?? null);
      return (args?.channel === "beta" && window.__mockBetaCheck) || (window.__mockUpdateCheck ?? null);
    },
    // B143: the download paths. A Channel arrives as the object itself; its id is the callback.
    update_download: (args) => {
      const f = window["_" + args?.onEvent?.id];
      if (typeof f === "function") f({ index: 0, message: { kind: "progress", downloaded: 11.2 * 1048576, total: 17.5 * 1048576 } });
      // B183 (20): a held download the state drives by hand - more progress, then "verified".
      if (window.__mockDownloadHeld) {
        let i = 1;
        window.__mockDownloadStep = (downloaded) =>
          typeof f === "function" && f({ index: i++, message: { kind: "progress", downloaded, total: 17.5 * 1048576 } });
        return new Promise((res) => { window.__mockDownloadFinish = () => res(window.__mockUpdateCheck?.version ?? "0"); });
      }
      return window.__mockDownloadHangs ? new Promise(() => {}) : Promise.resolve(window.__mockUpdateCheck?.version ?? "0");
    },
    update_apply: () => new Promise(() => {}),
    // B143: the dev rebuild - a scripted build that stops mid-way, or fails like the macOS report.
    rebuild_launcher: (args) => {
      const f = window["_" + args?.onProgress?.id];
      let i = 0;
      const send = (message) => typeof f === "function" && f({ index: i++, message });
      send({ kind: "started", sourceDir: "C:/mock/launcher", gitRef: "main@4de1f86", logPath: "C:/mock/rebuild-1.log" });
      send({ kind: "step", name: "git pull --ff-only origin main" });
      send({ kind: "line", text: "Updating 67772b2..910f742" });
      send({ kind: "step", name: "pnpm install --frozen-lockfile" });
      send({ kind: "line", text: "Lockfile is up to date, resolution step is skipped" });
      send({ kind: "step", name: "pnpm build" });
      send({ kind: "line", text: "vite v8.0.1 building client environment for production..." });
      send({ kind: "line", text: "✓ 3312 modules transformed." });
      send({ kind: "line", text: "✓ built in 9.81s" });
      send({ kind: "step", name: "pnpm tauri build --bundles app" });
      send({ kind: "line", text: "   Compiling claude-launcher v0.1.52 (C:/mock/launcher/src-tauri)" });
      if (window.__mockRebuildFails) {
        send({ kind: "line", text: "    Finished \`release\` profile [optimized] target(s) in 48.12s" });
        send({ kind: "line", text: "A public key has been found, but no private key. Make sure to set \`TAURI_SIGNING_PRIVATE_KEY\` environment variable." });
        send({ kind: "line", text: " ELIFECYCLE  Command failed with exit code 1." });
        return Promise.reject("\`pnpm tauri build --bundles app\` exited 1");
      }
      return new Promise(() => {});
    },
    // B22: the kept default prompts per Claude Code version.
    list_default_prompts: () => (window.__mockDefaultPrompts ? Object.keys(window.__mockDefaultPrompts).map((version, i) => ({ version, bytes: window.__mockDefaultPrompts[version].length, saved_at_ms: 1000 - i })) : []),
    read_default_prompt: (args) => (window.__mockDefaultPrompts ?? {})[args?.version] ?? null,
    capture_default_prompt: () => null,
    // B28: a state may set Claude Code's help text ("" = the bundled enum lists) so the footer's
    // effort / perms dropdowns render as in the real app.
    claude_help: () => window.__mockClaudeHelp ?? null,
    // B36: the file drawer's reads. Unset = null, the old unhandled answer.
    read_file_preview: (args) => (window.__mockFilePreview ?? {})[args?.path] ?? null,
    // B911: a background command's output file, by its path (the bottom panel reads its end while the row is open).
    read_file_tail: (args) => { const text = (window.__mockFileTails ?? {})[args?.path] ?? ""; return { text, size: text.length, truncated: false }; },
    // B403: Settings > Interface "Allow live profiling" (the state lives in window.__b403Profiling).
    live_profiling_active: () => window.__b477Open ?? false,
    live_profiling_get: () => window.__b403Profiling ?? false,
    live_profiling_set: (args) => { window.__b403Profiling = Boolean(args?.on); return null; },
    // O0067: Settings > Interface "Add the mizar command to PATH" (window.__pathCommand)
    path_command_get: () => window.__pathCommand ?? false,
    path_command_set: (args) => { window.__pathCommand = Boolean(args?.on); return null; },
    // B767: Settings > Interface "Usage from every session" (window.__statuslineGlobal)
    statusline_global_get: () => window.__statuslineGlobal ?? false,
    statusline_global_set: (args) => { window.__statuslineGlobal = Boolean(args?.on); return null; },
    // B392: "Show in Explorer / Finder" - the path the drawer handed over, for the state to read.
    reveal_in_file_manager: (args) => { (window.__mockRevealed ??= []).push(args?.path); return null; },
    read_file_base64: () => window.__mockFileBase64 ?? null,
    // B268: the Files side panel's tree (keyed by sub path, "" = the project root) and its git chip.
    read_file_tree: (args) => {
      const t = window.__mockFileTree;
      if (!t) return null; // unset = the old unhandled null
      return t[args?.subPath ?? ""] ?? { name: args?.subPath ?? "", path: args?.subPath ?? "", is_dir: true, children: [] };
    },
    git_status: () => window.__mockGitStatusReport ?? null,
    // B368: the flat file list the Files panel's search (and the command palette) reads.
    list_files: () => window.__mockFileList ?? null,
    // B378: the "Running in background" list and the idle /exit (recorded, so a state can assert it).
    list_background_sessions: () => window.__mockBackgroundSessions ?? null,
    list_machine_sessions: () => window.__mockMachineSessions ?? null,
    end_outside_session: () => true,
    read_watch_transcript: () => ({ len: 1, messages: window.__mockResumeTranscript ?? [] }),
    list_continued_elsewhere: () => window.__mockContinued ?? null,
    exit_background_session: (args) => {
      (window.__mockExitCalls = window.__mockExitCalls ?? []).push(args?.sessionId);
      return true;
    },
    // B75: a pasted image is saved to a file; a state sets the path it comes back as.
    save_clipboard_image: () => window.__mockClipboardImagePath ?? null,
    prune_left_files: () => null,
    // B61: the repo view.
    repo_overview: () => window.__mockRepo?.overview ?? null,
    repo_commit_files: (args) => (window.__mockRepo?.commitFiles ?? {})[args?.hash] ?? [],
    // B369: the Branches section and a branch's history.
    repo_branches: () => window.__mockRepo?.branches ?? [],
    repo_log: (args) => (window.__mockRepo?.logs ?? {})[args?.branch] ?? [],
    repo_file_diff: (args) => (window.__mockRepo?.diffs ?? {})[(args?.commit ?? "work") + ":" + args?.path] ?? { diff: "", truncated: false, reason: "no change git can show for this file" },
    known_models: () => (window.__mockClaudeHelp !== undefined ? ["claude-opus-5-5", "claude-fable-5-1"] : null),
    // L004 batch 1: the Context panel v2 reads the transcript ledger. Null = the panel's "nothing
    // recorded" branch, so older states are unchanged.
    // L004 batch 2 (finding 9): the subagent viewer's transcript. Null = "not written yet".
    subagent_transcript: () => window.__mockSubagentTranscript ?? null,
    // B144: Add project from GitHub. Each answer has a null-ish default; a state sets the rest.
    gh_state: () => window.__mockGhState ?? { state: "signed_in", login: "mock-user" },
    gh_repos: () => window.__mockGhRepos ?? [],
    gh_queries_stop: () => 0,
    local_clones: () => window.__mockLocalClones ?? { clone_root: null, home: null, projects: [], folders: [] },
    clone_plan: (args) => ({ path: (window.__mockLocalClones?.clone_root ?? "/mock/Projects") + "/" + String(args?.repo ?? "").split("/").pop(), already_cloned: false }),
    clone_repo: (args) => {
      const f = window["_" + args?.onEvent?.id];
      const dest = (window.__mockLocalClones?.clone_root ?? "/mock/Projects") + "/" + String(args?.repo ?? "").split("/").pop();
      if (typeof f === "function") {
        f({ index: 0, message: { kind: "started", path: dest } });
        f({ index: 1, message: { kind: "progress", phase: "Receiving objects", percent: 64, size: "12.40 MiB", speed: "3.10 MiB/s" } });
      }
      if (window.__mockCloneHangs) return new Promise(() => {});
      // B179: a state picks the outcome (failed) or how long the clone takes (to catch its finish)
      const out = window.__mockCloneOutcome ?? { kind: "done", path: dest, name: String(args?.repo ?? "").split("/").pop() };
      return window.__mockCloneDelay ? new Promise((r) => setTimeout(() => r(out), window.__mockCloneDelay)) : Promise.resolve(out);
    },
    clone_cancel: () => true,
    gh_login: (args) => {
      const f = window["_" + args?.onEvent?.id];
      if (typeof f === "function") f({ index: 0, message: { kind: "code", code: "8F3C-21AB", url: "https://github.com/login/device" } });
      return new Promise(() => {});
    },
    gh_login_cancel: () => true,
    open_url: (args) => { (window.__openedUrls ||= []).push(args?.url); return null; },
    // B144: an added project joins the list the next list_agents returns.
    add_project: (args) => {
      const name = String(args?.label ?? String(args?.path ?? "").split("/").pop());
      const p = { id: name, label: name, working_dir: args?.path, locked: false, user_added: true, default_model: "opus-4-8", default_permission: "on", default_effort: "auto" };
      window.__mockAgents = [...(window.__mockAgents ?? agents), p];
      return p;
    },
    // B356 (c): the projects root, so the Settings folder row shows a mock path in gate shots.
    projects_root_get: () => ({ path: "/mock/projects", setting_file: null }),
    empty_project_root: () => "/mock/projects",
    // B209: the request records (null = none in the transcript)
    get_request_log: () => window.__mockRequestLog ?? { total: 0, recent: [], by_source: [], shapes: [] },
    get_request_system_prompt: () => window.__mockRequestPrompt ?? null,
    get_context_ledger: () => window.__mockLedger ?? { requests: [], turns: [], startup: { total: 0, instructions_uuid: "", files: [], parts: [], system_prompt_chars: 0, system_prompt_tokens: 0, residual_lo: 0, residual_hi: 0, tool_schemas: [] }, heavy: [], calibration: { chars_per_token: 2.5, calibrated: false, n: 0 } },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    // B239: as Tauri's own: id is the event id listen() resolved to, and the handler's callback
    // goes with it (this matched the handler id instead, so nothing was ever removed and every
    // closed pane's listeners - and through them its DOM - stayed alive in the gate)
    unregisterListener: (event, id) => {
      const i = listeners.findIndex((l) => l.event === event && l.eventId === id);
      if (i >= 0) {
        delete window["_" + listeners[i].handlerId];
        listeners.splice(i, 1);
      }
    },
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    plugins: {},
    transformCallback: (cb) => { const id = ++cbId; window["_" + id] = cb; return id; },
    // B158: the asset protocol, stood in for by a data: page per path (window.__mockArtifactPages).
    convertFileSrc: (p) => "data:text/html;charset=utf-8," + encodeURIComponent((window.__mockArtifactPages ?? {})[p] ?? "<p>no page for " + p + "</p>"),
    invoke: (cmd, args = {}) => {
      if (cmd === "plugin:event|listen") { const eventId = ++cbId; listeners.push({ event: args.event, handlerId: args.handler, eventId }); return Promise.resolve(eventId); }
      if (cmd === "plugin:event|unlisten") return Promise.resolve(null);
      if (cmd.startsWith("plugin:window|")) {
        if (cmd.endsWith("is_maximized")) return Promise.resolve(false);
        // B443: a state minimizes the window by setting this and emitting tauri://resize
        if (cmd.endsWith("is_minimized")) return Promise.resolve(window.__mockMinimized ?? false);
        if (cmd.endsWith("theme")) return Promise.resolve("dark");
        return Promise.resolve(null);
      }
      if (cmd.startsWith("plugin:webview|") || cmd.startsWith("plugin:")) return Promise.resolve(null);
      if (invokeMap[cmd]) return Promise.resolve(invokeMap[cmd](args));
      window.__mockUnhandled.push(cmd);
      return Promise.resolve(null);
    },
  };
})();
`;
