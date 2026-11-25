# Multi-session monitoring UX — design proposal (T630, Focus #2)

Status: PROPOSAL (awaiting user taste decision — tray Q1, session 263). Not yet implemented.

## Problem

The daily-driver workflow is 4–6 panes running in parallel for hours (non-stop, autonomous).
With every pane streaming full thinking + tool-calls, the user can't tell at a glance which pane
is working, which is idle/waiting, and which errored — and an error in a background pane is easy to
miss. Three gaps (from T630 §3 DoD + USER.md 4–6 panel workflow):

1. **Background-pane noise** — thinking + tool-call spam in 5 panes drowns the signal.
2. **No at-a-glance all-pane status** — must click each pane to learn its state.
3. **Errors in background panes go unnoticed** — no surfacing outside the pane.

## What already exists (reuse — no new plumbing)

- `Tab.status: "spawning" | "ready" | "ended" | "error"` + `Tab.errorMessage` (`stores/tabsStore.ts`).
- Per-pane live activity + cache freshness: `PaneStatusline` (`lastBackendAt` → warm/idle/cache-miss;
  ctx% from stream tokens; credits). The s263 cache-miss fix makes "idle vs working" reliable.
- Live spinner verb/detail from the stream (`StreamView` message reducers) and PTY (`PtyLiveStatus`).
- Active-turn signal: assistant/result stream events (a pane streaming = "working").

So "working / idle / error / cache-cold" per pane is derivable today; this is presentation, not new data.

## Proposed design (per item — recommended option in bold; final visual = user via tray Q1)

### 1. Background-pane compaction — ✅ SHIPPED (s269)
Correction (s603): option A below shipped as `StreamView.tsx:801` `isBackground={!isActive}` — non-active
panes render compact (background stream gated). No longer a proposal.

**Recommended (Q1 option A):** non-active panes render *compact* — hide the thinking/tool stream,
keep (a) the last assistant text block, (b) a one-line status chip (working · idle Ns · ⚠ error),
(c) the existing PaneStatusline. Full stream returns on activation. Lowest-noise for at-a-glance scan.
Alternatives kept for the user: per-pane manual focus/compact toggle (B), global "hide thinking in
background" only (C), leave as-is (D). Implementation: a `compact` derived from `tabId !== activeTabId`
(+ optional per-pane override), gating the StreamView render path; no data changes.

### 2. At-a-glance all-pane status — ALREADY EXISTS (MiniMap)
Correction (session 263, after parallel session 264 surfaced it): this is **already implemented** as
the **MiniMap** — a floating overlay (bottom-right) with one colored cell per pane
(focused/busy/ready/error), shown at 4+ panes. So no new "status strip" is needed. Possible *increment*
only (not a new feature): richer per-cell hint (tokens / ctx%). Defer — MiniMap likely already covers
the at-a-glance need. The real open gaps are items 1 (compaction) + 3 (floating error toast), which
sibling Q2 independently confirmed.

### 3. Floating error alerts
On `Tab.status → "error"` for a *non-active* pane, raise a small non-modal toast (bottom-right,
stacked, auto-dismiss + click-to-focus): "⚠ <agent>: <errorMessage>". Detection is free (status
transition already tracked); only the toast surface is new. Taste decision: toast style/position/
dwell → defer to user. Must not steal focus (non-stop: user may be typing in the active pane) —
toast only, no focus grab (sister to the Windows console-flash gotcha, programming-mode B13.1).

## Sequencing (once user answers Q1)

1. Compaction (item 1) — biggest noise win, smallest surface, gates StreamView render.
2. Status strip (item 2) — builds on the same derived per-pane state.
3. Floating errors (item 3) — independent, smallest; can ship anytime.

Each: taste-check the visual (2–3 options) before commit; `pnpm test` + `pnpm build` + Tauri smoke
(T412 L6) before close. Palette: dev-tool stone OKLCH.

## Non-goals / guardrails

- No rebuild of the pane/stream architecture — improve-in-place (anti-overgrowth, value-not-form).
- No focus-stealing surfaces (autonomous user is mid-flow in the active pane).
- Compaction must be reversible per-pane (some users want one background pane fully visible).
