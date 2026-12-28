// B628 (T3 plan, his pick 2026-11-24: variant 2, Inbox; the picked mockup): the Open sessions
// list as an inbox - Came back to you (newest return first), N working (folded, the band on the
// fold), Seen, then Older than a day and settled folded at the end. B928 (D0096): the pinned ones on
// top, the X closes from the list. Settle floats on a row's hover, sits in its
// right-click menu and on its key (E); every row action shows a 5 s Undo (Ctrl+Z / Cmd+Z). D0033:
// only Settle, and a session no pane shows joins the groups by the same rules (sidebar-inbox.ts).

import { useEffect, useRef, useState, type ReactNode } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Bell, BellOff, Check, ChevronRight, Mail, SquareArrowOutUpRight } from "lucide-react";
import clsx from "clsx";
import { inkOn, tabInitials } from "@/lib/agent-initials";
import { arrangeInbox, asksHim, detachedAttention } from "@/lib/sidebar-inbox";
import { isMuted, useQuietRulesStore } from "@/lib/quiet-rules";
import { useAgentsStore } from "@/stores/agentsStore";
import type { AttentionState } from "@/lib/attention-state";
import { seenAt, useSeenVersionStore } from "@/stores/paneSignalStore";
import { UNDO_MS, useInboxStore, type InboxClose, type InboxFold, type InboxUndo } from "@/stores/inboxStore";
import { useTabsStore } from "@/stores/tabsStore";
import { formatShortcut } from "@/lib/platform-keys";
import { formatClock } from "@/lib/pane-signal";
import { canMarkUnread, focusSession, joinedSessions, SessionRowButton, type SessionRow } from "./SidebarSessions";
import { useDetachedSessionsStore } from "@/stores/detachedSessionsStore";
import { idleMsOf, type DetachedRow } from "@/lib/detached-rows";
import { closeFromList, closeRow, sessionOf, type Closable } from "@/lib/list-close";
import { muteKeyOf, paneSessionIds } from "@/lib/background-sessions";
import { closeTabWithConfirm } from "@/lib/close-guard";
import { usePinStore } from "@/stores/pinStore";
import { RowActions } from "./RowActions";
import { DetachedRowButton } from "./DetachedRow";
import "./session-inbox.css";

type Menu = { tabId: string; x: number; y: number };
/** One Inbox row: a pane's (`row`) or a session no pane shows (`d`); both group by the same rules. */
type Item = { key: string; attention?: AttentionState; seenAt: number; pinned: boolean; project: string; muted: boolean; idleMs: number | null; onScreen?: boolean; row?: SessionRow; d?: DetachedRow };

/** The row's name in the Undo: the project, then the session's own title when it has one. */
const nameOf = (row: SessionRow) => {
  const title = row.tab.sessionTitle ?? row.tab.label;
  return title === row.tab.label ? row.tab.label : `${row.tab.label} · ${title}`;
};

export function SessionInbox({
  rows,
  color,
  headExtra,
  detached = [],
}: {
  rows: SessionRow[];
  color: (agentId: string) => string;
  headExtra?: ReactNode;
  /** mizar-running-list (his pick 27.11, C): the sessions no pane shows join the same groups. */
  detached?: DetachedRow[];
}) {
  const marks = useInboxStore();
  const pins = usePinStore((s) => s.pins);
  const pinInfo = usePinStore((s) => s.info);
  const agents = useAgentsStore((s) => s.agents);
  const rules = useQuietRulesStore((s) => s.byProject);
  useSeenVersionStore((s) => s.v); // a pick-up moves a row to Seen at once
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const [menu, setMenu] = useState<Menu | null>(null);
  const now = rows[0]?.now ?? Date.now();
  const lastLine = useDetachedSessionsStore((s) => s.lastLine);
  const lastRequest = useDetachedSessionsStore((s) => s.lastRequest);
  const hosted = useDetachedSessionsStore((s) => s.hosted);
  const listRead = useDetachedSessionsStore((s) => s.read);
  // an asleep pane holds no process, but its session can run in the background (opened from the
  // phone, or it outlived a restart): then the row says what that one does
  const liveOf = (r: SessionRow) => (r.tab.asleep ? hosted.find((h) => h.session_uuid === sessionOf(r.tab) && !h.exited) : undefined);
  const shown = rows.map((r): SessionRow => {
    const live = liveOf(r);
    return live ? { ...r, attention: detachedAttention(live.cc_state ?? null, live.last_activity_ms, seenAt(live.session_uuid), now) } : r;
  });
  const known = new Set([...paneSessionIds(rows.map((r) => r.tab)), ...detached.map((d) => d.uuid)]);
  const ended = listRead
    ? [...pins].filter((u) => pinInfo[u] && !known.has(u)).map((u): DetachedRow => ({ key: u, uuid: u, kind: "background", cwd: pinInfo[u]!.cwd, title: pinInfo[u]!.title, state: null, lastActivityMs: lastRequest[u] ?? null, startedAt: now, ended: true }))
    : [];
  const items: Item[] = [
    ...shown.map((r) => ({
      key: r.tab.tabId,
      attention: r.attention,
      seenAt: seenAt(r.tab.tabId),
      pinned: pins.has(sessionOf(r.tab) ?? ""),
      project: r.tab.agentId,
      muted: isMuted(rules[r.tab.agentId]),
      // the last request, not the restore's own stamp on an old conversation
      idleMs: r.cache?.lastMs != null ? now - r.cache.lastMs : (r.attention?.ageMs ?? null),
      onScreen: !r.minimized,
      row: r,
    })),
    ...[...detached, ...ended]
      .filter((d) => !marks.closing[d.uuid])
      // another program's session: its last request, when its transcript says one
      .map((d) => [d, d.lastActivityMs === null && lastRequest[d.uuid] ? { ...d, lastActivityMs: lastRequest[d.uuid]! } : d] as const)
      .map(([d, timed]) => {
        const project = muteKeyOf(agents, d.cwd);
        return { key: d.key, attention: detachedAttention(d.state, d.lastActivityMs, seenAt(d.uuid), now), seenAt: seenAt(d.uuid), pinned: pins.has(d.uuid), project, muted: isMuted(rules[project]), idleMs: idleMsOf(timed, now), d: timed };
      }),
  ];
  const lay = arrangeInbox(items, marks, now);
  const isSettled = (key: string) => lay.settled.some((r) => r.key === key);
  const settleOrNot = (key: string, name: string) => {
    if (isSettled(key)) marks.unsettle(key, name);
    else marks.settle(key, name);
    keepFocus();
  };
  /** B934: the whole project goes to the Muted row, or comes back from it. */
  const muteOrNot = (project: string, name: string) => {
    const was = rules[project] ?? { mode: "all" as const };
    const set = useQuietRulesStore.getState().setRule;
    set(project, { mode: isMuted(was) ? "all" : "muted" });
    marks.offerUndo(isMuted(was) ? "Unmuted" : "Muted", name, () => set(project, was));
    keepFocus();
  };
  const render = (it: Item, lit = false, extra?: string) => {
    if (it.row) return renderRow(it.row, it.muted, extra);
    const d = it.d!;
    return (
      <DetachedRowButton key={d.key} row={d} color={color} lastLine={lastLine[d.uuid]} now={now} lit={lit} settled={isSettled(d.key)} onSettle={(name) => settleOrNot(d.key, name)} muted={it.muted} inMuted={extra === "is-muted"} onMute={(name) => muteOrNot(it.project, name)} />
    );
  };
  const byId = (id: string) => rows.find((r) => r.tab.tabId === id);
  const menuRow = menu ? byId(menu.tabId) : undefined;
  const joinedNow = Date.now();

  // After a row action the row leaves its group (and the element that had the focus goes with it);
  // the focus stays in the list - its first row, or the list itself - so E / H go on and Ctrl+Z
  // reaches the Undo (seen on the audit instance: it fell to the pane's composer, which keeps its
  // own Ctrl+Z).
  const box = useRef<HTMLDivElement>(null);
  const keepFocus = () =>
    setTimeout(() => {
      const el = box.current;
      if (!el || el.contains(document.activeElement)) return;
      (el.querySelector<HTMLElement>("[data-testid='sidebar-session-row']") ?? el).focus({ preventScroll: true });
    }, 60);
  const open = (row: SessionRow) => {
    if (row.attention?.kind === "error") marks.noteErrorSeen(row.tab.tabId);
    focusSession(row.tab);
  };
  const menuAt = (row: SessionRow, x: number, y: number) => setMenu({ tabId: row.tab.tabId, x, y });

  const renderRow = (row: SessionRow, muted: boolean, extra?: string) => {
    const sid = sessionOf(row.tab);
    return (
    <div key={row.tab.tabId} className={clsx("lc-inbox-row", extra)} data-testid="inbox-row" data-row={row.tab.tabId}>
      <SessionRowButton
        row={row}
        lastLine={sid ? lastLine[sid] : undefined}
        attached
        color={color}
        showAgent
        testId="sidebar-session-row"
        active={row.tab.tabId === activeTabId && !row.minimized}
        isNew={joinedSessions.isNew(row.tab.tabId, joinedNow)}
        onClick={() => open(row)}
        onMenu={({ x, y }) => menuAt(row, x, y)}
        onKey={(k) => k === "e" && settleOrNot(row.tab.tabId, nameOf(row))}
      />
      <span className="lc-inbox-hacts">
        <RowActions
          uuid={sid}
          info={{ cwd: row.tab.session?.working_dir ?? row.tab.overrides?.working_dir_override ?? null, title: row.tab.sessionTitle ?? null }}
          settled={isSettled(row.tab.tabId)}
          muted={muted}
          onMute={() => muteOrNot(row.tab.agentId, row.tab.label)}
          onSettle={() => settleOrNot(row.tab.tabId, nameOf(row))}
          onClose={() => {
            if (sid) closeRow({ uuid: sid, name: nameOf(row), tab: row.tab }, liveOf(row)?.cc_state ?? null);
            else closeTabWithConfirm(row.tab.tabId);
          }}
        />
      </span>
    </div>
    );
  };

  const fold = (f: InboxFold, icon: ReactNode, label: string, meta: ReactNode, list: Item[], extra?: string) => (
    <>
      <button
        type="button"
        className={clsx("lc-inbox-fold", f === "working" && "is-working")}
        data-testid={`inbox-fold-${f}`}
        aria-expanded={marks.open[f]}
        onClick={() => marks.toggleFold(f)}
      >
        <ChevronRight size={12} aria-hidden className="chev" />
        {icon}
        <span className="label">{label}</span>
        <span className="meta">{meta}</span>
      </button>
      {marks.open[f] && list.map((r) => render(r, false, extra))}
    </>
  );

  // another program's session is not the list's to close
  const closable = lay.old.flatMap((r): Closable[] => {
    if (r.d) return r.d.kind === "background" && !r.d.ended ? [{ uuid: r.d.uuid, name: r.d.title ?? r.d.uuid }] : [];
    const uuid = r.row && sessionOf(r.row.tab);
    return uuid ? [{ uuid, name: nameOf(r.row!), tab: r.row!.tab }] : [];
  });

  if (items.length === 0 && marks.closes.length === 0 && !marks.undo) return null;
  const working = lay.working.length;
  const longest = lay.working.reduce((m, r) => Math.max(m, r.row ? (r.attention?.ageMs ?? 0) : 0), 0);
  return (
    <div className="lc-inbox" data-testid="session-inbox" ref={box} tabIndex={-1}>
      {lay.pinned.length > 0 && (
        <>
          <div className="lc-sb-head" data-testid="inbox-pinned">
            <span className="label-eyebrow">Pinned</span>
            <span className="lc-sb-head-fill" />
            <span className="lc-sb-count">{lay.pinned.length}</span>
          </div>
          <div className="lc-sb-sessions">{lay.pinned.map((r) => render(r, r.muted ? asksHim(r.attention) : r.attention?.kind === "needs-you", r.muted && !asksHim(r.attention) ? "is-muted" : undefined))}</div>
        </>
      )}
      <div className="lc-sb-head">
        <span className="label-eyebrow">Came back to you</span>
        <span className="lc-sb-head-fill" />
        <span className="lc-sb-count" data-testid="inbox-back-count">{lay.back.length}</span>
        {headExtra}
      </div>
      <div className="lc-sb-sessions">
        {lay.back.length ? (
          lay.back.map((r) => render(r, true))
        ) : (
          <div className="lc-inbox-empty" data-testid="inbox-nothing">Nothing waits for you.</div>
        )}
        {working > 0 &&
          fold(
            "working",
            <span className="lc-inbox-stack" aria-hidden>
              {lay.working.flatMap((r) => (r.row ? [r.row] : [])).slice(0, 4).map((r) => (
                <span key={r.tab.tabId} className="lc-agent-badge is-small" style={{ background: color(r.tab.agentId), color: inkOn(color(r.tab.agentId)) }}>
                  {tabInitials(r.tab)}
                </span>
              ))}
            </span>,
            `${working} working`,
            longest ? formatClock(longest) : "",
            lay.working,
          )}
      </div>
      {lay.seen.length > 0 && (
        <>
          <div className="lc-sb-head lc-inbox-subhead">
            <span className="label-eyebrow">Seen</span>
            <span className="lc-sb-head-fill" />
            <span className="lc-sb-count">{lay.seen.length}</span>
          </div>
          <div className="lc-sb-sessions">
            {lay.seen.map((r) => render(r))}
          </div>
        </>
      )}
      {lay.old.length > 0 && (
        <div className="lc-sb-sessions lc-inbox-tail">
          {fold("old", null, "Older than a day", lay.old.length, lay.old, "is-settled")}
          {marks.open.old && closable.length > 1 && (
            <button type="button" className="lc-inbox-all" data-testid="inbox-close-old" onClick={() => closeFromList(closable)}>
              Close all older
            </button>
          )}
        </div>
      )}
      {lay.settled.length > 0 && (
        <div className="lc-sb-sessions lc-inbox-tail">
          {fold("settled", <Check size={12} aria-hidden />, `${lay.settled.length} settled`, "", lay.settled, "is-settled")}
        </div>
      )}
      {lay.muted.length > 0 && (
        <div className="lc-sb-sessions lc-inbox-tail">
          {fold("muted", <BellOff size={12} aria-hidden />, "Muted", lay.muted.length, lay.muted, "is-muted")}
        </div>
      )}
      {menu && menuRow && (
        <DropdownMenu.Root open onOpenChange={(o) => !o && setMenu(null)}>
          <DropdownMenu.Trigger asChild>
            <span aria-hidden style={{ position: "fixed", left: menu.x, top: menu.y, width: 1, height: 1 }} />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              className="lc-sb-row-menu"
              data-testid="sidebar-session-menu"
              align="start"
              sideOffset={2}
              collisionPadding={8}
              onCloseAutoFocus={(e) => {
                // the menu's anchor is a point, not the row: the focus goes back to the list
                e.preventDefault();
                keepFocus();
              }}
            >
              <DropdownMenu.Item className="lc-menu-item" data-testid="inbox-menu-settle" onSelect={() => settleOrNot(menu.tabId, nameOf(menuRow))}>
                <Check size={14} aria-hidden />
                <span>{isSettled(menu.tabId) ? "Unsettle" : "Settle"}</span>
                <kbd className="lc-inbox-kbd">E</kbd>
              </DropdownMenu.Item>
              <DropdownMenu.Item className="lc-menu-item" data-testid="inbox-menu-mute" onSelect={() => muteOrNot(menuRow.tab.agentId, menuRow.tab.label)}>
                {isMuted(rules[menuRow.tab.agentId]) ? <Bell size={14} aria-hidden /> : <BellOff size={14} aria-hidden />}
                <span>{isMuted(rules[menuRow.tab.agentId]) ? "Unmute project" : "Mute project"}</span>
              </DropdownMenu.Item>
              {canMarkUnread(menuRow) && (
                <DropdownMenu.Item className="lc-menu-item" data-testid="sidebar-mark-unread" onSelect={() => marks.markRowUnread(menu.tabId, nameOf(menuRow))}>
                  <Mail size={14} aria-hidden />
                  <span>Mark as unread</span>
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Separator className="lc-inbox-sep" />
              <DropdownMenu.Item className="lc-menu-item" data-testid="inbox-menu-open" onSelect={() => open(menuRow)}>
                <SquareArrowOutUpRight size={14} aria-hidden />
                <span>Open in a pane</span>
                <kbd className="lc-inbox-kbd">↵</kbd>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
      <InboxUndoToast onDone={keepFocus} />
    </div>
  );
}

/** The row actions' Undos, 5 s each: every close has its own (the store ends the session when its time
 *  is up), the other actions share the newest. Ctrl+Z / Cmd+Z takes the newest back
 *  (lib/app-shell/global-shortcuts.ts). */
function InboxUndoToast({ onDone }: { onDone: () => void }) {
  const undo = useInboxStore((s) => s.undo);
  const closes = useInboxStore((s) => s.closes);
  const undoClose = useInboxStore((s) => s.undoClose);
  const dropUndo = useInboxStore((s) => s.dropUndo);
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => dropUndo(undo.id), UNDO_MS);
    return () => clearTimeout(t);
  }, [undo, dropUndo]);
  const isClose = (u: InboxUndo): u is InboxClose => "commit" in u;
  const all: InboxUndo[] = [...closes, ...(undo ? [undo] : [])].sort((a, b) => a.id - b.id).slice(-3);
  if (all.length === 0) return null;
  return (
    <div className="lc-inbox-undos">
      {all.map((u) => (
        <div className="lc-inbox-undo" role="status" data-testid="inbox-undo" key={u.id}>
          <span className="what">
            {u.verb} <span className="name">{u.name}</span>
          </span>
          <button
            type="button"
            className="lc-inbox-undo-btn"
            data-testid="inbox-undo-button"
            onClick={() => {
              if (isClose(u)) undoClose(u.id);
              else {
                dropUndo(u.id);
                u.revert();
              }
              onDone();
            }}
            title={`Undo (${formatShortcut("Mod+Z")})`}
          >
            Undo
          </button>
          <span className="lc-inbox-undo-drain" style={{ animationDuration: `${UNDO_MS}ms` }} aria-hidden />
        </div>
      ))}
    </div>
  );
}
