// The settings screen's sections, in the order the screen presents them: what the operator
// actually changes first (attention, appearance, new sessions), then the rarer surfaces.
// The tool-approval hook lives in `SettingsDialog.tsx` — it is the one section that writes the
// user's GLOBAL Claude Code config, and it comes last.

import { RecordingRow } from "./RecordingRow";
import { openProfilerWindow } from "@/lib/profiler-window";
import { ColdSendSection } from "./ColdSendSection";
import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { Row, ScopeBadge, Section, Segmented, ToggleRow } from "./primitives";
import { attentionSound } from "@/lib/sound-feedback";
import { loadAttentionSettings, saveAttentionSettings, type AttentionEvent, type SoundPolicy } from "@/lib/attention";
import { NotificationsSection } from "./NotificationsSection";

/** T1850: the five attention events, in the order the Settings previews list them. */
export const SOUND_PREVIEWS: { event: AttentionEvent; label: string }[] = [
  { event: "turn_done", label: "finished" },
  { event: "decision", label: "asking you" },
  { event: "error", label: "error" },
  { event: "worker_done", label: "subagent done" },
  { event: "quota", label: "5h limit" },
];
import { ESC_CONFIRM_FLAG } from "@/lib/esc-confirm";
import { QUOTA_GAUGE_FLAG, USAGE_API_FLAG } from "@/lib/app-quota";
import { REFERENCE_DEFAULT_DAYS, REFERENCE_DEFAULT_HOURS, invalidFields, parseFigure, parseReference, readReference, referencePerHour, writeReference } from "@/lib/spend-reference";
import { formatShortcut, isMacPlatform, isWindowsPlatform } from "@/lib/platform-keys";
import { PRODUCT } from "@/lib/product";
import { Kbd } from "../ui/Kbd";
import { THEME_VARIANTS, applyVariant, getCurrentVariant, type ThemeVariant } from "@/lib/theme-variants";
import { useWindowEvent } from "@/lib/app-shell/use-window-event";
import { MOTION_PREFS, applyMotionPref, getMotionPref, type MotionPref } from "@/lib/motion";
import { usePerfHudStore } from "@/stores/perfHudStore";
import { useConversationStyleStore, type ActionGroupsMode } from "@/stores/conversationStyleStore";
import { useAgentsStore } from "@/stores/agentsStore";
import { readSendDefault, writeSendDefault, type SendMode } from "@/lib/send-mode";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import { externalBypassGet, externalBypassSet, liveProfilingGet, liveProfilingSet, pathCommandGet, pathCommandSet, emptyProjectRoot, projectsRootGet, projectsRootSet, reportDir, windowFillGet, windowFillSet, type ProjectsRootInfo, type ReportDir } from "@/lib/tauri";
import { readRemoteControlDefault, saveRemoteControlDefault } from "@/lib/remote-control";
import { hasSpace, readNewProjectsRoot, SPACE_WARNING, writeNewProjectsRoot } from "@/lib/new-projects-root";
import { RECAP_AWAY_CHOICES, useUiPrefsStore } from "@/stores/uiPrefsStore";
import { IDLE_EXIT_CHOICES, readIdleExitHours, writeIdleExitHours } from "@/lib/background-sessions";

/**
 * localStorage-backed boolean whose ABSENCE is a real default, not an unknown.
 *
 * `eventKey` is the name the LISTENERS use, not the storage key — `MiniMap.tsx` compares
 * `detail.key === "minimap"`, so emitting the storage key here would turn the toggle into a
 * write nothing reads until the next reload.
 */
function useStoredFlag(key: string, whenAbsent: boolean, eventKey: string): [boolean, (next: boolean) => void] {
  const [value, setValue] = useState(whenAbsent);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) setValue(raw !== "false");
    } catch {
      /* private mode — the in-memory default stands */
    }
  }, [key]);
  const write = (next: boolean) => {
    setValue(next);
    try {
      window.localStorage.setItem(key, next ? "true" : "false");
      window.dispatchEvent(new CustomEvent("lc-pref-changed", { detail: { key: eventKey, value: next } }));
    } catch {
      /* silent */
    }
  };
  return [value, write];
}

// ---------------------------------------------------------------- 1. Attention

// s825 (owner design round): how loudly the launcher says "a pane needs you". The LOOK (dot, pane
// line, sidebar ring, window-title count) is always on — it costs nothing and never interrupts.
export function AttentionSection() {
  const [prefs, setPrefs] = useState(loadAttentionSettings);
  // T1886: the top bar's mute button (and Ctrl+Alt+M) writes the same settings - follow them.
  useEffect(() => {
    const onChange = () => setPrefs(loadAttentionSettings());
    window.addEventListener("lc-attention-settings", onChange);
    return () => window.removeEventListener("lc-attention-settings", onChange);
  }, []);
  const update = (patch: Partial<typeof prefs>) => {
    const next = { ...loadAttentionSettings(), ...patch };
    setPrefs(next);
    saveAttentionSettings(next);
  };
  const policies: Array<{ v: SoundPolicy; label: string; hint: string }> = [
    { v: "always", label: "Always", hint: "every finished turn and every question, even while you are looking at the pane" },
    { v: "unattended", label: "Only when I am not looking", hint: "the window is unfocused, or it is not the active pane" },
    { v: "off", label: "Off", hint: "no attention sounds — the look still changes" },
  ];
  return (
    <>
      <Section
        title="Sound"
        badge={<ScopeBadge scope="app" />}
        hint="A pane that finished its turn or waits for a decision always changes its dot and line, rings its project in the sidebar and counts in the window title. This decides when it also makes a sound."
      >
        <div data-testid="settings-mute-sounds">
          <ToggleRow
            label="Mute all sounds"
            shortcut="Mod+Alt+M"
            description="Silences every sound, whatever is picked below; toasts still appear. The same switch as the speaker button at the bottom of the sidebar."
            on={prefs.muted}
            onToggle={() => update({ muted: !prefs.muted })}
          />
        </div>
        <div style={{ marginTop: 8 }}>
          <Segmented
            ariaLabel="When attention makes a sound"
            testId="attention-sound-policy"
            options={policies.map((p) => ({ value: p.v, label: p.label, hint: p.hint.charAt(0).toUpperCase() + p.hint.slice(1) + "." }))}
            value={prefs.soundPolicy}
            onChange={(v) => update({ soundPolicy: v })}
          />
        </div>
        {/* T1850: one preview per event - each has its own sound (set A, wood / marimba), and a
            sound nobody has heard on purpose is one nobody recognises when it matters. */}
        <div className="lc-set-actions" style={{ marginTop: 12 }} data-testid="sound-previews">
          {SOUND_PREVIEWS.map((p) => (
            <button
              key={p.event}
              type="button"
              className="btn-ghost"
              onClick={() => attentionSound.preview(p.event)}
              title={`Play the '${p.label}' sound`}
              data-testid={`sound-preview-${p.event}`}
            >
              <Play size={11} aria-hidden /> {p.label}
            </button>
          ))}
        </div>
      </Section>

      <NotificationsSection prefs={prefs} update={update} />
    </>
  );
}

// ---------------------------------------------------------------- 2. Appearance

export function AppearanceSection() {
  // B190 (owner 2026-10-14): one look in two tones - the named variants and the selection colour
  // switch are gone. The command palette's "Toggle theme" moves the same pair, so this follows it.
  const [current, setCurrent] = useState<ThemeVariant>(getCurrentVariant);
  useWindowEvent<{ variant?: string } | undefined>("lc-theme-variant-changed", (detail) => {
    const v = THEME_VARIANTS.find((m) => m.id === detail?.variant);
    if (v) setCurrent(v.id);
  });
  return (
    <Section title="Theme" badge={<ScopeBadge scope="app" />}>
      <Segmented
        ariaLabel="Theme"
        testId="theme-choice"
        options={THEME_VARIANTS.map((v) => ({
          value: v.id,
          label: v.label,
          hint: `"Toggle theme" in the command palette (${formatShortcut("Mod+K")}) switches between light and dark too.`,
        }))}
        value={current}
        onChange={(id) => {
          setCurrent(id);
          applyVariant(id);
        }}
      />
    </Section>
  );
}

/**
 * B350 (owner's pick 2026-10-23): macOS native full screen hides the traffic lights until the
 * pointer reaches the top edge - every app does, and an app cannot change it. Fill keeps them: the
 * window takes the screen below the menu bar, beside the Dock, in the normal desktop. This opens the
 * window that way at launch (Rust reads the setting before the webview runs); it never moves the
 * window afterwards. macOS only: Windows has Maximize, its caption buttons always visible.
 */
export function WindowSection({ mac = isMacPlatform() }: { mac?: boolean }) {
  // null = not read yet (the switch shows unknown and refuses the click).
  const [on, setOn] = useState<boolean | null>(null);
  // A save in flight: the switch takes no second click until Rust has answered.
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!mac) return;
    let cancelled = false;
    windowFillGet()
      .then((v) => !cancelled && setOn(v))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [mac]);
  if (!mac) return null;
  const toggle = () => {
    if (on === null || saving) return;
    setError(null);
    setSaving(true);
    windowFillSet(!on)
      .then(setOn)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setSaving(false));
  };
  return (
    <Section title="Window" badge={<ScopeBadge scope="app" />} hint="Full screen hides the window buttons; filling the screen keeps them.">
      <div data-testid="settings-window-fill">
        <ToggleRow
          label="Open the window filling the screen"
          description="At launch the window takes the whole screen below the menu bar, beside the Dock, with the close, minimize and zoom buttons in view. From the next launch; off by default."
          on={on}
          onToggle={toggle}
        />
      </div>
      {error && <p className="lc-set-desc" role="alert">Could not {on === null ? "read" : "save"} the setting: {error}</p>}
    </Section>
  );
}

// ---------------------------------------------------------------- 3. New sessions

export function NewSessionsSection() {
  return (
    <>
      <SendDefaultSection />
      <PaneCloseSection />
      <RestoreOnStartSection />
      <RecapAwaySection />
      <IdleBackgroundSection />
      <ColdSendSection />
      <ProjectsRootSection />
      <NewProjectsFolderSection />
      <RemoteControlSection />
      {/* B419 (4): the security switch stays the page's last section (gate 85-b419). */}
      <LocalToolsSection />
    </>
  );
}

/** B433 (the maintainer's pick 2026-11-02, Remote Control from variant 3): the default for new sessions. It
 *  replaces the agents-config.yaml key as the place he sets it (the key stays the fallback until
 *  the switch is moved once); a running session joins from its pane's ⋯ menu. */
export function RemoteControlSection() {
  // null = not read yet (the switch shows unknown and refuses the click), as LocalToolsSection
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    void readRemoteControlDefault().then((v) => !cancelled && setOn(v));
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <Section title="Remote Control" badge={<ScopeBadge scope="app" />}>
      <ToggleRow
        label="New sessions start with Remote Control"
        description="They show in claude.ai/code and the Claude app, so you can go on from your phone. A running session keeps what it started with; its ⋯ menu turns it on."
        on={on}
        onToggle={() => {
          if (on === null) return;
          setOn(null);
          void saveRemoteControlDefault(!on)
            .then(setOn)
            .catch(() => setOn(on));
        }}
      />
    </Section>
  );
}

/**
 * B419 (4), owner's pick 2026-11-01: a program on this computer (a script, another agent) can ask
 * the app to start a session over its local control port or `--spawn`. Asking for one that skips
 * every permission prompt is refused unless this is on. Off by default; Rust stores and enforces it.
 */
export function LocalToolsSection() {
  // null = not read yet (the switch shows unknown and refuses the click).
  const [on, setOn] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    externalBypassGet()
      .then((v) => !cancelled && setOn(v))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, []);
  const toggle = () => {
    if (on === null || saving) return;
    setError(null);
    setSaving(true);
    externalBypassSet(!on)
      .then(setOn)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setSaving(false));
  };
  return (
    <Section title="Sessions started by other programs" badge={<ScopeBadge scope="app" />}>
      <div data-testid="settings-external-bypass">
        <ToggleRow
          label="Let local tools start sessions that skip permissions"
          description={`Off: a script or agent that asks ${PRODUCT} for a new session cannot turn Claude's permission prompts off, nor type into a session while it shows a question or a permission prompt. Sessions you start here are not affected.`}
          on={on}
          onToggle={toggle}
        />
      </div>
      {error && <p className="lc-set-desc" role="alert">Could not {on === null ? "read" : "save"} the setting: {error}</p>}
    </Section>
  );
}

/** B518 (the maintainer's pick 2026-11-17): what closing a pane does with a session that can keep running. */
function PaneCloseSection() {
  const choice = useUiPrefsStore((s) => s.paneClose);
  const setChoice = useUiPrefsStore((s) => s.setPaneClose);
  return (
    <Section
      title="Closing a pane"
      badge={<ScopeBadge scope="app" />}
      hint="For a session that can keep running without its pane (in Claude Code's background, or a session host): ask each time, keep it running (it shows under Running in background, and your phone or claude agents can open it), or end it."
    >
      <Segmented
        ariaLabel="When a pane closes"
        testId="settings-pane-close"
        options={[
          { value: "ask", label: "Ask" },
          { value: "keep", label: "Keep running" },
          { value: "end", label: "End session" },
        ]}
        value={choice}
        onChange={(v) => setChoice(v === "keep" || v === "end" ? v : "ask")}
      />
    </Section>
  );
}

/** B741 (report 2026-11-27-1335): reopen the last run's panes on start without asking (default on). */
function RestoreOnStartSection() {
  const on = useUiPrefsStore((s) => s.restoreOnStart);
  const set = useUiPrefsStore((s) => s.setRestoreOnStart);
  return (
    <Section title="On start" badge={<ScopeBadge scope="app" />}>
      <ToggleRow
        label="Reopen the last run's sessions"
        description={`Every pane that was open when ${PRODUCT} closed comes back with its session. Off: a card asks first.`}
        on={on}
        onToggle={() => set(!on)}
      />
    </Section>
  );
}

/** B546 (owner 2026-11-19, "customizable in settings"): how long away before Claude Code's recap. */
function RecapAwaySection() {
  const min = useUiPrefsStore((s) => s.recapAwayMin);
  const setMin = useUiPrefsStore((s) => s.setRecapAwayMin);
  const label = (m: number) => (m === 0 ? "At once" : m < 0 ? "Never" : `${m} min`);
  return (
    <Section
      title="Recap when you come back"
      badge={<ScopeBadge scope="app" />}
      hint="Claude Code writes a short recap of a finished turn when you were away from its pane. This is how long you must be away (another app, the pane hidden or minimized) before it counts; a quick look elsewhere writes none. Never: no recaps."
    >
      <Segmented
        ariaLabel="Recap after being away for"
        testId="settings-recap-away"
        options={RECAP_AWAY_CHOICES.map((m) => ({ value: String(m), label: label(m) }))}
        value={String(min)}
        onChange={(v) => setMin(Number(v))}
      />
    </Section>
  );
}

/** B378 (owner 2026-10-26): when an idle background session is ended (`/exit`, never a kill). */
function IdleBackgroundSection() {
  const [hours, setHours] = useState(readIdleExitHours);
  const label = (h: number) => (h === 0 ? "Never" : h % 24 === 0 && h > 24 ? `${h / 24} days` : `${h} h`);
  return (
    <Section
      title="Idle background sessions"
      badge={<ScopeBadge scope="app" />}
      hint={`A session that keeps running with no pane (under Running in background) and has had no input and no output for this long gets /exit typed into it, as you would end it yourself. Only onto an idle, empty prompt: a question, a draft or a running turn is left alone. A pinned session is never ended this way.`}
    >
      <Segmented
        ariaLabel="End idle background sessions after"
        testId="settings-idle-exit"
        options={IDLE_EXIT_CHOICES.map((h) => ({ value: String(h), label: label(h) }))}
        value={String(hours)}
        onChange={(v) => {
          writeIdleExitHours(Number(v));
          setHours(Number(v));
        }}
      />
    </Section>
  );
}

/** T1843: the folder relative project paths resolve against - stored per launcher identity, never machine-wide. */
function ProjectsRootSection() {
  const [info, setInfo] = useState<ProjectsRootInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    projectsRootGet()
      .then((i) => !cancelled && setInfo(i))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, []);
  const commit = async (path: string | null) => {
    setError(null);
    try {
      setInfo(await projectsRootSet(path));
      await useAgentsStore.getState().refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const choose = async () => {
    const picked = await openFolderDialog({ directory: true, multiple: false, defaultPath: info?.path ?? undefined }).catch(() => null);
    if (typeof picked === "string" && picked) await commit(picked);
  };
  return (
    <Section
      title="Projects root"
      badge={<ScopeBadge scope="app" />}
      hint="Relative project paths resolve against this folder. Optional: projects with absolute paths need nothing here. Stored for this launcher only."
    >
      <Row label="Folder" value={info ? (info.path ?? "not set") : null} />
      <div className="lc-set-actions">
        <button type="button" className="btn-ghost" data-testid="settings-projects-root-choose" onClick={() => void choose()}>
          Choose…
        </button>
        {info?.path && (
          <button type="button" className="btn-ghost" data-testid="settings-projects-root-clear" onClick={() => void commit(null)}>
            Clear
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="lc-dialog-error" style={{ marginTop: 8 }}>
          {error}
        </p>
      )}
    </Section>
  );
}

const SEND_MODE_LABELS: Record<SendMode, string> = {
  "send-now": "Claude Code queue",
  queue: "After this turn",
};

/** Owner s850: per agent, what Enter does while a turn is running (`lib/send-mode.ts`). */
function SendDefaultSection() {
  const agents = useAgentsStore((s) => s.agents);
  const [modes, setModes] = useState<Record<string, SendMode>>({});
  const modeOf = (id: string) => modes[id] ?? readSendDefault(id);
  const commit = (id: string, mode: SendMode) => {
    writeSendDefault(id, mode);
    setModes((m) => ({ ...m, [id]: mode }));
  };
  return (
    <Section
      title="Enter while a turn is running"
      badge={<ScopeBadge scope="app" />}
      hint={
        <>
          Claude Code queue: the message goes to Claude Code, which takes it at its next pause in the running turn.
          After this turn: {PRODUCT} holds it and sends it as a new message when the turn ends. <Kbd keys="Alt+Enter" />{" "}
          always does the other one; <Kbd keys="Shift+Enter" /> is a new line. Per project; the default is Claude Code
          queue.
        </>
      }
    >
      {agents.length === 0 && <Row label="Agents" value="no agents configured" mono={false} />}
      {agents.map((a) => (
        <div key={a.id} data-testid={`send-default-${a.id}`} className="lc-set-toggle" style={{ alignItems: "center", padding: "6px 0" }}>
          <span className="lc-set-label truncate" style={{ fontWeight: 400 }}>
            {a.label || a.id}
          </span>
          <Segmented
            ariaLabel={`Enter while a turn is running: ${a.id}`}
            options={(["send-now", "queue"] as const).map((m) => ({ value: m, label: SEND_MODE_LABELS[m] }))}
            value={modeOf(a.id)}
            onChange={(m) => commit(a.id, m)}
          />
        </div>
      ))}
    </Section>
  );
}

/** T1812 (owner s849 14:09): where "New empty project" creates its folders. */
function NewProjectsFolderSection() {
  const [override, setOverride] = useState<string | null>(readNewProjectsRoot);
  const [resolved, setResolved] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    emptyProjectRoot(override)
      .then((r) => !cancelled && setResolved(r))
      .catch(() => !cancelled && setResolved(null));
    return () => {
      cancelled = true;
    };
  }, [override]);
  const commit = (next: string | null) => {
    writeNewProjectsRoot(next);
    setOverride(next);
  };
  const choose = async () => {
    const picked = await openFolderDialog({ directory: true, multiple: false, defaultPath: resolved ?? undefined }).catch(() => null);
    if (typeof picked === "string" && picked) commit(picked);
  };
  return (
    <Section
      title="Folder for new projects"
      badge={<ScopeBadge scope="app" />}
      hint="Where New empty project creates its folders. The default is claude-projects in your home folder, created on first use."
    >
      <Row label={override ? "Chosen folder" : "Default folder"} value={resolved} />
      <div className="lc-set-actions">
        <button type="button" className="btn-ghost" data-testid="settings-new-projects-choose" onClick={() => void choose()}>
          Choose…
        </button>
        {override && (
          <button type="button" className="btn-ghost" data-testid="settings-new-projects-default" onClick={() => commit(null)}>
            Use the default
          </button>
        )}
      </div>
      {hasSpace(override) && (
        <p data-testid="settings-new-projects-space-warning" className="lc-set-desc" style={{ marginTop: 8 }}>
          {SPACE_WARNING}
        </p>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- 4. Interface

/** B403 (owner 2026-11-01): the profiling switch without an environment variable. Windows only:
 *  WKWebView has no DevTools protocol port. Takes effect at the next start. */
/** The backend switches, read lazily: a missing backend (a test, a browser) reads as "not known". */
const PATH_COMMAND = { get: () => pathCommandGet(), set: (on: boolean) => pathCommandSet(on) };
const LIVE_PROFILING = { get: () => liveProfilingGet(), set: (on: boolean) => liveProfilingSet(on) };
/** A switch whose state lives in the backend (live profiling, the mizar command): read once, set
 *  through the backend, its refusal shown under it. */
export function BackendToggleRow({ label, description, get, set }: { label: string; description: string; get: () => Promise<boolean>; set: (on: boolean) => Promise<void> }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    // through a promise, so a missing backend (a test, a browser) reads as "not known", never a throw
    Promise.resolve()
      .then(get)
      .then(setOn)
      .catch(() => setOn(null));
  }, [get]);
  return (
    <>
      <ToggleRow
        label={label}
        description={description}
        on={on}
        onToggle={() => {
          const next = !on;
          setError(null);
          set(next)
            .then(() => setOn(next))
            .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
        }}
      />
      {error && <div className="lc-set-desc" role="alert" style={{ color: "var(--lc-error)" }}>{error}</div>}
    </>
  );
}

/** B415 (owner's pick 2026-11-01): the action groups of a finished turn fold to their summary line,
 *  or every group stays open. */
const ACTION_GROUP_CHOICES: ReadonlyArray<{ value: ActionGroupsMode; label: string }> = [
  { value: "done", label: "Folded when done" },
  { value: "open", label: "Always open" },
];

export function ConversationSection() {
  const mode = useConversationStyleStore((s) => s.actionGroups);
  const setMode = useConversationStyleStore((s) => s.setActionGroups);
  return (
    <Section title="Conversation" badge={<ScopeBadge scope="app" />}>
      <div className="lc-set-group">
        <div>
          <div className="lc-set-label">Action groups</div>
          <div className="lc-set-desc">
            Folded when done: the steps of a running turn stay open while Claude works, then fold to one summary line. A
            click on a group, or the pane menu&apos;s Expand all, opens it. Default Folded when done.
          </div>
        </div>
        <Segmented ariaLabel="Action groups" testId="action-groups-choice" options={ACTION_GROUP_CHOICES} value={mode} onChange={setMode} />
      </div>
    </Section>
  );
}

/** B453 (the maintainer's pick A): the spend rate's reference - a weekly budget over the working hours of a week.
 *  Empty dollars = no reference (the card has no reference line). Written on each valid edit. */
function SpendReferenceRow() {
  const stored = readReference();
  const [usd, setUsd] = useState(stored ? String(stored.weeklyUsd) : "");
  const [days, setDays] = useState(String(stored?.days ?? REFERENCE_DEFAULT_DAYS));
  const [hours, setHours] = useState(String(stored?.hoursPerDay ?? REFERENCE_DEFAULT_HOURS));
  const toRef = (u: string, d: string, h: string) => parseReference({ weeklyUsd: parseFigure(u), days: parseFigure(d), hoursPerDay: parseFigure(h) });
  const bad = invalidFields(usd, days, hours);
  const invalid = bad.usd || (usd.trim() !== "" && (bad.days || bad.hours));
  const perHour = referencePerHour(toRef(usd, days, hours));
  const commit = (u: string, d: string, h: string) => {
    if (u.trim() === "") return writeReference(null);
    const next = toRef(u, d, h);
    // an invalid figure is marked (below) and not stored; the last valid reference stays
    if (next) writeReference(next);
  };
  const field = (value: string, set: (v: string) => void, label: string, which: 0 | 1 | 2, isBad: boolean, placeholder?: string) => (
    <input
      className="lc-set-num"
      inputMode="decimal"
      aria-label={label}
      aria-invalid={isBad || undefined}
      data-testid={`spend-reference-${["usd", "days", "hours"][which]}`}
      value={value}
      placeholder={placeholder}
      onChange={(e) => {
        const v = e.target.value;
        set(v);
        const next = [usd, days, hours];
        next[which] = v;
        commit(next[0]!, next[1]!, next[2]!);
      }}
    />
  );
  const used = usd.trim() !== "";
  return (
    <div className="lc-set-group" data-testid="spend-reference">
      <div>
        <div className="lc-set-label">Spend reference</div>
        <div className="lc-set-desc">
          The rate&apos;s card compares the spend rate with this pace and says when the 7-day limit comes at this pace. Empty by
          default: no reference.
        </div>
      </div>
      <div className="lc-set-inline">
        $ {field(usd, setUsd, "Dollars a week", 0, bad.usd, "none")} a week over{" "}
        {field(days, setDays, "Working days a week", 1, used && bad.days)} days × {field(hours, setHours, "Working hours a day", 2, used && bad.hours)} h
        {perHour !== null && !invalid && <b data-testid="spend-reference-per-hour"> = ${Math.round(perHour)}/h</b>}
      </div>
      {invalid && (
        <div className="lc-set-desc lc-set-invalid" role="alert" data-testid="spend-reference-invalid">
          Not saved: dollars a week, 1-7 days and up to 24 hours a day, as numbers. The last valid reference stays.
        </div>
      )}
    </div>
  );
}

/** Test seam. */
export const SpendReferenceRowForTests = SpendReferenceRow;

export function InterfaceSection() {
  // T1749 (s832): the one knob the card allows for the quota gauge.
  const [quotaGaugeOn, setQuotaGaugeOn] = useStoredFlag(QUOTA_GAUGE_FLAG, true, "quota-gauge");
  // B598 / MZ-4: the request that sends Claude Code's sign-in token to Anthropic is opt-in.
  const [usageApiOn, setUsageApiOn] = useStoredFlag(USAGE_API_FLAG, false, "usage-api");
  // B391: Esc while a turn runs asks first (the maintainer's pick "Ask first"); off = Esc stops at once.
  const [escConfirm, setEscConfirm] = useStoredFlag(ESC_CONFIRM_FLAG, true, "esc-confirm");
  const perfHudOn = usePerfHudStore((st) => st.open);
  const setPerfHudOpen = usePerfHudStore((st) => st.setOpen);
  const [motion, setMotion] = useState<MotionPref>(getMotionPref);
  return (
    <Section title="Interface" badge={<ScopeBadge scope="app" />}>
      {/* T1851: Subtle = short moves where something changes place (maximize, panes added or closed,
          panels) and a quick fade-in for dialogs; Off = everything switches instantly. The OS
          reduced-motion setting turns it off regardless. */}
      <div className="lc-set-group">
        <div>
          <div className="lc-set-label">Motion</div>
          <div className="lc-set-desc">
            Subtle shows where a pane or panel goes when the layout changes; Off switches everything instantly. The system
            "reduce motion" setting always wins. Default Subtle.
          </div>
        </div>
        <Segmented
          ariaLabel="Motion"
          testId="motion-choice"
          options={MOTION_PREFS.map(({ id, label }) => ({ value: id, label }))}
          value={motion}
          onChange={(id) => {
            setMotion(id);
            applyMotionPref(id);
          }}
        />
      </div>
      <ToggleRow
        label="Quota gauge"
        description="Your 5-hour and 7-day Claude usage at the bottom of the sidebar. On by default."
        on={quotaGaugeOn}
        onToggle={() => setQuotaGaugeOn(!quotaGaugeOn)}
      />
      <ToggleRow
        label="Usage figures from Anthropic"
        description="On, Mizar sends Claude Code's stored sign-in token to api.anthropic.com to read the 5-hour and 7-day figures, also before any session has reported them. Off, the gauge shows only what Claude Code reports in its status line. Off by default."
        on={usageApiOn}
        onToggle={() => setUsageApiOn(!usageApiOn)}
      />
      <SpendReferenceRow />
      <ToggleRow
        label="Confirm before Esc stops a turn"
        description="Esc while Claude works opens a small card first; Enter or a second Esc stops the turn. Off: Esc stops it at once. On by default."
        on={escConfirm}
        onToggle={() => setEscConfirm(!escConfirm)}
      />
      {/* O0067 (his pick 27.11): off by default; the installers never change PATH */}
      <BackendToggleRow
        label="Add the mizar command to PATH"
        description="Puts a mizar command in new terminals, for your user only, so mizar --resume <session id> opens that session in Mizar and Claude Code's exit hint names it. Off by default; off removes it."
        {...PATH_COMMAND}
      />
      {isWindowsPlatform() && (
        <BackendToggleRow
          label="Allow live profiling"
          description="Opens a DevTools port on this computer only (127.0.0.1) for the next start only, so a profiler can record the window while it lags. While it is open, any program on this computer can fully control Mizar through it, including typing into your sessions. Nothing leaves the machine. Off by default; restart Mizar after switching."
          {...LIVE_PROFILING}
        />
      )}
      <RecordingRow /> {/* B697 opt-in recorder; B691: the profiler, its own window */}
      <div className="lc-set-toggle" data-testid="settings-open-profiler-row">
        <div className="text">
          <div className="lc-set-label">
            Profiler
            <Kbd keys="Mod+Alt+P" />
          </div>
          <div className="lc-set-desc">A window with Mizar's processes, IPC calls, the main thread and memory, marking what looks wrong, with a Report button.</div>
        </div>
        <button type="button" className="btn-ghost" data-testid="settings-open-profiler" onClick={() => void openProfilerWindow().catch((e) => console.warn("profiler window:", e))}>
          Open
        </button>
      </div>
      <ToggleRow
        label="Performance HUD"
        shortcut="Mod+Shift+P"
        // s842 (obs 14): the HUD is read-only instrumentation. Off, nothing samples and nothing
        // counts, so this switch is the difference between a debug surface and a cost.
        description="An overlay with frame time and per-pane load, for finding out why the app is slow. Off by default."
        on={perfHudOn}
        onToggle={() => setPerfHudOpen(!perfHudOn)}
      />
    </Section>
  );
}

/** T1847: where the Report action (the left panel's report button / Ctrl+Alt+R) saves reports. One
 *  built-in folder for the whole launcher (owner request 2026-09-28; it was per agent). */
export function ReportsSection() {
  const [dir, setDir] = useState<ReportDir | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    reportDir()
      .then((d) => !cancelled && setDir(d))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <Section
      title="Reports"
      badge={<ScopeBadge scope="app" />}
      hint={
        <>
          Report a problem (the flag button in the sidebar, or <Kbd keys="Mod+Alt+R" />) saves a Markdown file and a
          screenshot here: reports/ in {PRODUCT}&apos;s source checkout, or in the app-data folder for an installed copy.
        </>
      }
    >
      {error && <Row label="Report folder" value={null} />}
      {dir && <Row label={dir.in_checkout ? "Report folder (source checkout)" : "Report folder (app data)"} value={dir.dir} />}
    </Section>
  );
}
