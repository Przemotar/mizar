// B628 (T3 plan, his pick 2026-11-24: variant 2, Inbox; the picked mockup): the Open sessions
// list as an inbox - Came back to you (newest return first), N working (folded, the band on the
// fold), Seen, then settled folded at the end. Settle floats on a row's hover, sits in its
// right-click menu and on its key (E); every row action shows a 5 s Undo (Ctrl+Z / Cmd+Z). D0033:
// only Settle, and a session no pane shows joins the groups by the same rules (sidebar-inbox.ts).

import { compactAge } from "@/lib/relative-time";
import { useEffect, useRef, useState, type ReactNode } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronRight, Mail, SquareArrowOutUpRight } from "lucide-react";
import clsx from "clsx";
import { inkOn, tabInitials } from "@/lib/agent-initials";
import { arrangeInbox, detachedAttention } from "@/lib/sidebar-inbox";
import type { AttentionState } from "@/lib/attention-state";
import { seenAt, useSeenVersionStore } from "@/stores/paneSignalStore";
import { UNDO_MS, useInboxStore, type InboxFold } from "@/stores/inboxStore";
import { useTabsStore } from "@/stores/tabsStore";
import { formatShortcut } from "@/lib/platform-keys";
import { formatClock } from "@/lib/pane-signal";
import { canMarkUnread, focusSession, joinedSessions, SessionRowButton, type SessionRow } from "./SidebarSessions";
import { useDetachedSessionsStore } from "@/stores/detachedSessionsStore";
import { closeOfferAge, type DetachedRow } from "@/lib/detached-rows";
import { closeTabWithConfirm } from "@/lib/close-guard";
import { DetachedRowButton } from "./DetachedRow";
import "./session-inbox.css";

type Menu = { tabId: string; x: number; y: number };
/** One Inbox row: a pane's (`row`) or a session no pane shows (`d`); both group by the same rules. */
type Item = { key: string; attention?: AttentionState; seenAt: number; row?: SessionRow; d?: DetachedRow };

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
  useSeenVersionStore((s) => s.v); // a pick-up moves a row to Seen at once
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const [menu, setMenu] = useState<Menu | null>(null);
  const now = rows[0]?.now ?? Date.now();
  const lastLine = useDetachedSessionsStore((s) => s.lastLine);
  const items: Item[] = [
    ...rows.map((r) => ({ key: r.tab.tabId, attention: r.attention, seenAt: seenAt(r.tab.tabId), row: r })),
    ...detached.map((d) => ({ key: d.key, attention: detachedAttention(d.state, d.lastActivityMs, seenAt(d.uuid), now), seenAt: seenAt(d.uuid), d })),
  ];
  const lay = arrangeInbox(items, marks, now);
  const isSettled = (key: string) => lay.settled.some((r) => r.key === key);
  const settleOrNot = (key: string, name: string) => {
    if (isSettled(key)) marks.unsettle(key, name);
    else marks.settle(key, name);
    keepFocus();
  };
  const renderDetached = (r: DetachedRow, lit = false) => (
    <DetachedRowButton key={r.key} row={r} color={color} lastLine={lastLine[r.uuid]} now={now} lit={lit} settled={isSettled(r.key)} onSettle={(name) => settleOrNot(r.key, name)} />
  );
  const render = (it: Item, lit = false, extra?: string) => (it.row ? renderRow(it.row, extra) : renderDetached(it.d!, lit));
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

  const renderRow = (row: SessionRow, extra?: string) => {
    const sid = row.tab.session?.session_id;
    // his pick 27.11 (5): a pane quiet over 6 h offers Close? (the pane's own close, with its question)
    const idle = row.attention?.kind === "quiet" ? closeOfferAge(row.attention.ageMs) : null;
    return (
    <div key={row.tab.tabId} className={clsx("lc-inbox-row", extra, idle !== null && "has-close")} data-testid="inbox-row" data-row={row.tab.tabId}>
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
      {idle !== null && (
        <button type="button" className="lc-close-offer" data-testid="inbox-row-close" onClick={() => closeTabWithConfirm(row.tab.tabId)} title={`Nothing for ${compactAge(idle)}: close this pane`}>
          Close? {compactAge(idle)}
        </button>
      )}
      <span className="lc-inbox-hacts">
        <button type="button" className="lc-icon-btn is-xs" data-testid="inbox-settle" title={isSettled(row.tab.tabId) ? "Unsettle (E)" : "Settle (E)"} aria-label="Settle" onClick={() => settleOrNot(row.tab.tabId, nameOf(row))}>
          <Check size={13} aria-hidden />
        </button>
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

  if (rows.length === 0 && detached.length === 0) return null;
  const working = lay.working.length;
  const longest = lay.working.reduce((m, r) => Math.max(m, r.row ? (r.attention?.ageMs ?? 0) : 0), 0);
  return (
    <div className="lc-inbox" data-testid="session-inbox" ref={box} tabIndex={-1}>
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
      {lay.settled.length > 0 && (
        <div className="lc-sb-sessions lc-inbox-tail">
          {fold("settled", <Check size={12} aria-hidden />, `${lay.settled.length} settled`, "", lay.settled, "is-settled")}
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

/** The row action's Undo: 5 s, then gone. Ctrl+Z / Cmd+Z while it shows is a global shortcut
 *  (lib/app-shell/global-shortcuts.ts). */
function InboxUndoToast({ onDone }: { onDone: () => void }) {
  const undo = useInboxStore((s) => s.undo);
  const runUndo = useInboxStore((s) => s.runUndo);
  const dropUndo = useInboxStore((s) => s.dropUndo);
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => dropUndo(undo.id), UNDO_MS);
    return () => clearTimeout(t);
  }, [undo, dropUndo]);
  if (!undo) return null;
  return (
    <div className="lc-inbox-undo" role="status" data-testid="inbox-undo" key={undo.id}>
      <span className="what">
        {undo.verb} <span className="name">{undo.name}</span>
      </span>
      <button
        type="button"
        className="lc-inbox-undo-btn"
        data-testid="inbox-undo-button"
        onClick={() => {
          runUndo();
          onDone();
        }} title={`Undo (${formatShortcut("Mod+Z")})`}>
        Undo
      </button>
      <span className="lc-inbox-undo-drain" style={{ animationDuration: `${UNDO_MS}ms` }} aria-hidden />
    </div>
  );
}
