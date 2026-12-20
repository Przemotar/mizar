// B158 (owner 2026-10-13, his look at artifacts-panel.html): the session's artifacts and its file
// previews, in a panel INSIDE the pane (the Claude app's split view). Tabs Artifacts · Files · Plan.
//  - Artifacts: a header switcher (Created or edited / Referenced, newest first) with Open on
//    claude.ai, Open in browser, Refresh and Copy link; the preview is the LOCAL page the session
//    wrote, in a sandboxed iframe (claude.ai cannot be framed); ⤢ fills the grid area, Esc returns.
//    B872: below them the artifacts of the project's earlier sessions; a session with none of its own
//    shows that list in place of the preview until one is picked.
//  - Files: a file or image link from the conversation previews here, not over the whole window.
//  - Plan: the newest plan the session presented.
// Where it stands (right / below / its own column) is the pane ⋯ menu's choice, remembered per
// session. Nothing opens by itself when an artifact is published - the count in the menu grows.

import { memo, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { Check, ChevronDown, Copy, ExternalLink, Maximize2, Minimize2, RefreshCw, SquareArrowOutUpRight, X } from "lucide-react";
import type { Tab } from "@/stores/tabsStore";
import {
  useArtifactsStore,
  CLOSED_PANEL,
  NO_ENTRIES,
  placementKey,
  type PanelTab,
} from "@/stores/artifactsStore";
import { artifactAge, groupArtifacts, type ArtifactEntry } from "@/lib/artifacts";
import { copyToClipboard } from "@/lib/copy-to-clipboard";
import { confirmCopied } from "@/lib/copied-chip";
import { openInDefaultApp, openUrl } from "@/lib/tauri";
import { Markdown } from "../claude/Markdown";
import { useSlowNow } from "@/lib/use-slow-now";

const FileDrawer = lazy(() => import("@/components/files/FileDrawer").then((m) => ({ default: m.FileDrawer })));

/** The local page's address for the sandboxed iframe. The backend admits it only when this
 *  session's transcript names it as an Artifact file and its canonical path is an .html page; the
 *  frame then loads it from the app's own `lcpreview` scheme by an opaque token. */
function usePreviewSrc(path: string | null, workingDir: string | null, sessionId: string | null, sourceSession: string | null, nonce: number) {
  const [state, setState] = useState<{ src: string | null; abs: string | null; error: string | null }>({ src: null, abs: null, error: null });
  useEffect(() => {
    let alive = true;
    setState({ src: null, abs: null, error: null });
    if (!path || !workingDir || !sessionId) return;
    invoke<{ token: string; path: string }>("allow_artifact_preview", { path, workingDir, sessionId, sourceSession })
      .then((grant) => {
        if (!alive) return;
        const src = convertFileSrc(grant.token, "lcpreview");
        setState({ src: nonce ? `${src}${src.includes("?") ? "&" : "?"}r=${nonce}` : src, abs: grant.path, error: null });
      })
      .catch((e: unknown) => alive && setState({ src: null, abs: null, error: String(e) }));
    return () => {
      alive = false;
    };
  }, [path, workingDir, sessionId, sourceSession, nonce]);
  return state;
}

function ArtifactsPanelImpl({ tab }: { tab: Tab }) {
  const sid = tab.session?.session_id ?? null;
  const wd = tab.session?.working_dir ?? null;
  const panel = useArtifactsStore((s) => s.panelByTab[tab.tabId] ?? CLOSED_PANEL);
  const placement = useArtifactsStore((s) => s.placementBySession[placementKey(tab.tabId, sid)] ?? "right");
  const data = useArtifactsStore((s) => (sid ? s.bySession[sid] : undefined));
  const entries = data?.entries ?? NO_ENTRIES;
  const store = useArtifactsStore.getState;

  // B872: the project's earlier sessions, each time the list is opened (read once, then cached)
  const listOpen = panel.open && panel.tab === "artifacts";
  useEffect(() => {
    if (listOpen && sid && wd) void useArtifactsStore.getState().loadEarlier(sid, wd);
  }, [listOpen, sid, wd]);

  // Review finding 6: the admitted pages are dropped when the panel closes or the session ends.
  useEffect(() => {
    if (!panel.open || !sid) return;
    return () => {
      void invoke("release_artifact_previews", { sessionId: sid }).catch(() => {});
    };
  }, [panel.open, sid]);

  // ⤢ fills the grid area; Esc returns to the session.
  useEffect(() => {
    if (!panel.filled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      store().setFilled(tab.tabId, false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [panel.filled, tab.tabId, store]);

  // the grid's box, for the filled panel
  const [gridBox, setGridBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    if (!panel.filled) return;
    const measure = () => {
      const g = document.querySelector(".lc-grid")?.getBoundingClientRect();
      if (g) setGridBox({ left: g.left, top: g.top, width: g.width, height: g.height });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [panel.filled]);

  if (!panel.open) return null;

  const tabs: { id: PanelTab; label: string; count?: number }[] = [
    { id: "artifacts", label: "Artifacts", count: entries.length },
    { id: "files", label: "Files", count: panel.files.length },
    // B236 (F25): every tab carries its count - Plan's is the plan presented (0 or 1), as its
    // siblings count their entries (dropping the counts would drop information)
    { id: "plan", label: "Plan", count: data?.plan ? 1 : 0 },
  ];

  const body = (
    <section
      className={`lc-art-panel${panel.filled ? " is-filled" : ""}`}
      data-testid="artifacts-panel"
      data-placement={placement}
      data-filled={panel.filled ? "1" : undefined}
      aria-label="Artifacts and files"
      style={panel.filled && gridBox ? { position: "fixed", left: gridBox.left + 6, top: gridBox.top + 6, width: gridBox.width - 12, height: gridBox.height - 12 } : undefined}
    >
      <div className="lc-art-tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={panel.tab === t.id}
            className="lc-art-tab"
            data-testid={`art-tab-${t.id}`}
            onClick={() => store().setTab(tab.tabId, t.id)}
          >
            {t.label}
            {t.count !== undefined && <span className="lc-art-count">{t.count}</span>}
          </button>
        ))}
        <span className="lc-art-tabs-fill" />
        <button
          type="button"
          className="lc-icon-btn is-sm"
          data-testid="art-fill"
          title={panel.filled ? "Back to the session (Esc)" : "Fill the grid (Esc returns)"}
          aria-label={panel.filled ? "Back to the session" : "Fill the grid"}
          onClick={() => store().setFilled(tab.tabId, !panel.filled)}
        >
          {panel.filled ? <Minimize2 size={14} aria-hidden /> : <Maximize2 size={14} aria-hidden />}
        </button>
        <button type="button" className="lc-icon-btn is-sm" data-testid="art-close" title="Close the panel" aria-label="Close the panel" onClick={() => store().closePanel(tab.tabId)}>
          <X size={14} aria-hidden />
        </button>
      </div>
      {panel.tab === "artifacts" && (
        <ArtifactView
          tab={tab}
          entries={entries}
          selectedUrl={panel.selectedUrl}
          workingDir={wd}
          sessionId={sid}
          onRefresh={() => {
            if (!sid || !wd) return;
            void store().load(sid, wd);
            void store().loadEarlier(sid, wd);
          }}
        />
      )}
      {panel.tab === "files" && <FilesView tab={tab} />}
      {panel.tab === "plan" && <PlanView plan={data?.plan ?? null} planAt={data?.planAt ?? null} />}
    </section>
  );
  return panel.filled ? createPortal(body, document.body) : body;
}

function ArtifactView({
  tab,
  entries,
  selectedUrl,
  workingDir,
  sessionId,
  onRefresh,
}: {
  tab: Tab;
  entries: ArtifactEntry[];
  selectedUrl: string | null;
  workingDir: string | null;
  sessionId: string | null;
  onRefresh: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [nonce, setNonce] = useState(0);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const earlierState = useArtifactsStore((s) => (sessionId ? s.earlierBySession[sessionId] : undefined));
  const earlier = useMemo(() => {
    const own = new Set(entries.map((e) => e.url));
    return (earlierState?.entries ?? NO_ENTRIES).filter((e) => !own.has(e.url));
  }, [entries, earlierState]);
  const chosen = entries.find((e) => e.url === selectedUrl) ?? earlier.find((e) => e.url === selectedUrl);
  const current = chosen ?? entries[0] ?? null;
  const preview = usePreviewSrc(current?.localPath ?? null, workingDir, sessionId, current?.fromSession ?? null, nonce);
  const groups = groupArtifacts(entries);
  const now = useSlowNow(); // B406 review: its own clock now that the pane is memoized

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menuOpen]);

  const row = (e: ArtifactEntry) => (
    <button
      key={e.url}
      type="button"
      role={current ? "menuitemradio" : undefined}
      aria-checked={current ? e.url === current.url : undefined}
      className="lc-art-menu-row"
      data-testid="art-switch-row"
      onClick={() => {
        useArtifactsStore.getState().select(tab.tabId, e.url);
        setMenuOpen(false);
      }}
      title={`${e.title}\n${e.url}`}
    >
      <span className="lc-art-glyph" aria-hidden>{e.group === "created" ? "▣" : "◇"}</span>
      <span className="lc-art-menu-title">{e.title}</span>
      {e.fromSession && <span className="lc-art-meta">{artifactAge(e.at, now)}</span>}
      {e.url === current?.url && <Check size={13} aria-hidden className="lc-art-check" />}
    </button>
  );

  const earlierNote = earlierState?.error
    ? `The earlier sessions could not be read: ${earlierState.error}`
    : !earlierState || (earlierState.loading && earlier.length === 0)
      ? "Looking through this project's earlier sessions…"
      : null;
  const earlierGroup = earlier.length > 0 && (
    <>
      <div className="lc-art-menu-group">Earlier sessions · {earlier.length}</div>
      {earlier.map(row)}
    </>
  );

  if (!current) {
    return (
      <div className="lc-art-body" data-testid="art-empty">
        <div className="lc-art-empty" role="status">
          {earlierNote ??
            (earlier.length > 0
              ? "None in this session yet. These are from this project's earlier sessions."
              : "No artifacts yet. When a session of this project publishes or reads one, it is listed here - nothing opens by itself.")}
        </div>
        <div style={{ padding: "0 8px 8px" }}>{earlierGroup}</div>
      </div>
    );
  }

  return (
    <>
      <div className="lc-art-head" ref={menuRef}>
        <button type="button" className="lc-art-switch" data-testid="art-switch" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)} title={current.url}>
          <span className="lc-art-switch-title">{current.title}</span>
          <ChevronDown size={12} aria-hidden />
        </button>
        <span className="lc-art-meta">page · {artifactAge(current.at, now) || "earlier"}</span>
        {menuOpen && (
          <div className="lc-art-menu" role="menu" data-testid="art-switch-menu">
            {groups.created.length > 0 && <div className="lc-art-menu-group">Created or edited · {groups.created.length}</div>}
            {groups.created.map(row)}
            {groups.referenced.length > 0 && <div className="lc-art-menu-group">Referenced · {groups.referenced.length}</div>}
            {groups.referenced.map(row)}
            {earlierGroup}
            {earlierNote && <div className="lc-art-empty" role="status">{earlierNote}</div>}
            <div className="lc-art-menu-sep" />
            <button type="button" role="menuitem" className="lc-art-menu-row" data-testid="art-open-claude" onClick={() => { setMenuOpen(false); void openUrl(current.url).catch(() => {}); }}>
              <ExternalLink size={13} aria-hidden /> Open on claude.ai
            </button>
            <button
              type="button"
              role="menuitem"
              className="lc-art-menu-row"
              data-testid="art-open-window"
              disabled={!preview.abs}
              title={preview.abs ? "The local page, in your default browser" : "No local page to open"}
              onClick={() => {
                setMenuOpen(false);
                if (preview.abs) void openInDefaultApp(preview.abs).catch(() => {});
              }}
            >
              <SquareArrowOutUpRight size={13} aria-hidden /> Open in browser
            </button>
            <button type="button" role="menuitem" className="lc-art-menu-row" data-testid="art-refresh" onClick={() => { setMenuOpen(false); onRefresh(); setNonce((n) => n + 1); }}>
              <RefreshCw size={13} aria-hidden /> Refresh
            </button>
            <button
              type="button"
              role="menuitem"
              className="lc-art-menu-row"
              data-testid="art-copy-link"
              onClick={() => {
                setMenuOpen(false);
                // B183 (12): the menu closes as it copies, so the pane's "Copied" chip confirms it.
                void copyToClipboard(current.url).then((ok) => {
                  if (ok) confirmCopied(sessionId ?? undefined);
                });
              }}
            >
              <Copy size={13} aria-hidden /> Copy link
            </button>
          </div>
        )}
      </div>
      <div className="lc-art-body">
        {current.localPath ? (
          preview.src ? (
            <iframe
              key={preview.src}
              className="lc-art-frame"
              data-testid="art-frame"
              title={current.title}
              src={preview.src}
              // no allow-same-origin: the page cannot reach the app, its storage or its IPC
              sandbox="allow-scripts allow-popups allow-forms"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="lc-art-empty" data-testid="art-preview-note">
              {preview.error ? `The local page cannot be shown: ${preview.error}` : "Loading the local page…"}
            </div>
          )
        ) : (
          <div className="lc-art-empty" data-testid="art-preview-note">
            No local copy of this page (it was {current.group === "created" ? "published without a page on disk" : "only read"}). Open it on claude.ai.
          </div>
        )}
      </div>
      <div className="lc-art-foot">
        <span>{current.localPath ? "local copy" : "no local copy"}</span>
        <button type="button" className="lc-art-link" onClick={() => void openUrl(current.url).catch(() => {})} title={current.url}>
          claude.ai ↗
        </button>
      </div>
    </>
  );
}

function FilesView({ tab }: { tab: Tab }) {
  const panel = useArtifactsStore((s) => s.panelByTab[tab.tabId] ?? CLOSED_PANEL);
  const file = panel.files.find((f) => f.path === panel.selectedFile) ?? panel.files[0] ?? null;
  if (!file) {
    return (
      <div className="lc-art-empty" data-testid="files-empty">
        A file or image path in this conversation opens here.
      </div>
    );
  }
  return (
    <>
      {panel.files.length > 1 && (
        <div className="lc-art-filelist" role="tablist" aria-label="Previewed files">
          {panel.files.map((f) => (
            <button
              key={f.path}
              type="button"
              role="tab"
              aria-selected={f.path === file.path}
              className="lc-art-filechip"
              title={f.path}
              onClick={() => useArtifactsStore.getState().selectFile(tab.tabId, f.path)}
            >
              {f.path.split(/[\\/]/).pop()}
            </button>
          ))}
        </div>
      )}
      <div className="lc-art-body lc-art-files" data-testid="files-preview">
        <Suspense fallback={<div className="lc-art-empty">Loading the preview…</div>}>
          <FileDrawer
            key={file.path}
            agentId={file.agentId}
            subPath={file.path}
            cwd={file.cwd}
            closeLabel="Close file"
            onClose={() => useArtifactsStore.getState().closeFile(tab.tabId, file.path)}
          />
        </Suspense>
      </div>
    </>
  );
}

function PlanView({ plan, planAt }: { plan: string | null; planAt: number | null }) {
  const now = useSlowNow();
  if (!plan) {
    return (
      <div className="lc-art-empty" data-testid="plan-empty">
        No plan in this session yet. When Claude presents one (plan mode), it shows here.
      </div>
    );
  }
  return (
    <div className="lc-art-body lc-art-plan" data-testid="plan-view">
      {planAt ? <div className="lc-art-meta">presented {artifactAge(planAt, now)}</div> : null}
      <Markdown>{plan}</Markdown>
    </div>
  );
}

// B406: off the pane shell's clock ticks; its store subscriptions still re-render it.
export const ArtifactsPanel = memo(ArtifactsPanelImpl);
