import { memo, useCallback, useEffect, useMemo, useState, useRef } from "react";
import { noReadingNote } from "@/lib/status-reading-note";
import { useColdSendStore } from "@/lib/cold-send";
import { keyActivate } from "@/lib/key-activate";
import { GitBranch } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { syncStop } from "@/lib/ipc/events";
import {
  buildStatusline,
  contextLimitForDisplay,
  ctxWindowModels,
  calcCredits,
  paneReadingOf,
  type StatuslineData,
  ctxShownTone,
} from "@/lib/statusline-bridge";
import { useSessionReading } from "@/stores/statuslineFeedStore";
import { ccDefaultEffort, ccDefaultModel, ccDefaultPermissionMode, type CcEffort } from "@/lib/tauri";
import { parseLocalCommandRow, parseSettingChange } from "@/lib/slash-token";
import { requestEffortChange } from "@/lib/effort-handoff";
import { effortShort } from "@/lib/effort-levels";
import { parseStreamLine } from "@/lib/stream-json";
import { getSessionCwd } from "@/lib/session-cwd";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import type { ClaudeCliOptions } from "@/lib/claude-cli-help";
import { HeaderDropdown } from "../ui/HeaderDropdown";
import { useCcStatus } from "@/stores/ccStatusStore";
import { ptyAutoWrite } from "@/lib/pty-auto-write";
import {
  AUTO_CONTINUE_CANCEL,
  isAutoContinuing,
  quietResumeEnabled,
  shouldCancelAutoContinue,
} from "@/lib/quiet-resume";
import { useLiveModelStore, type PaneEffortSource } from "@/stores/liveModelStore";
import {
  useResumeCtxStore,
  resolveCtxTokens,
  resolveLastMessageAt,
  resolveSeedModel,
  measuredCtxTokens,
} from "@/stores/resumeCtxStore";
import { effortLevelsForModel } from "@/generated/cc-capabilities";
import {
  isObservedSource,
  recallSessionModel,
  rememberSessionModel,
  resolveModelChip,
  type ModelSource,
} from "@/lib/session-model-memo";
import { permShortLabel, pickScope } from "@/lib/new-session-intent";
import { rememberProjectPick } from "@/lib/project-pick-memory";
import { PRODUCT } from "@/lib/product";
import { watchGitStatus, type GitStatusDir } from "@/lib/git-status-feed";
import { onSessionChange } from "@/lib/session-change";
import { lastRequestAt, useLastRequestStore } from "@/stores/lastRequestStore";
import { holdTail } from "@/stores/detachedSessionsStore";

/** s829: the chip says WHERE its model came from (T1419 #28), one sentence per source. */
const MODEL_SOURCE_COPY: Record<ModelSource, string> = {
  cc: "Model as Claude Code reports it for this session — the strongest source available.",
  transcript: "Model from the transcript — what this session actually answers with.",
  remembered:
    "Model this session was last observed running (remembered across the window reload; Claude Code has not repainted its own statusline yet).",
  override:
    "Declared model — no reply from the model in this session yet, so this is the launch intent, not a confirmed fact.",
  "cc-default":
    "No model observed and none set for this pane — this is what Claude Code's own settings will run.",
  unknown: "No model could be read from any source, so nothing is asserted here.",
};

/** Audit L8: the chip's TEXT per source. An observation shows the model; a configured model shows
 *  as an unconfirmed `~intent`; CC's settings default and "nothing read" show a dash until the first
 *  reply (that default is a guess: a Haiku pane read "~opus-5-5"). The tooltip keeps the source.
 *  T1898: a NEW session on CC's default runs exactly that default, so it is named as `~model`; a
 *  resumed session keeps the dash. */
export function modelLabelText(source: ModelSource, model: string, freshSpawn = false): string {
  // R51: a word, not a bare dash: with no model named, Claude Code runs its own default.
  if (source === "unknown" || (source === "cc-default" && !freshSpawn)) return "default";
  const short = model.replace(/^claude-/, "");
  return isObservedSource(source) ? short : `~${short}`;
}

/** T1843: the permission a spawn ran with. No choice for this launch = no flag, so it is Claude
 *  Code's `permissions.defaultMode` (`ccDefault`; unset = it asks). */
export function spawnPermission(
  override: string | undefined,
  ccDefault: string | null | undefined,
  resolved?: string | null,
): string {
  // s850: the value the BACKEND resolved for this spawn wins (a restored tab could drift); empty =
  // no flag was passed.
  const p = resolved || override;
  if (p) return p === "on" ? "bypassPermissions" : p === "off" ? "default" : p;
  return ccDefault || "default";
}

/** B101: the effort a pane shows, strongest first: the newest reply's level (transcript) -> the
 *  pane's own pick (applied live via /effort) -> the spawn's `--effort` (on resume the last level,
 *  which CC does not restore) -> what CC's settings will apply. */
export function resolvePaneEffort(
  stream: string | null,
  override: string | undefined,
  spawn: string | null | undefined,
  ccSetting: string | null | undefined,
): { level: string | null; source: PaneEffortSource } {
  if (stream) return { level: stream, source: "transcript" };
  if (override) return { level: override, source: "override" };
  if (spawn) return { level: spawn, source: "spawn" };
  if (ccSetting) return { level: ccSetting, source: "cc-setting" };
  return { level: null, source: "unknown" };
}

/** T1849: the model the spawn asked for with `--model` (this launch only). `null` = no `--model`
 *  (none chosen, or `auto`), so CC's own default runs. */
export function spawnModelIntent(override: string | undefined): string | null {
  const t = override?.trim();
  if (!t || t.toLowerCase() === "auto") return null;
  return t;
}

interface Props {
  tab: Tab;
  /** T1367: the session controls (perm / effort / view) live here as quiet text controls. */
  cliOptions?: ClaudeCliOptions | null;
}


/** T302a: the pane's bottom statusline: ⎇ branch [git-status]  ctx X% · msg Xm · model effort */
function PaneStatuslineImpl({ tab, cliOptions }: Props) {
  const updateOverrides = useTabsStore((s) => s.updateOverrides);
  const [data, setData] = useState<StatuslineData | null>(null);
  const [git, setGit] = useState<GitStatusDir | null>(null);
  // B61: the branch field opens this pane's repo view in its side stack, and closes it.
  const repoOpen = (tab.sidePanels ?? []).some((p) => p.kind === "repo" || p.kind === "diff");
  const toggleRepo = () => {
    const tabs = useTabsStore.getState();
    if (repoOpen) {
      tabs.removeSidePanel(tab.tabId, "repo");
      tabs.removeSidePanel(tab.tabId, "diff");
    } else {
      tabs.addSidePanel(tab.tabId, { kind: "repo", order: tab.sidePanels?.length ?? 0 });
    }
  };
  // Live model + token data from the stream: system.init (model), assistant / result usage (ctx
  // tokens replace, not accumulate), user events (msg age).
  const [streamModel, setStreamModel] = useState<string | null>(null);
  // B250 A17: the model the session's main loop is SET to (its start, `/model`, Claude Code's own
  // fallback) - not the model of the newest reply, which plan mode may hand to a planning model.
  const [mainModel, setMainModel] = useState<string | null>(null);
  /** s790: the permission mode the session is in: CC writes a `permission-mode` line on every change
   *  (shift-tab, /permissions). `null` = none seen yet; the spawn override applies. */
  const [livePermission, setLivePermission] = useState<string | null>(null);
  /** s790: what Claude Code reports about itself, parsed from its own footer in the terminal buffer. */
  const cc = useCcStatus(tab.session?.session_id);
  /** B297: what Claude Code's statusline said about THIS session (the shim's reading): its own
   *  context share and window, model, effort, cost and cache state. `null` until one lands. */
  const reading = useSessionReading(tab.session?.session_id);
  const readingModel = reading && !reading.stale ? reading.model.id : null;
  const readingEffort = reading && !reading.stale ? reading.effort : null;
  const [ccPermissionDefault, setCcPermissionDefault] = useState<string | null>(null);
  const spawnPerm = spawnPermission(tab.overrides.permission, ccPermissionDefault, tab.session?.permission);
  const modelIntent = spawnModelIntent(tab.overrides.model);
  /** T1898: spawned without `--resume`, so Claude Code's settings default is what it runs. */
  const freshSpawn = !tab.overrides.resume_uuid;
  // T1773: CC continues by itself after a resume of an unfinished turn and after a usage-limit wait
  // ("esc or type to cancel"); the launcher never writes on resume (MEASURED), so it offers his way
  // out: one click, or automatically when the agent resumes quietly.
  const autoContinuing = isAutoContinuing(cc?.usageLimit);
  const quietResume = quietResumeEnabled(tab.agentId);
  const cancelSentFor = useRef<string | null>(null);
  const stopAutoContinue = useCallback(() => {
    const sid = tab.session?.session_id;
    if (!sid) return;
    void ptyAutoWrite(sid, AUTO_CONTINUE_CANCEL, "stop-auto-continue").catch(() => {});
  }, [tab.session?.session_id]);
  useEffect(() => {
    const sid = tab.session?.session_id;
    if (!sid) return;
    const alreadySent = cancelSentFor.current === sid;
    if (!shouldCancelAutoContinue({ limit: cc?.usageLimit, quietResume, alreadySent })) {
      // The state cleared: the next time it appears is a new decision, not a repeat of this one.
      if (!autoContinuing) cancelSentFor.current = null;
      return;
    }
    cancelSentFor.current = sid;
    stopAutoContinue();
  }, [cc?.usageLimit, quietResume, autoContinuing, tab.session?.session_id, stopAutoContinue]);
  // T1820: `null` until a usage row is seen (unknown, not zero); a resumed pane is seeded from its
  // transcript's last usage row (`resumeCtxStore`).
  const [streamTokens, setStreamTokens] = useState<number | null>(null);
  const resumeSeed = useResumeCtxStore((s) => s.byTab[tab.tabId]);
  const ctxTokens = resolveCtxTokens(streamTokens, resumeSeed, tab.overrides.resume_uuid);
  // B276: the model the resumed transcript last ran on - one more window candidate, so the seeded
  // figure reads as a share before the first reply names the model.
  const seededModel = resolveSeedModel(resumeSeed, tab.overrides.resume_uuid);
  // B635: the size the first send after a cold cache would re-read, for the composer's gate
  useEffect(() => useColdSendStore.getState().setCtx(tab.tabId, ctxTokens, streamModel ?? seededModel ?? null), [tab.tabId, ctxTokens, streamModel, seededModel]);
  /** s835: the effort the session runs, from the transcript (MEASURED: 281 of 282 assistant rows
   *  carry top-level `effort`). `null` = no assistant row yet. */
  const [streamEffort, setStreamEffort] = useState<string | null>(null);
  // T569: session credits per unique assistant msg.id (dedup like statusline.py).
  const [streamCredits, setStreamCredits] = useState<number>(0);
  const creditsByMsgId = useRef<Map<string, number>>(new Map());
  /** s845 L14: the model of a `/model` invocation row, held until its stdout row confirms it applied. */
  const pendingModelRef = useRef<string | null>(null);
  // Cache-freshness clock: the 1h prompt cache is refreshed by ANY backend request (every
  // assistant turn / tool cycle), so it is measured from the last request, not the last user
  // message, which flipped to "CACHE MISS" mid-run (T630).
  // B682 / B683: one owner (`lastRequestStore`): a live reply, a send, the resume's seed (B50) and
  // the transcript's own newest request; the latest wins, here, in the sidebar and in the composer.
  const noteRequest = useLastRequestStore((s) => s.note);
  const msgAt = useLastRequestStore((s) => lastRequestAt(s.byKey, tab.tabId, tab.session?.session_id));
  const seedAt = resolveLastMessageAt(null, resumeSeed, tab.overrides.resume_uuid);
  useEffect(() => noteRequest(tab.tabId, tab.session?.session_id, seedAt), [noteRequest, tab.tabId, tab.session?.session_id, seedAt]);
  /** s804: the effort CC applies when no `--effort` is passed (its `effortLevel` setting): the
   *  last source, below the transcript and the per-tab override. */
  const [ccEffort, setCcEffort] = useState<CcEffort | null>(null);
  /** s804: the model CC runs when no `--model` is passed (its `model` setting). */
  const [ccModelDefault, setCcModelDefault] = useState<string | null>(null);
  /** s829: the model this session was OBSERVED running before the window reloaded (both live
   *  sources start empty after a reload). It outranks the picker's intent, never `cc` / the transcript. */
  const [rememberedModel, setRememberedModel] = useState<string | null>(() =>
    recallSessionModel(tab.session?.session_id),
  );
  // B838: a resumed session that has not answered here yet: the model its transcript last ran on (what
  // the card above the conversation names), unless he picked one for this resume.
  const lastModel = rememberedModel ?? (modelIntent ? null : seededModel);
  // B276: the models the context window is read from. A resumed session's own model (live, picked,
  // remembered, or its transcript's) comes before Claude Code's settings default, which counts only
  // when the session names none - a resumed Haiku session is not measured against `opus[1m]`'s 1M.
  const windowModels = useMemo(
    () =>
      ctxWindowModels({
        resumed: !freshSpawn,
        own: [streamModel, modelIntent, rememberedModel, seededModel],
        settingsDefault: ccModelDefault,
      }),
    [freshSpawn, streamModel, modelIntent, rememberedModel, seededModel, ccModelDefault],
  );

  // Subscribe to stream-json events for the real values
  useEffect(() => {
    const sessionId = tab.session?.session_id;
    if (!sessionId) return;
    // Reset per-session accumulators on a session change (/resume): the credits map is a ref keyed
    // by msg.id (s545).
    creditsByMsgId.current.clear();
    pendingModelRef.current = null;
    setStreamCredits(0);
    setStreamTokens(null);
    setStreamModel(null);
    setMainModel(null);
    setStreamEffort(null);
    setLivePermission(null);
    // the stop drops a listen() that resolves AFTER a fast unmount / session switch (O0101)
    const stop = syncStop(listen<{ type: string; line?: string }>(`claude-stream:${sessionId}`, (event) => {
      if (event.payload.type !== "stdout" || !event.payload.line) return;
      const evt = parseStreamLine(event.payload.line);
      if (!evt) return;
      if (evt.type === "system" && evt.subtype === "init") {
        setStreamModel(evt.model);
        setMainModel(evt.model);
      } else if (
        evt.type === "system" &&
        (evt.subtype === "model_consent_fallback" || evt.subtype === "model_refusal_fallback")
      ) {
        // s790: CC can swap the model mid-session ("Switched to Opus 4.8 (1M context) for this
        // session · Fable 5 requires usage credits"); the chip follows.
        const fallback = (evt as unknown as { fallbackModel?: unknown }).fallbackModel;
        if (typeof fallback === "string" && fallback) {
          setStreamModel(fallback);
          setMainModel(fallback);
        }
      } else if (evt.type === "user" && typeof evt.message.content === "string") {
        // s845 L14: a `/model` change, the moment it lands. MEASURED (CC 2.1.273): the next
        // assistant row came four minutes after `/model claude-opus-5`, and the bar showed the old
        // model meanwhile. The invocation row carries the model, its stdout row confirms it applied;
        // committed as a pair, so a failed command never moves the bar.
        const row = parseLocalCommandRow(evt.message.content);
        if (row?.kind === "invocation" && row.name === "/model" && row.args) {
          pendingModelRef.current = row.args;
        } else if (row?.kind === "stdout") {
          const change = parseSettingChange(row.text);
          if (change?.kind === "model" && pendingModelRef.current) {
            setStreamModel(pendingModelRef.current);
            setMainModel(pendingModelRef.current);
            pendingModelRef.current = null;
            // The effort is re-derived for the NEW model: CC applies that model's `modelSettings`
            // entry, and the level the previous model answered at says nothing about it.
            setStreamEffort(null);
          } else if (change?.kind === "effort") {
            setStreamEffort(change.value);
          }
        }
      } else if ((evt as { type?: string }).type === "permission-mode") {
        const mode = (evt as unknown as { permissionMode?: unknown }).permissionMode;
        if (typeof mode === "string" && mode) setLivePermission(mode);
      } else if (evt.type === "assistant" && evt.message.usage) {
        // B276: a local row (`<synthetic>`, zero usage - the "No response requested." Claude Code
        // appends on resume) measures nothing: `null`. A real reply measures the ctx size.
        const measured = measuredCtxTokens(evt.message.usage, evt.message.model);
        // Each assistant message from the API is a fresh backend response → cache refreshed. B276: a
        // local row is not one, so it leaves the `msg` age (the transcript's, after a resume) alone.
        if (measured !== null) noteRequest(tab.tabId, sessionId, Date.now());
        // T1419 #28: the model the session ANSWERED with, from the transcript (the PTY transport
        // has no `system.init`); the picker's override is only the intent for the next spawn.
        // s811: CC stamps local messages with model "<synthetic>", a marker, not a model.
        if (evt.message.model && !evt.message.model.startsWith("<")) setStreamModel(evt.message.model);
        // s835: the effort rides on the OUTER record, not inside `message`.
        const rowEffort = (evt as unknown as { effort?: unknown; perTurnEffort?: unknown });
        const effortValue =
          typeof rowEffort.perTurnEffort === "string" && rowEffort.perTurnEffort
            ? rowEffort.perTurnEffort
            : typeof rowEffort.effort === "string" && rowEffort.effort
              ? rowEffort.effort
              : null;
        if (effortValue) setStreamEffort(effortValue);
        // Bug D fix: REPLACE with the latest snapshot (per-turn usage = current ctx size); a local
        // row keeps the seed / last figure (B276).
        if (measured !== null) setStreamTokens(measured);
        // T569: credits per unique assistant msg.id (overwrite = dedup, like statusline.py).
        const msgId = evt.message.id;
        if (msgId) {
          creditsByMsgId.current.set(
            msgId,
            calcCredits(evt.message.usage, evt.message.model || "opus"),
          );
          let total = 0;
          for (const c of creditsByMsgId.current.values()) total += c;
          setStreamCredits(Math.round(total));
        }
      } else if (evt.type === "result" && evt.usage) {
        // Post-turn result = the most recent backend round-trip → cache refreshed.
        noteRequest(tab.tabId, sessionId, Date.now());
        // Bug D fix: REPLACE (final usage = post-turn snapshot, full ctx); B276: a zero sum keeps it.
        const measured = measuredCtxTokens(evt.usage);
        if (measured !== null) setStreamTokens(measured);
      }
    }));

    return stop;
  }, [tab.session?.session_id, tab.tabId, noteRequest]);

  // In stream-json mode the prompt goes to STDIN and is never echoed; a send is a backend request
  // (it warms the cache), so it seeds the cache clock too.
  useEffect(() => {
    const sessionId = tab.session?.session_id;
    if (!sessionId) return;
    const onSend = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId: string }>).detail;
      if (detail?.sessionId === sessionId) noteRequest(tab.tabId, sessionId, Date.now());
    };
    window.addEventListener("lc-local-user-msg", onSend);
    return () => window.removeEventListener("lc-local-user-msg", onSend);
  }, [tab.session?.session_id, tab.tabId, noteRequest]);

  // Statusline data: pure (`buildStatusline`, no IPC), on every stream-state change plus a 10s
  // tick for the "msg" age. The git poll is a SEPARATE effect so its IPC does not fire per
  // assistant event (s545).
  useEffect(() => {
    if (!tab.session) {
      setData(null);
      return;
    }
    let cancelled = false;

    const computeData = () => {
      try {
        // One precedence, in `resolveModelChip` (T1419 #28, s790, s804, s829): what CC reports >
        // the transcript > the model remembered for this session > the picker's intent > CC's own
        // settings default > `?`. Never a hardcoded name, never the "auto" sentinel.
        const effectiveModel = resolveModelChip({
          // B297: the model Claude Code names for this session in its statusline JSON (it had been
          // the operator's own statusline text, s835, and was dropped).
          cc: readingModel,
          transcript: streamModel,
          remembered: lastModel,
          override: modelIntent,
          ccDefault: ccModelDefault,
        }).model;
        // Cache age = time since the last backend request (cache-refresh signal), so the
        // "msg" field stays warm during long autonomous turns instead of false CACHE MISS.
        const msgAgeSecs =
          msgAt !== null ? (Date.now() - msgAt) / 1000 : null;
        const sl = buildStatusline({
          // Bug D fix session 122: snapshot z latest assistant/result event (replace not accumulate)
          ctxTokens,
          // T569 / T592: sessions run in 1M through the global claude config (the model string
          // drops `[1m]`), so the limit is the max over candidate models, bumped to 1M when the
          // observed context exceeds it. s836 point 7 / F5: the 1M floor applies only to models with
          // the `[1m]` marker (a haiku session read 4 % instead of 19 %).
          ctxLimit: contextLimitForDisplay(windowModels, ctxTokens ?? 0),
          // T569: real credits from per-message usage.
          credits: streamCredits,
          // The cache-miss warning: time since the last backend request (T630).
          msgAgeSecs,
          // s835: the 5h / 7d windows are the launcher's usage-API reader's, on the app's own gauge.
          model: effectiveModel,
          // s835: effort, strongest first: the transcript (what this session answered with) -> the
          // per-tab override -> what CC's settings will apply. "auto" is never printed (it means
          // "omit the flag"); all silent = `?`.
          // B297: Claude Code's live effort (its `effort.level`, `/effort` included) outranks the rest.
          effort: resolvePaneEffort(readingEffort ?? streamEffort, tab.overrides.effort, tab.session?.effort, ccEffort?.level).level ?? "?",
          reading: paneReadingOf(reading),
        });
        if (!cancelled) setData(sl);
      } catch (err) {
        if (!cancelled) console.debug("statusline compute:", err);
      }
    };

    computeData();
    // Bug D fix session 122: tighter interval (10s vs 30s) — msg age + ctx tokens drift
    // significantly between ticks. 10s = noticeable progress for the user, light load (no IPC here).
    const id = window.setInterval(computeData, 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
    // `cc` is republished only when its parsed VALUES change, so its reference is stable and cannot
    // loop this effect, while the bar still updates at once.
  }, [tab.session, modelIntent, tab.overrides.effort, ctxTokens, streamCredits, streamModel, streamEffort, lastModel, msgAt, cc, ccEffort, ccModelDefault, windowModels, reading, readingModel, readingEffort]);

  // T1769: publish the model / effort this bar derived, so the header card shows the same session,
  // effort provenance included (an override is not presented as confirmed).
  useEffect(() => {
    const sessionId = tab.session?.session_id;
    if (!sessionId) return;
    const chip = resolveModelChip({
      cc: readingModel,
      transcript: streamModel,
      remembered: lastModel,
      override: modelIntent,
      ccDefault: ccModelDefault,
    });
    // T1898: the header card names what the chip below it names - a dash stays a dash (null).
    const model = modelLabelText(chip.source, chip.model, freshSpawn) === "\u2014" ? null : chip.model;
    const modelObserved = isObservedSource(chip.source);
    const { level: effort, source: effortSource } = resolvePaneEffort(
      streamEffort,
      tab.overrides.effort,
      tab.session?.effort,
      ccEffort?.level,
    );
    useLiveModelStore.getState().setLiveModel(sessionId, { model, modelObserved, effort, effortSource, mainModel });
  }, [
    tab.session?.session_id,
    freshSpawn,
    modelIntent,
    tab.overrides.effort,
    tab.session?.effort,
    streamModel,
    mainModel,
    streamEffort,
    lastModel,
    readingModel,
    ccModelDefault,
    ccEffort,
  ]);

  // The same per-session-cache rule every store in this app follows: the entry goes when the
  // session does.
  useEffect(() => {
    const sessionId = tab.session?.session_id;
    if (!sessionId) return;
    return () => useLiveModelStore.getState().clearSession(sessionId);
  }, [tab.session?.session_id]);

  // s804: CC's configured effort, read once per working dir and (s845 L14) per MODEL: `/effort`
  // writes a per-model `modelSettings` entry that CC applies when the model changes.
  useEffect(() => {
    let cancelled = false;
    void ccDefaultEffort(tab.session?.working_dir ?? null, streamModel ?? modelIntent)
      .then((e) => {
        if (!cancelled) setCcEffort(e);
      })
      .catch((err: unknown) => console.debug("cc_default_effort:", err));
    void ccDefaultModel(tab.session?.working_dir ?? null)
      .then((m) => {
        if (!cancelled) setCcModelDefault(m);
      })
      .catch((err: unknown) => console.debug("cc_default_model:", err));
    void ccDefaultPermissionMode(tab.session?.working_dir ?? null)
      .then((p) => {
        if (!cancelled) setCcPermissionDefault(p);
      })
      .catch((err: unknown) => console.debug("cc_default_permission_mode:", err));
    return () => {
      cancelled = true;
    };
  }, [tab.session?.working_dir, streamModel, modelIntent]);

  // s829: the per-session model memo, both ways: a live source reporting a model WRITES it (the
  // next reload has an answer); a session-id change READS it back. Outside the stream listener, so
  // it also catches models arriving through `ccStatusStore`.
  useEffect(() => {
    const sessionId = tab.session?.session_id;
    if (!sessionId) return;
    const live = streamModel;
    if (live) {
      rememberSessionModel(sessionId, live);
      setRememberedModel(live);
    } else {
      setRememberedModel(recallSessionModel(sessionId));
    }
  }, [tab.session?.session_id, streamModel]);

  // B682 / I0044: the transcript's newest request through the one tail reader, so a pane on an idle
  // session or with an hours-old seed still shows when the session last reached the model.
  const tailSid = tab.session?.session_id;
  const tailDir = tab.session?.working_dir;
  useEffect(() => (tailSid && tailDir ? holdTail(tailSid, tailDir) : undefined), [tailSid, tailDir]);

  // Perf A: the pane's git status comes from the one owner (`lib/git-status-feed`), read when
  // this pane's session changes its files or the window comes back, never on a clock. Non-repos
  // fail quietly. s854: after EnterWorktree the transcript's newest `cwd` is the worktree; the
  // registry's working_dir is not: a change of the session re-checks which folder it runs in.
  const workingDir = tab.session?.working_dir;
  const sessionId = tab.session?.session_id;
  const [gitDir, setGitDir] = useState<string | null>(null);
  useEffect(() => {
    if (!workingDir) {
      setGitDir(null);
      return;
    }
    const pick = () => setGitDir(getSessionCwd(tab.tabId) ?? workingDir);
    pick();
    return sessionId ? onSessionChange(sessionId, pick) : undefined;
  }, [workingDir, sessionId, tab.tabId]);
  useEffect(() => {
    if (!gitDir) {
      setGit(null);
      return;
    }
    return watchGitStatus(gitDir, sessionId, setGit);
  }, [gitDir, sessionId]);

  if (!data) {
    return <div className="lc-pane-status" style={{ height: 24 }} />;
  }

  // s829: the SAME verdict as the bar's value, so the chip's tilde and tooltip cannot contradict it.
  const modelChip = resolveModelChip({
    cc: readingModel,
    transcript: streamModel,
    remembered: lastModel,
    override: modelIntent,
    ccDefault: ccModelDefault,
  });
  const modelObserved = isObservedSource(modelChip.source);

  // s845 L14: where the effort on screen came from, in the order it is chosen above. T1645: the
  // dropdown is scoped to the running MODEL by CC's generated registry (MEASURED on 2.1.278: 10 of
  // 19 models have no `effort`, two lack `xhigh_effort`). `null` = unknown model: every level stays
  // offered (no s790 allow-list). T1898: scoped on the configured name; an alias stays unscoped.
  const scopedEffort = effortLevelsForModel(modelChip.alias ?? modelChip.model);
  const shownEffort = resolvePaneEffort(streamEffort, tab.overrides.effort, tab.session?.effort, ccEffort?.level);
  // B155 review 10: an effort nobody reported is left out, not printed as "?" ("n/a" for a model
  // with no effort capability is a fact).
  const effortShown = scopedEffort?.length === 0 || Boolean(shownEffort.level && shownEffort.level !== "?");
  const effortTitle = streamEffort
    ? `Thinking effort: ${streamEffort}, read from the newest assistant turn in this session's transcript` +
      (ccEffort?.from_model && ccEffort.level === streamEffort
        ? ` — it matches your ${ccEffort.from_model} setting in Claude Code's settings.`
        : ".")
    : tab.overrides.effort
      ? `Thinking effort: ${tab.overrides.effort}, set for this tab and not confirmed by a reply yet; it applies LIVE via /effort on a PTY session.`
      : tab.session?.effort
        ? `Thinking effort: ${tab.session.effort}, passed to this launch with --effort` +
          (tab.overrides.resume_uuid
            ? " - the level this session last answered at, which Claude Code does not restore on a resume by itself (no reply in this pane has confirmed it yet)."
            : " (no reply in this pane has confirmed it yet).")
      : ccEffort
        ? ccEffort.model_default
          ? `Thinking effort: ${ccEffort.level}, Claude Code's own default for ${ccEffort.from_model ?? "this model"} - no settings entry sets one for it (no reply in this pane has confirmed it yet).`
          : ccEffort.from_model
          ? `Thinking effort: ${ccEffort.level}, from your ${ccEffort.from_model} setting in Claude Code's settings (no reply in this pane has confirmed it yet).`
          : `Thinking effort: ${ccEffort.level}, inherited from Claude Code's own effortLevel; pick a value to override it for this tab.`
        : "Thinking effort: no override, no reply yet, and Claude Code's effortLevel could not be read; the CLI default applies.";

  // s835: what the ctx percentage was computed FROM (it had been wrong and unfalsifiable).
  // s836 point 7 / F5: no invented capacity for models without `[1m]`.
  const ctxLimitForTitle = contextLimitForDisplay(windowModels, ctxTokens ?? 0);
  // T1820: a seeded figure (no live reply yet) says where it came from.
  const ctxSource =
    streamTokens === null && ctxTokens !== null
      ? "From the last API response in the resumed transcript"
      : "From the latest API response in the transcript";
  const ctxTitle =
    data?.ctxFromReading
      ? // B297: Claude Code's own figure, from its statusline JSON for this session.
        `From Claude Code's own statusline for this session: ${data.ctxPct}% of ` +
        `${data.ctxWindow ? data.ctxWindow.toLocaleString("en-US") : "its"} tokens ` +
        `(input + cache creation + cache read, output excluded), as of the last API response.`
      : ctxTokens === null || ctxTokens === 0
      ? "No API response has landed in this pane yet, so no context percentage is claimed."
      : ctxLimitForTitle === null
        ? // T1769 point 1: the window is unknown, so the seat shows the tokens themselves and says
          // why there is no percentage - the wrong denominator is what produced `ctx 18 %` on a
          // session whose own /context read 4 %.
          `${ctxSource}: ${ctxTokens.toLocaleString("en-US")} tokens ` +
          `(input + cache creation + cache read, output excluded). This model's context window is not known ` +
          `to ${PRODUCT}, so no percentage is claimed - run /context in the pane for Claude Code's own figure.`
        : `${ctxSource}: ${ctxTokens.toLocaleString("en-US")} tokens ` +
          `(input + cache creation + cache read, output excluded) of ${ctxLimitForTitle.toLocaleString("en-US")}.`;

  return (
    <div className="lc-pane-status">
      <span className="left">
        {git && git.branch && (
          // s804: a worktree branch (`worktree-<agent>-<timestamp>`) collapses to the glyph + `wt`
          // chip with the name in the tooltip; a normal branch keeps its name. B61: the field opens
          // the pane's repo view (and closes it).
          <button
            type="button"
            className="lc-branch"
            data-testid="statusline-branch"
            aria-pressed={repoOpen}
            title={`${git.is_worktree ? `Worktree branch: ${git.branch}` : git.branch} - ${repoOpen ? "close" : "open"} the repo view`}
            onClick={toggleRepo}
          >
            <GitBranch size={11} aria-hidden style={{ verticalAlign: "-2px" }} />{" "}
            {!git.is_worktree && <span className="branch-name">{git.branch}</span>}
            {git.is_worktree && <span className="worktree-tag">wt</span>}
            {git.modified > 0 && (
              <>
                <span className="git-status">{git.modified} mod</span>
                {/* B28: in a narrow pane "N mod" folds to this dot (CSS); the tooltip keeps the count. */}
                <span className="git-dot" title={`${git.modified} modified`} aria-label={`${git.modified} modified`} />
              </>
            )}
          </button>
        )}
        {/* B155 (A4): branch, then ctx, then "msg 0s" (is the prompt cache warm). B131: each field
            appears with its value (a new pane read "ctx ? msg ?"). */}
        {data.ctxLabel !== "?" && (
          <span
            className="field"
            title={`${ctxTitle}\n${
              data.costFromReading
                ? `Cost this session: ${data.costLabel} (Claude Code's own estimate at list price; it may differ from the bill).`
                : `Credits this session has spent (summed per assistant message): ${data.creditsLabel}.`
            }${
              // B338: a settings file with `disableAllHooks: true` turns Claude Code's statusLine off
              // too (2.1.309), so the pane gets no feed and nothing said why.
              // B675: and a session started outside Mizar keeps the status line it started with
              noReadingNote(data.hasReading, Boolean(ctxTokens))
            }`}
            data-testid="statusline-ctx"
          >
            <span className="label">ctx</span>
            {/* B155 (A4): coloured only when high (70 %); plain below. */}
            <span className={`val${ctxShownTone(data.ctxColor) ? ` v-${ctxShownTone(data.ctxColor)}` : " v-plain"}`}>{data.ctxLabel}</span>
          </span>
        )}
        {/* B297: the seat also appears when Claude Code reports the cache state and no request age
            is known yet (a resumed pane before its first send): the fact is worth the seat. */}
        {(data.msgAge !== "?" || data.cacheNote) && (
          <span className="field f-msg" title={data.cacheNote || undefined} data-cache={data.cacheNote ? (data.msgColor === "cache-miss" ? "cold" : "warm") : undefined}>
            <span className="label">msg</span>
            {data.msgColor === "cache-miss" ? (
              <span className="cache-miss">{data.msgAge !== "?" ? `CACHE MISS ${data.msgAge}` : "CACHE MISS"}</span>
            ) : (
              <span className={`val v-${data.msgColor}`}>{data.msgAge}</span>
            )}
          </span>
        )}
        {/* B510: a plugin's pinned status line (Claude Code draws it under its prompt); the last
            seat on the left, the first to shorten (it ellipsizes, the full line is the tooltip). */}
        {cc?.modStatus && (
          <span className="field f-mod" data-testid="statusline-mod" title={`${cc.modStatus.plugin}: ${cc.modStatus.text}`}>
            <span className="mod-name">⚠ {cc.modStatus.plugin}:</span>
            <span className="mod-text">{cc.modStatus.text}</span>
          </span>
        )}
      </span>
      <span className="right">
        {/* s835: the ctx tooltip says which response the number came from and what it was divided
            by. B28: no `cr` seat (the credit sum lives in this tooltip); s835: no `5h` seat (the
            sidebar gauge carries it). T1367: model / effort / perms are quiet controls here.
            T1419 #28 / s790: a model from the transcript or CC's footer is confirmed; the picker's
            override is an unconfirmed intent, dimmed with a `~`. */}
        <span
          className="model-label ctl-quiet"
          // B236 (F13): dimmed by the muted text colour, not by opacity - 65 % of the secondary
          // colour measured 3.8:1 on the light pane (the muted token clears 4.5:1 on every ground)
          style={modelObserved ? undefined : { color: "var(--fg-muted)" }}
          title={
            // s829: a live PTY pane switches IN PLACE (`/model <id>`, context kept). `remembered`
            // (the reload case) is an observation of this session, not an intent.
            MODEL_SOURCE_COPY[modelChip.source] +
            (modelChip.alias
              ? ` Set as the alias "${modelChip.alias}", which Claude Code's model catalog resolves to ${modelChip.model}.`
              : "") +
            " Click to change: a live session switches in place, only a dead session restarts."
          }
          {...keyActivate(() =>
            window.dispatchEvent(new CustomEvent("lc-open-model-picker", { detail: { tabId: tab.tabId } })),
          )}
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent("lc-open-model-picker", { detail: { tabId: tab.tabId } }),
            )
          }
        >
          {/* `~` = an unconfirmed INTENT; a remembered observation (s829) is confirmed. */}
          {modelLabelText(modelChip.source, data.model, freshSpawn)}
        </span>
        {cliOptions ? (
          <>
            {effortShown && <span className="sep f-effort">·</span>}
            {effortShown && <span className="psl-opt f-effort"><HeaderDropdown
              hideLabel
              label="effort"
              title={effortTitle}
              // s845 L14: the SAME precedence as the bar, transcript first (an old intent once
              // outranked the level every assistant row reported).
              value={shownEffort.level ?? ""}
              // Nothing readable anywhere → say "unknown". An empty trigger would read as a
              // rendering glitch, and any concrete level here would be a guess.
              valueLabel={
                // A model with NO effort capability runs at no level; any here would be invented.
                scopedEffort?.length === 0
                  ? "n/a"
                  : effortShort(shownEffort.level ?? "?")
              }
              options={scopedEffort ? [...scopedEffort] : cliOptions.effortLevels}
              onChange={(v) => {
                updateOverrides(tab.tabId, { effort: v });
                // B38: new sessions of this project start on it.
                rememberProjectPick(tab.agentId, { effort: v });
                // s839 obs 3: `/effort` applies at once (MEASURED on CC 2.1.272); no terminal dock.
                const sessionId = tab.session?.session_id;
                // B542: a fresh session switches live too (no restart).
                if (sessionId && tab.status === "ready") {
                  void requestEffortChange(sessionId, v)
                    .then((msg) =>
                      window.dispatchEvent(new CustomEvent("lc-system-msg", {
                        detail: { sessionId, text: msg },
                      })),
                    )
                    .catch((err: unknown) => console.warn("/effort hand-off failed:", err));
                }
              }}
              // B26: what this pick does here, from the condition onChange acts on.
              footer={pickScope(tab, "effort").note}
            /></span>}
            {/* s825: the mode comes from CC's footer first (the JSONL said `default` while the footer
                read plan mode). */}
            <span className="sep f-perms">·</span>
            <span className="psl-opt f-perms"><HeaderDropdown
              hideLabel
              label="perms"
              title="Permission mode"
              value={spawnPerm}
              valueLabel={permShortLabel(cc?.permissionMode ?? livePermission ?? spawnPerm)}
              options={cliOptions.permissionModes}
              onChange={(v) => updateOverrides(tab.tabId, { permission: v })}
              footer={'Changing this requires "Restart"'}
            /></span>
          </>
        ) : (
          // R51: an effort nobody reported is left out, not printed as a bare ?.
          data.effort && data.effort !== "?" ? <span className="effort-label">{effortShort(data.effort)}</span> : null
        )}
      </span>
    </div>
  );
}

// B406: off the pane shell's clock ticks (its own feeds and tab changes still re-render it).
export const PaneStatusline = memo(PaneStatuslineImpl);
