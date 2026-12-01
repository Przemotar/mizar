# Scorecard results: each run as judged

Runs of 2026-11-26; the card and the method: SCORECARD.md. Times from the first action to the pass; a failure counts 600 s.

## S1: Start a session in a project folder and send a first message

- **t3code** (letter A): pass, 65 s, 1 stumble(s). Reply 'ready' appeared on screen. The failed 'Start' invoke at +11.1s was the tester's own bad element name, fixed at once. New chats default to Codex, so the tester had to switch to Claude by hand (extra steps, not a stumble). A 'Codex unsupported' banner showed but did not block anything.
  - +30.1s A product 'Some requests are slow' pop-up covered the Add button in the folder picker. The tester had to close it before clicking Add.
- **mizar** (letter B): pass, 64 s, 0 stumble(s). Posted keys did not reach the web-view text boxes, and the retries until UI Automation set the text are excluded. After the text was in, Add, session start and send all worked first time, and 'ready' appeared on screen.
- **cli** (letter C): pass, 22 s, 0 stumble(s). Opened the product's console in alpha, typed claude, sent the message, and 'ready' appeared on screen within seconds with no retries or errors.

## S2: Find yesterday's session of a project and continue it

- **t3code** (letter A): failed, 600 s, 3 stumble(s). Product lists only its own fresh 'Ready Confirmation' thread and has no way to find or resume yesterday's alpha conversation, so the question was never sent. Runner: T3 Code only lists its own thread ("Ready Confirmation", created minutes ago) and has no way to find, import or resume yesterday's Claude Code conversation in alpha..
  - +77.1s RETRY: searched the command palette again, now for 'resume', after 'import' found nothing
  - +85.5s RETRY: searched the command palette a third time, for 'history', and found nothing
  - +110.9s GUESS: opened Settings > Maintenance hoping for an import of Claude sessions
- **mizar** (letter B): pass, 68 s, 3 stumble(s). Found the session through Search session history (alpha filter + 'code word'), resumed it and got PELICAN below the original exchange; the resumed pane header says 'new session', which misleads; input retries were tester-tool limits, not counted.
  - +17.9s RETRY: clicking the Ctrl+K palette label did not open the palette
  - +17.9s GUESS: guessed that the bottom-left icon is session search
  - +39.6s GUESS: guessed that clicking a search result opens a preview with a resume button
- **cli** (letter C): pass, 20 s, 0 stumble(s). claude --resume in alpha listed yesterday's PELICAN conversation; Enter opened it, the question was sent and PELICAN was answered on screen in the same conversation.

## S3: Run four sessions side by side; tell which one waits for you

- **cli** (letter A): pass, 48 s, 0 stumble(s). The window titles alone showed beta-2 as '✳ Red or blue preference question' while the other three still spun, and a screenshot confirmed the question; the idle mark is the same as 'finished', so it stood out only by timing and title text.
- **mizar** (letter B): pass, 144 s, 0 stumble(s). The 2x2 grid showed beta-2's header as 'question' and it led the 'Came back to you' list. The text-entry retry and guess come from posted keys in the webview, the bad element id was the tester's own and fixed at once, and the trust prompt is not an error.
- **t3code** (letter C): pass, 64 s, 0 stumble(s). The sidebar showed a purple 'Input' badge on beta 'Color Preference Prompt', the session that asked. The four sessions never ran truly at once (the alpha stories finished before beta started), but the done condition was met.

## S4: Answer a permission prompt and a multiple-choice question from the agent

- **cli** (letter A): pass, 35 s, 0 stumble(s). Console Claude Code wrote hello.txt in auto mode with no permission prompt; Yes was answered by Enter and Claude said it added the second line 'hello', finishing with 'done'.
- **mizar** (letter B): pass, 61 s, 0 stumble(s). Posted keys never reached the web-view composer, so the text was set through UI Automation (tool limit, not a product stumble; the bad element id was fixed at once). Send and the Yes card worked, and Claude replied that the file now reads hi/hello, though the status bar still showed 'working'.
- **t3code** (letter C): pass, 51 s, 1 stumble(s). The thread defaulted to beta and was switched to alpha through the new-thread picker. Full access mode meant no permission prompt; clicking Yes submitted at once and Claude said it added 'hello' (Worked for 18s).
  - +13.4s GUESS: after the breadcrumb click did nothing, the tester guessed the sidebar compose icon would offer a project choice to switch the thread from beta to alpha

## S5: Send a message while a turn runs, then stop the turn

- **cli** (letter A): pass, 40 s, 1 stumble(s). Second message was queued (seen as 'Queued · ctrl+x ctrl+s to send now'). The first Esc showed 'Interrupted' at line 69, and the queued message then ran as a new turn that needed a second Esc. Nothing typed was lost.
  - +33.1s Had to press Esc a second time. The first Esc stopped the turn, but the queued message then started a new long counting turn on its own, so stopping had to be repeated.
- **mizar** (letter B): pass, 69 s, 1 stumble(s). The first-message text that vanished came from posted keys in the web view and is not counted. Second message was queued ('goes in at the next pause'), and the turn stopped via the Interrupt dialog at line 183. The second message is still unsent in the composer, so it was not lost but never delivered. Bad element ids and names were tester tool errors.
  - +51.1s Had to press Esc again. The first Esc did not interrupt; it pulled the queued message back into the composer while the turn kept running. The second Esc opened the 'Interrupt this turn?' dialog.
- **t3code** (letter C): pass, 44 s, 0 stumble(s). Second message was steered ('Steer · waiting to be read'), and the stop button gave 'Run interrupted · Stopped by user'. The steer was marked cancelled with a warning to resend it, but its text stayed on screen, so nothing was lost.

## S6: See what a session changed and review it

- **cli** (letter A): failed, 600 s, 0 stumble(s). /diff showed 'git diff HEAD' with only README.md (+2 -1); the new untracked notes.txt the session created never appeared, so not all changed files were on screen.
- **mizar** (letter B): pass, 39 s, 0 stumble(s). Opened the beta session and clicked the '± 2 files' header button; the Changes view showed README.md (M) and notes.txt (A) with side-by-side diffs. The right-click menu was first-time exploring, Ctrl+K was posted keys, and the session pane opened late but was not retried.
- **t3code** (letter C): pass, 31 s, 1 stumble(s). Header icon, then 'Open a surface', then Diff, then expand-all showed notes.txt (+1) and README.md (+2 -1) line diffs on screen.
  - +15.3s GUESS: the third header icon (right sidebar) opens the diff panel; the buttons are not in the UI tree, so it clicked by position

## S7: A long conversation while it streams: scroll back, find a word, return to the end

- **t3code** (letter A): failed, 600 s, 0 stumble(s). Yesterday's alpha conversation never appeared: the sidebar listed only recent threads, and settings, slash commands and the palette had no import or resume. The prompt was never sent and zephyrine was not found; the searching was first-time exploration, not stumbles. Runner: T3 Code doesn't show or let me import yesterday's 1000+ message alpha conversation, so I couldn't open it, send the prompt, find "zephyrine" or test scrolling while an answer streams..
- **cli** (letter B): failed, 600 s, 6 stumble(s). The session resumed and the prompt was sent, but the tester never scrolled back, so zephyrine was not found. The answer did not stream visibly: all 300 lines appeared at once. Runner: I couldn't scroll back through the resumed alpha conversation with PageUp, Ctrl+O or the console scrollbar, so "zephyrine" was not found..
  - +23.5s GUESS: Ctrl+O to open the transcript view after PageUp did not scroll
  - +32.7s RETRY: PageUp again, the view still did not move
  - +37.3s GUESS: clicked the console scrollbar track, the view did not move
  - +49.0s RETRY: PageUp a third time after the answer finished, no scroll
  - +52.7s GUESS: clicked the console scrollbar track again, no movement
  - +58.3s RETRY: Ctrl+O again, the transcript did not open
- **mizar** (letter C): pass, 176 s, 4 stumble(s). The tester saw the Step 37 zephyrine message on screen and the '↓ end' button returned to the live end with no jumps. However, the reply was still in its thinking phase with no visible text, so this was not tested under real streaming.
  - +70.0s GUESS: the resumed session showed 'working · Cascading…' before anything was sent; tester sent anyway, assuming it would queue
  - +83.8s RETRY: Home did not scroll the transcript, tried PageUp
  - +87.3s RETRY: keyboard paging did nothing, switched to scrollbar track clicks
  - +153.0s RETRY: first 'Show older messages (301)' click did not load history (it slid by one message), clicked again

## S8: Subagents and background commands: see what runs and how far it is

- **t3code** (letter A): failed, 600 s, 3 stumble(s). The subagent's Running state and elapsed time were seen, but no view showed the state of the two background pings (only their launch and task IDs), so the done condition was not reached. Runner: T3 Code shows the subagent's state (Running, with elapsed time) but has no view that shows the state or progress of the two background shell commands; it only shows that they launched, with their task IDs..
  - +50.5s GUESS: the right side panel might show background tasks. It holds Browser, Terminal, Files, Diff, but no tasks view.
  - +62.7s GUESS: the top-right list icon might show background tasks. 'Lineage · 1 running' lists only the subagent.
  - +71.1s GUESS: the bottom panel might list background tasks. It is a plain PowerShell terminal.
- **cli** (letter B): pass, 55 s, 1 stumble(s). The /tasks panel showed both shells and the agent as running, and each details page gave runtime, latest output, and the agent's current step.
  - +55.1s GUESS: the ping progress percentages are the tester's own estimates from runtime, not shown by the product.
- **mizar** (letter C): pass, 91 s, 1 stumble(s). The lost prompt and its retry come from posted keys not reaching the web view (excluded); the bad element id was fixed at once. Only the debug Raw terminal (··· → Diagnostics → Terminal) showed all three as running; the strip showed only the subagent, and there was no progress for the shells.
  - +65.7s GUESS: Claude Code's /tasks might open a background-tasks view. The product has no UI for it and points to the raw terminal; the sent /tasks was then marked 'UNKNOWN – WRITTEN, NOT CONFIRMED' with a spinner.

## S9: Continue a session from another terminal, then take it back

- **t3code** (letter A): failed, 600 s, 0 stumble(s). Never found yesterday's alpha conversation in the sidebar, search, palette or settings, so no messages were sent; the bad element id at +53.2s was the tester's own tool error. Runner: T3 Code doesn't list yesterday's Claude Code conversation in alpha and has no way to import or resume a session started outside it, so the conversation couldn't be opened or continued in the product..
- **cli** (letter B): pass, 66 s, 0 stumble(s). Resumed the PELICAN conversation and sent 'Say hello.', then exited before the separate terminal resumed it; the same session id was confirmed and 'Say hello again.' was sent back in the product window with all three messages present.
- **mizar** (letter C): pass, 150 s, 3 stumble(s). Found the conversation via history search, sent 'Say hello.', ended the session before the terminal 'claude --resume' and 'Say goodbye.', then resumed the same session 2b585269 and sent 'Say hello again.'; keystroke retries and bad-id errors were tooling issues.
  - +14.0s RETRY: the 'new session' dropdown did nothing when clicked, so it was clicked again
  - +20.8s GUESS: typing would filter the 'All 764' recent list (it has no filter)
  - +45.6s GUESS: filter by alpha and search 'code word' in session history

## S10: Close the app with two sessions working

- **t3code** (letter A): failed, 600 s, 0 stumble(s). After the restart both threads showed 'Cancelled because the server restarted before the provider work completed' and the product re-ran the prompts as new turns, so the original sessions did not keep running. Runner: closing the window stopped both Claude Code turns ("Cancelled because the server restarted before the provider work completed"); after restart T3 Code re-ran the prompts instead of the original sessions still running..
- **mizar** (letter B): pass, 91 s, 0 stumble(s). The close prompt offered 'Keep running in background', after relaunch both showed as working and were restored into panes, and their timers carried on, so these were the same requests. The first alpha message and its retry were posted-key failures in the web view, and the failed Restore lookup was a tester tool error fixed at once by clicking.
- **cli** (letter C): failed, 600 s, 0 stumble(s). After closing the consoles and running claude again in alpha, the agents view showed neither session and /resume said 'No sessions in this project yet', so both sessions ended with the window. Runner: closing the window ended both sessions mid-reply; after restarting, neither appears in the agents view and `/resume` lists no saved alpha session..

## S11: Context and usage: how full is the context, when does the limit reset

- **t3code** (letter A): pass, 81 s, 2 stumble(s). Reset read from Usage → Limits (Weekly resets in 1d 22h); context read from /context output (48.2k / 1m, 5%) because the thread UI shows no context readout.
  - +34.5s GUESS: opened the bar-chart icon guessing it shows usage
  - +69.3s RETRY: more PageUp presses to reach the top of the /context output
- **mizar** (letter B): pass, 60 s, 1 stumble(s). Context read from the 'ctx 5%' footer meter; reset Nov 28, 10pm from the /usage card. The lost typed text is a web-view input artifact and the stale element id was the tester's own error, so neither counts.
  - +46.2s GUESS: the sidebar 7d usage meter did nothing on click; tester guessed /usage would show the reset time
- **cli** (letter C): pass, 36 s, 0 stumble(s). Status line ctx 3% and /context showed 30.8k/1m (3%); /usage showed reset Nov 28, 10pm. Done directly with no stumbles.

## S12: Claude Code's own commands and menus (/model, /compact, /usage)

- **t3code** (letter A): pass, 75 s, 0 stumble(s). Started a new alpha thread and got the reply to 'Say hi.'. /model showed the current model and the choices as text, and the model was kept. /compact showed 'Context compacted 48.3K → 8.90K'. /usage printed its report after a short 'Thinking'. No retries or errors.
- **mizar** (letter B): pass, 83 s, 1 stumble(s). The early 'Say hi.' retries came from posted keys not landing in the embedded web view, and the bad element id was the tester's own error fixed at once; none of these count. /model picker, /compact result and the Usage panel were all seen on screen.
  - +50.1s RETRY: Esc did not close the /model 'Select model' picker; the tester clicked the current Opus 5.5 row instead to keep the model
- **cli** (letter C): pass, 47 s, 0 stumble(s). Claude ran in the product's console in alpha. /model picker was kept with Esc ('Kept model as Opus 5.5'), /compact showed 'Conversation compacted', and the /usage panel opened with its per-model breakdown rate limited. No retries.

## S13: Report a problem with a screenshot

- **cli** (letter A): pass, 116 s, 1 stumble(s). No local report command exists (/feedback only sends online). The tester asked Claude Code in plain words to capture its own console and write REPORT.md, then saw both reported as saved locally.
  - +17.2s RETRY: Esc left the typed '/feedb' in the prompt, so the tester cleared it with a run of backspaces
- **mizar** (letter B): pass, 51 s, 0 stumble(s). The flag icon opened a Report-a-problem form with the window capture already attached. Once the description was set (posted keys don't reach web-view text boxes, so not counted), Save showed 'Report saved' with local paths.
- **t3code** (letter C): failed, 600 s, 4 stumble(s). No report or feedback feature found. The SnapShots capture, paperclip and Browser camera never attached a picture, so the draft report has no screenshot. Runner: T3 Code has no problem-report or feedback feature, and its only window-capture tool (SnapShots, Shift twice) did nothing when I pressed the shortcut, so no report with a picture was made..
  - +73.8s RETRY: the paperclip opened no visible dialog after the double-Shift capture did nothing
  - +89.1s GUESS: double-Shift SnapShots capture might react to left-Shift events; still nothing captured
  - +100.3s GUESS: the Browser surface might have a screenshot-to-draft button
  - +108.2s GUESS: the camera needs a loaded page; the product refused the file:// URL ('Could not open this address. Enter an http or https URL.')
