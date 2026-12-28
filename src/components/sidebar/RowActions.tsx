// What a session's row offers on hover: the star that holds it on top, mute its project, put it away, close it.
import type { ReactNode } from "react";
import { Bell, BellOff, Check, Star, X } from "lucide-react";
import type { SessionItem } from "@/lib/session-list";

/** What can be done to a row; the list does it, with its Undo. */
export interface RowDeeds {
  settled: boolean;
  settle: () => void;
  mute: () => void;
  /** None while a new session has no conversation yet. */
  pin?: () => void;
  /** None for another program's session: it is not ours to close. */
  close?: () => void;
}

export function RowActions({ item, deeds }: { item: SessionItem; deeds: RowDeeds }) {
  const act = (testId: string, label: string, title: string, icon: ReactNode, run: () => void, pressed?: boolean) => (
    <button type="button" className="ui-ib" data-testid={testId} aria-label={label} title={title} aria-pressed={pressed} onClick={run}>
      {icon}
    </button>
  );
  return (
    <>
      {deeds.pin && act("inbox-pin", item.pinned ? "Unpin" : "Pin", item.pinned ? "Unpin" : "Pin to the top: it stays in the list", <Star size={13} aria-hidden fill={item.pinned ? "currentColor" : "none"} />, deeds.pin, item.pinned)}
      {act("inbox-mute", item.muted ? "Unmute project" : "Mute project", item.muted ? "Unmute project" : "Mute project: one quiet row, lit only for a question", item.muted ? <Bell size={13} aria-hidden /> : <BellOff size={13} aria-hidden />, deeds.mute)}
      {act("inbox-settle", deeds.settled ? "Unsettle" : "Settle", `${deeds.settled ? "Unsettle" : "Settle: out of the list until it comes back to you"} (E)`, <Check size={13} aria-hidden />, deeds.settle)}
      {deeds.close && act("inbox-close", "Close", "Close the session (Past conversations opens it again)", <X size={13} aria-hidden />, deeds.close)}
    </>
  );
}
