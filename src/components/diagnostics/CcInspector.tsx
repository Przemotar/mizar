// s804 — the native screens behind `/permissions`, `/hooks`, `/mcp` and `/skills`.
//
// WHY ONE COMPONENT AND NOT FOUR. They answer the same kind of question ("what is this session
// actually configured with?") from the same authority, and they share the one rule that matters:
// READ here, WRITE in Claude Code. Splitting them into four overlays would have duplicated that
// rule four times, which is how it eventually gets broken in one of them.
//
// WHY READ-ONLY. Measured on 2026-07-31 while building this: `/mcp`'s server status exists only as
// a live answer from the CLI (the local `mcpServers` map was empty while three servers were live);
// `/skills`' on/off state has NO local store at all; CC's own `/hooks` screen calls itself
// read-only. A launcher-side copy that can be edited would be a second source of truth for state
// whose first source we cannot fully see — the defect class that produced three bugs the same day.
// So each tab shows the truth with its provenance, and hands mutation back to the real command.

import { createContext, Fragment, useContext, useEffect, useState } from "react";
import { keyActivate } from "@/lib/key-activate";
import { Copy } from "lucide-react";
import { useCopied } from "@/lib/use-copied";
import { CopySwap } from "@/components/ui/CopySwap";
import {
  ccAgentDefinitions, ccConfig, ccHooks, ccMcpServers, ccPermissions, ccSkills, writeSession,
  type CcConfigState, type HooksState, type McpState, type PermissionsState, type SkillEntry,
} from "@/lib/tauri";
import {
  buildAgentDefinitions,
  type AgentDefinition,
  type AgentDefinitionFile,
} from "@/lib/agent-definitions";
import { DebugDocPanel } from "@/components/files/SkillPreview";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";
import { mcpStatusParts, middleTruncate, withSourceRuns } from "@/lib/cc-inspector-view";

export type CcInspectorTab = "config" | "permissions" | "hooks" | "mcp" | "skills" | "subagents";

interface Props {
  tab: CcInspectorTab;
  sessionId: string | null;
  workingDir: string | null;
  onClose: () => void;
}

const TABS: { key: CcInspectorTab; label: string; command: string }[] = [
  // T1789: `/config` used to answer with a NOTE telling the operator to open settings.json in an
  // editor and to run `claude config` in a terminal — the one screen still breaking the owner's
  // ruling (s847 08:59) that a CC-owned screen gets custom UI in the launcher, never a signpost.
  { key: "config", label: "Config", command: "/config" },
  { key: "permissions", label: "Permissions", command: "/permissions" },
  { key: "hooks", label: "Hooks", command: "/hooks" },
  { key: "mcp", label: "MCP servers", command: "/mcp" },
  { key: "skills", label: "Skills", command: "/skills" },
  // T1770 F17: read-only like the rest; Claude Code's own agents screen is where one is changed.
  { key: "subagents", label: "Subagents", command: "/agents" },
];

export function CcInspector({ tab, sessionId, workingDir, onClose }: Props) {
  const [active, setActive] = useState<CcInspectorTab>(tab);
  const [config, setConfig] = useState<CcConfigState | null>(null);
  const [perms, setPerms] = useState<PermissionsState | null>(null);
  const [hooks, setHooks] = useState<HooksState | null>(null);
  const [mcp, setMcp] = useState<McpState | null>(null);
  const [skills, setSkills] = useState<SkillEntry[] | null>(null);
  const [agentFiles, setAgentFiles] = useState<AgentDefinitionFile[] | null>(null);
  const [loading, setLoading] = useState(false);
  // B236 (F17): why a read failed, per tab, so the screen can say it instead of "could not read".
  const [errors, setErrors] = useState<Partial<Record<CcInspectorTab, string>>>({});

  // Fetch per tab, on demand. `/mcp` in particular runs a network health check, so it must not be
  // fired for a tab the operator never opens.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const done = () => {
      if (!cancelled) setLoading(false);
    };
    const fail = (err: unknown) => {
      console.warn(`cc inspector ${active}:`, err);
      if (!cancelled) setErrors((e) => ({ ...e, [active]: err instanceof Error ? err.message : String(err) }));
    };
    setErrors((e) => ({ ...e, [active]: undefined }));
    if (active === "config") {
      void ccConfig(workingDir).then((r) => !cancelled && setConfig(r)).catch(fail).finally(done);
    } else if (active === "permissions") {
      void ccPermissions(workingDir).then((r) => !cancelled && setPerms(r)).catch(fail).finally(done);
    } else if (active === "hooks") {
      void ccHooks(workingDir).then((r) => !cancelled && setHooks(r)).catch(fail).finally(done);
    } else if (active === "mcp") {
      // Visual audit r2 C4: in the pane's folder, so its project-scoped servers (.mcp.json) show.
      void ccMcpServers(workingDir).then((r) => !cancelled && setMcp(r)).catch(fail).finally(done);
    } else if (active === "skills") {
      void ccSkills(workingDir).then((r) => !cancelled && setSkills(r)).catch(fail).finally(done);
    } else {
      void ccAgentDefinitions(workingDir)
        .then((r) => !cancelled && setAgentFiles(r))
        .catch(fail)
        .finally(done);
    }
    return () => {
      cancelled = true;
    };
  }, [active, workingDir]);

  const handOff = () => {
    const cmd = TABS.find((t) => t.key === active)?.command;
    if (!cmd || !sessionId) return;
    onClose();
    // Open the raw terminal FIRST: the real command draws a TUI overlay the rich view cannot
    // render, and handing it off without somewhere to see it would recreate the `/effort` hang.
    window.dispatchEvent(new CustomEvent("lc-open-debug-terminal", { detail: { sessionId } }));
    void writeSession(sessionId, cmd).catch((err: unknown) =>
      console.warn("hand-off to TUI failed:", err),
    );
  };

  // Visual audit r2 (s852) C1 / C5 / C6 / C9: the one dialog shell and head (M14), ONE height for
  // every tab (the tab bar no longer jumps 490 px between Config and Permissions), the app's one
  // segmented control for the tabs, and the shared 28 px footer buttons.
  return (
    <Dialog
      onClose={onClose}
      ariaLabel="Claude Code configuration"
      backdropClassName="lc-scrim is-centered"
      panelClassName="lc-dialog"
      panelTestId="cc-inspector"
      panelStyle={{ width: 820, maxWidth: "94vw", height: 720, maxHeight: "80vh" }}
    >
      <DialogHeader title="Claude Code configuration" onClose={onClose} closeLabel="Close the configuration" />
      <div className="lc-inspector-tabs">
        {/* B236 (F18): the tabs at the Settings dialog's segment size, not the pane header's */}
        <div className="lc-seg is-settings" role="group" aria-label="Configuration section">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              data-testid={`cc-inspector-tab-${t.key}`}
              aria-pressed={active === t.key}
              onClick={() => setActive(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="lc-dialog-body" data-testid="cc-inspector-body" style={{ padding: "4px 16px 12px" }}>
        <ReadContext.Provider value={{ workingDir, canHandOff: Boolean(sessionId), error: errors[active] ?? null, command: TABS.find((t) => t.key === active)?.command ?? "" }}>
        {loading && <Muted>Reading…</Muted>}
        {!loading && active === "config" && <ConfigTab state={config} />}
        {!loading && active === "permissions" && <PermissionsTab state={perms} />}
        {!loading && active === "hooks" && <HooksTab state={hooks} />}
        {!loading && active === "mcp" && <McpTab state={mcp} />}
        {!loading && active === "skills" && <SkillsTab entries={skills} />}
        {!loading && active === "subagents" && <SubagentsTab files={agentFiles} />}
        </ReadContext.Provider>
      </div>

      {/* B171: the actions sit on the overlay itself, as in every batch-1 dialog (no bar, no divider).
          B236 (F18): one row - the hint wraps its own words, and no Close beside the head's x (Esc and
          the x close it; one visible way to do a thing). */}
      <div className="lc-dialog-actions lc-cci-actions">
        <span className="lc-dialog-hint">
          Read-only. Changes go through Claude Code itself, so this view can never disagree with it.
        </span>
        {sessionId && (
          <button type="button" onClick={handOff} className="btn-ghost">
            Open {TABS.find((t) => t.key === active)?.command} in the terminal
          </button>
        )}
      </div>
    </Dialog>
  );
}

/** B183 (12): an MCP server's URL copy; the icon turns into a popping check (the B103 morph). */
function CopyUrlButton({ name, url }: { name: string; url: string }) {
  const c = useCopied();
  return (
    <button
      type="button"
      className="lc-icon-btn"
      aria-label={`Copy the URL of ${name}`}
      title="Copy the URL"
      onClick={() => void navigator.clipboard?.writeText(url).then(c.flash, () => {})}
    >
      <CopySwap copied={c.copied} swapClass={c.swapClass} iconOnly size={12} idle={<Copy size={12} aria-hidden />} />
    </button>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 12, color: "var(--fg-muted)", padding: "8px 2px" }}>{children}</div>;
}

/** B236 (F17): what a settings tab needs to say when it has nothing to show - the pane's folder (for
 *  the file list), whether the real command can be opened here, why the read failed, the command. */
interface ReadInfo { workingDir: string | null; canHandOff: boolean; error: string | null; command: string }
const ReadContext = createContext<ReadInfo>({ workingDir: null, canHandOff: false, error: null, command: "" });

/** The files Claude Code reads its settings from, most specific first (src-tauri ccstate.rs
 *  `settings_chain`): the project's two, then the user's two. */
export function settingsFiles(workingDir: string | null): string[] {
  const dir = workingDir?.trim().replace(/[\\/]+$/, "");
  const project = dir ? [`${dir}/.claude/settings.local.json`, `${dir}/.claude/settings.json`] : [];
  return [...project, "~/.claude/settings.local.json", "~/.claude/settings.json"];
}

function FileList({ workingDir }: { workingDir: string | null }) {
  return (
    <ul className="lc-cci-files" data-testid="cc-inspector-files">
      {settingsFiles(workingDir).map((f) => <li key={f}>{f}</li>)}
    </ul>
  );
}

/** The next step: the tab's own Claude Code command - the button below when this session has a
 *  terminal to hand it to, otherwise typed in Claude Code. */
function NextStep({ creates = false }: { creates?: boolean }) {
  const { canHandOff, command } = useContext(ReadContext);
  const where = canHandOff ? <>Open {command} in the terminal (below)</> : <>Run {command} in Claude Code</>;
  return (
    <p className="lc-cci-next">
      {where}
      {creates ? " and change a setting there: Claude Code creates the file." : " to see them in Claude Code itself."}
    </p>
  );
}

/** B236 (F17): a settings read that failed names the files, the reason and the next step. */
function SettingsUnread() {
  const { workingDir, error } = useContext(ReadContext);
  return (
    <div className="lc-cci-note" role="alert" data-testid="cc-inspector-unread">
      <p className="lc-cci-note-title">Could not read Claude Code&apos;s settings files.</p>
      {error && <p className="lc-cci-reason">{error}</p>}
      <p className="lc-cci-lead">It looks in:</p>
      <FileList workingDir={workingDir} />
      <NextStep />
    </div>
  );
}

/** Provenance line. Which FILE a value came from is the answer to "why is this set?", so it is
 *  shown rather than tucked into a tooltip. */
function Sources({ paths }: { paths: string[] }) {
  const { workingDir } = useContext(ReadContext);
  // B236 (F17): none found is not a failure - say so, where Claude Code looks, and what makes one.
  if (paths.length === 0) {
    return (
      <div className="lc-cci-note" data-testid="cc-inspector-none">
        <p className="lc-cci-note-title">No settings file found. Claude Code looks in:</p>
        <FileList workingDir={workingDir} />
        <NextStep creates />
      </div>
    );
  }
  return (
    <div style={{ marginTop: 10, fontSize: 11, color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>
      read: {paths.join(" · ")}
    </div>
  );
}

function PermissionsTab({ state }: { state: PermissionsState | null }) {
  if (!state) return <SettingsUnread />;
  return (
    <div>
      <Row label="Default mode" value={state.default_mode ?? "(not set — Claude Code's own default)"} />
      {state.default_mode_source && (
        <div style={{ fontSize: 11, color: "var(--fg-muted)", fontFamily: "var(--font-mono)", marginTop: 2 }}>
          from {state.default_mode_source}
        </div>
      )}
      {state.entries.length === 0 ? (
        <Muted>No allow / ask / deny rules configured.</Muted>
      ) : (
        <table style={{ width: "100%", marginTop: 12, borderCollapse: "collapse", fontSize: 12 }}>
          <tbody>
            {state.entries.map((e, i) => (
              <tr key={`${e.kind}-${e.rule}-${i}`} style={{ borderTop: "1px solid var(--border)" }}>
                <td style={{ padding: "5px 8px 5px 0", width: 60 }}>
                  <Badge kind={e.kind} />
                </td>
                <td style={{ padding: "5px 8px 5px 0", fontFamily: "var(--font-mono)", color: "var(--fg-primary)" }}>
                  {e.rule}
                </td>
                <td style={{ padding: "5px 0", fontSize: 11, color: "var(--fg-muted)", textAlign: "right" }}>
                  {shortPath(e.source)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Sources paths={state.sources_read} />
    </div>
  );
}

/**
 * T1789 — Claude Code's own configuration, as a generic key/value card.
 *
 * Generic on purpose (the task's own decision): `/config`'s rows are free text, so a bespoke
 * widget per setting would be a guess about a schema Claude Code changes every release. Dotted
 * keys, the value as written, and the FILE it came from — the question this screen answers is
 * "why is it like this?", and after that "I set it and nothing happened", which is what the
 * shadowed rows are for.
 */
function ConfigTab({ state }: { state: CcConfigState | null }) {
  if (!state) return <SettingsUnread />;
  if (state.entries.length === 0) {
    return (
      <div>
        <Muted>
          Claude Code has no settings of its own here — it is running on its built-in defaults.
        </Muted>
        <Sources paths={state.sources_read} />
      </div>
    );
  }
  const shadowed = state.entries.filter((e) => !e.effective).length;
  // Visual audit r2 C7 / C8: the settings FILE heads each run of rows it sets (it was repeated
  // under every value - the same path twenty times), and a shadowed row is muted by colour, not by
  // opacity 0.5 (which took "· overridden" and its path to 2.4:1).
  return (
    <div>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
        <tbody>
          {withSourceRuns(state.entries).map(({ entry: e, startsRun }, i) => (
            <Fragment key={`${e.key}-${i}`}>
              {startsRun && (
                <tr data-testid="config-source-head">
                  <td
                    colSpan={2}
                    style={{ padding: "10px 0 4px", fontSize: 11, color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}
                    title={e.source}
                  >
                    {e.source}
                  </td>
                </tr>
              )}
              <tr data-testid="config-row" data-effective={e.effective ? "true" : "false"} style={{ borderTop: "1px solid var(--border)" }}>
                <td
                  style={{
                    padding: "5px 12px 5px 0",
                    color: e.effective ? "var(--fg-primary)" : "var(--fg-secondary)",
                    fontFamily: "var(--font-mono)",
                    verticalAlign: "top",
                    width: "40%",
                    wordBreak: "break-word",
                  }}
                >
                  {e.key}
                  {!e.effective && (
                    <span style={{ color: "var(--fg-secondary)" }} title="a more specific file sets this">
                      {" "}
                      · overridden
                    </span>
                  )}
                </td>
                <td
                  style={{
                    padding: "5px 0",
                    color: "var(--fg-secondary)",
                    fontFamily: "var(--font-mono)",
                    wordBreak: "break-word",
                  }}
                >
                  {e.value}
                </td>
              </tr>
            </Fragment>
          ))}
        </tbody>
      </table>
      {shadowed > 0 && (
        <Muted>
          {shadowed} row{shadowed === 1 ? " is" : "s are"} dimmed: a more specific settings file
          sets the same key, so Claude Code ignores this copy.
        </Muted>
      )}
      <Sources paths={state.sources_read} />
    </div>
  );
}

function HooksTab({ state }: { state: HooksState | null }) {
  if (!state) return <SettingsUnread />;
  if (state.entries.length === 0) {
    return (
      <div>
        <Muted>
          No hooks configured. Claude Code&apos;s own hooks screen is read-only too — hooks are added
          by editing settings.json.
        </Muted>
        <Sources paths={state.sources_read} />
      </div>
    );
  }
  return (
    <div>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
        <tbody>
          {state.entries.map((h, i) => (
            <tr key={`${h.event}-${i}`} style={{ borderTop: "1px solid var(--border)" }}>
              <td style={{ padding: "5px 8px 5px 0", color: "var(--fg-primary)", whiteSpace: "nowrap" }}>
                {h.event}
                {h.matcher && (
                  <span style={{ color: "var(--fg-muted)" }}> · {h.matcher}</span>
                )}
              </td>
              <td style={{ padding: "5px 0", fontFamily: "var(--font-mono)", color: "var(--fg-secondary)", wordBreak: "break-all" }}>
                {h.command}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Sources paths={state.sources_read} />
    </div>
  );
}

function McpTab({ state }: { state: McpState | null }) {
  if (!state) return <Muted>Could not ask Claude Code for its MCP servers.</Muted>;
  // "Could not ask" and "there are none" are different facts and must not share a screen.
  if (state.error) {
    return <Muted>Could not run `claude mcp list`: {state.error}</Muted>;
  }
  if (state.servers.length === 0) return <Muted>No MCP servers configured.</Muted>;
  // Visual audit r2 C2 / C3 (owner s851 11:50: "the mcp window ... is out of line"): a two-line row - name and
  // a status chip, then the URL cut in the middle with a Copy action - so nothing scrolls sideways
  // at the dialog's width. The status is Claude Code's own `claude mcp list` health check (measured
  // s852: the identical line in its output), so a detail it adds is labelled as ITS verdict.
  return (
    <div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {state.servers.map((s) => {
          const st = mcpStatusParts(s.status);
          return (
            <li key={s.name} data-testid="mcp-server-row" className="lc-mcp-row">
              <div className="lc-mcp-line">
                <span className="lc-mcp-name">{s.name}</span>
                <span className={`lc-mcp-chip is-${st.state}`} data-testid="mcp-status" title={s.status}>
                  <span className="dot" aria-hidden />
                  {st.label}
                </span>
              </div>
              {s.url && (
                <div className="lc-mcp-url">
                  <span className="u" data-testid="mcp-url" title={s.url}>
                    {middleTruncate(s.url, 72)}
                  </span>
                  <CopyUrlButton name={s.name} url={s.url ?? ""} />
                </div>
              )}
              {st.detail && (
                <div className="lc-mcp-detail" data-testid="mcp-detail">
                  claude mcp list: {st.detail}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div style={{ marginTop: 10, fontSize: 11, color: "var(--fg-muted)" }}>
        Status from Claude Code&apos;s own health check (`claude mcp list`, run when this tab opens, in
        this pane&apos;s folder). It checks each server separately: a running session may still have
        loaded a server this check warns about.
      </div>
    </div>
  );
}

function SkillsTab({ entries }: { entries: SkillEntry[] | null }) {
  if (!entries) return <Muted>Could not read the skill directories.</Muted>;
  if (entries.length === 0) return <Muted>No skills found.</Muted>;
  return (
    <div>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
        <tbody>
          {entries.map((s) => (
            <tr key={`${s.scope}-${s.name}`} style={{ borderTop: "1px solid var(--border)" }}>
              <td style={{ padding: "5px 8px 5px 0", fontFamily: "var(--font-mono)", color: "var(--fg-primary)", whiteSpace: "nowrap" }}>
                {s.name}
              </td>
              <td style={{ padding: "5px 8px 5px 0", fontSize: 11, color: "var(--fg-muted)" }}>{s.scope}</td>
              <td style={{ padding: "5px 0", color: "var(--fg-secondary)" }}>{s.description}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {/* Stated plainly rather than shown as a disabled toggle: an on/off control that cannot read
          the real state would be a lie with a nicer shape. */}
      <div style={{ marginTop: 10, fontSize: 11, color: "var(--fg-muted)" }}>
        {entries.length} skills found. Whether each one is enabled is not stored anywhere this app
        can read — use /skills in the terminal to see and change that.
      </div>
    </div>
  );
}

/**
 * T1770 F17 (owner s846 12:12) — the subagent DEFINITIONS, read from disk.
 *
 * Master-detail: the list says what each agent is configured with (source, model, effort,
 * description); clicking one opens the WHOLE file in the app's existing document pane, which
 * already carries Rendered / Raw, selectable text and Copy (F4). A built-in type has no file, says
 * so, and opens nothing rather than showing an invented configuration.
 */
export function SubagentsTab({ files }: { files: AgentDefinitionFile[] | null }) {
  const [selected, setSelected] = useState<string | null>(null);
  if (!files) return <Muted>Could not read the agent directories.</Muted>;
  const defs = buildAgentDefinitions(files);
  const open = defs.find((d) => d.name === selected) ?? null;
  return (
    <div data-testid="subagents-tab" style={{ display: "flex", gap: 10, height: "100%", minHeight: 240 }}>
      <div style={{ flex: open ? "0 0 46%" : "1 1 auto", overflowY: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <tbody>
            {defs.map((d) => (
              <tr
                key={`${d.source}-${d.name}`}
                data-testid="subagent-definition-row"
                {...(d.raw ? keyActivate(() => setSelected(d.name), `Read ${d.name}`) : {})}
                onClick={() => d.raw && setSelected(d.name)}
                title={d.path ?? "Built into Claude Code - there is no file to read."}
                style={{
                  borderTop: "1px solid var(--border)",
                  cursor: d.raw ? "pointer" : "default",
                  background: open?.name === d.name ? "var(--bg-elevated)" : undefined,
                }}
              >
                <td style={{ padding: "5px 8px 5px 0", fontFamily: "var(--font-mono)", color: "var(--fg-primary)", whiteSpace: "nowrap" }}>
                  {d.name}
                </td>
                <td style={{ padding: "5px 8px 5px 0", fontSize: 11, color: "var(--fg-muted)" }}>{d.source}</td>
                <td style={{ padding: "5px 8px 5px 0", fontSize: 11, color: "var(--fg-muted)" }}>
                  {d.model ?? "-"}
                  {d.effort ? ` / ${d.effort}` : ""}
                </td>
                <td style={{ padding: "5px 0", color: "var(--fg-secondary)" }}>
                  {d.description ?? (d.source === "builtin" ? "built in - no file on disk" : "-")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ marginTop: 10, fontSize: 11, color: "var(--fg-muted)" }}>
          {defs.filter((d) => d.source !== "builtin").length} definition files, plus{" "}
          {defs.filter((d) => d.source === "builtin").length} built-in types Claude Code ships with
          no file. Read-only.
        </div>
      </div>
      {open && (
        <div style={{ flex: 1, minWidth: 0 }}>
          <DebugDocPanel
            data={{ name: open.name, body: open.raw, debug: true, subtitle: agentSubtitle(open) }}
            onClose={() => setSelected(null)}
          />
        </div>
      )}
    </div>
  );
}

/** One line under the name: where it came from, what it runs on, how many tools it may use. */
function agentSubtitle(d: AgentDefinition): string {
  const tools = d.tools ? `${d.tools.length} tools` : "tools: inherited";
  const model = d.model ?? "model: inherited";
  const effort = d.effort ? ` / ${d.effort}` : "";
  return `${d.source} - ${model}${effort} - ${tools} - ${d.path ?? "no file"}`;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: "flex", gap: 10, alignItems: "baseline" }}>
      <span style={{ fontSize: 12, color: "var(--fg-muted)" }}>{label}:</span>
      <strong style={{ fontSize: 13, fontWeight: 590, color: "var(--fg-primary)", fontFamily: "var(--font-mono)" }}>{value}</strong>
    </div>
  );
}

function Badge({ kind }: { kind: string }) {
  // B171: "ask" is a rule's kind, not something waiting on him now, so it is neutral (DESIGN.md 3b).
  const color =
    kind === "deny" ? "var(--lc-diff-removed-fg)"
      : kind === "allow" ? "var(--lc-diff-added-fg)"
        : "var(--fg-secondary)";
  return (
    <span style={{ fontSize: 11, fontFamily: "var(--font-mono)", color, textTransform: "uppercase" }}>
      {kind}
    </span>
  );
}

/** Settings paths are long and identical up to the last two segments — show the part that differs. */
function shortPath(p: string): string {
  const parts = p.replace(/\\/g, "/").split("/");
  return parts.slice(-2).join("/");
}
