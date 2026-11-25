# StreamView and PaneInput: module map

The two largest components of a pane were split into folders of their own (T1825). The code was
moved, not rewritten: behaviour is unchanged. This page says which module holds what, who imports
whom, and in which order the effects run, so a change can go to the right file first time.

| Component | Before | After | Folder |
|---|---|---|---|
| `src/components/StreamView.tsx` (the conversation of one pane) | 2852 lines | 590 | `src/components/stream-view/` |
| `src/components/PaneInput.tsx` (the composer of one pane) | 2006 lines | 552 | `src/components/pane-input/` |

## How the split keeps behaviour

- **Hooks are called where their code stood.** A `use-*` hook holds the state, refs and effects
  that sat together in the component, and the component calls it at that same position. React runs
  effects in call order, so the effect order below is the order the single-file component had.
- **Builders, not components.** `make*` functions (`makeSend`, `makeComposerKeyHandler`, ...) are
  called on every render with that render's values, exactly as the inline closures were.
  `render*` / `build*` functions return JSX and are plain functions, not components, so the
  element tree (and the React identity of every node) is the one the component rendered before.
- **The stream reducer takes a context.** `StreamView` builds an `EventContext`
  (`stream-view/event-context.ts`) on every render; a listener bound in an effect sees the values
  of the render that bound it, as the inline `handleEvent` did.

## StreamView

```
StreamView.tsx
  |- stream-view/use-resume-history.ts
  |- stream-view/use-live-reply.ts ............ event-context
  |- stream-view/use-tui-screen-state.ts
  |- stream-view/use-stranded-send.ts ......... event-context
  |- stream-view/use-stream-scroll.ts
  |- stream-view/use-pane-diagnostics.ts ...... event-context
  |- stream-view/use-stream-listeners.ts ...... event-context
  |- stream-view/use-turn-watchdog.ts ......... event-context
  |- stream-view/use-pane-facts.ts ............ ClaudeBanner (types)
  |- stream-view/event-context.ts ............. ClaudeBanner (types)
  |- stream-view/handle-stream-event.ts ....... event-context, handle-user-event, handle-system-event
  |- stream-view/TuiCards.tsx ................. ../PtyAuqPrompt, ../UsageTuiCard, ../PluginTuiCard
  |- stream-view/TurnFooter.tsx ............... TurnNotices, event-context, ../claude/SpinnerRow,
  |                                              ../claude/LiveReplyFragment
  |- stream-view/ClaudeBanner.tsx, HistoryControls.tsx, TuiComposerBanner.tsx
```

| Module | Kind | What it holds |
|---|---|---|
| `use-resume-history.ts` | hook | a resumed pane's history: tail replay, live-stream eviction into the "older" buffer, full re-fetch, state restored from the whole history |
| `use-live-reply.ts` | hook (memo only) | the reply Claude Code is printing right now (T1764) and whether it is still in flight |
| `use-tui-screen-state.ts` | hook | screens Claude Code owns: question (AUQ) lifecycle and hold timer, `/plugin`, `/usage`, the composer slot, the "menu on screen" flag, the mirror of claude's own input |
| `use-stranded-send.ts` | hook | a sent message the session never confirmed (T1813, T1855) |
| `use-stream-scroll.ts` | hook | "away from the end", jump-to-end, re-pin on composer growth, opt-in drift sensor |
| `use-pane-diagnostics.ts` | hook | transcript-blind detector (T1415), Ctrl+Shift+B capture, CLAUDE.md size |
| `use-stream-listeners.ts` | hook | `claude-stream` / `claude-pty-activity` listeners, the window events (echo, send failed, system message, /clear, injected answer, E2E seams), Esc interrupt |
| `use-turn-watchdog.ts` | hook | stuck-turn banner (T607), inject-ACK warning, interrupt confirmation (s813) |
| `use-pane-facts.ts` | hook | effort for the subagent strip, the Report action's facts (T1847), pre-resume dispatches |
| `event-context.ts` | type + builder | what the reducer reads and writes in the pane |
| `handle-stream-event.ts` | reducer | stream-json dispatch; `user` in `handle-user-event.ts`, `system` / `attachment` in `handle-system-event.ts` |
| `TuiCards.tsx` | builder (`buildTuiCards`) | the question, `/usage` and `/plugin` cards with their key writers |
| `TurnFooter.tsx` | render fn | compaction row, live reply, usage-limit notice, spinner, turn notices |
| `ClaudeBanner.tsx`, `HistoryControls.tsx`, `TuiComposerBanner.tsx`, `TurnNotices.tsx` | components | the welcome banner, the history controls, the claude-input row, the warning rows |

### StreamView effects, in the order they run

| # | Owner | Deps | Effect |
|---|---|---|---|
| 1 | `useResumeHistory` | `[resumeUuid, transcriptDir]` | fetch and replay the resumed tail (with the "loading history" hint) |
| 2 | `useResumeHistory` | `[messages]` | evict the oldest live messages into the older buffer (T1368 F3) |
| 3 | `useResumeHistory` | `[resumeUuid, transcriptDir, tab.tabId]` | restore the agents dispatched before the resume (L12 point 2) |
| 4 | `useResumeHistory` | `[resumeUuid, transcriptDir, backfillSessionId]` | backfill the Trace panel from the resumed transcript (T595) |
| 5 | `useTuiScreenState` | `[auqHeader]` | clear the card notice when the question changes |
| 6 | `useTuiScreenState` | `[holdId, dispatchAuq]` | release the AUQ hold after the transcript grace period |
| 7 | `useTuiScreenState` | `[tab.tabId]` | forget the composer slot when the pane goes |
| 8 | `useTuiScreenState` | `[ptyMenu, pluginTui, usageTui, tab.tabId]` | publish "a menu is on screen" (s813, T1778) |
| 9 | `useTuiScreenState` | `[]` | clear the claude-input debounce timer on unmount |
| 10 | `StreamView` (inline) | `[turnState.inProgress, turnState.startedAt]` | mirror the turn state into refs |
| 11 | `useStrandedSend` | `[strandedBubbleId, strandedSessionId]` | one more Enter, then mark the message unsent |
| 12 | `useStreamScroll` | `[scrollContainerEl]` | track "away from the end" |
| 13 | `useStreamScroll` | `[awayFromEnd, messages.length]` | count what arrived while away |
| 14 | `useStreamScroll` | `[scrollContainerEl]` | re-pin to the bottom when the viewport shrinks |
| 15 | `useStreamScroll` | `[scrollContainerEl, sessionId]` | the opt-in scroll-drift sensor |
| 16 | `usePaneDiagnostics` | `[turnState.inProgress, messages.length, sessionId, ...]` | transcript-blind detector |
| 17 | `usePaneDiagnostics` | `[sessionId, isPtyPane, ...]` | Ctrl+Shift+B terminal-buffer capture |
| 18 | `usePaneDiagnostics` | `[tab.session, tab.agentId, ...]` | read the CLAUDE.md size |
| 19 | `useStreamListeners` | `[sessionId, tab.status]` | bind every stream / window listener of the pane |
| 20 | `useTurnWatchdog` | `[tab.tabId, sessionId, isPtyPane]` | stuck-turn, inject-ACK and interrupt watchdog interval |
| - | `usePaneFacts` | (via `useReportFactsResponder`) | answers the Report action's facts request |

## PaneInput

```
PaneInput.tsx
  |- pane-input/use-queued-edit.ts
  |- pane-input/use-composer-effects.ts   (useAutoGrow, useInsertPrompt, useBroadcastBanner, useComposerWidth)
  |- pane-input/slash-filter.ts .......... ../SlashCommandPopover (types)
  |- pane-input/paste.ts
  |- pane-input/send-message.ts ......... local-slash-command, ../SlashCommandPopover (types)
  |- pane-input/local-slash-command.ts .. ../SlashCommandPopover (types)
  |- pane-input/composer-keys.ts ........ ../SlashCommandPopover (types)
  |- pane-input/WaitingRoom.tsx
  |- pane-input/ComposerOverlays.tsx .... local-slash-command (types)
  |- pane-input/ComposerNotices.tsx
```

| Module | Kind | What it holds |
|---|---|---|
| `use-queued-edit.ts` | hook | editing a queued message (s836 point T): lift it and its files into the field, put it back on Esc |
| `use-composer-effects.ts` | hooks | textarea auto-grow (T1769 point 5), library-prompt insert (T468), broadcast banner, composer width (s836 point 14) |
| `slash-filter.ts` | pure fn | ranking of the slash popover (name relevance, then kind order) |
| `paste.ts` | builder (`makePasteHandlers`) | image paste, OS-file paste as attachments (T1781), the `+` menu's file picker |
| `send-message.ts` | builders (`makeSend`, `makeBroadcastSend`) | the one send path (typed and parked, T1756): slash interception, attachments, the question-menu refusal, the `-p` queue, the T1776 send-mode choice, echo, PTY write, history; and the broadcast |
| `local-slash-command.ts` | async fn | slash commands the launcher answers itself; `PendingGlobal` type |
| `composer-keys.ts` | builder (`makeComposerKeyHandler`) | the whole keyboard of the composer; built after `broadcastSend` |
| `WaitingRoom.tsx` | render fn | the parked-messages chip and list |
| `ComposerOverlays.tsx` | render fns | the global-default consent dialog, the broadcast banner |
| `ComposerNotices.tsx` | render fns | stash chip, queued-edit banner, send refusal, `+` menu, the composer under an open question card |

What stays in `PaneInput.tsx`: the composer's own state (text, caret, popover state, history
offset, waiting-room state), the popover logic (`insertCommand`, `insertFilePath`, the @-file list),
`parkCurrentText` / `sendParked`, the placeholder (the AuditFindings s835 F9 test reads it from this
file) and the main layout (popovers, attachment chips, ghost text, textarea, Park and Send).

### PaneInput effects, in the order they run

| # | Owner | Deps | Effect |
|---|---|---|---|
| 1 | `PaneInput` | `[roomKey]` | reload the waiting room when the session key changes |
| 2 | `PaneInput` | `[menuOpen]` | withdraw the send refusal once the question menu is gone |
| 3 | `PaneInput` | `[liveSessionId]` | listen for "Claude Code is starting" (T1865) |
| 4 | `PaneInput` | `[tab.tabId, text]` | persist the draft, debounced 400 ms |
| 5 | `PaneInput` | `[tab.agentId]` | load the slash commands |
| 6 | `useQueuedEdit` | `[tab.tabId]` | listen for `lc-edit-queued` |
| 7 | `PaneInput` | `[atOpen, tab.agentId, fileList]` | load the @-file list on the first `@` |
| 8 | `PaneInput` | `[atToken?.filter]` | reset the @-popover selection |
| 9 | `PaneInput` | `[filter, slashOpen]` | reset the slash-popover selection |
| 10 | `useAutoGrow` | `[text]` | fit the textarea height, re-fit on a width change |
| 11 | `useInsertPrompt` | `[tabId]` | listen for `lc-insert-prompt` (active pane only) |
| 12 | `useBroadcastBanner` | `[]` | listen for `lc-broadcast-confirm`, clear after 3 s |
| 13 | `useComposerWidth` | `[]` | observe the composer's own width for the short hint |

Tests that read these files as text (keep them green when moving code): VerticalDensity t1831/t1841
and SubagentPanel t1829 read `StreamView.tsx`; AuditFindings s835 F9 reads `PaneInput.tsx` for the
`narrowComposer` placeholder.
