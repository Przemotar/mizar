import { openProfilerWindow } from "@/lib/profiler-window";
import { useEffect, useMemo, useRef, useState } from "react";
import { useModalLayer } from "@/components/ui/Dialog";
import { closeTabWithConfirm } from "@/lib/close-guard";
import {
  FileText,
  TerminalSquare,
  Plus,
  X as XIcon,
  ListPlus,
  Settings as SettingsIcon,
  SunMoon,
  Copy,
  RotateCcw,
  Hash,
  Paperclip,
  Activity,
  Search as SearchIcon,
  Flag,
  Download,
  ArrowUpToLine,
  ArrowDownToLine,
  Palette,
  ListTree,
} from "lucide-react";
import { openReportForCurrentPane } from "@/lib/report-events";
import { listFiles, openAgentConfig } from "@/lib/tauri";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { reopenTab } from "@/lib/reopen-tab";
import { useAttachmentsStore, NO_ATTACHMENTS } from "@/stores/attachmentsStore";
import { aliasFor } from "@/lib/command-aliases";
import { giveEveryProjectItsOwnColour } from "@/lib/project-colours";
import { exportConversation, jumpUserMessage } from "@/lib/pane-actions";
import { confirmCopied } from "@/lib/copied-chip";
import { Kbd } from "../ui/Kbd";

// Ctrl/Cmd+K palette. Three result buckets:
//   1. Files — flat list of agent root (respects .gitignore, capped 5000).
//      Scope: active tab's agent if any, else first unlocked agent.
//      Selecting opens the file in FileDrawer.
//   2. Sessions — current open tabs. Enter switches to tab.
//   3. Actions — spawn new session per unlocked agent + close active tab.
//
// Fuzzy matching is substring-based with startsWith/prefix boosts. Heavier
// fuzzy libs (fuse.js, cmdk) would buy little vs 5000 paths and add bundle.

interface Props {
  open: boolean;
  onClose: () => void;
  onOpenFile: (agentId: string, path: string) => void;
  onOpenShortcuts?: () => void;
  onOpenSettings?: () => void;
  onOpenDiagnostics?: () => void;
  onToggleTheme?: () => void;
}

type Item =
  | { kind: "file"; agentId: string; path: string; key: string; label: string; subtitle: string }
  | { kind: "session"; tabId: string; key: string; label: string; subtitle: string }
  | { kind: "action-spawn"; agentId: string; key: string; label: string; subtitle: string }
  | { kind: "action-close"; tabId: string; key: string; label: string; subtitle: string }
  | { kind: "action-shortcuts"; key: string; label: string; subtitle: string }
  | { kind: "action-settings"; key: string; label: string; subtitle: string }
  | { kind: "action-diagnostics"; key: string; label: string; subtitle: string }
  | { kind: "action-theme"; key: string; label: string; subtitle: string }
  | { kind: "action-report"; key: string; label: string; subtitle: string }
  | { kind: "action-restart"; tabId: string; agentId: string; label: string; subtitle: string; key: string }
  | { kind: "action-open-agent-config"; key: string; label: string; subtitle: string }
  | { kind: "action-copy-session-id"; sessionId: string; key: string; label: string; subtitle: string }
  | { kind: "action-clear-attachments"; key: string; label: string; subtitle: string }
  | { kind: "action-reload-agents"; key: string; label: string; subtitle: string }
  // B691: the profiler window
  | { kind: "action-open-profiler"; key: string; label: string; subtitle: string }
  | { kind: "action-distinct-colours"; key: string; label: string; subtitle: string }
  // B72: the pane actions that left the ⋯ menu (the export stayed there too).
  | { kind: "action-pane"; op: PaneOp; sessionId: string; key: string; label: string; subtitle: string };

type PaneOp = "export" | "copy" | "jump-prev" | "jump-next";

/** B897: an open session by its project and its own title, as its pane names it ("notes · notes" said nothing). */
const tabName = (t: Tab): string => (t.sessionTitle && t.sessionTitle !== t.label ? `${t.label} · ${t.sessionTitle}` : t.label);

export function basename(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? path : path.slice(idx + 1);
}

export function scoreMatch(haystack: string, needle: string): number {
  if (!needle) return 1;
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase();
  if (!h.includes(n)) return 0;
  // Rank boosts:
  //   startsWith on basename       → 100
  //   startsWith on full path      → 60
  //   contains in basename         → 40
  //   contains anywhere            → 20
  //   closer to start              → small bonus (max 10)
  const base = basename(h);
  let score = 0;
  if (base.startsWith(n)) score += 100;
  else if (h.startsWith(n)) score += 60;
  else if (base.includes(n)) score += 40;
  else score += 20;
  const idx = h.indexOf(n);
  score += Math.max(0, 10 - idx / 10);
  return score;
}

/** R52: a subtitle that is a path (a working dir, a file) is data and keeps the mono face; a
 *  sentence that describes an action is body text. A path has a separator and no spaced prose
 *  separators (" · ", " — "). */
export function subtitleIsPath(subtitle: string): boolean {
  return /[\\/]/.test(subtitle) && !/\s[·—]\s/.test(subtitle) && !/\s\w+\s\w+\s/.test(subtitle);
}

export function CommandPalette({
  open,
  onClose,
  onOpenFile,
  onOpenShortcuts,
  onOpenSettings,
  onOpenDiagnostics,
  onToggleTheme,
}: Props) {
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [files, setFiles] = useState<string[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [errorFiles, setErrorFiles] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const agents = useAgentsStore((s) => s.agents);
  const { tabs, activeTabId, openTab, landOn } = useTabsStore();
  // s836 point 20: attachments are per-pane; the palette acts on the ACTIVE pane's composer.
  const attachmentsByTab = useAttachmentsStore((s) => s.byTab);
  const attachments = (activeTabId ? attachmentsByTab[activeTabId] : undefined) ?? NO_ATTACHMENTS;
  const clearAttachments = useAttachmentsStore((s) => s.clear);

  const activeTab = tabs.find((t) => t.tabId === activeTabId);
  const scopedAgentId =
    activeTab?.agentId ?? agents.find((a) => !a.locked)?.id ?? null;

  // Reset + focus when opening. Load files once per palette-open so we see
  // the freshest file listing (cheap: Rust walker + sort, ~ms on typical
  // agent roots).
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setHighlight(0);
    setErrorFiles(null);
    if (scopedAgentId) {
      setLoadingFiles(true);
      listFiles(scopedAgentId)
        // Tolerant reader: `list_files` is typed `string[]` but can be null at runtime (a command
        // error / an agent with no files); `for (const path of files)` below then threw and
        // ErrorBoundary'd the whole palette (s603). Default null → [].
        .then((paths) => setFiles(paths ?? []))
        .catch((err) => setErrorFiles(err instanceof Error ? err.message : String(err)))
        .finally(() => setLoadingFiles(false));
    } else {
      setFiles([]);
    }
    // Focus slightly after mount so the input exists.
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [open, scopedAgentId]);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    if (scopedAgentId) {
      for (const path of files) {
        const s = scoreMatch(path, query);
        if (s <= 0 && query) continue;
        out.push({
          kind: "file",
          agentId: scopedAgentId,
          path,
          key: `file:${scopedAgentId}:${path}`,
          label: basename(path),
          subtitle: path,
        });
      }
      // Sort files by match score when there's a query, else by path (already
      // Rust-sorted — keep stable).
      if (query) {
        out.sort((a, b) => scoreMatch(b.subtitle, query) - scoreMatch(a.subtitle, query));
      }
      // Cap file results so the list stays navigable. 80 is enough to catch
      // likely candidates while keeping the keyboard loop snappy.
      if (out.length > 80) out.length = 80;
    }
    // Sessions
    for (const t of tabs) {
      if (query && !scoreMatch(`${t.agentId} ${t.label} ${t.sessionTitle ?? ""}`, query)) continue;
      out.push({
        kind: "session",
        tabId: t.tabId,
        key: `session:${t.tabId}`,
        label: tabName(t),
        subtitle: [t.minimized ? "minimized" : "open pane", t.status !== "ready" && t.status, t.tabId === activeTabId && "active"].filter(Boolean).join(" · "),
      });
    }
    // Actions: spawn per unlocked agent
    for (const a of agents) {
      if (a.locked) continue;
      const label = `New session — ${a.label}`;
      if (query && !scoreMatch(aliasFor("new-session", `new session ${a.id} ${a.label}`), query)) continue;
      out.push({
        kind: "action-spawn",
        agentId: a.id,
        key: `spawn:${a.id}`,
        label,
        subtitle: a.working_dir,
      });
    }
    // Close active
    if (activeTab) {
      const label = `Close active tab (${tabName(activeTab)})`;
      if (!query || scoreMatch(aliasFor("close-tab", "close active tab"), query)) {
        out.push({
          kind: "action-close",
          tabId: activeTab.tabId,
          key: `close:${activeTab.tabId}`,
          label,
          subtitle: "Close the active pane",
        });
      }
    }
    // Shortcuts help
    if (onOpenShortcuts) {
      if (!query || scoreMatch(aliasFor("shortcuts", "shortcuts help keyboard"), query)) {
        out.push({
          kind: "action-shortcuts",
          key: "shortcuts:help",
          label: "Show keyboard shortcuts",
          subtitle: "Every keyboard shortcut",
        });
      }
    }
    // Settings (Phase 4B hook management)
    if (onOpenSettings) {
      if (!query || scoreMatch(aliasFor("settings", "settings preferences hook permission"), query)) {
        out.push({
          kind: "action-settings",
          key: "settings:open",
          label: "Open settings",
          subtitle: "Attention, appearance, new sessions, tool approval, updates",
        });
      }
    }
    // Runtime diagnostics (Hermes addendum Slice 5)
    if (onOpenDiagnostics) {
      if (!query || scoreMatch(aliasFor("diagnostics:open", "runtime diagnostics claude binary version spawn debug"), query)) {
        out.push({
          kind: "action-diagnostics",
          key: "diagnostics:open",
          label: "Runtime diagnostics",
          subtitle: "Claude Code binary, version, config, projects — why isn't it working?",
        });
      }
    }
    // Theme toggle (Phase 4F polish — user doesn't need to hunt for the Sun icon)
    if (onToggleTheme) {
      if (!query || scoreMatch(aliasFor("theme", "theme toggle dark light"), query)) {
        out.push({
          kind: "action-theme",
          key: "theme:toggle",
          label: "Toggle theme (light/dark)",
          subtitle: "Applied immediately and remembered",
        });
      }
    }
    // R47: the report is reachable from the palette too - with the sidebar collapsed its flag button
    // is in the top bar, and the palette is where a keyboard user looks.
    if (!query || scoreMatch(aliasFor("report", "feedback idea report problem bug issue flag screenshot"), query)) {
      out.push({
        kind: "action-report",
        key: "report:open",
        label: "Feedback",
        subtitle: "Your words + a screenshot + the active pane's session details, saved as a file",
      });
    }
    // Restart active session — kill PTY + respawn with same overrides. Polish noted
    // in KNOWN_ISSUES.md as "Command palette actions — search sessions + files only".
    if (activeTab && activeTab.session) {
      if (!query || scoreMatch(aliasFor("restart-session", `restart session ${activeTab.label}`), query)) {
        out.push({
          kind: "action-restart",
          tabId: activeTab.tabId,
          agentId: activeTab.agentId,
          label: `Restart session — ${activeTab.label}`,
          subtitle: "Ends this session's process and starts it again with the same choices",
          key: `restart:${activeTab.tabId}`,
        });
      }
    }
    // Open agent config — session 106 KNOWN_ISSUES "Command palette is missing open-agent-config".
    // Opens agents-config.yaml in the OS default editor (cross-platform).
    if (!query || scoreMatch(aliasFor("agent-config", "open agent config yaml settings"), query)) {
      out.push({
        kind: "action-open-agent-config",
        key: "open-agent-config",
        label: "Open the project list (agents-config.yaml)",
        subtitle: "agents-config.yaml — OS default editor",
      });
    }
    // Session 185: copy the active session UUID — handy for resume and debug logs.
    if (activeTab?.session?.session_id) {
      if (!query || scoreMatch(aliasFor("copy-session-id", "copy session id uuid"), query)) {
        const sid = activeTab.session.session_id;
        out.push({
          kind: "action-copy-session-id",
          sessionId: sid,
          key: `copy-sid:${sid}`,
          label: `Copy session ID — ${activeTab.agentId}`,
          subtitle: sid,
        });
      }
    }
    // B72 (owner 2026-10-06): the active pane's conversation actions. They left the pane's ⋯ menu
    // (too much noise there), and are found here by name; the jumps also have Alt+↑ / Alt+↓.
    if (activeTab?.session?.session_id) {
      const sid = activeTab.session.session_id;
      const paneActions: { op: PaneOp; words: string; label: string; subtitle: string }[] = [
        { op: "export", words: "export conversation markdown md download save", label: "Export conversation (.md)", subtitle: "A Markdown file of the whole conversation" },
        { op: "copy", words: "copy conversation markdown clipboard", label: "Copy conversation as Markdown", subtitle: "The whole conversation, to the clipboard" },
        { op: "jump-prev", words: "previous message jump up go to", label: "Previous message", subtitle: "Scroll to your previous message" },
        { op: "jump-next", words: "next message jump down go to", label: "Next message", subtitle: "Scroll to your next message" },
      ];
      for (const a of paneActions) {
        if (query && !scoreMatch(aliasFor(`pane-${a.op}`, a.words), query)) continue;
        out.push({
          kind: "action-pane",
          op: a.op,
          sessionId: sid,
          key: `pane:${a.op}:${sid}`,
          label: `${a.label} — ${activeTab.label}`,
          subtitle: a.subtitle,
        });
      }
    }
    // Session 185: clear the attachments queue — for when the user has collected files by
    // drag & drop and wants a reset without pasting them into the session.
    if (attachments.length > 0) {
      if (!query || scoreMatch(aliasFor("clear-attachments", "clear attachments"), query)) {
        out.push({
          kind: "action-clear-attachments",
          key: "clear-attachments",
          label: `Clear attachments queue (${attachments.length})`,
          subtitle: attachments.length === 1
            ? "1 file to discard"
            : `${attachments.length} files to discard`,
        });
      }
    }
    // Session 185, round 3 G10: hot-reload the agents config without restarting the launcher.
    // Triggers agentsStore.refresh() and dispatches the event that makes AgentExtended re-read.
    if (!query || scoreMatch(aliasFor("reload-agents", "reload refresh agents config"), query)) {
      out.push({
        kind: "action-reload-agents",
        key: "reload-agents",
        label: "Reload the project list",
        subtitle: "Re-reads agents-config.yaml without a restart",
      });
    }
    // B691 (his request 28.11): the profiler, in its own window
    if (!query || scoreMatch("profiler performance cpu memory ram lag slow", query)) {
      out.push({
        kind: "action-open-profiler",
        key: "open-profiler",
        label: "Open the profiler",
        subtitle: "Processes, IPC, the main thread and memory, with what looks wrong marked",
      });
    }
    // B230 (owner 2026-10-18): every project a different colour in one go.
    if (!query || scoreMatch("colour color colours colors every project own distinct", query)) {
      out.push({
        kind: "action-distinct-colours",
        key: "distinct-colours",
        label: "Give every project its own colour",
        subtitle: "Writes a different colour into each project's .mizar.json; one already set there stays",
      });
    }
    return out;
  }, [files, query, tabs, activeTab, activeTabId, agents, scopedAgentId, onToggleTheme, onOpenDiagnostics, onOpenSettings, onOpenShortcuts, attachments]);

  // Clamp highlight when the filtered list shrinks.
  useEffect(() => {
    if (highlight >= items.length) setHighlight(Math.max(0, items.length - 1));
  }, [items, highlight]);

  // Global keyboard handling while open.
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setHighlight((h) => Math.min(items.length - 1, h + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setHighlight((h) => Math.max(0, h - 1));
      } else if (e.key === "Enter") {
        e.preventDefault();
        const pick = items[highlight];
        if (pick) void execute(pick);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, items, highlight]);

  // Keep highlighted row in view.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${highlight}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  const execute = async (item: Item) => {
    switch (item.kind) {
      case "file":
        onOpenFile(item.agentId, item.path);
        break;
      case "session":
        // B183 (1): a palette jump lands with the landing light
        landOn(item.tabId);
        break;
      case "action-spawn": {
        const agent = agents.find((a) => a.id === item.agentId);
        if (!agent) break;
        try {
          await openTab(agent.id, agent.label);
        } catch (err) {
          console.warn("openTab failed", err);
        }
        break;
      }
      case "action-close":
        // T1368 F5: user-facing close → confirm when busy / queued (programmatic
        // closes like action-restart below stay on raw closeTab).
        closeTabWithConfirm(item.tabId);
        break;
      case "action-shortcuts":
        onOpenShortcuts?.();
        break;
      case "action-settings":
        onOpenSettings?.();
        break;
      case "action-diagnostics":
        onOpenDiagnostics?.();
        break;
      case "action-theme":
        onToggleTheme?.();
        break;
      case "action-report":
        openReportForCurrentPane();
        break;
      case "action-restart": {
        const agent = agents.find((a) => a.id === item.agentId);
        const tab = tabs.find((t) => t.tabId === item.tabId);
        if (!agent || !tab) break;
        try {
          // Respawn keeping the overrides (permission, effort, model, view) and (B837) the unsent words.
          await reopenTab({ ...tab, agentId: agent.id, label: agent.label }, tab.overrides, { title: false });
        } catch (err) {
          console.warn("restart session failed", err);
        }
        break;
      }
      case "action-open-agent-config":
        try {
          await openAgentConfig();
        } catch (err) {
          console.warn("open agent config failed", err);
        }
        break;
      case "action-pane":
        if (item.op === "export") exportConversation(item.sessionId, "download");
        else if (item.op === "copy") exportConversation(item.sessionId, "copy");
        else jumpUserMessage(item.sessionId, item.op === "jump-prev" ? "prev" : "next");
        break;
      case "action-copy-session-id":
        try {
          await navigator.clipboard.writeText(item.sessionId);
          confirmCopied(item.sessionId); // B183 (12): the palette closed; its pane says "Copied"
        } catch (err) {
          console.warn("copy session id failed", err);
        }
        break;
      case "action-clear-attachments":
        if (activeTabId) clearAttachments(activeTabId);
        break;
      case "action-reload-agents":
        // Round 3 G10: hot-reload the agents config. Refresh the store, then broadcast the event.
        void useAgentsStore.getState().refresh().then(() => {
          window.dispatchEvent(new CustomEvent("lc-agents-reloaded"));
          console.info("[agents] reloaded - config changes visible immediately");
        });
        break;
      case "action-open-profiler":
        void openProfilerWindow().catch((e) => console.warn("profiler window:", e));
        break;
      case "action-distinct-colours":
        void giveEveryProjectItsOwnColour().then((failed) => {
          if (failed.length) console.warn("[colours] kept on this machine, the project file was not written:", failed);
        });
        break;
    }
    onClose();
  };

  // R12: modal layer - focus moves in, Tab stays in, focus returns on close; counted by anyDialogOpen.
  const layerRef = useRef<HTMLDivElement | null>(null);
  useModalLayer(layerRef, open);
  if (!open) return null;
  return (
    <div
      className="lc-scrim"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="lc-dialog" ref={layerRef} role="dialog" aria-modal="true" aria-label="Command palette" tabIndex={-1}>
        <div className="lc-dialog-head">
          {/* B236 (F20): one field - the well holds the icon, the text (inset from its edge) and Esc */}
          <div className="lc-palette-field">
            <SearchIcon size={14} />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setHighlight(0);
              }}
              placeholder={scopedAgentId ? `Search ${scopedAgentId} files, sessions, actions…` : "Search sessions, actions…"}
              className="lc-palette-input"
            />
            <Kbd keys="Esc" end />
          </div>
        </div>
        <div ref={listRef} className="lc-dialog-body lc-palette-list">
          {errorFiles && (
            <div className="lc-palette-note is-error">File error: {errorFiles}</div>
          )}
          {!loadingFiles && items.length === 0 && query && (
            <div className="lc-palette-empty">No results for "{query}"</div>
          )}
          {items.map((item, idx) => (
            <button
              key={item.key}
              data-idx={idx}
              onClick={() => void execute(item)}
              onMouseEnter={() => setHighlight(idx)}
              className={`lc-palette-row${idx === highlight ? " is-highlighted" : ""}`}
              title={item.subtitle ? `${item.label} - ${item.subtitle}` : item.label}
            >
              <ItemIcon item={item} />
              <span className="title">
                {item.label}
                {/* R52: a description is body text; a path or id stays mono (DESIGN: mono for data). */}
                {item.subtitle && (
                  <span className={`hint subtitle${subtitleIsPath(item.subtitle) ? " is-data" : ""}`}>{item.subtitle}</span>
                )}
              </span>
              {shortcutOf(item) ? <Kbd keys={shortcutOf(item)!} /> : <span />}
              <span className="hint kind">{itemKindLabel(item)}</span>
            </button>
          ))}
        </div>
        <footer className="lc-dialog-foot">
          <span><Kbd keys="↑↓" /> navigate</span>
          <span><Kbd keys="Enter" /> select</span>
          <span className="grow" />
          {/* B845: said here - a line over the rows pushed them down and up again as it went */}
          {loadingFiles && <span>Loading files…</span>}
          <span>{items.length} {items.length === 1 ? "result" : "results"}</span>
        </footer>
      </div>
    </div>
  );
}

/** B72: the pane actions' own shortcuts (the export's Ctrl+Shift+E is in global-shortcuts.ts and
 *  runs this same export, B264 O8). */
const PANE_SHORTCUT: Partial<Record<PaneOp, string>> = {
  export: "Mod+Shift+E",
  "jump-prev": "Alt+↑",
  "jump-next": "Alt+↓",
};

function shortcutOf(item: Item): string | undefined {
  return item.kind === "action-pane" ? PANE_SHORTCUT[item.op] : PALETTE_SHORTCUT[item.kind];
}

/** Audit M4 (s850): a row's shortcut is a right-aligned Kbd, not text inside its subtitle. */
const PALETTE_SHORTCUT: Partial<Record<Item["kind"], string>> = {
  "action-close": "Mod+W",
  "action-shortcuts": "?",
  "action-settings": "Mod+,",
  "action-reload-agents": "Mod+Shift+R",
  "action-open-profiler": "Mod+Alt+P",
};

function ItemIcon({ item }: { item: Item }) {
  switch (item.kind) {
    case "file":
      return <FileText size={13} />;
    case "session":
      return <TerminalSquare size={13} />;
    case "action-spawn":
      return <Plus size={13} />;
    case "action-close":
      return <XIcon size={13} />;
    case "action-shortcuts":
      return <ListPlus size={13} />;
    case "action-settings":
      return <SettingsIcon size={13} />;
    case "action-diagnostics":
      return <Activity size={13} />;
    case "action-theme":
      return <SunMoon size={13} />;
    case "action-report":
      return <Flag size={13} />;
    case "action-restart":
      return <RotateCcw size={13} />;
    case "action-open-agent-config":
      return <ListTree size={13} />;
    case "action-copy-session-id":
      return <Hash size={13} />;
    case "action-pane": {
      const Icon = { export: Download, copy: Copy, "jump-prev": ArrowUpToLine, "jump-next": ArrowDownToLine }[item.op];
      return <Icon size={13} />;
    }
    case "action-clear-attachments":
      return <Paperclip size={13} />;
    case "action-reload-agents":
      return <RotateCcw size={13} />;
    case "action-open-profiler":
      return <Activity size={13} />;
    case "action-distinct-colours":
      return <Palette size={13} />;
  }
}

function itemKindLabel(item: Item): string {
  switch (item.kind) {
    case "file":
      return "file";
    case "session":
      return "session";
    case "action-spawn":
      return "new";
    case "action-close":
      return "close";
    case "action-shortcuts":
      return "help";
    case "action-settings":
      return "settings";
    case "action-diagnostics":
      return "diagnostics";
    case "action-theme":
      return "theme";
    case "action-report":
      return "report";
    case "action-restart":
      return "restart";
    case "action-open-agent-config":
      return "config";
    case "action-copy-session-id":
      return "copy";
    case "action-pane":
      return "pane";
    case "action-clear-attachments":
      return "attach";
    case "action-reload-agents":
      return "reload";
    case "action-open-profiler":
      return "profiler";
    case "action-distinct-colours":
      return "colours";
  }
}
