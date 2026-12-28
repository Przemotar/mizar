// T1825: the three cards that answer a screen Claude Code owns - the question card (AUQ, driven
// through the screen-verified `auq-driver`), the `/usage` card and the `/plugin` card - built with
// their key writers. Moved out of StreamView.tsx unchanged. A plain function, not a component:
// StreamView calls it every render, so the element tree it renders is the one it rendered before.

import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { LiveReplyFragment } from "../claude/LiveReplyFragment";
import { plainScreenTextToReply } from "@/lib/pty-reply";
import { PluginTuiCard } from "../prompts/PluginTuiCard";
import { UsageTuiCard } from "../prompts/UsageTuiCard";
import { FeedbackTuiCard } from "../prompts/FeedbackTuiCard";
import { DialogTuiCard } from "../prompts/DialogTuiCard";
import { dialogClosePlan, dialogKeyAtPlan, dialogSelectPlan, dialogTabbedSelectPlan, dialogTabPlan, dialogTogglePlan, dialogTypePlan, type DialogTuiScreen } from "@/lib/pty-dialog-tui";
import {
  feedbackSelectPlan,
  feedbackDiscardPlan,
  feedbackTypePlan,
  feedbackKeyPlan,
  type FeedbackTuiScreen,
} from "@/lib/pty-feedback-tui";
import { pluginSelectPlan, pluginBackPlan, pluginKeyAtPlan, pluginArrowPlan, pluginSearchPlan, type PluginTuiScreen } from "@/lib/pty-plugin-tui";
import {
  usageDayPlan,
  usageWeekPlan,
  usageBackPlan,
  usageRetryPlan,
  type UsageTuiScreen,
} from "@/lib/pty-usage-tui";
import { runAuqPlan, isChatExitOption, type AuqMenu } from "@/lib/pty-auq";
import { askKey, driveAuqAction, type AuqAction } from "@/lib/auq-driver";
import { PICK_HOLD_MS, pickScope, popPickedMark } from "@/lib/answer-lands";
import type { AuqLifecycleState } from "@/lib/auq-lifecycle";
import { moveInputLineToBox, ptyAutoWrite, stashInputLine, wholeOnScreen, type PtyAutoWriteReason } from "@/lib/pty-auto-write";
import { pendingTextAlreadyShown } from "@/lib/pending-text-shown";
import type { PendingWriteFile } from "../conversation/pending-approval";
import { openSessionTerminal } from "@/lib/open-session-terminal";
import { LoginCard } from "../prompts/LoginCard";
import type { SignedOut } from "@/stores/loginStore";
import { writeSession } from "@/lib/ipc/sessions";

export interface TuiCardsArgs {
  sessionId: string | undefined;
  auq: AuqLifecycleState;
  ptyMenu: AuqMenu | null;
  pluginTui: PluginTuiScreen | null;
  usageTui: UsageTuiScreen | null;
  feedbackTui?: FeedbackTuiScreen | null;
  dialogTui?: DialogTuiScreen | null;
  auqDriving: boolean;
  auqNotice: string | null;
  setAuqDriving: Dispatch<SetStateAction<boolean>>;
  setAuqNotice: Dispatch<SetStateAction<string | null>>;
  auqDrivingRef: RefObject<boolean>;
  screenMenuRef: RefObject<AuqMenu | null>;
  /** B250 A5: the assistant text the transcript holds since his last prompt - the screen's copy
   *  of Claude's message is drawn only when it is not in there already. */
  transcriptText?: string;
  /** B250 A13: the whole file of the Write call a permission card asks about (the transcript's copy). */
  pendingFile?: PendingWriteFile | null;
  /** B517: the session had a request refused because the Claude login ended (loginStore). */
  signedOut?: SignedOut | null;
}

/** B30: a look (cursor move) asked for while another card action runs waits here, per session; only
 *  the latest counts - he pressed past the rows in between. Sent when the running action ends. */
const pendingMoves = new Map<string, Extract<AuqAction, { kind: "move" }>>();
/** Per session while an own answer is being typed: was Submit pressed with it? The words go in first, then the question is left. */
const submitAfterText = new Map<string, boolean>();
/** B183 (7): sessions whose picked option is popping (PICK_HOLD_MS) before its keys go, with the
 *  hold's timer; the card takes no other action meanwhile (a second press would answer twice). */
const holding = new Map<string, number>();
/** B250 A2: the action a card's notice is about and the request it was for, per session - "Try again" sends it once
 *  more (the driver aims it from the screen as it is then), never to another request. Gone with the notice. */
const stoppedActions = new Map<string, { action: AuqAction; ask: string | undefined }>();

/** The answer given last, per session: a second press this soon after it was for that request, not for the one
 *  that came up meanwhile (a double click, a key pressed twice). */
const lastAnswers = new Map<string, { ask: string | undefined; at: number }>();
const SAME_PRESS_MS = 600;

/** One action at a time on the screens without a driver (/plugin, /feedback, a dialog): its keys are counted from the
 *  cursor the card drew, so a second one before the screen answers would land on another row, or press Enter on the
 *  next screen (a report sent). Free again when the screen changed, or after 1.5 s. */
type KeyPlan = Parameters<typeof runAuqPlan>[1];
const planned = new Map<string, { screen: string; running: boolean; at: number; out: boolean }>();
const SCREEN_WAIT_MS = 1500;
const DOUBLE_CLICK_MS = 400;
function onePlan(sessionId: string, screen: unknown, plan: KeyPlan, reason: PtyAutoWriteReason): void {
  const now = Date.now();
  const drawn = JSON.stringify(screen, (k, v: unknown) => (k === "selected" ? undefined : v));
  const last = planned.get(sessionId);
  // the way out (Claude Code's Esc) waits for no screen: it only never goes twice
  const out = /-(back|close)$/.test(reason);
  const wait = out && !last?.out ? 0 : out || last?.screen !== drawn ? DOUBLE_CLICK_MS : SCREEN_WAIT_MS;
  if (last && (last.running || now - last.at < wait)) return;
  const mine = { screen: drawn, running: true, at: now, out };
  planned.set(sessionId, mine);
  void runAuqPlan(sessionId, plan, (sid, keys) => ptyAutoWrite(sid, keys, reason))
    .catch((err) => console.error(`${reason} failed`, err))
    .finally(() => {
      mine.running = false;
    });
}

/** B183 (7), review fix: drop a session's hold - its timer cleared, its keys never sent. */
export function releaseAuqHold(sessionId: string | undefined): void {
  if (!sessionId) return;
  const t = holding.get(sessionId);
  if (t !== undefined) window.clearTimeout(t);
  holding.delete(sessionId);
}

/** The pane's view calls this: when it unmounts (the pane closes) during a hold, the held answer
 *  is dropped instead of being driven from the closed view's last screen. */
export function useAuqHoldRelease(sessionId: string | undefined): void {
  useEffect(() => () => releaseAuqHold(sessionId), [sessionId]);
}

export function buildTuiCards({
  sessionId,
  auq,
  ptyMenu,
  pluginTui,
  usageTui,
  feedbackTui = null,
  dialogTui = null,
  auqDriving,
  auqNotice,
  setAuqDriving,
  setAuqNotice,
  auqDrivingRef,
  screenMenuRef,
  transcriptText = "",
  pendingFile = null,
  signedOut = null,
}: TuiCardsArgs) {
  // T1852: every card action goes through the screen-verified driver (`auq-driver`): one
  // question's keys, then WAIT until the terminal shows their effect; a mismatch stops with a
  // reason on the card instead of a guessed key landing on the next question.
  const samePress = (ask: string | undefined) => {
    const last = sessionId ? lastAnswers.get(sessionId) : undefined;
    return last !== undefined && last.ask !== ask && Date.now() - last.at < SAME_PRESS_MS;
  };
  const driveAuq = (action: AuqAction, ask = ptyMenu?.screenKey) => {
    if (!sessionId) return;
    if (holding.has(sessionId)) return;
    if (action.kind !== "move" && samePress(ask)) return;
    if (auqDrivingRef.current) {
      if (action.kind === "move") pendingMoves.set(sessionId, action);
      if (action.kind === "confirm" && submitAfterText.has(sessionId)) submitAfterText.set(sessionId, true);
      return;
    }
    // An answer supersedes any look still waiting.
    if (action.kind !== "move") {
      pendingMoves.delete(sessionId);
      lastAnswers.set(sessionId, { ask, at: Date.now() });
    }
    if (action.kind === "free-text") submitAfterText.set(sessionId, false);
    auqDrivingRef.current = true;
    setAuqDriving(true);
    setAuqNotice(null);
    stoppedActions.delete(sessionId);
    void driveAuqAction(action, {
      send: (keys) => ptyAutoWrite(sessionId, keys, action.kind === "confirm" ? "auq-submit" : "auq-answer"),
      screen: () => screenMenuRef.current,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
    }, { ask })
      .then((res) => {
        if (res.ok) return;
        submitAfterText.delete(sessionId);
        if (action.kind !== "move") stoppedActions.set(sessionId, { action, ask });
        setAuqNotice(res.reason);
      })
      .catch((err) => {
        console.error("AUQ drive failed", err);
        if (action.kind !== "move") stoppedActions.set(sessionId, { action, ask });
        setAuqNotice("Sending the answer to the terminal failed. Answer it in the terminal.");
      })
      .finally(() => {
        auqDrivingRef.current = false;
        setAuqDriving(false);
        const submit = action.kind === "free-text" && submitAfterText.get(sessionId) === true;
        if (action.kind === "free-text") submitAfterText.delete(sessionId);
        // the typed words are in the request's own rows now, so it reads anew
        if (submit && screenMenuRef.current) return driveAuq({ kind: "confirm" }, askKey(screenMenuRef.current));
        const next = pendingMoves.get(sessionId);
        if (next) {
          pendingMoves.delete(sessionId);
          driveAuq(next, ask);
        }
      });
  };

  // B54 (owner report 2026-10-05 06:53): Claude's message before a question is drawn as a message
  // of the conversation, above the card, the way the live reply is - not as a quoted block inside
  // the card. It is gone with the card; the transcript record that lands after the answer is the
  // same message, rendered from the real text. An unreadable menu keeps it in the card, with the
  // raw screen it belongs to.
  // B250 A5: never a second copy - a message the transcript already shows stays out.
  const stopped = sessionId ? stoppedActions.get(sessionId) : undefined;
  const pendingInTranscript = !!ptyMenu?.pendingText && pendingTextAlreadyShown(ptyMenu.pendingText, transcriptText);
  const pendingAbove =
    !!ptyMenu?.pendingText &&
    ptyMenu.source !== "unreadable" &&
    auq.transcriptMenus.length === 0 &&
    !pendingInTranscript;
  // B517 (the maintainer's pick 2026-11-17, variant 1): Claude Code's /login screens, and the signed-out state
  // before them, are one card in this slot. /login and a pasted code go as he would type them (the
  // composer's own submit); the method rows go through the screen-verified driver; Esc is one key.
  const loginCard =
    ptyMenu?.source === "login" || (!ptyMenu && signedOut) ? (
      <LoginCard
        menu={ptyMenu?.source === "login" ? ptyMenu : null}
        signedOut={signedOut}
        busy={auqDriving}
        notice={ptyMenu?.source === "login" ? auqNotice : null}
        onSignIn={() => {
          if (sessionId) void writeSession(sessionId, "/login").catch((e) => console.warn("B517: /login failed", e));
        }}
        onPick={(pos) => {
          if (!ptyMenu) return;
          driveAuq({ kind: "select", pos, label: ptyMenu.options[pos]?.label ?? "" });
        }}
        onSubmitCode={(code) => {
          if (sessionId) void writeSession(sessionId, code).catch((e) => console.warn("B517: the code failed", e));
        }}
        onCancel={() => {
          if (sessionId) void ptyAutoWrite(sessionId, "\x1b", "login-cancel").catch((e) => console.warn("B517: Esc failed", e));
        }}
      />
    ) : null;
  const auqCard = loginCard ?? (ptyMenu ? (
    <>
    {pendingAbove && (
      <div data-testid="pty-auq-pending-row">
        <LiveReplyFragment text={plainScreenTextToReply(ptyMenu.pendingText!)} />
      </div>
    )}
    {/* B183 (7): the scope a pick's pop finds its row in (`answer-lands`); no box of its own. */}
    <div data-auq-scope={sessionId} style={{ display: "contents" }}>
    <PtyAuqPrompt
      menu={ptyMenu}
      // T1771: the stream can only show this turn's message once Claude Code has flushed the
      // assistant record to the JSONL — which, on the PTY transport, it does not do while the
      // turn is paused on the question. `transcriptMenus` is set by exactly that record, so it
      // is the honest answer to "is the message already on screen somewhere else?". B54: the
      // row above the card is somewhere else too.
      streamHasText={auq.transcriptMenus.length > 0 || pendingAbove || pendingInTranscript}
      busy={auqDriving}
      notice={auqNotice}
      onSelect={(targetPos) => {
        if (!sessionId || !ptyMenu || holding.has(sessionId)) return;
        if (samePress(ptyMenu.screenKey)) return false;
        const opt = ptyMenu.options[targetPos];
        const action: AuqAction = { kind: "select", pos: targetPos, label: opt?.label ?? "", ...(opt?.checked !== undefined ? { want: !opt.checked } : {}) };
        // B183 (7): a single-choice answer - the picked option's mark pops and the card holds
        // 180 ms, then its keys go. A tick in a multi-choice list and the exit row act at once.
        if (opt && !ptyMenu.multiSelect && !isChatExitOption(opt.label) && popPickedMark(pickScope(sessionId), opt.index)) {
          const sid = sessionId;
          holding.set(
            sid,
            window.setTimeout(() => {
              holding.delete(sid);
              driveAuq(action);
            }, PICK_HOLD_MS),
          );
          return;
        }
        driveAuq(action);
      }}
      onSubmitText={(targetPos, txt) => {
        if (!ptyMenu) return;
        driveAuq({ kind: "free-text", pos: targetPos, label: ptyMenu.options[targetPos]?.label ?? "", text: txt });
      }}
      onSubmit={() => driveAuq({ kind: "confirm" })}
      onMove={(targetPos) => {
        if (!ptyMenu) return;
        driveAuq({ kind: "move", pos: targetPos, label: ptyMenu.options[targetPos]?.label ?? "" });
      }}
      onRetry={
        stopped && auqNotice && stopped.ask === ptyMenu.screenKey
          ? () => driveAuq(stopped.action)
          : undefined
      }
      pendingFile={pendingFile}
      onShowTerminal={
        sessionId && ptyMenu?.source === "unreadable"
          ? () => void openSessionTerminal(sessionId).catch((e) => console.warn("open terminal window failed", e))
          : undefined
      }
      onFreeInput={
        sessionId && ptyMenu?.held
          ? () => {
              if (wholeOnScreen(ptyMenu.held!, ptyMenu.heldCut)) moveInputLineToBox(sessionId, ptyMenu.held!);
              else void stashInputLine(sessionId).catch((err) => console.warn("input stash failed", err));
            }
          : undefined
      }
    />
    </div>
    </>
  ) : null);

  const run = (screen: unknown, plan: KeyPlan, reason: PtyAutoWriteReason) => {
    if (sessionId) onePlan(sessionId, screen, plan, reason);
  };
  // T1778 (owner s847 08:59) — the `/plugin` TUI's card, built here for the same reason the
  // question card is: this is where the session id and the key plans are. It renders in the same
  // slot, because the operator answers a CC-owned screen in the place he types.
  // T1794 — the `/usage` = `/cost` report's card. Built here for the same reason the others
  // are: this is where the session id and the key writers live.
  const usageCard = usageTui ? (
    <UsageTuiCard
      screen={usageTui}
      onPeriod={(period) => run(usageTui, period === "day" ? usageDayPlan() : usageWeekPlan(), "usage-tui-period")}
      onBack={() => run(usageTui, usageBackPlan(), "usage-tui-back")}
      onRetry={() => run(usageTui, usageRetryPlan(), "usage-tui-retry")}
    />
  ) : null;

  // Relative to the TUI's OWN caret, never to an assumed row 0 - the s256 scar the AUQ card paid for: a click drove the
  // focused row instead of the clicked one.
  const fromPluginCaret = (pos: number) => pos - Math.max(0, pluginTui?.rows.findIndex((r) => r.selected) ?? 0);
  const plugin = (plan: KeyPlan, reason: PtyAutoWriteReason = "plugin-tui-select") => run(pluginTui, plan, reason);
  const pluginCard = pluginTui ? (
    <PluginTuiCard
      screen={pluginTui}
      onSelect={(pos) => {
        // B798: from the search box a ↓ enters the list first (the caret then sits where it showed)
        const into = pluginTui.keys?.inSearch ? [{ keys: "\x1b[B", delayMs: 0 }] : [];
        plugin([...into, ...pluginSelectPlan(fromPluginCaret(pos)).map((st, i) => (i === 0 && into.length ? { ...st, delayMs: 150 } : st))]);
      }}
      onBack={() => plugin(pluginBackPlan(), "plugin-tui-back")}
      // B798 (2.1.334): Space / f on a row, a tab, an option's value, the search - Claude Code's own keys
      onKeyAt={(pos, key) => plugin(pluginKeyAtPlan(fromPluginCaret(pos), key))}
      onTab={(delta) => plugin(pluginArrowPlan(delta))}
      onChange={(pos, delta) => plugin(pluginArrowPlan(delta, fromPluginCaret(pos)))}
      onRowKey={(pos, key) => plugin(pluginKeyAtPlan(fromPluginCaret(pos), key))}
      onSearch={(text) => plugin(pluginSearchPlan(text))}
    />
  ) : null;
  // B117 - the `/feedback` card. Every action is Claude Code's own key on its own screen; the only
  // one that sends anything to Anthropic is Send on a draft's review, which is that screen's Enter.
  const runFeedback = (plan: KeyPlan, reason: PtyAutoWriteReason) => run(feedbackTui ?? dialogTui, plan, reason);
  const feedbackCaret = () =>
    feedbackTui?.kind === "drafts"
      ? Math.max(0, feedbackTui.rows.findIndex((r) => r.selected))
      : feedbackTui?.kind === "history"
        ? Math.max(0, feedbackTui.options.findIndex((o) => o.selected))
        : 0;
  const feedbackCard = feedbackTui ? (
    <FeedbackTuiCard
      screen={feedbackTui}
      onOpen={(pos) => runFeedback(feedbackSelectPlan(pos - feedbackCaret()), "feedback-tui-open")}
      onDiscard={(pos) =>
        runFeedback(
          pos === undefined ? feedbackKeyPlan("discard") : feedbackDiscardPlan(pos - feedbackCaret()),
          "feedback-tui-discard",
        )
      }
      onSend={() => runFeedback(feedbackKeyPlan("enter"), "feedback-tui-send")}
      onChange={() => runFeedback(feedbackKeyPlan("left"), "feedback-tui-back")}
      onSubmitText={(text) => runFeedback(feedbackTypePlan(text), "feedback-tui-text")}
      onBack={() => runFeedback(feedbackKeyPlan("esc"), "feedback-tui-back")}
    />
  ) : null;
  // B726 - a CC dialog with unnumbered choices: the caret moved to the choice, Enter; Close is Esc.
  const dialogCaret = Math.max(0, dialogTui?.options.findIndex((o) => o.selected) ?? 0);
  const dialogCard = dialogTui ? (
    <DialogTuiCard
      screen={dialogTui}
      onSelect={(pos) => {
        // B737: on a Space-toggle panel a row with a box or a value toggles (Space); a bare row (Continue) takes Enter
        const o = dialogTui.options[pos];
        const toggles = dialogTui.toggle && o && (o.checked !== undefined || o.value !== undefined);
        // B797: a tabbed panel (/sandbox) takes a ↓ into its list first while its tab row has the keys
        if (dialogTui.tabs) return runFeedback(dialogTabbedSelectPlan(pos - dialogCaret, dialogTui.tabFocus === true), "dialog-tui-select");
        runFeedback(toggles ? dialogTogglePlan(pos - dialogCaret) : dialogSelectPlan(pos - dialogCaret, dialogTui.axis), "dialog-tui-select");
      }}
      onTab={(delta) => runFeedback(dialogTabPlan(delta), "dialog-tui-tab")}
      onEnter={() => runFeedback(dialogSelectPlan(0), "dialog-tui-select")}
      onSubmitText={(text) => runFeedback(dialogTypePlan(text), "dialog-tui-text")}
      onCopyAt={(pos) => runFeedback(dialogKeyAtPlan(pos - dialogCaret, "c"), "dialog-tui-select")}
      onClose={() => runFeedback(dialogClosePlan(), "dialog-tui-close")}
    />
  ) : null;
  return { auqCard, usageCard, pluginCard, feedbackCard, dialogCard };
}
