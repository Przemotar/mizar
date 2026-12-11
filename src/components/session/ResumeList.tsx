// T350 + design 2026-05-03 session 122: cross-agent resume list per spec.
// Top-level "Resume session" section (NOT collapsible per-agent). Aggregates sessions
// from every agent in `agents.toml`, sorted DESC by mtime, top N visible.
//
// Per design item layout:
//   <agent-name colored>  #<session-rank>  <time>  <preview>

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTabsStore } from "@/stores/tabsStore";
import { useDetachedSessionsStore } from "@/stores/detachedSessionsStore";
import { useAgentsStore } from "@/stores/agentsStore";
import {
  attachTmuxSession,
  listResumableSessions,
  probeSessionLiveness,
  type ResumeSession,
  type SessionLiveness,
} from "@/lib/tauri";
import { probeFailedVerdict, resumeGate } from "@/lib/resume-gate";
import { useProjectColorResolver } from "@/lib/use-project-color";
import { projectTextColorCss } from "@/lib/project-prefs";
import { compactAge } from "@/lib/relative-time";
import { resumeContext, resumeContextText } from "@/lib/resume-rows";
import { HeaderDropdown } from "../ui/HeaderDropdown";
import { folderName, foldersOutsideProjects } from "@/lib/background-sessions";
import { addFolderAsProject } from "@/lib/project-added";

/** B659: the id prefix of a folder that is not a project, listed beside the projects. */
const OUTSIDE_FOLDER = "folder:";
import { Z } from "@/lib/z-layers";

interface AggregateSession extends ResumeSession {
  agentId: string;
  agentLabel: string;
  /** Per-agent rank (newest = highest = total session count). */
  sessionNumber: number;
}

interface Props {
  /** Cap visible items. Default 10. */
  maxItems?: number;
  /** B131 P2: drawn above the list only once there is a saved session to list. */
  heading?: ReactNode;
  /** B155: the heading, given how many sessions there are in all ("All N ›"). Wins over `heading`. */
  renderHeading?: (total: number) => ReactNode;
  /** B155 (A4): one-line rows - the project's dot and name, the title, the age or "running" - and
   *  no "+N older" line (the heading's "All N ›" opens the full list). */
  compact?: boolean;
  /** B367 (report 2026-10-24-1740): a "Project" picker above the list narrows it to one agent's
   *  sessions (the full "Recent sessions" dialog). */
  projectFilter?: boolean;
}

/** B367: the picker's "every project" value (an agent id is never empty). */
const ALL_PROJECTS = "";

// s398 perf (T757): ResumeList unmounts/remounts on every sidebar-mode toggle (agents ↔
// files) and sidebar collapse — each remount re-ran the full per-agent scan (222ms cold /
// 70ms warm across dozens of worktree dirs). Module-level cache + stale-while-revalidate:
// a remount paints the last result INSTANTLY, then refreshes in the background, so the list
// is never blank-then-spinner on re-open while staying fresh (a newly-closed session shows
// up on the next mount's background refresh). Lives at module scope so it survives remounts.
let resumeCache: AggregateSession[] | null = null;

export function ResumeList({ maxItems = 40, heading, renderHeading, compact = false, projectFilter = false }: Props) {
  const agents = useAgentsStore((s) => s.agents);
  const openTab = useTabsStore((s) => s.openTab);
  // s702: the list used to load ONCE (deps: [agents]) and never look again — so a session you had
  // just closed did not appear among the resumable ones until the whole launcher was restarted.
  // That breaks the most ordinary loop there is: close a session, change your mind, resume it. The
  // live tab count is the cheapest honest trigger: it changes exactly when a session opens or
  // closes, which is exactly when this list goes stale.
  const liveTabCount = useTabsStore((st) => st.tabs.length);
  // s702 (user-caught): the list offered him a session that was RUNNING — and the guard then refused
  // the resume, with a message written for a different situation. The list should not have offered
  // it at all: you cannot resume something that never stopped. Two cheap signals, no new mechanism:
  //   · the backend registry — sessions THIS launcher runs;
  //   · a transcript touched seconds ago — a session writing right now, even one we never spawned
  //     (his case: a terminal session working in that worktree).
  const [liveIds, setLiveIds] = useState<Set<string>>(new Set());
  const [allSessions, setAllSessions] = useState<AggregateSession[] | null>(
    resumeCache,
  );
  // Only show the spinner on a genuine cold start (no cache yet); a remount with cache
  // paints instantly and revalidates silently.
  const [loading, setLoading] = useState(resumeCache === null);
  const [resuming, setResuming] = useState<string | null>(null);
  // s672: unified project identity color (same as sidebar dot + pane header).
  const projectColor = useProjectColorResolver();
  // s811: the ACTIVE? hint is time-derived (mtime < 3 min) but was computed only at render —
  // it hung on rows long after the window expired. A 30s tick re-evaluates it.
  const [, setStalenessTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStalenessTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (agents.length === 0) {
      setAllSessions([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    // Spinner only when we have nothing to show yet (cold). With a cache, keep the
    // stale list visible while the fresh scan runs underneath.
    if (resumeCache === null) setLoading(true);
    void import("@/lib/tauri")
      .then(({ listActiveSessions }) => listActiveSessions())
      .then((live) => {
        if (!cancelled) setLiveIds(new Set(live.map((l) => l.session_id)));
      })
      .catch(() => {
        /* a missing registry must not break the list — it only forfeits the badge */
      });
    // B659: a folder a background session runs in that no project holds lists its sessions too
    // (a row of it adds the folder as a project when it is resumed, `startResume`)
    const outside = import("@/lib/tauri")
      .then(({ listBackgroundSessions }) => listBackgroundSessions())
      .then((hosted) => foldersOutsideProjects(agents, hosted.map((h) => h.cwd)).map((cwd) => ({ id: `${OUTSIDE_FOLDER}${cwd}`, label: folderName(cwd), working_dir: cwd })))
      .catch(() => []);
    outside.then((folders) => Promise.all(
      [...agents, ...folders].map(async (agent) => {
        try {
          const sessions = await listResumableSessions(agent.working_dir);
          // Sort newest first (mtime DESC) — already done by the backend, but defensive
          const sorted = [...sessions].sort((a, b) => b.mtime - a.mtime);
          // session # = rank reversed — newest = #N (total count), oldest = #1
          const total = sorted.length;
          return sorted.map((s, idx) => ({
            ...s,
            agentId: agent.id,
            agentLabel: agent.label ?? agent.id,
            sessionNumber: total - idx,
          }));
        } catch {
          return [] as AggregateSession[];
        }
      }),
    ))
      .then((perAgent) => {
        const merged = perAgent.flat();
        merged.sort((a, b) => b.mtime - a.mtime);
        resumeCache = merged;
        if (!cancelled) setAllSessions(merged);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [agents, liveTabCount]);

  // B227 (owner report 2026-10-18): the sidebar's Recent lists closed sessions only - a running one
  // is under Open sessions (a pane) or Background sessions (a host) right above it. A pane's own
  // session counts at once; the registry read lands a moment later.
  // (joined into one string: a stable selector value, so an unrelated store change re-renders nothing)
  const openSessionIds = useTabsStore((st) => st.tabs.map((t) => t.session?.session_id ?? "").join(" "));
  // B835: and the running sessions no pane shows (kept in the background, another program's): they
  // have their own Inbox row. The registry above holds only this window's panes.
  const detachedIds = useDetachedSessionsStore((st) => [...st.hosted.filter((h) => !h.exited), ...st.machine].map((r) => r.session_uuid).join(" "));
  // B367: the projects that have saved sessions, with their counts, in the sidebar's order.
  // B660 (1): then the folders outside every project that the list also shows (B659), newest first -
  // counting only the projects hid the filter over a list of many folders with one project in it.
  const [onlyAgent, setOnlyAgent] = useState(ALL_PROJECTS);
  const projectCounts = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>();
    for (const s of allSessions ?? []) {
      const c = counts.get(s.agentId);
      if (c) c.count++;
      else counts.set(s.agentId, { label: s.agentLabel, count: 1 });
    }
    const known = agents.filter((a) => counts.has(a.id)).map((a) => ({ id: a.id, label: a.label ?? a.id, count: counts.get(a.id)!.count }));
    const others = [...counts].filter(([id]) => !agents.some((a) => a.id === id)).map(([id, c]) => ({ id, label: c.label, count: c.count }));
    return [...known, ...others];
  }, [allSessions, agents]);
  const agentShown = projectFilter && projectCounts.some((p) => p.id === onlyAgent) ? onlyAgent : ALL_PROJECTS;
  const listed = useMemo(
    () => (agentShown === ALL_PROJECTS ? allSessions : (allSessions ?? []).filter((s) => s.agentId === agentShown)),
    [allSessions, agentShown],
  );
  const visible = useMemo(() => {
    if (!listed) return [];
    const running = new Set([...liveIds, ...openSessionIds.split(" "), ...detachedIds.split(" ")]);
    const shown = compact ? listed.filter((s) => !running.has(s.uuid)) : listed;
    return shown.slice(0, maxItems);
  }, [listed, maxItems, compact, liveIds, openSessionIds, detachedIds]);

  const moreCount = (listed?.length ?? 0) - visible.length;

  // L12 point 3 / G9c (owner ruling, s843 20:09) — the session this click would TAKE OVER, and the
  // verdict that says so. Null = nothing pending; the popup is the only way past it.
  const [takeover, setTakeover] = useState<{
    session: AggregateSession;
    verdict: SessionLiveness;
  } | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);

  const handleResume = async (s: AggregateSession) => {
    // THE INCIDENT (s843 20:07): he clicked a row marked `busy elsewhere`, the session was genuinely
    // live in a private tmux, and the launcher started a second `claude` on the same transcript —
    // two writers, one jsonl, the tmux one killed by hand. The occupancy guard could not have
    // stopped it: it runs only for LINKED WORKTREES (owner ruling s702 — the main checkout may hold
    // as many sessions as he likes), and that session's cwd was the main checkout.
    //
    // So the resume asks about the SESSION rather than the checkout, and it never decides: a live
    // holder opens the popup below (attach / take over / cancel), never a silent takeover and never
    // an unexplained block.
    setAttachError(null);
    setResuming(s.uuid); // B845: the row answers the click at once; the look takes a moment
    // T1823: a probe that could not look (Windows had no `ps`) or failed outright is UNKNOWN, and
    // unknown asks — it used to resume, which is how a live session got a second `claude` (s849).
    let verdict: SessionLiveness;
    try {
      verdict = await probeSessionLiveness(s.uuid);
    } catch (e) {
      console.warn("[ResumeList] liveness probe failed", e);
      verdict = probeFailedVerdict(e);
    }
    const ownTabId =
      useTabsStore.getState().tabs.find((t) => t.session?.session_id === s.uuid)
        ?.tabId ?? null;
    const gate = resumeGate(verdict, ownTabId);
    if (gate.action !== "resume") setResuming(null);
    if (gate.action === "focus") {
      useTabsStore.getState().setActive(gate.tabId);
      return;
    }
    if (gate.action === "ask") {
      setTakeover({ session: s, verdict: gate.verdict });
      return;
    }
    await startResume(s);
  };

  const startResume = async (s: AggregateSession) => {
    setResuming(s.uuid);
    try {
      // B659: a row of a folder no project holds adds the folder as a project first
      const project = s.agentId.startsWith(OUTSIDE_FOLDER) ? await addFolderAsProject(s.agentId.slice(OUTSIDE_FOLDER.length)) : null;
      // s387: a worktree session carries its own cwd — the resume must start in that same
      // worktree (`claude --resume` finds the session by the CURRENT cwd).
      // B337: the pane takes the title this row shows (its tail never re-reads the history's).
      await openTab(project?.id ?? s.agentId, project?.label ?? s.agentLabel, {
        resume_uuid: s.uuid,
        ...(s.cwd ? { working_dir_override: s.cwd } : {}),
      }, undefined, { title: s.ai_title });
    } catch (e) {
      console.error("[ResumeList] resume failed", e);
    } finally {
      setResuming(null);
    }
  };

  // B131 P2 (owner 2026-10-12, the stranger pass): a fresh install showed "Recent sessions - No
  // saved sessions." The section appears with its first session, heading and all.
  // B354: the takeover card stays mounted while the list reloads or empties under it (an agents
  // change); it used to vanish with the list and, mounted anew, pull the caret out of his typing.
  const listShown = !loading && !!allSessions && allSessions.length > 0;
  if (!listShown && !takeover) return null;

  return (
    <>
      {listShown && (renderHeading ? renderHeading(allSessions!.length) : heading)}
      {listShown && projectFilter && projectCounts.length > 1 && (
        <div className="lc-recent-filter" data-testid="recent-project-filter">
          <HeaderDropdown
            variant="view"
            label="Project"
            title="Show one project's sessions"
            value={agentShown}
            valueLabel={agentShown === ALL_PROJECTS ? `All projects · ${allSessions!.length}` : `${projectCounts.find((p) => p.id === agentShown)?.label} · ${listed?.length ?? 0}`}
            options={[ALL_PROJECTS, ...projectCounts.map((p) => p.id)]}
            onChange={setOnlyAgent}
            minWidth={220}
            scroll
            zIndex={Z.dialogPopover}
            renderItem={(id, selected) => {
              const p = projectCounts.find((x) => x.id === id);
              return (
                <span className={`lc-recent-filter-item${selected ? " is-on" : ""}`}>
                  {p ? <span className="dot" style={{ background: projectColor(p.id) }} aria-hidden /> : <span className="dot is-all" aria-hidden />}
                  <span className="name">{p ? p.label : "All projects"}</span>
                  <span className="n">{p ? p.count : allSessions!.length}</span>
                </span>
              );
            }}
          />
        </div>
      )}
      {/* B121 (owner report 2026-10-12 09:13: "why so much empty space down here?"): the list was
        capped at 320 px and 10 rows, so a tall window showed seven rows over ~250 px of nothing. It
        takes the panel's free height now and scrolls only when the rows fill it. */}
      <div
        className={compact ? "lc-resume-list is-compact" : "overflow-y-auto lc-resume-list"}
        style={compact ? undefined : { flex: "1 1 auto", minHeight: 0 }}
      >
        {takeover && (
          <TakeoverDialog
            label={
              takeover.session.ai_title ||
              takeover.session.preview ||
              takeover.session.uuid
            }
            verdict={takeover.verdict}
            error={attachError}
            onAttach={async () => {
              const { tmux_socket: socket, tmux_session: name } =
                takeover.verdict;
              if (!socket || !name) return;
              try {
                await attachTmuxSession(socket, name);
                setTakeover(null);
              } catch (e) {
                setAttachError(String(e));
              }
            }}
            onResumeAnyway={() => {
              const s = takeover.session;
              setTakeover(null);
              void startResume(s);
            }}
            onCancel={() => setTakeover(null)}
          />
        )}
        {listShown && visible.map((s) => {
          const isResuming = resuming === s.uuid;
          const date = s.mtime > 0 ? new Date(s.mtime * 1000) : null;
          const relative = date ? formatRelative(date) : "—";
          // s811 (user-caught): an accidentally-closed window left its session "RUNNING" for 3
          // minutes — the process was dead (the launcher kills its child on drop), but the fresh
          // transcript mtime read as liveness and the row hard-blocked the one resume he wanted
          // most. Split the two signals:
          //   · registry (THIS launcher runs it right now) → hard block, certain knowledge;
          //   · fresh mtime alone → a HINT, not a verdict — the row stays clickable and the
          //     backend occupancy guard still refuses a genuinely-running external session.
          const isRegistryLive = liveIds.has(s.uuid);
          const isRecentlyActive =
            !isRegistryLive && s.mtime > 0 && Date.now() / 1000 - s.mtime < 180;
          const isLive = isRegistryLive;
          // B276 (owner report 2026-10-22): how much context the session carried, i.e. what
          // `--resume` reads again; nothing when the transcript holds no usage record.
          const ctx = resumeContext(s);
          if (compact) {
            const title = s.ai_title || s.preview || "(no messages yet)";
            return (
              <button
                key={`${s.agentId}-${s.uuid}`}
                type="button"
                data-testid="resume-row"
                data-session-id={s.uuid}
                className="lc-sb-rrow"
                onClick={() => void handleResume(s)}
                disabled={resuming !== null || isLive}
                title={isLive ? `This session is RUNNING - there is nothing to resume. ${title}` : `${title}\n${s.agentLabel} · #${s.sessionNumber} · ${relative}${ctx ? `\n${ctx.title}` : ""}${isRecentlyActive ? "\nTranscript written moments ago - likely a just-closed window." : ""}`}
                style={{ background: isResuming ? "var(--bg-hover)" : undefined }}
              >
                <span className="dot" style={{ background: projectColor(s.agentId) }} aria-hidden />
                <span className="rp">{s.agentLabel}</span>
                <span className="rt">{title}</span>
                {/* the statusline's own word: `ctx 41%`, or `ctx ~412k` when the window is unknown */}
                {ctx && !isLive && (
                  <span className="ctx" data-testid="resume-ctx">
                    ctx {ctx.share ?? ctx.tokens}
                  </span>
                )}
                <span className="age">{isLive ? "running" : relative}</span>
              </button>
            );
          }
          return (
            <button
              key={`${s.agentId}-${s.uuid}`}
              type="button"
              data-testid="resume-row"
              data-session-id={s.uuid}
              onClick={() => void handleResume(s)}
              disabled={resuming !== null || isLive}
              title={
                // s790: label = CC's own generated title when it exists; the raw first message is
                // the FALLBACK, not the default. The tooltip still carries the first message, so
                // nothing is hidden - it just stops being the name.
                isLive
                  ? `This session is RUNNING — there is nothing to resume. ${s.ai_title || s.preview || s.uuid}${
                      s.ai_title && s.preview
                        ? `

${s.preview}`
                        : ""
                    }`
                  : isRecentlyActive
                    ? // L12 point 3: the old wording claimed "a genuinely running session is refused by
                      // the guard" — measured false on s843 20:07 (the guard only covers linked
                      // worktrees). Clicking now PROBES the session id and, if something holds it, asks.
                      `Transcript written moments ago — likely a just-closed window. Clicking checks whether a process still holds this session and asks before taking it over. ${s.ai_title || s.preview || s.uuid}`
                    : `${s.ai_title || s.preview || s.uuid}${
                        s.ai_title && s.preview
                          ? `

${s.preview}`
                          : ""
                      }`
              }
              className="lc-resume-row"
              style={{
                cursor: isLive
                  ? "default"
                  : resuming === null
                    ? "pointer"
                    : "wait",
                background: isResuming ? "var(--bg-hover)" : undefined,
              }}
            >
              <span className="title">
                {s.ai_title || s.preview || (
                  <em style={{ opacity: 0.6 }}>(no messages yet)</em>
                )}
              </span>
              <span className="age">{relative}</span>
              <span className="meta">
                <span
                  style={{
                    color: projectTextColorCss(projectColor(s.agentId)),
                    fontWeight: 590,
                  }}
                >
                  {s.agentLabel}
                </span>
                {" · #"}
                {s.sessionNumber}
                {ctx && (
                  <span data-testid="resume-ctx" title={ctx.title}>
                    {" · "}
                    {resumeContextText(ctx)}
                  </span>
                )}
              </span>
              {isLive && <span className="live">RUNNING</span>}
              {/* T1751 item 5 (s832): this used to read `ACTIVE?` in accent amber. A fresh
                transcript mtime says one thing only — another window wrote to this session
                moments ago — and the accent colour plus the question mark made it look like a
                problem to resolve. Neutral words, muted colour. */}
              {isRecentlyActive && (
                <span
                  className="live"
                  style={{ color: "var(--fg-muted)", fontWeight: 500 }}
                >
                  busy elsewhere
                </span>
              )}
            </button>
          );
        })}
        {listShown && moreCount > 0 && !compact && (
          <div
            className="px-3 py-1.5 text-[11px]"
            style={{ color: "var(--fg-muted)", fontStyle: "italic" }}
            title={`+${moreCount} older — use the /resume command for the full list`}
          >
            +{moreCount} older (use /resume in a pane)
          </div>
        )}
      </div>
    </>
  );
}

/** Compact relative time formatter — "5m", "2h", "3d", or date for >7d (B236 F26: relative-time.ts). */
export function formatRelative(date: Date): string {
  const elapsedMs = Date.now() - date.getTime();
  if (elapsedMs < 7 * 86_400_000) return compactAge(elapsedMs);
  return date.toLocaleDateString("pl-PL", { month: "2-digit", day: "2-digit" });
}

/**
 * L12 point 3 / G9c (a+b) — the confirm the owner ruled for on s843 20:09: "resume on a session
 * active elsewhere → a confirm POPUP (take over / attach / cancel), never silent; a tmux-hosted
 * session gets 'attach'".
 *
 * ATTACH IS THE DEFAULT when the holder is a tmux session (his 20:10, translated: "if the
 * launcher had an option to attach to the session, that would be best") — it opens a terminal on
 * already running, starting no second process. It opens a `.command` file rather than driving
 * Terminal with `osascript`, so a shipped feature never raises a macOS Automation dialog
 * (his ruling s844, build.md 26).
 *
 * Escape and the backdrop CANCEL. The focused button is the safe one, the same rule `ConfirmHost`
 * learned the hard way in s836 (a global Enter killed a live session).
 */
function TakeoverDialog({
  label,
  verdict,
  error,
  onAttach,
  onResumeAnyway,
  onCancel,
}: {
  label: string;
  verdict: SessionLiveness;
  error: string | null;
  onAttach: () => void;
  onResumeAnyway: () => void;
  onCancel: () => void;
}) {
  const canAttach =
    verdict.kind === "tmux" && !!verdict.tmux_socket && !!verdict.tmux_session;
  const unknown = verdict.kind === "unknown";
  const defaultRef = useRef<HTMLButtonElement | null>(null);
  // R11 (review 2026-09-29): the B12 class again. `onCancel` is an inline arrow and the list
  // re-renders every 30 s, so this effect re-ran, re-focused the button (pulling the caret out of
  // whatever the user was typing in) and re-registered a window-wide capture Esc that swallowed
  // Esc in every pane - the pane's interrupt included. Focus is taken once; Esc is the card's own.
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  useEffect(() => {
    defaultRef.current?.focus();
  }, []);
  const onCardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    onCancelRef.current();
  };
  // B171: the card's look is `.lc-takeover` (shell.css); the primary is the neutral btn-primary.
  const btn = (
    text: string,
    onClick: () => void,
    primary: boolean,
    ref?: React.Ref<HTMLButtonElement>,
  ) => (
    // L004 finding 10 (audit s853): the shared primary / secondary buttons, stacked full width - in
    // the 270 px sidebar card three inline buttons wrapped and "Cancel" fell onto a line of its own.
    <button type="button" ref={ref} onClick={onClick} className={primary ? "btn-primary" : "btn-ghost"}>
      {text}
    </button>
  );
  return (
    <div
      role="dialog"
      aria-label={
        unknown
          ? "This session may be running elsewhere"
          : "This session is active elsewhere"
      }
      onKeyDown={onCardKeyDown}
      data-testid="resume-takeover-dialog"
      className="lc-takeover"
    >
      <div className="head">
        {unknown
          ? "This session may be running elsewhere — resuming it writes to the same transcript"
          : "This session is active elsewhere — resuming takes it over (its workers stop)"}
      </div>
      <p className="lc-dialog-text">
        {withInlineCode(verdict.detail)}
        {unknown
          ? ""
          : " Two processes on one session id write into one transcript."}
      </p>
      <div className="lc-dialog-path">{label}</div>
      {error && <p className="lc-dialog-error">{error}</p>}
      <div className="btns">
        {canAttach && btn("Attach", onAttach, true, defaultRef)}
        {btn(
          "Resume anyway",
          onResumeAnyway,
          !canAttach,
          canAttach ? undefined : defaultRef,
        )}
        {btn("Cancel", onCancel, false)}
      </div>
      {canAttach && (
        <p className="lc-dialog-hint">
          Attach opens a terminal on the running session — no second process,
          nothing stops.
        </p>
      )}
    </div>
  );
}

/** L004 finding 10: the backend's detail text marks names with backticks (`claude-successor`); draw
 *  them as inline code instead of printing the backticks. */
export function withInlineCode(text: string): React.ReactNode[] {
  return text.split(/`([^`]+)`/).map((part, i) =>
    i % 2 === 1 ? (
      <code key={i}>{part}</code>
    ) : (
      part
    ),
  );
}
