import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { confirmInApp } from "@/stores/confirmStore";
import { ChevronDown, Check, Pencil } from "lucide-react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { useLaunchOptions } from "@/lib/launch-options";
import { useCspPresets, refreshCspPresets } from "@/lib/system-prompt-presets";
import { openSystemPromptEditor } from "../modals/SystemPromptEditor";
import { CSP_DOCS_URL, cspExplainerSeen, markCspExplainerSeen } from "@/lib/csp-explainer";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSystemPromptHistory, rememberPromptFile, forgetPromptFile } from "@/lib/system-prompt-history";
import { openDefaultPrompt } from "../modals/DefaultPromptDialog";
import { useUiPrefsStore } from "@/stores/uiPrefsStore";

// LaunchOptionsToggle (T480 session 194) — the agent-spawn pills for the Launcher.
// Variant B from the mockups: a split pill for CSP (toggle + chevron → a menu of files).
// State: localStorage via useLaunchOptions (independent of Control Center).
//
// s672: the CSP file menu is a Radix DropdownMenu (portaled) — the previous
// hand-rolled absolute popover rendered INSIDE the sidebar's overflow scroller
// and was clipped invisible (user: "clicking the arrow opens nothing"; the menu
// WAS in the DOM — render-audit's contrast scan saw it). Same primitive as the
// pane-header ⋯ menu; no roll-your-own popovers.

export function LaunchOptionsToggle() {
  const { options, toggleDSP, toggleCSP, enableCSP, setCSPMode, toggleWorktree } = useLaunchOptions();
  // T1902 (owner s853): Append adds the file to Claude Code's own prompt; Replace swaps it out.
  const appendMode = options.customSystemPromptMode === "append";
  const modeWord = appendMode ? "append" : "replace";
  // B20 (owner 2026-09-29): the chip names the SYSTEM prompt and its mode - `default` is Claude
  // Code's own prompt (no flag), `replace` passes --system-prompt-file, `append`
  // --append-system-prompt-file. Stored as before: the on/off bool plus the last replace/append pick.
  const promptMode: "default" | "replace" | "append" = options.customSystemPrompt ? modeWord : "default";

  const handlePickCustomFile = async () => {
    try {
      const picked = await openFileDialog({
        multiple: false,
        directory: false,
        title: "Choose system prompt file",
        filters: [
          { name: "System prompt", extensions: ["md", "txt", "json"] },
          { name: "All files", extensions: ["*"] },
        ],
      });
      if (typeof picked === "string" && picked.length > 0) {
        enableCSP(picked); // T617 BUG#5: picking a file enables CSP (not just sets the path)
        rememberPromptFile(picked, options.customSystemPromptMode === "append" ? "append" : "replace"); // B21
      }
    } catch (err) {
      console.warn("LaunchOptionsToggle: file dialog failed", err);
    }
  };

  // s842 — first use of the custom-system-prompt chip explains itself once. What the chip does to
  // Claude Code's own system prompt (replace it, or since T1902 append to it) cannot fit on a pill,
  // so the first click opens the note instead of acting, and every click after the dismissal
  // behaves as before.
  const [cspNoteOpen, setCspNoteOpen] = useState(false);
  // B112 (owner 2026-10-12, the maintainer's pick "Folded"): one plain summary line that opens to the chips -
  // his own B20 / T1877 short chips. Open or folded is remembered for the window (the store).
  const unfolded = useUiPrefsStore((st) => st.launchOptionsOpen);
  const setUnfolded = useUiPrefsStore((st) => st.setLaunchOptionsOpen);

  // B21: the files used before. The file set before this list existed is its first entry.
  const history = useSystemPromptHistory();
  useEffect(() => {
    const path = options.customSystemPromptPath;
    if (path && !history.some((h) => h.path === path)) rememberPromptFile(path, options.customSystemPromptMode === "append" ? "append" : "replace", 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // B20: the menu's three-way switch. Replace / Append with no file yet asks for one (picking it
  // turns the prompt on); with a file it turns on in that mode.
  const pickMode = (mode: "default" | "replace" | "append") => {
    if (mode === "default") {
      if (options.customSystemPrompt) toggleCSP();
      return;
    }
    setCSPMode(mode);
    if (options.customSystemPromptPath.length > 0) rememberPromptFile(options.customSystemPromptPath, mode); // B21
    if (options.customSystemPrompt) return;
    if (options.customSystemPromptPath.length > 0) enableCSP(options.customSystemPromptPath);
    else void handlePickCustomFile();
  };

  // Owner 2026-10-01: the presets are the *.md files under prompts/system-prompts/** in the
  // launcher's checkout plus the prompts saved from this menu; read from disk, re-read on open.
  const CSP_PRESETS = useCspPresets();
  // Controlled so a row's pencil can close the (modal) menu before the editor opens over it.
  const [menuOpen, setMenuOpen] = useState(false);

  const hasPromptFile = options.customSystemPromptPath.length > 0;
  const activePresetId = CSP_PRESETS.find(
    (p) => p.path === options.customSystemPromptPath,
  )?.id;
  const isCustomPath = hasPromptFile && activePresetId === undefined;
  const activeLabel = !hasPromptFile
    ? "no file selected"
    : isCustomPath
      ? options.customSystemPromptPath.split(/[/\\]/).pop() ?? "custom"
      // L12 point 4: with no shipped presets this is only reached by an install that HAS one;
      // the file name is the honest fallback, never a preset name that does not exist here.
      : CSP_PRESETS.find((p) => p.id === activePresetId)?.label ??
        (options.customSystemPromptPath.split(/[/\\]/).pop() ?? "custom");

  // B236 (F29): plain labels - the setting's name in full and its value (R18's "the chip names the
  // setting"; B20's "sys:" was for the 288 px sidebar row, and the options live in the wider +
  // popover since B155, so the full names fit on its one line).
  const permsLabel = options.dangerouslySkipPermissions ? "Permissions: SKIP" : "Permissions: project";
  const promptLabel = `System prompt: ${promptMode}`;
  const worktreeLabel = options.startInWorktree ? "Worktree: on" : "Worktree: off";
  // B236 (F29): the folded line says the defaults in two words and names only what differs, so it
  // rarely runs long; when it does, whole parts give way to "..." (FoldedSummary), never a value cut.
  const summaryParts = [
    options.dangerouslySkipPermissions ? "skip permissions" : null,
    promptMode === "default" ? null : `system prompt ${promptMode === "append" ? "appended" : "replaced"}`,
    options.startInWorktree ? "in a worktree" : null,
  ].filter((x): x is string => x !== null);
  if (!unfolded) {
    return (
      <button
        type="button"
        data-testid="launch-chips-folded"
        className="flex w-full items-center gap-1 px-3 py-1 text-[11px] whitespace-nowrap"
        style={{ color: "var(--fg-muted)", background: "transparent", border: 0, overflow: "hidden", textOverflow: "ellipsis" }}
        title="How new sessions start: permissions, system prompt, worktree. Click to change."
        onClick={() => setUnfolded(true)}
      >
        <ChevronDown size={12} aria-hidden style={{ transform: "rotate(-90deg)", flexShrink: 0 }} />
        <FoldedSummary parts={summaryParts.length ? summaryParts : ["default settings"]} />
      </button>
    );
  }

  return (
    // T1877 (owner s851, mock B minus the model chip): ONE line at 288 px - icon + value, lower
    // case, the full meaning in each tooltip. Model and effort live in Project settings and in the
    // session's own picker. The first-use CSP note is the only thing that may take a second line.
    <div data-testid="launch-chips" className="flex items-center gap-0.5 px-1.5 py-1" style={{ flexWrap: "wrap" }}>
      {(
        <button
          type="button"
          data-testid="launch-chips-fold"
          title="Fold the launch options back into one line"
          onClick={() => setUnfolded(false)}
          className="flex items-center gap-1 text-[11px]"
          style={{ flexBasis: "100%", color: "var(--fg-muted)", background: "transparent", border: 0, padding: "0 4px" }}
        >
          <ChevronDown size={12} aria-hidden /> New sessions
        </button>
      )}
      {/* DSP pill */}
      {/* T1849 item 7 (s850): the chip names the CONTROL in both states - "skip perms" on an OFF chip
          read as the state ("permissions are skipped") to a stranger. */}
      <button
        type="button"
        onClick={() => {
          // R18 (owner 2026-09-29): switching EVERY new session to --dangerously-skip-permissions is
          // the one chip here that removes a safeguard, so turning it on is confirmed once; turning
          // it off is not.
          if (options.dangerouslySkipPermissions) {
            toggleDSP();
            return;
          }
          void confirmInApp(
            "New sessions will run with --dangerously-skip-permissions: Claude runs every tool without asking you first. Sessions already open are not changed.",
            { confirmLabel: "Skip permissions", cancelLabel: "Keep asking", danger: true },
          ).then((ok) => {
            if (ok) toggleDSP();
          });
        }}
        aria-pressed={options.dangerouslySkipPermissions}
        data-testid="dsp-chip"
        data-launch-chip
        title={
          options.dangerouslySkipPermissions
            ? "New sessions start with permissions: skip · click to switch (--dangerously-skip-permissions for every new session)"
            : "New sessions start with permissions: from Claude Code's settings · click to switch (each project's permissions.defaultMode applies; unset = Claude asks)"
        }
        className="flex items-center gap-1 rounded px-1 py-0.5 text-[11px] border whitespace-nowrap"
        style={
          options.dangerouslySkipPermissions
            ? {
                color: "var(--chip-on)",
                borderColor: "color-mix(in oklch, var(--chip-on) 50%, transparent)",
                background: "color-mix(in oklch, var(--chip-on) 9%, transparent)",
              }
            : {
                color: "var(--fg-muted)",
                borderColor: "var(--border)",
                background: "transparent",
              }
        }
      >
        {/* s850: OFF is not "ask" - the project's own default applies, and a project may skip (the
            after-fix check read "ask" here while every pane truly ran --dangerously-skip-permissions). */}
        {/* R18 (owner pick, variant B): the chip names the SETTING and its value. */}
        {permsLabel}
      </button>

      {/* CSP split pill: left half = toggle, right half = chevron → Radix menu (portaled) */}
      <div
        data-launch-chip
        className="relative inline-flex items-stretch rounded overflow-hidden"
        style={{
          border: options.customSystemPrompt
            ? "1px solid color-mix(in oklch, var(--chip-on) 50%, transparent)"
            : "1px solid var(--border)",
        }}
      >
        <button
          type="button"
          onClick={() => {
            // s842: the first click ever opens the explainer and does nothing else.
            if (!cspExplainerSeen()) {
              setCspNoteOpen(true);
              return;
            }
            // T617 BUG#5: click the pill = ENABLE with the current/default file (off→on),
            // or toggle off (on→off). The chevron (right) opens the menu to change the file.
            if (options.customSystemPrompt) {
              toggleCSP();
            } else if (hasPromptFile) {
              enableCSP(options.customSystemPromptPath);
            } else {
              // s842: nothing to enable on a fresh install — ask for the file instead of turning
              // the chip on against an empty path.
              void handlePickCustomFile();
            }
          }}
          data-testid="csp-chip"
          title={
            options.customSystemPrompt
              ? appendMode
                ? `System prompt: append - new sessions add ${activeLabel} to Claude Code's own prompt (--append-system-prompt-file). Click for Claude Code's default.`
                : `System prompt: replace - new sessions use ${activeLabel} instead of Claude Code's own prompt (--system-prompt-file). Click for Claude Code's default.`
              : hasPromptFile
                ? `System prompt: default - new sessions use Claude Code's own prompt. Click to ${modeWord} with ${activeLabel}; the menu switches the mode.`
                : "System prompt: default - new sessions use Claude Code's own prompt; no file chosen. Click to choose one."
          }
          className="flex items-center gap-1 px-1 py-0.5 text-[11px] whitespace-nowrap"
          style={{
            color: options.customSystemPrompt ? "var(--chip-on)" : "var(--fg-muted)",
            background: options.customSystemPrompt
              ? "color-mix(in oklch, var(--chip-on) 8%, transparent)"
              : "transparent",
            border: 0,
          }}
        >
          {promptLabel}
        </button>
        <DropdownMenu.Root
          open={menuOpen}
          onOpenChange={(open) => {
            setMenuOpen(open);
            if (open) void refreshCspPresets();
          }}
        >
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              title="Choose system prompt file"
              className="flex items-center py-0.5"
              style={{
                // B236 (F29): the caret sits inside the prompt's pill (no divider), so the three
                // chips are drawn alike; the caret alone says this one also has a menu.
                padding: "0 4px 0 0",
                color: options.customSystemPrompt ? "var(--chip-on)" : "var(--fg-muted)",
                background: options.customSystemPrompt
                  ? "color-mix(in oklch, var(--chip-on) 8%, transparent)"
                  : "transparent",
                border: 0,
              }}
              aria-label="System prompt menu"
            >
              <ChevronDown size={9} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="start"
              sideOffset={4}
              style={{
                minWidth: 230, maxWidth: 360, padding: 6, borderRadius: 10, zIndex: 60, // B21: a long path ellipsizes
                background: "var(--bg-elevated)", border: "1px solid var(--border-strong)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              <DropdownMenu.Label
                className="px-2 py-1.5 text-[11px] uppercase tracking-wider"
                style={{ color: "var(--fg-muted)", borderBottom: "1px solid var(--border)", marginBottom: 4 }}
              >
                System prompt
              </DropdownMenu.Label>
              {/* T1902 / B20: the mode applies to whichever file is chosen below; Default uses none. */}
              <div className="lc-seg is-block" role="group" aria-label="System prompt mode" style={{ margin: "2px 0 4px" }}>
                <button
                  type="button"
                  data-testid="csp-mode-default"
                  aria-pressed={promptMode === "default"}
                  title="Claude Code's own system prompt, no file (no flag)"
                  onClick={() => pickMode("default")}
                >
                  Default
                </button>
                <button
                  type="button"
                  data-testid="csp-mode-replace"
                  aria-pressed={promptMode === "replace"}
                  title="Replace Claude Code's system prompt with the file (--system-prompt-file)"
                  onClick={() => pickMode("replace")}
                >
                  Replace
                </button>
                <button
                  type="button"
                  data-testid="csp-mode-append"
                  aria-pressed={promptMode === "append"}
                  title="Add the file to Claude Code's own system prompt (--append-system-prompt-file)"
                  onClick={() => pickMode("append")}
                >
                  Append
                </button>
              </div>
              {/* L12 point 4 (obs 30): the shipped build has no presets — they were three paths
                  from one monorepo. The menu says so instead of looking broken, and the picker
                  below is the way in. */}
              {CSP_PRESETS.length === 0 && history.length === 0 && (
                <div
                  className="px-2 py-1.5 text-[11px]"
                  style={{ color: "var(--fg-muted)" }}
                  data-testid="csp-no-presets"
                >
                  No system prompt files here yet - write one or choose a file below.
                </div>
              )}
              {CSP_PRESETS.length > 0 && (
                <div data-testid="csp-presets" style={{ marginTop: 2 }}>
                  <div className="px-2 py-1 text-[11px] uppercase tracking-wider" style={{ color: "var(--fg-muted)" }}>
                    System prompts
                  </div>
                  {/* the folder holds every captured version - the list scrolls, the menu does not grow */}
                  <div style={{ maxHeight: 260, overflowY: "auto" }}>
                    {CSP_PRESETS.map((preset) => {
                      const isActive = options.customSystemPrompt && preset.path === options.customSystemPromptPath;
                      return (
                        <DropdownMenu.Item
                          key={preset.id}
                          data-testid="csp-preset-row"
                          onSelect={() => {
                            enableCSP(preset.path);
                            rememberPromptFile(preset.path, appendMode ? "append" : "replace");
                          }}
                          className="lc-menu-item"
                          title={preset.path}
                          style={{
                            display: "flex", alignItems: "center", gap: 8,
                            padding: "5px 8px", borderRadius: 6, fontSize: 12, cursor: "pointer",
                            color: isActive ? "var(--chip-on)" : "var(--fg-primary)",
                            outline: "none",
                          }}
                        >
                          <span style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: 1 }}>
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{preset.label}</span>
                            <span style={{ color: "var(--fg-muted)", fontSize: 11, fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {preset.meta}
                            </span>
                          </span>
                          {isActive && <Check size={12} aria-hidden />}
                          <button
                            type="button"
                            data-testid="csp-preset-edit"
                            aria-label={`Edit ${preset.label}`}
                            title="Edit this prompt (saved in place)"
                            onPointerDown={(e) => e.stopPropagation()}
                            onPointerUp={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setMenuOpen(false);
                              openSystemPromptEditor({ path: preset.path, name: preset.label });
                            }}
                            style={{ all: "unset", cursor: "pointer", color: "var(--fg-muted)", padding: "0 4px", display: "flex" }}
                          >
                            <Pencil size={12} />
                          </button>
                        </DropdownMenu.Item>
                      );
                    })}
                  </div>
                </div>
              )}
              {/* B21 (owner request): the files used before, newest first - a click sets that file
                  in the mode it was last used in; x only takes it off this list. */}
              {history.length > 0 && (
                <div data-testid="csp-history" style={{ marginTop: 2 }}>
                  <div className="px-2 py-1 text-[11px] uppercase tracking-wider" style={{ color: "var(--fg-muted)" }}>
                    Recent files
                  </div>
                  {history.map((h) => {
                    const isActive = options.customSystemPrompt && h.path === options.customSystemPromptPath;
                    return (
                      <DropdownMenu.Item
                        key={h.path}
                        data-testid="csp-history-row"
                        onSelect={() => {
                          setCSPMode(h.mode);
                          enableCSP(h.path);
                          rememberPromptFile(h.path, h.mode);
                        }}
                        className="lc-menu-item"
                        title={`${h.path}\n${h.mode === "append" ? "Append" : "Replace"} - last used ${new Date(h.lastUsed).toLocaleString()}`}
                        style={{
                          display: "flex", alignItems: "center", gap: 8,
                          padding: "5px 8px", borderRadius: 6, fontSize: 12, cursor: "pointer",
                          color: isActive ? "var(--chip-on)" : "var(--fg-primary)", outline: "none",
                        }}
                      >
                        <span style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: 1 }}>
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.name}</span>
                          <span style={{ color: "var(--fg-muted)", fontSize: 11, fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {h.mode === "append" ? "append" : "replace"} · {h.path}
                          </span>
                        </span>
                        {isActive && <Check size={12} aria-hidden />}
                        <button
                          type="button"
                          data-testid="csp-history-forget"
                          aria-label={`Remove ${h.name} from recent files`}
                          title="Remove from this list (the file itself is not touched)"
                          onPointerDown={(e) => e.stopPropagation()}
                            onPointerUp={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            forgetPromptFile(h.path);
                          }}
                          style={{ all: "unset", cursor: "pointer", color: "var(--fg-muted)", padding: "0 4px", fontSize: 14, lineHeight: 1 }}
                        >
                          ×
                        </button>
                      </DropdownMenu.Item>
                    );
                  })}
                </div>
              )}
              <DropdownMenu.Separator style={{ height: 1, background: "var(--border)", margin: "4px 0" }} />
              {/* Owner 2026-10-01: write your own prompt here; once saved it is in the list above. */}
              <DropdownMenu.Item
                data-testid="csp-new-prompt"
                onSelect={() => openSystemPromptEditor()}
                className="lc-menu-item"
                style={{ padding: "6px 8px", borderRadius: 6, fontSize: 12, cursor: "pointer", color: "var(--fg-primary)", outline: "none" }}
              >
                New system prompt…
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => void handlePickCustomFile()}
                className="lc-menu-item"
                style={{
                  padding: "6px 8px", borderRadius: 6, fontSize: 12, cursor: "pointer",
                  color: "var(--fg-muted)", fontStyle: "italic", outline: "none",
                }}
              >
                Choose another file…
              </DropdownMenu.Item>
              {/* B22: what "default" means - Claude Code's own prompt, kept per version. */}
              <DropdownMenu.Item
                data-testid="csp-view-default"
                onSelect={() => openDefaultPrompt()}
                className="lc-menu-item"
                style={{ padding: "6px 8px", borderRadius: 6, fontSize: 12, cursor: "pointer", color: "var(--fg-muted)", outline: "none" }}
              >
                View Claude Code's default prompt…
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>

      {/* T1367 D2 (s691, spec s668 pkt 4): third launch chip — start every plain spawn in a
          fresh worktree (routes through the existing ⎇ flow). Cold-blue active state so the
          chrome keeps ONE amber (needs-you); per-spawn ⎇ button stays as the one-off. */}
      <button
        type="button"
        onClick={toggleWorktree}
        data-testid="worktree-chip"
        data-launch-chip
        aria-pressed={options.startInWorktree}
        aria-label="Start new sessions in a fresh worktree"
        title={
          options.startInWorktree
            ? "Worktree on - new sessions start in a fresh git worktree. Click to turn off."
            : "Worktree off - new sessions start in the project's own folder. Click to start them in fresh git worktrees."
        }
        className="flex items-center rounded px-1 py-0.5 text-[11px] border whitespace-nowrap"
        style={
          options.startInWorktree
            ? {
                color: "var(--chip-on)",
                borderColor: "color-mix(in oklch, var(--chip-on) 50%, transparent)",
                background: "color-mix(in oklch, var(--chip-on) 9%, transparent)",
              }
            : {
                color: "var(--fg-muted)",
                borderColor: "var(--border)",
                background: "transparent",
              }
        }
      >
        {/* R18: the words name the setting now, so the chips carry no icons (the row has to fit
            the 288 px sidebar on one line). */}
        {worktreeLabel}
      </button>

      {/* s842 — the first-use explainer for the custom system prompt. Its own line in the wrapping
          row, so it never squeezes the chips; shown once, then never again. */}
      {cspNoteOpen && (
        <div
          data-testid="csp-explainer"
          className="rounded-md border p-2 text-[11px] leading-snug"
          style={{
            flexBasis: "100%",
            background: "var(--bg-elevated)",
            borderColor: "var(--border-strong)",
            color: "var(--fg-primary)",
          }}
        >
          <div className="mb-1 text-[11px] uppercase tracking-wider" style={{ color: "var(--fg-muted)" }}>
            Custom system prompt — read once
          </div>
          {appendMode ? (
            <p style={{ margin: 0 }}>
              This adds the file you choose to Claude Code&apos;s own system prompt. Its tools, safety rules
              and answer format stay; your file&apos;s instructions come on top and can still change how it
              behaves. The file is passed to the CLI as <code>--append-system-prompt-file</code> when a
              session starts. Replace (in the chip's menu) swaps the whole prompt out instead.
            </p>
          ) : (
            <p style={{ margin: 0 }}>
              This replaces Claude Code&apos;s built-in system prompt with the file you choose. Without its
              original prompt Claude Code behaves differently: its tools, its safety rules and the way it
              formats answers all come from your file, so things you rely on can change or disappear. The
              file is passed to the CLI as <code>--system-prompt-file</code> when a session starts. Use this
              deliberately, with a file you have read. Append (in the chip's menu) keeps the built-in
              prompt and adds your file to it.
            </p>
          )}
          <div className="mt-1" style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)", fontSize: 11, wordBreak: "break-all" }}>
            {CSP_DOCS_URL}
          </div>
          <button
            type="button"
            onClick={() => {
              markCspExplainerSeen();
              setCspNoteOpen(false);
            }}
            className="mt-2 rounded border px-2 py-0.5 text-[11px] uppercase tracking-wide"
            style={{ color: "var(--fg-muted)", borderColor: "var(--border)", background: "transparent" }}
          >
            Got it
          </button>
        </div>
      )}

      {/* PTY transport pill REMOVED (user, s672) — PTY is the standing default (s668);
          the stream-json escape hatch stays in launch-options state, no UI toggle. */}
    </div>
  );
}

/** B236 (F29): the folded line - "New sessions:" and its parts, one line. Parts that do not fit
 *  give way whole, from the end, behind "…"; a value is never cut mid-word. */
function FoldedSummary({ parts }: { parts: string[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  const key = parts.join("|");
  const [fit, setFit] = useState({ key, shown: parts.length });
  const shown = fit.key === key ? fit.shown : parts.length;
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && shown > 1 && el.scrollWidth > el.clientWidth + 1) setFit({ key, shown: shown - 1 });
  }, [key, shown]);
  return (
    <span ref={ref} data-summary style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
      New sessions:{" "}
      {parts.map((p, i) => (
        <span key={p} data-part style={i < shown ? undefined : { display: "none" }}>
          {i > 0 ? " · " : ""}
          {p}
        </span>
      ))}
      {shown < parts.length && <span> …</span>}
    </span>
  );
}
