# What happens to a message you send — the state table (T1762, card L21)

One home for a question three surfaces used to answer differently: **where is my message, and who is
holding it?** Every row below is read from the code that decides it (`file:line`) or from a measured
live run; nothing here is a design intention.

Two transports carry a message, and they do NOT behave the same:

| transport | what it is | who queues |
|---|---|---|
| **PTY** (default) | interactive `claude` under a pseudo-terminal; the launcher writes bracketed-paste bytes + CR (`src-tauri/src/pty.rs`, `build_pty_submit`) | **Claude Code itself.** The launcher holds nothing (s841 point 8) |
| **stream-json** (`-p`) | `claude -p` with structured stdio | **the launcher**, in `src/stores/queueStore.ts` (per tab, volatile) |

A third thing is not a transport and not a queue: **Park** (the waiting room, T1756). A parked
message was never sent to anything - it left the composer and sits in the launcher's own room with
its attachments (L16 point 1 / T1757), waiting for the operator to press Send.

## The table

`SENT` = the operator pressed Enter / Send. Read the row for the transport the pane is on.

| situation | PTY | stream-json (`-p`) | what the operator can SEE (the observable state) |
|---|---|---|---|
| **send while the pane is idle** | written to the PTY immediately (`writeSession` -> `write_session`); CC's composer takes it and the CR submits it | written to stdin immediately | the bubble appears; when the transport's own user record arrives, the bubble is **delivered** (`isLocalUserEcho`, `message-reducers.ts`) |
| **send during a turn (work in progress)** | still written immediately. **Claude Code queues it itself** - MEASURED on 2.1.272: the text lands in its composer and on CR becomes a queued message with "Press up to edit queued messages" (`PaneInput.tsx` § s841 point 8) | **held by the launcher**: `queueStore.push`, drained head-first on busy -> ready (`PaneShell.tsx`, 200 ms after the ready badge) | PTY: the bubble, and the CLI's own queue row in the terminal. `-p`: the composer's queued list, which is editable (s836 point T) |
| **a queued message becomes the next turn** | Claude Code writes `queue-operation` `dequeue`; MEASURED on 2.1.329 (B573 (d), QA case C42) it writes it BEFORE the finishing turn's last assistant record, and the message's own user row after that. The bubble leaves the tray on the `dequeue` (`midTurn: "dequeued"`, `dequeueQueued` in `mid-turn-queue.ts`) and is drawn after whatever the finishing turn still writes; its user row places it for good (`releaseQueued`; a row that claims it by other words - a slash command's tags - via `settleClaimed`; any turn-beginning user row releases every dequeued bubble, `releaseDequeued`) | not applicable | the reply stays under its own prompt (Claude Code: "Warm-up 2 / ok2 / Warm-up 3 / ok3") |
| **send while Claude Code's own input line holds text** (a lost Enter, a message it handed back, words typed in a terminal) | **goes** (B938): `write_session` empties the line in the same write (`pty::empty_input_line_keys`, MEASURED on 2.1.358 idle and in a turn, the queue stands), whoever sends; the words found there join the messages that wait (`stores/heldLineStore.ts`) | not applicable | the message goes; the old words are a row among the messages that wait |
| **send while a QUESTION MENU is open** | there is nothing to send FROM: the composer is replaced by the question lock (`composer-question-lock`), and a send that reaches `send()` by another route (the waiting room) is REFUSED with the text kept. MEASURED: with an AskUserQuestion menu up, 2.1.272 ignores pasted text and the CR confirms the highlighted option (`PaneInput.tsx`, `menuOpenByTab`) | not applicable (no TUI menu on this transport) | the question card in place of the composer; on the other route, the line "A question is open - answer it first. Your text is still here." |
| **send while Claude Code's start-up dialog is up** (folder trust / external imports) | **REFUSED by the backend** - `trust_dialog_refusal` (`pty.rs`), because the CR behind the text would answer that dialog and end the session (MEASURED s841 22:37: it did, `exit_code=0`) | not applicable | the error line: "session not started: Claude Code is waiting for an answer to its own start-up question ..." |
| **send with no PTY for this session** | refused physically: `write_session` errors, the optimistic bubble is rolled back and the reason is shown (`lc-local-send-failed`) | same shape on a dead pipe | the error line, and the pane's busy signals roll back (`markEndTurn`) |
| **stop / interrupt (Esc)** | one `ESC` byte to the PTY (`sessions.rs::interrupt_session`); the launcher prints "Interrupt sent · waiting for confirmation" and waits for the CLI to confirm - it does not claim the turn ended | a `control_request` / `interrupt` line on stdin | the system line in the stream; the turn state flips only when the transport says so |
| **a message already queued when the turn is interrupted** | nothing of ours is queued, so nothing to lose; CC keeps its own queue | stays in `queueStore` and drains when the pane next reads ready | the queued list stays on screen |
| **resume (`--resume`) into the same tab** | a queued item composed against a DIFFERENT session is dropped and SHOWN, never auto-fired (`dropForeign`, T1419 #20 - the "ghost C") | same rule, same store | the "composed for another session" list, copyable |
| **close the pane** | the close guard asks first when the pane is busy or the queue is non-empty (`src/lib/close-guard.ts`); confirmed close kills the child and drops what the launcher held | same | the confirm dialog names what would be lost |
| **park** | nothing is sent; the text AND its attachments leave the composer for the room (T1757) | same | the waiting-room chip and list; "N parked" |

## The three states the UI is allowed to report

The rule (card L21): **only what can be observed.** An inference dressed as a fact is the defect this
card exists to remove - the launcher used to draw a bubble the instant it wrote to the PTY, which is
"we typed it into a terminal", not "Claude Code has it".

| state | what it means | the evidence behind it |
|---|---|---|
| `queued locally` | the launcher is holding it | the item is in `queueStore` (a `-p` pane) or in the waiting room (parked) |
| `delivered` | the transport's own record of the message came back | a `user` record for that text arrived from the transcript / stream (`isLocalUserEcho` matched an already-painted bubble) |
| `unknown` | it was written, and nothing has confirmed it yet | the write succeeded, no matching record yet - printed only after a grace period, because the normal case confirms in well under a second |

`delivered` is never asserted from a successful write: on PTY a successful write means the bytes
reached a terminal, and the CR can still land on a menu, a dialog, or a CLI that is busy redrawing.

## Tracing one message end to end

`node scripts/message-trace-s845.mjs --port 1446` drives the armed audit instance and prints the
timeline of ONE message across the hops that can each be observed independently:

```
composer (driver /ui/type + /ui/key Enter)
   -> launcher log line          (write_session ... session=<id>)
   -> PTY bytes                  (LC_PTY_RAW_DUMP, the bracketed-paste wrap and the CR)
   -> Claude Code's transcript   (the user record with that text)
   -> the assistant's first record (the turn started)
```

Each hop prints its own timestamp and the delta from the previous one, and a hop that cannot be
observed says why instead of being interpolated (for example: no `LC_PTY_RAW_DUMP` in the
environment -> "PTY bytes: NOT ARMED"). `--interrupt` adds an Esc mid-turn and a second message
after it, which is how the queue behaviour above was checked rather than assumed.
