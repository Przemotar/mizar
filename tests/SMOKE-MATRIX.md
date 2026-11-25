# Mizar — feature matrix smoke (Tier 6 user-runtime)

User-runtime test scenarios (Tier 6 manual verify: every user-visible path driven by hand in the
built app after a rebuild, on top of the automated tiers below it).

Goal: full coverage of the key paths after every major release / refactor / bug-fix.
Run after a Tauri rebuild + before claiming DONE on T501 (session 213) or any future major change.

**Sequencing:** bug fixes first (3 scenarios), then Track B (4 variants), Track C
(observability), then the 10 existing-features regression check.

---

## Bug fixes (3 scenarios) -- T501 session 213

### Bug #1 — Startup async loading fix (sister T500)

1. Kill any running Launcher instance (Task Manager / `taskkill /F /IM claude-launcher.exe`)
2. Start fresh Launcher (post Tauri rebuild)
3. **IMMEDIATELY** (before the worktree list fully loads) click "Spawn alpha agent"
4. **Verify:** the window title NEVER shows the OS "not responding" suffix
5. **Verify:** the worktree list panel shows a loading placeholder during the load
6. **Verify:** the spawn proceeds in the background, in parallel with the worktree load (NOT blocked)
7. **Verify:** post-load worktree list populates correctly (count matches `git worktree list`)

Pre-fix: a 1-3s UI freeze + the OS "not responding" title + a blocked spawn.
Post-fix: parallel async, smooth.

### Bug #2 -- AskUserQuestion submit fix [HYPOTHESIS]

1. Spawn alpha in the Launcher (post Tauri rebuild)
2. Prompt: *"Use the AskUserQuestion tool to ask me 3 questions: (1) preferred coffee — espresso/latte/no coffee, (2) preferred language — Polish/English, (3) preferred work style — focus/social/mixed. Single-select for each."*
3. **Verify:** the AUQ modal appears (3 questions, options rendered)
4. Click options + Submit
5. **Verify:** the agent continues with the answers (it does NOT cancel the answer)
6. Check the Tauri inspector console for format errors

**Hypothesised fix:** drop the extraneous `parent_tool_use_id: null` field. If it FAILS → alternative paths:
- Missing `toolUseResult` structured field
- Frontend cancel intercept on option click
- State management FIFO bug

### Bug #3 — Worktree spawn cwd fix

1. Open Launcher (post Tauri rebuild)
2. Click ⎇ (worktree branch icon) per alpha agent → "Create worktree"
3. Worktree creation succeeds (visible in the Worktrees tab + a green badge)
4. Spawn an agent in the new worktree (click the agent in the sidebar, or the plus-tab with a worktree path)
5. **Verify:** claude opens in `<repo>/.claude/worktrees/<branch>/projects/alpha/` (NOT in the worktree root)
6. **Verify:** running `pwd` in the embedded terminal shows the agent dir path
7. Smoke comparison: pre-fix = repo root / post-fix = agent dir

Pre-fix: claude in the worktree ROOT instead of projects/<agent>/.

### Bug #4 — Opus 4.8 model selection (T630, session 263)

Closes the `runtime_smoke: partial` GUI gap for the `--model` re-wire (root cause: the T320
stream-json refactor dropped `--model` → ModelPicker was a silent no-op for every model).

1. Open Launcher (post Tauri rebuild from `src-tauri/target/release/claude-launcher.exe`)
2. Press `/model` (or open the model picker) on an agent tab
3. **Verify:** "Opus 4.8" is listed FIRST and described as flagship/daily-driver
4. **Verify:** "Opus 4.7" still listed (selectable fallback)
5. Select Opus 4.8 → session restarts
6. **Verify (the actual bug):** the spawned session really runs on 4.8 — check the pane statusline
   model label, or send `/status` / ask "which model are you?" in the pane. Pre-fix it silently used
   the CLI default regardless of the picker.
7. Switch to a different model (e.g. Sonnet) → restart → **verify** it takes effect too.
8. **Cache-miss (sister fix):** during a long agent turn (no new user prompt for >1h, or simulate)
   the statusline "msg" field must NOT flip to "CACHE MISS" while the agent is actively working
   (it now measures from the last backend request, not the last user message).

Pre-fix: picker changed the label but every session spawned on the CLI default; long turns
false-tripped "CACHE MISS".

---

## Track B rendering variants (4 scenarios)

Per design doc `docs/specs-and-plans/specs/2026-05-19-launcher-rendering-variants-and-observability-design.md`.

### Variant A — Baseline preservation (REGRESSION GUARD)

1. Open Launcher → verify TopBar right shows 4 chips "A B C D"
2. Verify "A" chip active (purple highlight) by default (default state)
3. Spawn alpha → send a prompt with markdown + code + tool_use
4. **Verify:** assistant message renders 13px Inter, dot indicator left, plain text (no bubble)
5. **Verify:** user message renders amber bubble bg (light #fef3c7 / dark rgba(180,83,9,0.20)), max-width 85%
6. **Verify:** identical to the pre-refactor state -- REGRESSION GUARD

### Variant B — Spacious (Claude.ai web inspiration)

1. Click chip "B" in the TopBar
2. **Verify:** assistant message — 15px Inter, 1.7 line-height, NO dot, border-left purple accent, paddingLeft 14px
3. **Verify:** user message -- no bubble, indented paddingLeft 14px, a small "You" label top-right, muted opacity 0.45
4. **Verify:** vertical gap between messages 24px (spacious feeling)
5. **Verify:** code blocks render in the spacious style

### Variant C — Dense (Linear/dev-focused)

1. Click chip "C"
2. **Verify:** assistant message — 12px Inter, 1.4 line-height, NO dot, tight padding 1px
3. **Verify:** user message — monospace, `>` amber prefix (oklch 0.72 0.12 80), no bubble
4. **Verify:** vertical gap between messages 4px (max density)
5. **Verify:** thinking block — 11px italic, ultra-narrow padding

### Variant D — Bubble chat (Cursor/iMessage)

1. Click chip "D"
2. **Verify:** assistant message — left-aligned bubble (purple avatar dot left + soft neutral bg + border-radius 14px + 14px font)
3. **Verify:** user message — right-aligned bubble (amber avatar dot right + soft blue gradient bg + same shape)
4. **Verify:** max-width 85% per bubble
5. **Verify:** theme-aware (light/dark mode use different backgrounds)
6. **Verify:** thinking block — dashed border bubble, dimmed opacity 0.75

### Cross-variant verification

- **Persistence:** Switch mode → close Launcher → reopen → verify last mode persisted (localStorage `claude-launcher:render-mode`)
- **Theme switch:** light/dark per variant → all 4 are theme-aware
- **Long messages:** verify all variants handle long markdown + code blocks
- **Edge cases:** Slash commands, error messages, multiple consecutive messages

---

## Track C T542 — observability trace panel

1. Open the Launcher and a session
2. Open the pane's ⋯ menu → "Trace panel (skills / files / tools)"
3. **Verify:** the panel shows its empty state ("No events in the current session") when nothing loaded a skill or file
4. Spawn alpha
5. Send prompt: *"Invoke superpowers:brainstorming skill"*
6. **Verify:** the event appears in the panel with "🧩 superpowers:brainstorming" + timestamp + a truncated args preview
7. Send prompt: *"Read src/App.tsx"*
8. **Verify:** the event appears with "📄 .../App.tsx" + offset/limit if ranged
9. **Verify:** chronological order preserved (skill before file or vice versa, matching the tool_use order)
10. **Verify:** the "Active" filter shows only the current session's events
11. Click the "All" filter → **verify:** events from every session in the worktree state
12. **Verify:** counts header "🧩 N · 📄 M" matches list count
13. Switch agent in the sidebar (a different session) → **verify:** the "Active" filter automatically shows the new session's events

---

## Existing-features regression (10 scenarios)

Per Tool Quality Standard § 3 UI polish baseline + sister T328/T355/T480 prior tests.

1. **Spawn 5 agents:** five configured projects (verify each one spawns + claude starts)
2. **Worktree manager:** create / delete / switch / merge worktree (verify all 4 actions)
3. **Resume session:** pick existing session_id from ResumeList (verify state restore)
4. **Embedded CC interaction:** prompt + response + tool_use stream (verify streaming + ActionGroup collapse)
5. **PermissionPrompt flow:** Edit / Bash tool call → permission dialog → allow/deny (verify post-decision agent continues)
6. **Settings dialog:** open + change theme + close (verify persistence)
7. **DSP toggle pill:** turn on/off → spawn → verify --dangerously-skip-permissions flag effect
8. **CSP toggle pill:** select system-prompt-file → spawn → verify flag passed
9. **Theme switch (light/dark):** verify all components are theme-aware (TopBar, sidebar, messages, panels)

---

## Acceptance per T501 close

- [ ] Bug #1 (async loading) -- Tier 6 PASS, measured
- [ ] Bug #2 (AUQ submit) -- Tier 6 PASS, measured [hypothesis confirmed]
- [ ] Bug #3 (worktree cwd) -- Tier 6 PASS, measured
- [ ] Bug #4 (Opus 4.8 model selection + cache-miss) -- Tier 6 PASS, measured (T630 s263)
- [ ] Track B variants — all 4 render correctly + theme-aware + persist
- [ ] Track C T542 — Trace panel functional + events realtime + filter works
- [ ] Regression, 10 scenarios -- all PASS or the bugs catalogued

**Status:** Tier 6 manual smoke pending Tauri rebuild + user runtime verification.
