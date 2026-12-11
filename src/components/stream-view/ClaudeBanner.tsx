// The welcome banner at the top of a pane (Claude Code's own TUI banner, ported): the Clawd
// robot, version, model + effort, working dir, tool counts and the CLAUDE.md size warning.
// Moved out of StreamView.tsx (T1825), unchanged.

import { Plug, Puzzle, TriangleAlert, Wrench } from "lucide-react";
import { getCachedOptions } from "@/lib/claude-cli-help";
import { bannerModel, useLiveModel } from "@/stores/liveModelStore";
import { resolveSeedModel, useResumeCtxStore } from "@/stores/resumeCtxStore";
import { resolveModelAlias } from "@/lib/session-model-memo";
import { PRODUCT } from "@/lib/product";
import { planLabel, usePlanName, useSessionCcVersion } from "@/lib/banner-facts";

const MAX_MEMORY_CHARACTER_COUNT = 40000;  // claude TUI threshold per utils/claudemd.ts:92

export interface SessionInitInfo {
  model: string;
  version?: string;
  cwd: string;
  toolsCount: number;
  mcpServersCount: number;
  pluginsCount: number;
  ready: boolean;
}

/** Parse claude model alias do "Opus 4.7" pretty name + "1M context" detection. */
function parseModelDisplay(model: string): { pretty: string; contextHint: string } {
  // "claude-opus-4-7[1m]" → pretty "Opus 4.7", contextHint "(1M context)"
  // "claude-sonnet-4-6" → pretty "Sonnet 4.6", contextHint ""
  const has1m = /\[1m\]$/i.test(model);
  const cleaned = model.replace(/\[1m\]$/i, "").replace(/^claude-/, "");
  // "opus-4-7" → "Opus 4.7"
  const parts = cleaned.split("-");
  const family = parts[0] ? parts[0].charAt(0).toUpperCase() + parts[0].slice(1) : "";
  const version = parts.slice(1).join(".");
  const pretty = version ? `${family} ${version}` : family || model;
  const contextHint = has1m ? "(1M context)" : "";
  return { pretty, contextHint };
}

export function ClaudeBanner({ info, fallbackCwd, agentId, effort, claudeMdSize, ccModel, sessionId, tabId, resumeUuid }: {
  info: SessionInitInfo | null;
  fallbackCwd: string;
  agentId: string;
  effort: string;
  claudeMdSize: number | null;
  /** s792: model as CC itself reports it, used when the spawn could not name one. */
  ccModel: string | null;
  /** T1769 point 7: which session's live model/effort to show (see `liveModelStore`). */
  sessionId?: string;
  /** B493: the pane, for the model a resumed transcript last ran on (`resumeCtxStore`). */
  tabId?: string;
  /** B493 review: the transcript this tab resumed now (`tab.overrides.resume_uuid`); none = a fresh start. */
  resumeUuid?: string;
}) {
  // T320 session 111 polish: full claude TUI banner port - ASCII Clawd robot
  // (from components/LogoV2/Clawd.tsx) + "Opus 4.7 (1M context) with xhigh effort
  // · Claude Max" format + CLAUDE.md size warning per utils/doctorContextWarnings.ts.
  // Prefer the spawn's own answer, then what CC reports about itself. Neither knowing is a real
  // state, not a pending one - see the render below.
  // T1769 point 7 (owner, s845 16:04): a mid-session `/model` changes neither the spawn's
  // `system.init` nor `tab.session.model`, so this card kept naming the model the session STARTED
  // on ("Fable with medium effort") while the statusline below it already said Opus 5. The live
  // observation wins; the spawn's answer is the fallback for a session nothing has been observed
  // on yet.
  const live = useLiveModel(sessionId);
  // Audit L8 (s850): observed = a reply (the live store) or Claude Code's own `system.init`; else
  // the model this spawn was CONFIGURED with (`--model`), marked `~` as not confirmed; nothing =
  // a dash. Never Claude Code's settings default.
  // T1898 (owner s853): the live entry is the statusline chip's own verdict, alias resolved and
  // flagged observed or not, so the card and the chip can no longer disagree about the `~`. A bare
  // alias from the spawn (`opus`) is resolved through the same catalog.
  // R51 follow-up (found by gate state 88): the live store's "?" means "not known yet" - it is
  // not a model name, and the card printed it as `~?`.
  // B250 A17 (QA run C15): plan mode answered on another model and this block followed it there
  // and back (Haiku -> Sonnet -> Haiku), while Claude Code's own welcome block kept the session's
  // model. It names the model the session is set to (`bannerModel`); the status line keeps naming
  // the model of the newest reply - what Claude Code runs right now.
  const liveModel = bannerModel(live);
  const liveConfirmed = Boolean(live?.mainModel || live?.startModel) || Boolean(live?.modelObserved);
  const observedModel = liveModel ? (liveConfirmed ? liveModel : null) : info?.model || null;
  // B493 (19): a resumed pane named the launch's configured model as its guess (`~Haiku 5.5`), which
  // a resume drops; until a reply confirms one, the guess is the model the transcript last ran on.
  // B493 review: only while the tab still runs THAT resume (the store keeps a tab's seed; a fresh
  // start after it is another session) - PaneStatusline's guard.
  const resumeSeed = useResumeCtxStore((s) => (tabId ? s.byTab[tabId] : undefined));
  const resumedModel = resolveSeedModel(resumeSeed, resumeUuid);
  const shownModel = (observedModel ? null : resumedModel) || liveModel || info?.model || ccModel || null;
  const resolvedModel = shownModel ? resolveModelAlias(shownModel) : null;
  const modelDisplay = resolvedModel ? parseModelDisplay(resolvedModel) : null;
  // Real claude version: prefer the live session's system.init (info.version),
  // else the cached `claude --version` (cli-help), leading token only (strip the
  // "(Claude Code)" suffix). Replaces a previously hardcoded banner version.
  const cliVersion = (getCachedOptions()?.version ?? "").trim().split(/\s+/)[0] ?? "";
  // B553: the session's own process version (Claude Code's registry) beats the launch-time
  // `claude --version`, which an update made under a running Mizar leaves stale.
  const processVersion = useSessionCcVersion(sessionId);
  const plan = planLabel(usePlanName());
  // s382 D3: a literal "unknown" version rendered as "vunknown" — treat it as absent.
  const rawVersion = info?.version || processVersion || cliVersion || "";
  const claudeVersion = /^unknown$/i.test(rawVersion) ? "" : rawVersion;
  // Effort with its provenance: a level a REPLY answered at is a fact; the pane's override is an
  // intent, and the card says which it is rather than presenting both the same way.
  const effortShown = live?.effort ?? (effort && effort !== "auto" ? effort : null);
  const effortLabel = effortShown ? `with ${effortShown} effort` : "";
  const effortTitle =
    live?.effortSource === "transcript"
      ? `Effort ${effortShown}, from the newest assistant turn in this session's transcript.`
      : live?.effortSource === "override"
        ? `Effort ${effortShown}, set for this pane and not confirmed by a reply yet.`
        : live?.effortSource === "spawn"
          ? `Effort ${effortShown}, passed to this launch (on a resume: the level this session last answered at).`
        : live?.effortSource === "cc-setting"
          ? `Effort ${effortShown}, from Claude Code's own setting (no reply has confirmed it).`
          : undefined;
  const claudeMdWarning = claudeMdSize !== null && claudeMdSize > MAX_MEMORY_CHARACTER_COUNT;
  void agentId;  // reserved for per-agent color theming (Phase 8 follow-up)


  return (
    <div style={{
      marginBottom: 12,
      padding: "12px 14px",
      // B217: transparent (the transcript under it is the same ground), so a working pane's breathing
      // and a waiting pane's warmth are not cut off by a box
      background: "transparent",
      fontFamily: "'JetBrains Mono Variable', Consolas, monospace",
      fontSize: 12,
      color: "var(--fg-primary)",
    }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 14 }}>
        {/* Clawd robot as inline SVG — the exact quadrant-block geometry of the claude TUI
            logo (` ▐▛███▜▌ / ▝▜█████▛▘ /   ▘▘ ▝▝`), one <rect> per filled quadrant on a
            9×3-cell grid (2×2 quadrants per cell → viewBox 18×6, preserveAspectRatio=none
            keeps the squat terminal-cell proportions). WHY not the ASCII art itself: the
            quadrant glyphs (U+2598/259B/259C/259D) are OPTIONAL in Windows monospace fonts —
            a real machine's Cascadia Mono shipped without them and the robot rendered as
            ?-boxes (user-caught, s705; verified via canvas measure: ▛ == .notdef width).
            An SVG has no font dependency and is crisp at any DPI. */}
        <svg
          width={76}
          height={42}
          viewBox="0 0 18 6"
          preserveAspectRatio="none"
          fill="var(--accent-amber)"
          shapeRendering="crispEdges"
          aria-label="Claude Code"
          role="img"
        >
          {/* row 0: " ▐▛███▜▌" — ears + head top */}
          <rect x={3} y={0} width={1} height={2} />
          <rect x={4} y={0} width={2} height={1} />
          <rect x={4} y={1} width={1} height={1} />
          <rect x={6} y={0} width={6} height={2} />
          <rect x={12} y={0} width={2} height={1} />
          <rect x={13} y={1} width={1} height={1} />
          <rect x={14} y={0} width={1} height={2} />
          {/* row 1: "▝▜█████▛▘" — body */}
          <rect x={1} y={2} width={1} height={1} />
          <rect x={2} y={2} width={2} height={1} />
          <rect x={3} y={3} width={1} height={1} />
          <rect x={4} y={2} width={10} height={2} />
          <rect x={14} y={2} width={2} height={1} />
          <rect x={14} y={3} width={1} height={1} />
          <rect x={16} y={2} width={1} height={1} />
          {/* row 2: "  ▘▘ ▝▝" — feet */}
          <rect x={4} y={4} width={1} height={1} />
          <rect x={6} y={4} width={1} height={1} />
          <rect x={11} y={4} width={1} height={1} />
          <rect x={13} y={4} width={1} height={1} />
        </svg>
        {/* D2 (s829): `flex: 1` without `min-width: 0` cannot shrink below its content, so in a
            squeezed pane the banner ran past the column edge and the working-dir line was cut
            mid-glyph. It shortens now instead (the full path stays in the title). */}
        <div style={{ flex: 1, minWidth: 0, lineHeight: 1.5 }}>
          <div>
            <strong>Claude Code</strong>
            {claudeVersion && (
              <span style={{ marginLeft: 6, color: "var(--fg-muted)" }}>v{claudeVersion}</span>
            )}
          </div>
          {/* B236 (F23): one line that truncates (the model and effort are in the status line too);
              wrapped, a narrow column left "effort" alone on a line. */}
          <div
            data-testid="banner-model-line"
            style={{ marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
          >
            {modelDisplay ? (
              <>
                <strong
                  data-testid="banner-model"
                  title={observedModel ? "Model from this session's replies." : "The model this pane was started with; no reply has confirmed it yet."}
                  style={observedModel ? undefined : { opacity: 0.65 }}
                >
                  {!observedModel && <span aria-hidden>~</span>}
                  <span>{modelDisplay.pretty}</span>
                </strong>
                {modelDisplay.contextHint && <span style={{ marginLeft: 4 }}>{modelDisplay.contextHint}</span>}
                {effortLabel && (
                  <span style={{ marginLeft: 4 }} title={effortTitle}>
                    {effortLabel}
                  </span>
                )}
                {/* R15 (review 2026-09-29): a hardcoded "· Claude Max" stood here for every user. B553: the
                    signed-in plan's own name, as Claude Code prints it; nothing when it is unknown. */}
                {plan && (
                  <span data-testid="banner-plan" style={{ marginLeft: 4 }}>
                    · {plan}
                  </span>
                )}
              </>
            ) : (
              // s792: NOT "loading..." - nothing is on its way. When neither the spawn nor CC's
              // own statusline names a model, the session is running on the CLI's default and the
              // launcher genuinely does not know which. Saying "loading" promises an arrival that
              // never comes; this is the same unknown-is-its-own-state rule the statusline got.
              <span
                style={{ color: "var(--fg-muted)", borderBottom: "1px dotted var(--fg-muted)" }}
                title={`No model was chosen when this session started, so Claude Code picked its own default. ${PRODUCT} cannot name it until Claude Code reports one.`}
              >
                model: {"Claude Code's default"}
              </span>
            )}
          </div>
          <div
            style={{
              marginTop: 2,
              color: "var(--fg-muted)",
              fontSize: 11,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={info?.cwd ?? fallbackCwd}
          >
            {/* B845: unknown until the session is ready; its line is there from the start, so the
                conversation below does not move down when it comes */}
            {(info?.cwd ?? fallbackCwd) || " "}
          </div>
          {info && (info.toolsCount > 0 || info.mcpServersCount > 0 || info.pluginsCount > 0) && (
            <div style={{ marginTop: 4, fontSize: 11, color: "var(--fg-muted)", display: "flex", gap: 10, flexWrap: "wrap" }}>
              <span><Wrench size={11} aria-hidden style={{ verticalAlign: "-2px" }} /> {info.toolsCount} tools</span>
              {info.mcpServersCount > 0 && <span><Plug size={11} aria-hidden style={{ verticalAlign: "-2px" }} /> {info.mcpServersCount} MCP</span>}
              {info.pluginsCount > 0 && <span><Puzzle size={11} aria-hidden style={{ verticalAlign: "-2px" }} /> {info.pluginsCount} plugins</span>}
              {info.ready && <span style={{ color: "var(--fg-ok)" }}>● ready</span>}
            </div>
          )}
        </div>
      </div>
      {claudeMdWarning && claudeMdSize !== null && (
        <div style={{
          marginTop: 8,
          padding: "6px 10px",
          background: "var(--banner-amber-wash)",
          borderLeft: "3px solid var(--accent-amber)",
          fontSize: 11,
          color: "var(--accent-amber)",
        }}>
          <TriangleAlert size={13} aria-hidden style={{ verticalAlign: "-2px", marginRight: 4 }} />Large <strong>CLAUDE.md</strong> will impact performance ({(claudeMdSize / 1000).toFixed(1)}k chars &gt; 40.0k)
          <span style={{ color: "var(--fg-muted)", marginLeft: 4 }}>· /memory to edit</span>
        </div>
      )}
    </div>
  );
}
