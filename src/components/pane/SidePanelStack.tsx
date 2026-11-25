import { memo, useMemo, useState } from "react";
import { MOTION_MOVE_MS } from "@/lib/motion";
import { usePresence } from "@/lib/use-presence";
import { ChevronDown, Plus, X } from "lucide-react";
import { useTabsStore } from "@/stores/tabsStore";
import { useConversationStyleStore } from "@/stores/conversationStyleStore";
import { SIDE_PANEL_KINDS, type Tab, type SidePanelKind } from "@/stores/tabsStore";
import { FilesWidget } from "../widgets/FilesWidget";
import { RepoWidget, repoExpandKey } from "../widgets/RepoWidget";
import { ContextPanel } from "../observability/ContextPanel";

interface Props {
  tab: Tab;
  /** T1843 H6: a narrow pane shows the stack OVER the conversation, with a scrim that closes it. */
  overlay?: boolean;
  /** Closes the whole stack (the scrim click and Esc in overlay mode). */
  onDismiss?: () => void;
  /** B103 (3): the pane's side-panel switch. The stack stays mounted while it slides out. */
  open?: boolean;
}

/**
 * T302a: side panel stack — vertical stack of widgets next to pane body: Files, Repo, Context.
 */
function SidePanelStackImpl({ tab, overlay = false, onDismiss, open = true }: Props) {
  const removePanel = useTabsStore((s) => s.removeSidePanel);
  const addPanel = useTabsStore((s) => s.addSidePanel);
  // B264: a panel kind that no longer exists (a layout from an older build) is dropped quietly.
  const livePanels = useMemo(
    () => (tab.sidePanels ?? []).filter((p) => SIDE_PANEL_KINDS.includes(p.kind)).sort((a, b) => a.order - b.order),
    [tab.sidePanels],
  );
  // B103 (3): open and close smoothly - the stack slides in, and on close it keeps the panels it
  // last showed for the length of its exit (usePresence), then unmounts.
  const isOpen = open && livePanels.length > 0;
  const [lastShown, setLastShown] = useState(livePanels);
  if (isOpen && lastShown !== livePanels) setLastShown(livePanels);
  const { present, leaving } = usePresence(isOpen, MOTION_MOVE_MS);
  const panels = isOpen ? livePanels : lastShown;
  const sessionId = tab.session?.session_id;
  const hasContext = panels.some((p) => p.kind === "context");
  // B61: the repo view needs room for a diff - the stack is wider while it is open.
  const hasRepo = panels.some((p) => p.kind === "repo" || p.kind === "diff");
  // T1838 SPEC v2: the Context panel's Expand widens the stack to the pane's full width. B369: so
  // does the Repo panel's full-size view (its own flag, keyed as RepoWidget keys it).
  const contextWide = useConversationStyleStore((s) => Boolean(sessionId && s.contextExpanded[sessionId])) && hasContext;
  const repoWide = useConversationStyleStore((s) => Boolean(s.repoExpanded[repoExpandKey(tab)])) && hasRepo;
  const expanded = contextWide || repoWide;

  if (!present || panels.length === 0) return null;

  const widgetTitles: Record<SidePanelKind, string> = {
    files: "Files",
    diff: "Repo",
    repo: "Repo",
    context: "Context",
  };

  return (
    <>
    {overlay && (
      <div
        className={`lc-side-scrim${leaving ? " is-leaving" : ""}`}
        data-testid="side-stack-scrim"
        aria-hidden
        onClick={() => onDismiss?.()}
      />
    )}
    <div
      className={`lc-side-stack${overlay ? " is-overlay" : ""}${hasContext ? " has-context" : ""}${hasRepo ? " has-repo" : ""}${expanded ? " is-expanded" : ""}${leaving ? " is-leaving" : ""}`}
      data-testid="side-stack"
      data-leaving={leaving || undefined}
      inert={leaving || undefined}
      data-mode={overlay ? "overlay" : "column"}
      role={overlay ? "dialog" : undefined}
      aria-label={overlay ? "Side panel" : undefined}
      onKeyDown={overlay ? (e) => { if (e.key === "Escape") onDismiss?.(); } : undefined}
    >
      {panels.map((panel) => (
        <div key={panel.kind} className="lc-side-panel">
          <div className="lc-side-header">
            {/* s836 point 14 / F11 (s835): the `⌄` here was DECORATION - no handler, no pointer
                cursor, and it looked exactly like a kind-picker next to the title. It is a real
                control now: it cycles this panel to the next kind, which is what it looked like
                it did. B236 (F25): one header pattern for every side panel - the title is drawn as
                the artifacts panel's current tab (sentence case, 40 px row), its ⌄ inside it; it
                was an uppercase eyebrow with a separate ⌄ button. */}
            <button
              type="button"
              className="lc-art-tab lc-side-switch"
              aria-current="true"
              data-testid="side-panel-cycle"
              title={`Switch this panel to ${widgetTitles[nextPanelKind(panel.kind)]}`}
              aria-label={`${widgetTitles[panel.kind]} - switch this panel to ${widgetTitles[nextPanelKind(panel.kind)]}`}
              onClick={() => {
                removePanel(tab.tabId, panel.kind);
                addPanel(tab.tabId, { kind: nextPanelKind(panel.kind), order: panel.order });
              }}
            >
              <span className="lc-side-title">{widgetTitles[panel.kind]}</span>
              <ChevronDown size={12} aria-hidden />
            </button>
            <span className="lc-side-fill" />
            <button
              type="button"
              className="lc-icon-btn is-sm"
              aria-label="Add panel below"
              onClick={() => addPanelByKind(panel.kind, panels.length, addPanel, tab.tabId)}
              title="Add panel below"
            >
              <Plus size={14} aria-hidden />
            </button>
            {/* s836 point 14 / F14 (s835, cost the auditor a session): two different buttons
                carried `title="Close"`, and the first one a `[title='Close']` selector hits is the
                one that kills the app. Each says WHAT it closes now. */}
            <button
              type="button"
              className="lc-icon-btn is-sm"
              data-testid="side-panel-close"
              aria-label="Close panel"
              onClick={() => removePanel(tab.tabId, panel.kind)}
              title="Close panel"
            >
              <X size={14} aria-hidden />
            </button>
          </div>
          {panel.kind === "files" && <FilesWidget tab={tab} />}
          {(panel.kind === "repo" || panel.kind === "diff") && <RepoWidget tab={tab} />}
          {panel.kind === "context" && (
            <ContextPanel
              sessionId={tab.session?.session_id}
              repoWide={repoWide}
              onCollapseStack={() => useConversationStyleStore.getState().setRepoExpanded(repoExpandKey(tab), false)}
            />
          )}
        </div>
      ))}
    </div>
    </>
  );
}

// Cycle Files → Repo → Files (B72: the Trace panel is gone; B264: Terminal, Reader, Subagents). s545: a
// kind missing here made indexOf return -1, so (-1+1)%len = 0 → the + button
// silently added another "files" panel instead of cycling. Pure + exported for unit test.
// s836 point 11: `rawterm` is gone from the side-panel stack - the raw terminal docks as its
// own grid tile now (TerminalTile), which is the only form of docking.
// B61: "repo" took the old whole-tree "diff" panel's place (one view of the changes, read on demand
// instead of every 10 s).
const PANEL_CYCLE: SidePanelKind[] = ["files", "repo"];
export function nextPanelKind(current: SidePanelKind): SidePanelKind {
  // B61: a stored "diff" panel IS the repo view now, so it moves on from where "repo" stands.
  const idx = PANEL_CYCLE.indexOf(current === "diff" ? "repo" : current);
  // Unknown/未-listed kind (idx === -1) → start the cycle at the first kind rather than mis-wrapping.
  return PANEL_CYCLE[idx === -1 ? 0 : (idx + 1) % PANEL_CYCLE.length]!;
}

function addPanelByKind(
  current: SidePanelKind,
  nextOrder: number,
  addPanel: (tabId: string, panel: { kind: SidePanelKind; order: number }) => void,
  tabId: string,
) {
  addPanel(tabId, { kind: nextPanelKind(current), order: nextOrder });
}

// B406: off the pane shell's clock ticks (PaneShell hands it a stable onDismiss).
export const SidePanelStack = memo(SidePanelStackImpl);
