# Changelog — Mizar

Run several Claude Code sessions side by side. Releases newest first; each names the release to go
back to: install that release's installer from the repository's Releases page. Releases before
0.2.0 were not public, so their `Rollback` tags are not in this repository.

## [Unreleased] - fold into the next release's notes at `pnpm release:cut` (this section is not a release)

## [0.2.2] - 2026-12-24 (An installer for macOS)

Rollback: v0.2.1 - an installed copy goes back by installing that release's installer (CONTRIBUTING.md § Release updates).

- **A finished session no longer says "working".** After a short turn, most of all the first of a session, a pane could go back to "working" a second after its end and stay there: nothing told you it waited, and a command you sent was held.

- **A restored pane shows its conversation again.** A session that was open at a restart before its first message kept an empty pane at every later start, however long the conversation had grown.

- **macOS has an installer.** One `.dmg` for Apple silicon and Intel, macOS 13 or later, with updates in the app as on Windows. It is not notarised by Apple yet, so the first start asks (the README says what to click).

- **macOS: a session may ask for what a terminal may.** A command that controls another app, or voice input, was refused without a question; macOS asks you now.

- **macOS and Linux: opened from Finder or a menu, Mizar knows what your terminal knows.** `claude` from npm under nvm, fnm or Volta was "not found", and a provider, a proxy or a key set only in your shell's profile was not used. Mizar asks your login shell once per start.

- **Adapted to Claude Code 2.1.358.** When a subagent asked for permission, the card said "main session" and showed a key hint in its title. It names the subagent again.

- **The start page stays in its window.** Projects in long folder paths pushed its cards out to the right, with a sideways scroll.

- **"Claude Code default" in the model list keeps the conversation.** It restarted the session empty; it switches the model in place now, like every other row.

- **A message your hook blocked comes back to the box.** Its text stayed in Claude Code's own input line, and your next message waited behind it.

- **Your message shows its backslashes.** A command pasted over several lines lost the `\` at the end of each in its bubble (Claude Code always got them).

- **A failed command no longer counts as an edit.** The heading over it said "Edited 1 file" when `sed -i` had changed nothing.

- **macOS: notifications show.** macOS took them and never showed one, because Mizar never asked for the permission. It asks at the first one now. A click still opens the pane, a project's notifications stand together, and opening the pane takes its notification away. A Mac that ran Mizar 0.2.1 or older has them off: Settings > Attention leads to macOS's switch.

- **macOS: the window opens at once.** It stayed hidden for three seconds at every start, waiting for a first frame that macOS does not draw for a hidden window.

## [0.2.1] - 2026-12-22 (Terminal opens your own terminal; Opus 5.6 and Sonnet 5.6)

Rollback: v0.2.0 - an installed copy goes back by installing that release's installer (CONTRIBUTING.md § Release updates).

- **Terminal opens your terminal.** Terminal in a pane's menu opens the session as Claude Code itself, in your own terminal, ready to type in. The pane keeps showing it live, and a message you send there takes it back. It used to open a window of Mizar's that held one dead line when the session was already open elsewhere.

- **Adapted to Claude Code 2.1.354.** Opus 5.6 and Sonnet 5.6 have their price, window and default effort. The effort shown for a new session follows Claude Code's rule on every model from Opus, Sonnet and Haiku 5.5 and Fable 5.2 on: a level saved for all models does not count there, and Mizar said it did.

- **Uninstalling with winget opens no window.** `winget uninstall --silent` still showed the uninstaller.

## [0.2.0] - 2026-12-22 (The first public release)

Rollback: v0.2.0-rc.3 - an installed copy goes back by installing that release's installer (CONTRIBUTING.md § Release updates).

The first public release. Mizar shows several Claude Code sessions in one window and tells you which one is waiting for you. Windows has an installer (not code-signed yet); macOS and Linux build from source. The [README](README.md) has the features and the known limits; the list below is what changed since the last private build.

- **A picture is sent once.** A picture with no words, sent to a session Mizar had just attached to, went twice: Claude Code shows it as "[Image #1]", Mizar waited for its file name, took it for lost and pasted it again.

- **The file preview saves what you see.** An edit to a file opened from a session in a worktree was written over the project's main copy. It goes into the file you see now. A file Claude changed after you opened it is not written over without asking, edits you have not saved are there when you open the file again, and Windows line ends are kept.

- **Enter works while a session starts.** Words typed in the first seconds were kept in the box, but their Enter did nothing. The message waits now and goes by itself once the session is ready.

- **Your words go once, and where you meant them.** "Send now" on a waiting message is off while a question is open: its Enter would have answered the question. A second Enter while a command or a message to a subagent is on its way sends nothing more, and what you type meanwhile stays in the box. A message already on its way cannot be edited or removed as if it were not (Esc stops it). Edit on a waiting message moves what you were typing to the stash. Two subagents asking for the same command can be answered one right after the other.

- **Closing a pane loses nothing you wrote.** Messages that still waited, and the files in the box, went when a pane was closed with its session kept running. The files come back with the text, and the messages stand as parked: they go when you send them.

- **Small things on the main screens.** In the smallest window on macOS, with the sidebar hidden, the corner pane keeps its close button. The buttons of a session's row no longer cover half of its state. The sign-in window says one thing while you sign in in the browser, the search says how far back it looks, and a question held back says plainly what to do first.

- **More of what a downloaded folder cannot do.** Before you trust a folder in Claude Code, a new worktree runs none of its hooks and `/mcp` starts none of its servers. A repository whose Git files point at a server gets no Git from Mizar, and neither such a repository nor a file name in a conversation makes Windows sign in there. Mizar started from a terminal in a cloned folder no longer takes that folder's project list for yours, and a click on a folder never opens a program of the same name beside it.

- **Uninstalling leaves Claude Code as it was.** With "Usage from every session" on, the uninstaller left Claude Code's status line pointing at a program that was gone. It takes that step and the `mizar` command out first. A linked `settings.json` stays a link.

- **The first session on a new computer starts with cards, not a terminal.** Claude Code asks a newcomer for its text style and shows its security notes before the first session; both are cards to click now, instead of a raw screen Mizar "cannot read". The first window fits a small screen, and the row about a newer Claude Code comes only when it is about a month ahead of what Mizar was tested with.

- **Clearer first minutes and main screens.** Two outside readers went through them. The list of sessions uses the free room and is no longer cut in half; a session whose first message is on its way says "sending", not "0s · warm"; how long a background session works is never cut off; a project just added scrolls fully into view; Claude Code's security notes are headed "Before you start"; the sign-in window, the start page, the settings and a waiting question use plainer words. A picture parked without words offers no Copy.

- **A lighter start.** For the first 12 seconds after the window opened, Mizar measured every pane in every frame for its own log, up to a third of the time the page has with nine panes. A released build no longer does.

- **Smoother with several sessions working at once.** Panes you are not in draw what arrived together, about twice a second, instead of one frame per message each. The end of a turn and a question still show at once, and so does everything waiting when you click into the pane.

- **An answer stays marked until it lands.** After a click on "Yes" or on a question's answer the card looked untouched for half a second. The chosen row stays lit now, the others step back and the card says "Sending your answer…".

- **Every choice in view.** With four panes, the card that asks about an edit was taller than its pane and hid "No". It shows fewer unchanged lines there.

- **A question arrives without a blank pane.** In a small pane the conversation was gone before the question's card could be seen. The first sound of a run no longer holds up the app at that moment either.

- **Open sessions by their title in Ctrl+K.** The palette listed them as "notes · notes"; it names the project and the session's title and finds them by either. The close question and two settings no longer point at a sidebar section that is gone.

- **A softer working sweep on the light theme.** The light that runs across a working session drew a grey smear there; it is as faint as on the dark theme now.

- **No pause at the first code block.** The first highlighted code after a start froze the app for a moment while some 300 languages loaded at once.

- **New rows no longer twitch.** While an agent worked, each new row was drawn once below the bottom edge and jumped into place a moment later. It appears in place now.

- **Unsent text of several paragraphs stays whole.** The "Unsent text" row moved only the first paragraph to your message box and cleared the rest. It says now that there is more, and Claude Code can set the whole text aside. Rewinding to such a message, or stopping it before a reply, brings all of it back.

- **A shorter README.** The long lists have their own pages: docs/features.md and docs/comparison.md.

- **A downloaded folder cannot start a program through Git.** Mizar asks Git about a project's folder by itself. A folder from a zip or a shared drive carries its own Git settings, and through a submodule, a hook, a signature check or a missing object they could start a program of its own, before you had trusted the folder. None of these runs on Mizar's own reads now, and such a read never goes online. A new worktree, which you ask for, still runs the project's checkout hook. A submodule shows as changed when its commit moved, no longer for edits inside it.

- **Saved terminal screens and pasted pictures go after a week.** When a menu cannot be read, Mizar saves the screen to find out why; those files stayed for good, and the last pasted pictures until the next one. Both are cleared when Mizar starts.

- **A question held back is shown.** When its own input line holds unsent text, Claude Code takes no answer to a question or a permission. The pane says so now, and one click moves the text to your message box and frees the question; a folded paste, which the screen shows only as a label, is set aside by Claude Code and comes back after your next message.

- **Sidebar rows no longer overlap.** A background session with no message yet drew its second line over the row under it.

- **Adapted to Claude Code 2.1.353.** Its questions, permissions, folder trust and first-run setup are read as before. Adding a folder (`/add-dir`) and a plugin marketplace has its text field in the card again: Claude Code stopped drawing a frame around it, and Mizar offered the example as if it were a choice.

- **A quieter first start.** The window for a computer without Claude Code says what happens in two sentences, and the note about background sessions' usage comes only once such a session runs. Claude Code's answer to `/buddy` outside its fullscreen view shows in the pane.

- **A message on its way is left alone.** While Claude Code had not yet taken a message, a held one could go out on top of it, a stop could be forgotten when the session was still starting, and Remote control or a message to a subagent could type into it. They wait for it now, and one Claude Code never takes no longer holds back closing and updates for good. Esc on a message that has not gone out yet stops it for good and puts the words back in the box.

- **Confirm answers only the question you see.** On a slow computer, Confirm on a several-choice question could also pick the first answer of the next one. And the card no longer offers "Chat about this" where Claude Code has no such choice.

- **Claude Code's questions and permissions are read again on its newest versions.** Claude Code 2.1.337 to 2.1.352 reworded the rows under its dialogs and redrew its questions. A permission prompt had lost its tool and command in Mizar, and several-choice questions, the answers' review, Rewind and the feedback and sign-in screens could stay unread. All of them are cards again, and the next change of wording is handled in one place.

- **Artifacts shows every page, and the project's earlier ones.** Pages Claude publishes with its newer artifact tools were missing from a pane's Artifacts panel. They are listed now, and below them the artifacts of the project's earlier sessions, so a new session can open them too.

- **No leftover Mizar processes from the status line.** With "Usage from every session" on, Windows could keep a few status line steps a day that were created and never ran. Mizar ends its own ones.

- **Unsent text comes back with its session.** Closing a pane dropped what you had typed and not sent. It is kept now, and stands in the box when you open that session again. That holds when its first try to open is refused, too.

- **What you click stays where it is.** A row of work opened at the end of a conversation no longer jumps up from under the pointer: its steps open below it. A pane minimized at the end of its conversation comes back at the end.

- **Messages that wait are one list.** A message sent during a turn, one held for after it and one you parked stood in two places with two looks. Each is now one line above the box that says when it goes; its buttons show when you point at it, and a click shows the whole text. In a narrow pane the rows had shown no text at all.

- **No pause once a minute.** Mizar went through the whole day's usage history once for every old session file, every minute; with a few hundred sessions that stopped the window for a fifth of a second or more each time.

- **A message held for after the turn stays held.** Reopening its pane (Take back, a restart with other settings) no longer sends it into the turn that is running.

- **A folder you open cannot start a program through its git settings.** Mizar turns off the filter programs a folder's own git configuration names. It asks Git itself for them now, so no way of writing one slips past it.

- **Restore down gives back a normal window.** After an update or a first start with the window maximised at once, it could keep the size of the whole screen for good.

- **A first message is no longer lost behind Claude Code's first-run setup.** Where Claude Code has never run (a new computer, a new config folder), it asks for a theme, a sign-in method, security notes and terminal setup before its prompt. The pane looked ready, and a message sent then went into the theme picker and its Enter picked a theme. Now a message already sent waits in the tray and goes by itself once the session has started; the pane shows the setup as an open question, and the input box waits until the setup is done.

- **Sign in from the first-launch window.** When Claude Code is installed but not signed in, the window's first step is a Sign in button: Claude Code's own sign-in opens in your browser, with the link to copy if the browser does not open and Cancel sign-in. The terminal command stays below it for a Console account or a computer without a browser. The window checks every few seconds and closes by itself once Claude Code is signed in, wherever you signed in.

- **An MCP server's question is an open question in the pane.** When an MCP server asks you something in the middle of a tool call (a form to fill in, or a link to open), the pane now says "question" and shows Claude Code's rows with Show terminal to answer there. Before, the pane looked busy or idle while Claude Code waited, and a message typed meanwhile went into the form; now the input box waits, and queued messages go once the question is answered.

- **A message is no longer sent twice when Claude Code is slow to show it.** On a busy computer Claude Code can take several seconds to show a message Mizar typed into it (6 to 9 s for a new session's first message). Mizar took that for a lost message and typed it again, so both copies went as one prompt. It now waits 12 s without any sign of the message before typing it again.

- **Entering plan mode shows once.** After Claude entered plan mode, Claude Code's own note "Claude is exploring and planning an approach" also showed as Claude's reply under the "Entered plan mode" row, and stayed below the approved plan and the steps after it until the turn ended. It no longer does.

- **The panes stay on screen when the layout changes.** Opening, closing, minimizing or enlarging a session no longer turns every pane black for a moment: each takes its new place at once, text and all.

- **Clicks answer at once.** Settings, the shortcuts and the history search open without a pause the first time too; a row clicked in Recent shows it right away; a double click on a project no longer starts a second session on the row that moved under the pointer; a resumed conversation and the command palette's rows stand still while the rest loads.

- **No status line processes left behind.** Mizar's step in Claude Code's status line ends within 10 seconds even when Claude Code lets go of it half-way (Windows).

- **Usage from background sessions, offered where it is missing.** When the 7-day gauge has no figure or an old one and Usage from every session is off, a small chip under the gauges says background sessions are not counted; Turn on sets it (it edits Claude Code's settings.json, a copy kept first), No thanks hides the chip for good. It is never turned on without your click.

- **The usage gauges no longer show 0 % from a session that has not answered yet.** A session's status line written before its first reply carries no real figures; it no longer counts. With two accounts in use, the gauges follow the figure Claude Code reported last, no longer the window that resets later.

- **Usage figures without your sign-in token.** The 5-hour and 7-day gauges show only the figures Claude Code itself reports in its status line; Mizar reads no sign-in token and asks Anthropic for nothing.

- **A heads-up before a cold big send.** A session over 200k tokens whose prompt cache has expired opens at once as always; the first Enter of your message shows one line above the box - how long it has been idle, the tokens this send re-reads and what that costs - and a second Enter sends it (Esc keeps the draft). Smaller or still-warm sessions send straight away. Settings > New sessions > Context sets the size (Off, 100k to 500k).

- **A setup command for new worktrees.** Project settings > the branch button on a project: a command run in each new worktree before its session starts (install dependencies, copy a `.env`), kept on this machine, never in the repository. The starting pane shows its output; if it fails you choose to start the session anyway or remove the worktree. Optionally, a worktree is removed when its session ends - only when nothing in it is uncommitted, and its branch only when merged.

- **Rewind to here.** Hover one of your messages between turns and choose Rewind to here: a card opens right under it with Conversation, Code or Both (keys 1 2 3, Enter, Esc), how many turns leave, which files go back and any shell command Claude Code cannot undo, with the rows that would go dimmed. Rewind runs Claude Code's own `/rewind` (Mizar keeps no snapshots); the conversation is cut at your message, a line says what was rewound, and your message is back in the box to edit and send again. A rewound branch stays out of the conversation after a restart too.

- **Add and remove MCP servers in Mizar.** `/mcp` (Claude Code configuration > MCP servers) now has Add a server: a command, an HTTP or an SSE server, its environment variables or headers, for this project only you, this project shared (`.mcp.json`) or all your projects. Remove asks first and names where the server is configured. Both run Claude Code's own `claude mcp add` / `claude mcp remove`, so Mizar keeps no MCP config of its own and Claude Code's answer is what you see. A project server not approved yet shows as Pending approval.

- **A beta channel you can opt into.** Settings > Updates > Channel: Beta gets each release before it becomes stable, and a stable release is always a beta someone already ran. Switching back to Stable keeps your beta until a stable release passes it. Your settings are copied, never converted, when their format changes, so going back to an older Mizar finds them as it left them.
- **Open sessions is an inbox.** The list answers "what came back to me": the sessions that wait for you on top (a permission, a question, your turn, an error), the newest first; the working ones folded into one "N working" row; the ones you have seen under them. Hover a row (or press E / H on it) to Settle it out of the list until it comes back to you; every row action shows Undo for 5 s (Ctrl+Z, ⌘Z on a Mac).
- **Fewer, truer notifications.** A finished turn waits 5 s before it notifies (a subagent or a background job often wakes the session again a moment later), a session Mizar sees for the first time (at start, on a take over) says nothing, and a subagent's report is no longer a notification of its own. On Windows each session's notifications stack under its project in the Notification Center and leave it when you open that pane; a question stays on screen until you answer. With Mizar in front, a session whose pane is minimized gets a small notice in the corner instead. Settings > Attention > Notifications holds every rule.
- **The first run starts from your own folders.** With no project yet, the window lists the folders Claude Code worked in over the last 90 days (read from its own history; the ones with three or more sessions already ticked), and one click adds them as projects. Another folder and a new empty project are still one click away.
- **Claude Code's updates in Settings.** Settings > Updates shows the Claude Code you have and, when a newer one is out on its channel, an Update Claude Code button that runs Claude Code's own `claude update` and says what it reported. The check asks Claude Code's release server for one version number, only when that page opens.
- **`mizar --resume <session id>` brings a session back into a pane.** Started a second time with it, Mizar shows that session (the pane that has it, or a new one in its folder). When a `mizar` command is on your PATH, Claude Code's own exit hint in a Mizar pane names it instead of `claude --resume`.
- **Retry when it can help, the reset when it cannot.** When Claude Code gives up on a request that a later try can fix (the servers overloaded, a dropped connection), a Retry button under the red line sends your last message again, once, with its files. When you have hit a usage limit, the line says when it resets and offers Resume at reset (your message goes again a minute after) or Snooze until reset (the session stops waiting for you and asks again then). Errors that would fail the same way again (login, model, billing) offer nothing.
- **The sidebar says what each background session is doing.** Running in background and Elsewhere on this machine show one word per session - working, needs you, done, idle - read from Claude Code's own session list (`claude agents`), with its session files as the fallback. On Windows, Mizar now also answers Claude Code's status channel, so a pane records what the session reports about itself on both platforms.
- **Sending while a turn runs follows clear rules.** A slash command typed while Claude Code works waits in the tray ("a command - runs when this turn ends") and runs when the turn is over, so it never lands in the middle of the agent's work; the waiting messages stay editable. When you stop a turn, anything Claude Code never read - a message it had taken in but not answered yet, a message waiting in Mizar - comes back into the input box with its files, and nothing of yours is sent after you said stop.
- **Install Claude Code from Mizar.** On a computer without Claude Code, the "Claude Code not found" screen has an Install button: it opens a terminal window running Anthropic's own installer (the command the screen shows), and the screen closes by itself once Claude Code is there. Mizar then asks you to sign in in its own window; the terminal starts no sign-in of its own, so there are never two at once. Nothing runs without the click, and every line it runs is on screen.
- **A session moved into a worktree is found where it went.** When Claude Code moves a session's transcript into a worktree and back, the pane follows it to the folder the transcript itself names, before searching every project.
- **Claude Code 2.1.332's screens as cards.** The panels that had only Claude Code's own screen now open as cards in the pane: /chrome, the info panels with only Esc (/goal, /tasks, /workflows, /mobile, /ide), the Enter / Esc panels (/passes, /usage-credits, /privacy-settings), a typed /rewind's list, /add-dir's path, /autocompact's slider, the multi-select panels (/import, /auto-mode-setup), /artifacts and /login's new sub-screens; /branch keeps the pane on the new branch, and /desktop says where the session went and offers it back.
- **Conversations hold still and stay whole.** A message sent while Claude Code works is still there after a restart or a resume (it was left out of the reloaded history). A conversation at its end no longer jumps up and down by itself, and a pane you are not typing in keeps following new text. What stands above the input box - the subagents' panel, the task list, a recap - no longer moves the text you are reading when it comes, goes or folds, each reply lands in place, and a long conversation is not cut while you read above its end. The composer of a pane waiting for you no longer stands on a black band. A restored pane shows one loading state, then its history. A rewind to a conversation's first message stays rewound when the session is resumed. After /clear, a session running in Claude Code's background is one row in the sidebar, and End session ends it. Full window follows the session you pick; closing a pane never puts the focus on a docked one; messages held in a pane's tray and its unsent text come along when the pane is reopened; Recent leaves out sessions still running in the background; a resumed session names its model at once; an update keeps the window's size.

- **Fixes since rc.3.** A worktree starts from the repository's own default branch (it assumed origin/master); a repository with Git LFS works again in every git view; a pane keeps taking its own titles after /clear or /branch; the folder-trust and new-MCP-server cards show again at a session's start; closing a pane while its worktree setup runs starts no session, and a setup that leaves a process in the background ends when its command does; Recent > All's Project filter shows whenever the list holds more than one folder; a docked pane's tooltip says its age once; search results show English weekdays; a new pane keeps its 'seen' time; a lost Enter is sent again even when an earlier turn's text is still on screen; only your installed copy updates the `mizar` command. A web search or a web fetch that is running no longer shows Claude Code's raw `Web Search("…")` row as if it were the reply. The activity line of a session calling an MCP server ("Calling …, running 1 shell command") stays put instead of blinking, and that row is never shown as the reply. Answering a question card no longer brings the card back for a moment when Claude Code writes the answered question to its transcript. The conversation no longer jumps up and down while a session works: the rows under the spinner (each quick tool call's command, the tool's description) keep their height through a run of calls and give it back once the work settles, and the message above a waiting permission card stays put instead of coming and going with Claude Code's blinking tool row. A permission card no longer loses what it read when Claude Code 2.1.334 starts Mizar's own plugin a second time in one session. Claude Code 2.1.334's question about sharing a session transcript shows as the survey row again (Yes, No, Don't ask again), instead of as reply text. On the Mac a file dropped from Downloads, Desktop or Documents is read by the session without Claude Code asking each time (Mizar's own copy of it is readable to its sessions). A plan Claude asks you to approve shows in the conversation as Claude Code shows it - approved or not, where it was saved, and the plan itself - and entering plan mode reads "Entered plan mode".
- **Claude Code 2.1.334's new commands.** /sandbox opens as a card with its three tabs (Mode, Overrides, Config): each mode and override is a click, Config lists what the sandbox lets through, Close leaves it. /access shows its panel as a card, and /restart keeps the pane on its session. Panels in a pane are read again where Claude Code now draws a different rule above them (/access, /tasks and their kind).
- **/plugin as Claude Code 2.1.334 draws it.** The card reads the new /plugin again: its tabs (Built-in among them) as clicks, the lists with their sections and marks, a plugin's or a marketplace's page with its rows and actions, a built-in plugin's options (◀ ▶), Space to turn a plugin on or off, favorites, a marketplace's update and turn-off keys, and search. On 2.1.334 the old card showed none of it.
- Adapted to Claude Code 2.1.352 (and 2.1.353's folder trust question): /changelog and /notifications as cards, its new bookkeeping records known, and the models read from the list Claude Code keeps, since its program no longer holds them.
- Adapted to Claude Code 2.1.334: its new commands (/sandbox, /access, /restart) and its new /plugin as cards, the survey's new share question, two new bookkeeping records known (no more warnings in the log), and Mizar's own plugin kept whole when Claude Code starts it twice.
- Adapted to Claude Code 2.1.332: its new hook event (`PreSkillShellCommand`) is known, the `/` list is read from its own menu (the same commands as 2.1.331), and its screens open as cards (above).
- Adapted to Claude Code 2.1.331: its new bookkeeping records are recognised (no more warnings in the log), the permission card reads its prompt as drawn on 2.1.331, and the `/` list has its new built-in entries.

## [0.2.0-rc.3] - 2026-11-23 (The 0.2.0 candidate, third cut: resumed sessions continue, docs a stranger can follow)

Rollback: v0.2.0-rc.2 - an installed copy goes back by installing that release's installer (CONTRIBUTING.md § Release updates).

- **A session you resume from Recent goes on as the same session.** A session that runs in Claude Code's background keeps the options it was started with, and Claude Code made a copy of it under a new id whenever Mizar passed its own flags on a resume; each resume left another row in Recent. Mizar now wakes such a session with no flags, so it continues under its id with its own options; a model or effort you pick for the resume still applies (Claude Code then makes the copy) (B597).
- **A resumed session shows its history once.** When Claude Code continues a resumed session under a new id, the new transcript starts with a copy of the old history; the pane drew that copy a second time, stamped with the time of the resume. The copy is now skipped (B596).
- **The subagents strip lights as one row on hover**, the "N done" chip included (B592).
- **The README and CONTRIBUTING say what the code does**: workspace trust is a card you answer, Linux is build-from-source only, the app's identifier and CI are current, and the changelog before 0.1.50 is summarised.
- Adapted to Claude Code 2.1.330 (nothing in it moved a screen Mizar reads).

## [0.2.0-rc.2] - 2026-11-21 (The 0.2.0 candidate, second cut: starts on a clean Windows)

Rollback: v0.2.0-rc.1 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Mizar starts on a Windows without the Visual C++ runtime installed**: the app and its session host carry the runtime themselves again; the 0.2.0-rc.1 installer stopped at "VCRUNTIME140.dll was not found" on a clean machine (B595).

## [0.2.0-rc.1] - 2026-11-21 (The 0.2.0 candidate: Mizar, its new name and icon)

Rollback: v0.1.98 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Coorbit is now Mizar**: a new name and a new icon (the letter M drawn as a constellation of panes). Your settings and sessions stay where they were. `mizar://focus/<slot>` links work, and so do the older `coorbit://` ones; a project's `.mizar.json` is read, and an existing `.coorbit.json` still is (B590) A Coorbit 0.1.x installed on Windows updates itself to Mizar and stays installed beside it with its old shortcut: uninstall it in Settings > Apps.
- **A short reply no longer shows twice** while its turn still works, and two messages you typed while Claude worked, taken by Claude Code as one turn, show once - with their pictures (B587, B583).
- **An indented paragraph in your own message stays text**, with its indent, instead of turning into a code block (B591).
- **A subagent Claude Code moved to the background** now says when it finished, failed or stopped, instead of "in background" for good (B581).
- **The "Wrote" list of a shell command is right more often**: a heredoc's text, a comment and an arithmetic test no longer name files (B582).
- **The shifted-screen fix now also covers sessions run without the session host** (B586).

## [0.1.98] - 2026-11-20 (Claude Code read right: no shifted screens, cards from proven calls)

Rollback: v0.1.97 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Claude Code's screen no longer comes in shifted by a column**: a session shown through Claude Code's background service could have its whole screen drawn one column narrow, which broke the cards, the live reply and the turn's end; the session host now puts such a console back on its grid (B571).
- **A permission card shows a call's content only when the screen proves it is that call**: Bash, PowerShell, Fetch, Write, Edit, NotebookEdit and MCP cards take the command, file or arguments from the tool call Claude Code wrote down, never by guessing between similar calls, never for a subagent's prompt; otherwise they show Claude Code's own text (B585).
- **Cards say what Claude Code says**: "permission" in the header and sidebar for a permission, the file name on a Write card, a ticking "auto-deny 1:58" in the card's head, no Claude Code key hints in the options, one neutral commit button on every card in a pane (B585).
- **Questions read right**: the review step of a two-question form, a single question's topic, the MCP server card with its title first, a question left to chat said once (B585).
- **/plugin opens as a card while it loads; /usage and /cost carry "What's contributing" and the Session block** (B585).
- **Subagents and turns**: a finished subagent no longer shows as running, background agents' reports sit in the order Claude Code shows them with its "Waiting for N background agents" line, a message you typed during a turn no longer hides the live reply (B585).
- **Smaller**: thinking times rounded as Claude Code rounds them, "Ran a command" for a shell redirect, a hook's refusal shown open, the plan banner stays while a dialog is up, the sidebar keeps "subagent 0:07" whole, no "0 running" chip (B585).

## [0.1.97] - 2026-11-20 (The ring follows you, permission cards from the tool call, the audit's picks)

Rollback: v0.1.96 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **The ring follows the pane you are in**: a click anywhere in a pane, or Tab into it, makes it the active pane, so the ring is never on another one while you type (B575).
- **A permission card shows the real command**: its command, description and title come from the tool call Claude Code wrote down before asking, not from the screen, so a shifted screen can no longer put Claude Code's "Tip" line in the command box (B571).
- **A narrow pane keeps its status word whole**: the session name gives way first, then the changes chip and the remote mark; the status shortens only in a corner pane (B576).
- **Amber means "needs you" only**: the cards' header dot, the context chart's new-token bars and the "Editing queued message" strip are neutral; "Remove from the list" is red (B578).
- **An open group shows each picture once**, on its rows; the header carries them while the group is folded (B577).
- **The subagent view has a thin neutral frame** instead of the blue one (B579).
- **From the audit's run on real Claude Code** (B573): the changes chip counts only edits that ran, not ones waiting for your approval; a call a hook refused reads "Blocked" in the sidebar; Claude Code's "MCP server choices apply to this session only" notice reaches the pane; a subagent moved to the background says so; a reply to a message you typed while Claude worked sits under the right prompt; a finished command's "Running…" line goes away; `echo x > file` reads "Wrote", not "Edited"; an MCP tool's description no longer shows as a red warning; a tall file prompt no longer describes "No" as "↑ N more lines".
- **Updates must name their version in the signature**, so an old release cannot be served under a newer number (B574).

## [0.1.96] - 2026-11-20 (The first audit: cards that fit, updates proven, Claude Code 2.1.329)

Rollback: v0.1.95 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Adapted to Claude Code 2.1.329**: `/usage` and `/cost` open as a card again (2.1.329 changed the report's last line); the `/` list has the new descriptions of `/clear`, `/tasks` and `/teleport` (B572).
- **A question taller than its pane shows the question**, not the card's foot, in a grid of small panes (B566).
- **Menus in the status line stay inside the window**; a long note under the effort menu wraps (B567).
- **The first-message tip and the box under a card say the right thing**: no "type it in the field below" while a card has replaced the field, and "Finish signing in" under the sign-in card (B565, B568).
- **The `/` list shows each kind once while you type**, and a worktree session's initials skip the branch glyph (B569).
- **The `/usage` card says plainly which end of a long report is cut** (B570).
- **Updates and Report a problem point at the public repository** (B424).

## [0.1.95] - 2026-11-19 (Ready to export: the publish gate, the installer's session host, safer reports)

Rollback: v0.1.94 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **With Claude Code missing, only the "not found" screen speaks**: no version banner or sign-in error stacked on it (B563, added to these notes after the release).

- **Adapted to Claude Code 2.1.328**: every screen Coorbit reads parses as before; the `/` list has the new `/code-review` description.
- **Claude Code is found where WinGet, scoop and the native installer put it**, and the "Claude Code not found" screen leads with the native installer (B561).
- **Report a problem keeps your account name out of the public issue**: also inside Claude Code's project folder names, in the title and in a session named after your home folder (B560).
- **The Windows installer carries the session host**, so an installed copy runs sessions the same way a built one does (B556).

- **Quiet hooks leave the done line alone**: a hook that ran at the end of a turn, succeeded and said nothing is no longer counted as "· N hooks"; one that failed or answered still is (B549).
- **No more unreadable sessions under Elsewhere on this machine**: a script's `claude -p` run that keeps no transcript is not listed (B550).
- **A closed pane's session no longer flashes into Running in background** while it is being ended, and a session is never listed twice there (B552).
- **The banner names the version the session really runs, and your plan**: the version comes from the session's own Claude Code process (an update under a running Coorbit no longer leaves it stale), and the model line ends with the plan the way Claude Code prints it, e.g. "· Claude Ultra" (B553).
- **The pane you are in wears a ring**: a 3 px ring marks the active pane in every layout and both themes, so after a toast's Open you see at once which session it was (B554).
- **A background session is listed by its name**: Running in background shows the session's own name first and its project after it (B540).
- **The 5-hour pace no longer reads too fast**: an idle session repeating an old limit figure counts once in the %/h, not at every redraw (B387).
- **Running in background and Elsewhere on this machine take less room**: one line per session, its actions on hover or keyboard focus (B551).

## [0.1.94] - 2026-11-19 (background sessions edit in place, a model change keeps the pane, the first message of a new session arrives, the Remote Control link in the header)

Rollback: v0.1.93 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Background sessions edit in place again**: a session Coorbit starts in Claude Code's background works in the project folder, not in a new worktree (B538).

- **A model or effort change keeps the pane**: picking a model or effort in a live session switches it there (`/model`, `/effort`, Claude Code's global default put back), even before its first message; the pane no longer closes and reopens for seconds (B542).

- **The first message of a new background session arrives**: Claude Code drops what reaches a session started in its background while its start-up hooks still run; the first message is now pasted again until it shows on the input line, then sent (B541).

- **A new session opens faster and closes at once**: the pane attaches as soon as Claude Code knows the session (B532); a confirmed close removes the pane at once while the process ends behind it (B539).

- **The Remote Control link lives in the header**: the "remote" mark opens what Remote Control does, the link, Open in browser and Copy link; the conversation no longer repeats the line (B545).

- **The line under Claude Code's live row reads as its sub-step**: it starts with Claude Code's own ⎿ corner (B544).

- **Recaps only when you were away**: the pane tells Claude Code whether you can see it, so its recap comes only when you were away, and shows only as the card above the input (B534, B535, B537).

- **Background shells**: the background-commands chip has a caret like the other trays, "N shells still running" on a done line opens it, and a shell writing to its own file is followed there (B536).

- **A background session cleared while Coorbit was closed** is followed to its new conversation (B533).

- **Tray toggles are measured**: a jump of the conversation when the Tasks or Subagents tray opens is written to the app log with its numbers (B543, for the next report).

## [0.1.93] - 2026-11-18 (the hooks on the done line, a recap card, one row for tasks, Claude Code 2.1.327, no false menu in named sessions)

Rollback: v0.1.92 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Adapted to Claude Code 2.1.327**: the `/` list (five reworded descriptions, `/tui` now names `classic`); the question, permission and start screens read as before.

- **The end-of-turn hooks sit on the done line**: "· 2 hooks" at the end of a turn's done line opens what each hook answered (its kind, status, time and output; an empty `{}` says so), instead of a "Hooks (2): a hook produced output" row after almost every turn. A failing hook still gets its own row.

- **Claude Code's recap reads where you look when you come back**: the latest one is a "While you were away" card above the input until you send or close it; the conversation keeps a thin "※ recap" marker that opens its text.

- **Tasks, subagents and background commands share one row**: the task list sits beside the background commands and the subagents, in the conversation's width, folded to one line (the count, a progress bar, the task in progress); one of them opens at a time, under the row.

- **No false "WAITING FOR YOUR ANSWER" in a named session**: Claude Code 2.1.327 writes a session's name into its input box's border, and a reply with a numbered list could pass for a menu the pane could not read; the box is found again (so are the done line, a plugin's status line and the idle exit).

- **More of what Claude Code shows is drawn**: the Remote Control line ("/remote-control is active · Continue here, on your phone…"), a hook stopped at its time limit, and a hook that refused a tool call.

- **The pane's buttons come first in a narrow pane**: the changed-files chip and the remote mark give way (the chip first, then the word "remote") before minimize, pop out, full window, ⋯ and close.

- **Sessions live in Claude Code's background**: a new session starts as a Claude Code background session and its pane shows it, so your phone or `claude agents` can join a working session without ending it; the pane then says "Session open in another window" and Take back brings it here again. Closing a pane asks whether to keep the session running in the background or end it, with "Remember my choice" (Settings > New sessions > Closing a pane) (B518).

- **Signing in from the pane**: when the Claude login ends, the session says "signed out" (pane, sidebar, dock) and its pane offers Sign in; Claude Code's login screens show as one card - the method, the sign-in address with Copy and Open, the code field and Claude Code's reason when it refuses a code (B517).

## [0.1.92] - 2026-11-17 (a session that ends says so, Claude Code 2.1.326, the advisor drawn, Chat about this on previews)

Rollback: v0.1.91 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Adapted to Claude Code 2.1.326**: the `/` list (with `/whiteboard`) and the new command-line flags; the question, permission and folder-trust screens read as before.
- **A session that ends says so**: when Claude Code exits, the pane shows "Session ended" with Resume (the conversation continues) or Restart (it died at start-up), instead of a live-looking input box and the whole screen pasted into one paragraph (B513).
- **"Chat about this" works on a question with previews** (B514).
- **Numbered lists in your messages keep the numbers you typed** (B515).
- **The advisor is drawn**: Claude asking the advisor and its answer are two quiet rows instead of "Unknown block type" and raw JSON; `/advisor` answers in the pane without a "no UI" note, and "Advising using ..." no longer repeats as reply text (B516, B522).
- **Opening a session no longer blacks out the pane next to it**: a conversation that a new session squeezed stayed empty until you scrolled it; it now stays drawn and comes back right after the move (B509).

## [0.1.91] - 2026-11-09 (a plugin's status line in the footer, Claude Code 2.1.321, a plugin's prompt card shows only its words)

Rollback: v0.1.90 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Adapted to Claude Code 2.1.321**: Fable 5.2 (the new `fable`) and Mythos 5.2 in the model picker with their context window and prices; `/send-to-project` in the `/` list.
- **A plugin's status line shows in the pane's footer** (the `⚠ <plugin>: ...` line Claude Code pins under its prompt), shortened to fit (B510).
- **A plugin's prompt card shows only the plugin's words**, without Claude Code's closing note to the model (B508).

## [0.1.90] - 2026-11-09 (watched sessions drawn like working ones, changes outside the folder, MCP details, a freeze leaves evidence)

Rollback: v0.1.89 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **A watched session looks like a working one**: a session another program runs is drawn with the same tool rows, groups and cards as a pane Coorbit runs, live, with its input box locked until you take it over (B503).
- **Changes outside the session's folder are listed**: files a session changed in a folder next to its own (a sibling worktree) appear in the Changes view under that folder's name, when Claude Code itself tracked them (B498).
- **An MCP call shows its arguments and result**, as Claude Code prints them (B497).
- **Smoother report clips**: about 8 frames a second on Windows instead of 4 (B501).
- **A freeze leaves evidence**: if the window stops answering for 10 s, the log says so and, on Windows, a dump with every thread's stack is written next to it (B506).
- **The input box shrinks back** to one line after a long message (B507), and **"Load full history" after a resume** shows each turn once (B494).
- **Lighter on the CPU**: the spinner's verb changes with the shared clock, fewer frames while sessions work (B450); a subagent's original file texts are shared, not copied (B488).

## [0.1.89] - 2026-11-09 (a finished subagent stops saying working, typing no longer jumps the conversation, the live row and file links as in Claude Code)

Rollback: v0.1.88 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **A finished subagent stops saying "working"**: an agent a plugin started in the background could leave no transcript and no report, and its row said "working" forever; Coorbit now reads Claude Code's own "finished" mark (B495).
- **Typing no longer jumps the conversation**: once the input box had two or more lines, every key moved the conversation a line up and back; it now stays still while you type (B500).
- **The live row looks like Claude Code's**: the "what it is doing now" line starts with a blinking dot at the conversation's left edge, its words in line with the spinner's (B499).
- **Every file name in a reply is a link**: a name written without its folder, next to a path that has one, now opens that folder's file in the preview (B502).
- **A raw terminal in the top-right cell**: its header makes room for the window's buttons on Windows (B496).

## [0.1.88] - 2026-11-08 (a session waiting for its agents says so, monitors show their events, resumed history shown right)

Rollback: v0.1.87 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **A session waiting for its background agents says so**: Coorbit no longer prints "done" lines in the middle of a turn or says "your turn" while Claude Code still waits; the header reads "waiting for 2 subagents" (or "working · 2 subagents" while a step runs), and the done line keeps Claude Code's "· 1 shell, 1 monitor still running" (B491).
- **The live line shows what Claude Code shows**: "thinking", "thought for 1m 5s" and the hook phase next to the timer instead of a fixed hint; a finished tool leaves the line (B491).
- **Monitors show their events**: consecutive events of one monitor are one row ("tick 6-8") that opens to each event; a monitor's start reads "started · timeout 120s", never "subagent reported"; the background chip says "1 shell, 1 monitor"; the subagents tray opens at once (B492).
- **A resumed session shows its past correctly**: no background work from days ago counted as running; answered questions show their answers; one "done" line per turn with Claude Code's time; correct thinking times; readable command notices; the session starts idle (B492, B493).
- **Small things**: a "recap" label, one time format, the "Buffer saved" notice only when you press the capture key (B493).

## [0.1.87] - 2026-11-08 (pasting into a full input box keeps the end of the session in view)

Rollback: v0.1.86 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Pasting into a full input box no longer hides the end of the session**: in a short pane, text pasted into a box already at its full height pulled the conversation back up and its last lines went under the box; while you type or paste, the end now stays in view (B480).

## [0.1.86] - 2026-11-08 (a session follows /clear, a skill's text is not your message, a subagent's own changes, plugins speak in their own name)

Rollback: v0.1.85 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **A session follows `/clear`**: Claude Code 2.1.319 starts a new conversation on `/clear` (typed by you or sent by a plugin); the pane kept showing the old one, frozen, while the live row showed new work. It now follows the new conversation, clears as the terminal does and says so (B483).
- **A skill's text is no longer drawn as your message**: a skill that quoted something you had pasted showed up as a bubble in your voice (B481).
- **Inside a subagent, the header shows that subagent's changes**: the files chip counts what the subagent changed, and a click opens the Changes view on its work alone (B479).
- **One action, one line**: a single action ("Loaded skill …", "Ran a command") no longer has a header repeating it above its row (B484).
- **Plugins speak in their own name**: a prompt a plugin sends is its card ("From the … plugin"), no longer a "command expansion"; its notices at a session's start are one card signed by the plugin instead of lines marked as Claude Code's; a folded row says what the start hooks added to the model's context (B485, B486, B487).

## [0.1.85] - 2026-11-07 (Coorbit asks before it trusts a folder, local control tightened after a security review, Windows notification buttons)

Rollback: v0.1.84 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Allow live profiling lasts one start**: it turns itself off afterwards, and Coorbit says so while the port is open (B477).
- **Session files stay yours on Windows**: tokens and the session host's folder are readable by your account only, the host loads its console library from its own folder, and a changed host copy is never run (B478).
- **Coorbit asks before it trusts a folder**: a new folder shows Claude Code's trust question as a card, once, instead of being answered for you, so a cloned repo's hooks do not run unasked (B477).
- **Tighter local control**: a program that starts a session no longer gets its folder trusted for it, spawn values can no longer turn into command-line flags, and text typed in from outside cannot run a shell line or a command that widens a session's reach (B476).
- **A Windows notification has buttons**: Open, and Quiet <project> for 1 h, which silences that project without bringing the window up; macOS follows (B455).
- **A minimized session that waits for you stays bright in the sidebar** (B454).

## [0.1.84] - 2026-11-07 (the Changes view keeps work you committed, adapted to Claude Code 2.1.319)

Rollback: v0.1.83 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Adapted to Claude Code 2.1.319**: the screens Coorbit reads did not change; the `/` list and the capabilities are from this version (B473).
- **The Changes view keeps work you already committed**: a session that only created files showed "changed no files" once they were committed; it now compares with the commit from before the work (B472).

## [0.1.83] - 2026-11-07 (the live row no longer blinks and opens on a click, a send reaches the end, a conversation ends with its reply, dollar amounts stay text)

Rollback: v0.1.82 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **The live row no longer blinks**: a sentence that began like Claude Code's counter ("Reading § 1 ...") went on and off about once a second and moved the whole pane; it now stays (B466).
- **Sending a long message takes you to the end**: from further up the conversation the view could stop short, with the message out of sight (B467).
- **The sentence above the spinner is a little larger**, at the spinner's own size (B469).
- **The line under it opens on a click**: the whole command or thought, not only the part that fits (B470).
- **Dollar amounts stay text**: two prices in a reply are no longer drawn as a formula (B460).
- **A conversation ends with its reply**: the "Jump to the reply" row and the "Review N changed files" link are gone from its end; the chip in the pane header opens the changes (B471).

## [0.1.82] - 2026-11-05 (every Claude Code session of the machine in the sidebar, watch one or take it over, a pane lets go of a session resumed elsewhere, the live row in words)

Rollback: v0.1.81 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Every Claude Code session on the machine shows in the sidebar**: "Elsewhere on this machine" lists the sessions other programs run (a dispatcher, a terminal, a script) with their project, title, status and age, and Take over continues one in a pane: its process ends when its turn does, the conversation stays (B459).
- **The pane says in words what Claude is doing**: when Claude Code's live row carries a sentence instead of its counter, the pane shows it in the same place, with the command or thinking under it (B463).
- **Watch a session another program runs**: a click on a row of "Elsewhere on this machine" opens it as a read-only pane that grows as the session writes, without touching its process; Take over turns that pane into a working one in the same place (B462).
- **A pane lets go of a session resumed elsewhere**: when a terminal or another program resumes a session a pane runs, the pane ends its own process after its turn and says where the session went, with Resume, instead of two processes writing one conversation (B461).
- **Recent finds sessions started in a worktree** of a project whose folder is the repository root (B458).

## [0.1.81] - 2026-11-03 (review what a session changed, a line per session, notifications that say what, Remote Control per session, the rate card per project against your budget, lighter streaming panes)

Rollback: v0.1.80 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Review what a session changed**: a "± N files" chip in the pane header (and "Review N changed files" after a turn) opens every file the session wrote - this session, the last turn, or everything uncommitted - as a list with the diff; comment on a line or a range, and Send puts the review into the input box as one message for you to send (B430).
- **The sidebar says what each busy session is doing**: a second line under a working, asking or finished row - the current command, the question, "Allow? <command>" - and the same line on a minimized pane's chip; quiet rows stay one line, secrets in a command are masked (B437).
- **Notifications say who asks and what**: "<project> asks" with the question or the command as the body (Settings > Attention can hide the words); a project's menu > Notifications quiets it - only when it asks, silent for an hour, or silent - with a bell on its row (B433).
- **Remote Control per session**: turn it on for one session from its ⋯ menu (never while a question is open or a turn runs) or for every new session in Settings; the header says "remote" (B433).
- **The rate card per project and against your own budget**: each project with its own dollars per hour; Settings > Interface > Spend reference (a weekly budget over your working hours) adds "vs your $36/h · 1.8×" and one forecast line - when at this pace the 7-day limit comes in hours of work, or on 5-hour plans when the 5-hour limit hits (B453, B434).
- **A prompt this view cannot read asks for you**: the pane lights up as a question and the input box says to answer in the terminal, with a button to open it, instead of typing into the unread prompt (B440).
- **Streaming sessions cost less**: an action group's summary no longer animates twice per change (half of a full re-layering per frame gone), and following the newest line pins in the same frame - with four busy panes the app idles at about 60 % of the CPU it used, and minimizing or restoring a pane is quicker (B395, B456).
- A pane that opens while another resize is still landing takes the right size, and two resizes of one session no longer overlap (B448).
- **The `rate` counts every Claude Code session on your computer**, not only the ones Coorbit runs: sessions in a terminal, an IDE or another app, and all their subagents, from Claude Code's own transcripts; the hover names a session outside Coorbit by its project folder (B452).
- **Working sessions cost far less CPU**: the working animations no longer wake the app on every loop, and every time label in every pane ticks together once a second, exactly on the second (the seconds beside the spinner no longer stutter) - with four busy panes the app uses about a third of the CPU it did, a quarter on slower machines (B449, B451).
- **A pane resized while Claude Code is writing no longer stays garbled**: every screen copy now changes size before Claude Code redraws for the new size (B445).
- **A minimized window rests**: working animations pause and updates gather once a second, so a minimized Coorbit with busy sessions uses about a quarter of the CPU it did; a session that finishes or asks while minimized still marks and notifies (B443).
- **Resizing the window or a pane does less work**: panes no longer re-render on every width step and the scroll corrections share one frame - noticeably quicker on slower machines (B395).

## [0.1.80] - 2026-11-02 (finished turns fold their actions, a session continued elsewhere reads as such, a newer Claude Code degrades gently, local programs cannot start sessions that skip permissions, a sturdier control server)

Rollback: v0.1.79 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **A finished turn's actions fold to their one-line summary**; the turn that is running stays open, and so does one paused on a question. Settings > Conversation > Action groups: Folded when done / Always open. A group you opened or closed by hand keeps your choice (B415).
- **A session you continued on another device reads "Session ended outside Coorbit"** with Resume, instead of a crash (Windows; Resume asks first if the session still runs somewhere) (B417).
- **/feedback you opened yourself is not a question**: no "question" state, no warmth, no sound, like /usage and /plugin (B358).
- **A newer Claude Code than this release was tested with no longer leaves you stuck**: a prompt the view cannot read yet gets one quiet note with Show terminal; the version banner says some screens may show only in the terminal view (B425).
- **Programs on your computer can no longer start or drive sessions that skip permissions** unless you allow it (Settings > New sessions, off by default); the status API without its token no longer names your sessions; a `coorbit://` link can only bring a pane forward; on a shared Mac the single-instance socket is per user; sessions Coorbit starts cannot read its control files (B419).
- **The local control server cannot be knocked over** by a request that declares a huge body, pipelines without end or holds connections open; an accept error no longer stops it for the rest of the run (B421, B441).

- **A spend rate where the 5-hour limit is gone**: on plans with no 5-hour figure the usage gauge shows `rate` - the last hour as a sparkline, dollars per hour over 15 minutes and how many times your usual pace that is, amber from about 2×, red from about 3×; hover or focus it for the sessions spending most. Held above 3× for five minutes, it raises one alert naming the top session (B398).
- **Harder to abuse from another program or account**: the local control server caps request sizes and how many it handles at once, a session's host pipe is trusted only when it runs under your account, and the control files are removed on exit and restart (B418).

- **The agent's icon and name stay in every pane header**, however many panes share the window: the session title and the scheduled wakeup's time give way first, the wakeup keeps its alarm icon (B414).
- **The folded subagents line moves while a subagent works**, with the same light as the working session header (B416).
- **A finished turn with only a background command still running reads as a finished turn** - "your turn" until you look, then "idle" - with "· 1 in background" as a quiet note; it no longer looks like a running session (B372).
- **Searching every session, opening files and the diagnostics no longer freeze the window**: the last fourteen slow commands run in the background (B407).
- A pane notices Claude Code's screen changes it used to miss (a row turning grey or dim, a tip or activity line changing alone, one of its own screens replacing another) (B408).
- **The header says "working" while Claude Code runs its Stop hook** after a reply, instead of "your turn" (B394).
- **A command you stop with Esc reads "stopped"**, not as a red error; after a question you declined, "Declined by you" is no longer said twice (B358).
- **Lighter at 100-125 % display scaling**: the conversation rows no longer each take their own compositor layer (four busy panes: about 310 layers down to 30) (B409).
- A project opened through a Windows junction finds its session history (Claude Code files it under the junction's target) (B332).
- A message from another session, repeated while this one works, shows its card at once (B285).
- An account switch made while Coorbit was closed no longer lets the old account's figures win the 5h / 7d gauge (B386).
- With the Repo panel at full size, the Context panel's button reads Collapse; the Repo panel no longer collapses once when a new session's id arrives; a branch whose name carries decomposed accents shows its history (B388).

## [0.1.79] - 2026-11-01 (Esc asks before it stops a turn and takes a waiting message back, the session view no longer jumps, long replies stream from their first line, a command stays short in front of its diff, Show in Explorer / Finder, file drops from Explorer work, panes redraw only what changed, slow moments in the log)

Rollback: v0.1.78 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Esc asks before it stops a working turn**: a small card over the prompt box, "Interrupt this turn?"; Enter or a second Esc interrupts, any other key keeps it working. Settings > Interface turns it off (B391).
- **Esc takes a waiting message back first**: with a message still queued, Esc puts it back into the input box instead of interrupting (B399).
- **The session view no longer jumps while Claude works**: a "Running" line that came and went with every command is gone, and the spinner no longer flickers at the start of a turn (B389).
- **Long replies stream from their first line**: a reply taller than the screen used to show nothing until it was finished (B390).
- **An expanded command stays short in front of its diff**: two lines of the command and three of its output, "show command" / "show all" for the rest, like Claude Code (B402).
- **Show in Explorer / Show in Finder** next to "Open in default app" in the file preview (B392).
- **Dropping a file from Explorer onto the input box works on Windows** (a PDF goes in as its path, a picture as an attachment); the drop never reached the app before (B393).
- **"You've hit your 5-hour limit"** (Claude Code's new wording) reads as the 5-hour limit, not a model limit (B396).
- **Slow moments go to the app log** (what stalled, after what, with how many panes), and Settings > Interface can open a local profiling port for the next start on Windows (B403).
- **Panes redraw only what changed**: toggling a pane to full window and back is about a third faster, and an idle window does about half the script work (B406).
- Adapted to Claude Code 2.1.316 (B397).

## [0.1.78] - 2026-10-27 (the last message and the warm cache on every session row, Mark as unread, the Repo panel's branches and full-size view, idle background sessions end themselves, file search by name, a project filter for Recent, typing stays quick with busy panes, the usage gauge stops tripping its rate limit)

Rollback: v0.1.77 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **⌘W and ⌘M on the Mac do what the shortcut list says**: ⌘W closes the active pane and ⌘M solos it. macOS's own menu used to take them, so ⌘W closed the window and quit Coorbit with every session (B333).
- A new session waiting at its prompt no longer shows "Claude Code has not started this session after 30 s" (B360).
- **Smoother with busy sessions:** a working subagent row's moving light is drawn by the compositor instead of repainting the window every frame - with five busy panes the window's idle work fell by about half (B373).
- **The 5h / 7d gauge no longer jumps between two values:** every open session reports the figures of its own last request, and the gauge followed whichever reported last; it now shows the account's current figure (B370).
- **A Stop hook's block shows its reason** ("Stop hook kept the turn going: ...") instead of "[object Object]" (B376).
- **An MCP tool's description on a permission card is neutral text** with a grey rail, not the red warning rail (B375).
- **A scheduled wakeup whose time comes during a turn reads "due"**, not "missed": Claude Code runs it once the turn ends (B374).
- Path links in a message no longer reload the project list from disk for each link (B373).
- For profiling a running copy on Windows: `COORBIT_CDP_PORT=<port>` opens the window's DevTools protocol on 127.0.0.1 for that run; unset, nothing listens (B380).
- **Each open session says when its last message was and whether its prompt cache is still warm**: an idle row reads "18m · warm", turns yellow in the cache's last quarter-hour and reads "3h 05m · cold" after it; the tooltip and the pane footer say until when it holds. A minimized row shows the same with its arrow (B377).
- **The Repo panel shows the branches and opens full size**: a Branches section lists the local branches (current, ahead / behind, last commit) and a click shows that branch's history, read-only; Expand widens the panel to the whole pane with the lists on the left and the selected file's diff on the right (B369).
- **Mark as unread**: a finished session you have already looked at can light up again ("your turn") until you come back to it - in the pane's ⋯ menu and on the Open sessions row's right-click menu (B371).
- **Idle background sessions end themselves**: a session running with no pane and no input or output for 24 h gets `/exit` typed into it - only onto an empty, quiet prompt, never during a question, a draft or a running turn, and never killed. Settings > New sessions picks Never / 8 h / 24 h / 3 days; a pin on the row keeps one running. On the Mac the Running in background list now shows the sessions tmux keeps alive, and End works there (B378, B385).
- **Find a file by name** in the Files panel: a query lists the matching files, a click opens one in the pane's preview (B368).
- **The full Recent sessions list narrows to one project** with a Project picker (B367).
- **Typing a long message no longer pushes what you were reading under the input box** (B363).
- **Typing stays quick while several sessions stream**: a pane applies its incoming records once per frame (B373).
- **Only the pane you are in animates its spinner's gloss**, and the conversation keeps fewer off-screen rows below the view - less work with many busy panes (B373).
- **A file Claude sends streams as the picture it lands as**, not as "[image] path (234KB)" rows until the turn ends (B365).
- **A Claude Code notice is drawn once**, as the grey info line - it was repeated in bold as if Claude had said it - and a long one is cut between words with an ellipsis (B364).
- **The dangerous-rm permission card shows the command without stray "|" marks**, and when the command is taller than the window the card keeps the reason and the countdown (B366).
- **The usage gauge stops tripping the endpoint's rate limit**: after a "too many requests" answer Coorbit waits longer between requests (2 min, then up to 10) and shows its last figures meanwhile (B379).
- **After switching accounts the gauge shows the new account's figures**, not the old account's from sessions that have not made a request since (B381).
- The 5-hour pace no longer restarts when an idle session reports an older, lower figure (B382).
- Rust build caches past 15 GB are trimmed before a release check and at a session's end (B383).

## [0.1.77] - 2026-10-26 (adapted to Claude Code 2.1.310, Claude Code's own status answered on the Mac, renamed sessions keep their name, a late reply stays above your next message, declines are not errors, Mac shortcut spelling)

Rollback: v0.1.76 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

- **Park is in the shortcut list** with its key for each platform (⇧⌘↵ on a Mac, Alt+Shift+Enter on Windows) (B331).
- **Mac shortcuts are spelled in Apple's order** (⌃⌥⇧⌘), the same in the shortcut list and the send menu; status lines use one ellipsis character (B356).
- **Settings speak Mac on a Mac:** Attention offers a Dock bounce instead of a taskbar flash; the folder buttons read "Choose…"; a build without an update feed says so once (B342).
- **The /usage card's limit bars and table bars start in one column** (B322).
- **The ctx tooltip says when Claude Code sends no status-line reading** for the session, and that a `disableAllHooks: true` setting turns its status line off too (B338).
- **Box-drawn tables in a subagent's or another session's message are set on a grid** like the ones in your own messages, and a tree's root line (`src/` above `├──`) stays with its tree (B349).
- **A session renamed with `/rename` keeps its name** in the Recent list and in its open pane, even when Claude Code later generates a title (B345, B346).
- **Coorbit answers Claude Code's status query** on macOS (the direct terminal path), so Claude Code reports its own state - working, waiting for an answer or a permission, done - and a bug report carries the last one it sent. Nothing a pane shows changes yet (B94 stage 1).
- **A message you send right as a turn ends no longer pushes that turn's last reply below it**: the closing reply and its done line keep their place above your new message (B352).
- The "session is active elsewhere" card no longer disappears and steals your caret when the Recent list reloads under it (B354).
- **A call you declined no longer counts as an error** and its "Declined by you" line is not drawn twice; a command stopped with Esc reads "Interrupted by user" (B324).
- **On a resumed session, a message you sent right after an interrupt shows again** (it was merged into the interrupt line and not drawn) (B324).
- **The /plugin screen you open no longer reads as a question** waiting for you; a prompt drawn over it still does, on both platforms (B324).
- The QA audit copy keeps its own state folder and terminal socket, apart from your main copy (B340).
- A non-UTF-8 environment variable no longer stops a session from starting (B344).
- **Sessions in folders with accented names or very long paths are found by name**: the transcript folder name follows Claude Code's rule (NFC, and a cut with a hash past 200 characters) (B332).

- **Adapted to Claude Code 2.1.310.** Its changelog moves no screen the launcher parses and no flag it passes; `pnpm cc:drift` finds no drift. The probe's question and Bash permission screens parse as on 2.1.309 and differ from the fixtures only in the version row and the folder; the system prompt and the tool definitions are unchanged; the transcript adds one block type inside `api-request-blob` records (`tool_addition`), which the launcher skips. The built-in `/` list now comes from 2.1.310 (108 commands: `/restart` and `/sandbox` are new).

## [0.1.76] - 2026-10-23 (a finished turn reads as finished at once, the done line uses Claude Code's word, the Mac window can open filling the screen, the Mac traffic lights stay put)

Rollback: v0.1.75 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Added
- **macOS: open the window filling the screen.** Settings > Appearance > Window. Native full screen hides the window buttons until the pointer reaches the top (as in every Mac app); filling the screen keeps them in the corner (B350).

### Fixed
- **A finished turn reads as finished at once.** The pane ends a turn on Claude Code's own done line on screen, not 2-5 s later when the transcript catches up; a queued message waits for the finished turn's last record, so its reply stays above your next message (B317).
- **Ctrl+Shift+B saves the buffer of the pane you are in** (it saved every pane's), and the "Buffer saved" note shows only there (B341).
- **The done line uses Claude Code's own word** ("Baked for 3s"), not one of Coorbit's (B319).
- **The Mac traffic lights stay on the header line** when the window title changes (the count of panes waiting for you) and after a launch in the background (B326).
- **The Mac Perf HUD reads CPU correctly on Apple Silicon** (it read about 42 times too low) (B347).
- **A box-drawing table you type into a message stays aligned** in your bubble (B348).

### Internal
- **The UI driver never photographs a screen region or another app's window** on macOS, clicks like a real pointer, and refuses a click a person could not make (B341).

## [0.1.75] - 2026-10-23 (tmux-hosted sessions keep their tokens out of the process list, a Mac notification click focuses its pane, resumed sessions show their title and real state, the page language is English)

Rollback: v0.1.74 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Fixed
- **Security: a tmux-hosted session's environment no longer shows in the process list.** With `pty_host: tmux` (macOS / Linux) every variable passed to Claude Code, tokens included, rode on the tmux server's command line, readable by any local process for the server's life. It now goes through a file only you can read, removed as soon as the session has read it. A server started by an older build keeps the old command line until its last session ends: end those sessions, then rotate the tokens it carried. Variables whose names are not shell identifiers, and bash's read-only ones, are no longer passed (B334).
- **On a Mac, clicking a pane's notification focuses that pane** (it only raised the app) (B336).
- **The Mac Perf HUD lists only this launcher's processes**, not other launchers' sessions or other apps' WebKit helpers (B339).
- **A resumed session that ended on a command such as /effort reads as idle**, while a command typed during a running turn leaves it running; a renamed session keeps its name when resumed (B343).
- **A session resumed from Recent shows its title** and no longer reads "working" for minutes while Claude Code is idle (B337).
- **The page language is English** (it was declared Polish, so VoiceOver read the UI with a Polish voice) (B335).

### Internal
- **The audit twin keeps rendering while it is covered** (macOS): with the UI driver armed only, WebKit's occlusion throttling is turned off and App Nap held, and the driver can snapshot the page itself; Mac shot-based checks no longer depend on where the owner's windows are (B329).

## [0.1.74] - 2026-10-23 (a Mac names the keys that work, a symlinked project finds its conversation, Declined reads as declined, the header names the project, /usage is not a question)

Rollback: v0.1.73 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Fixed
- **A command you declined reads "Declined"**, not "Ran … declined", and is left out of the "ran" count (B320).
- **The pane header names the project as the sidebar does** (its label, cut with an ellipsis when long), not its internal id (B321).
- **Claude Code's /usage report no longer lights the pane as a question**: it is read-only; a real card on the same screen still asks (B323).
- **A Mac names the keys that work.** Titles, chips and hints show ⌘ / ⌃ / ↵ for the key each one really answers to, and the shortcut list gives Broadcast as ⌃⇧↵ (⌘⇧↵ parks on a Mac) (B327).
- **A project opened through a symlinked folder** (such as `/tmp`, which is `/private/tmp` on a Mac) **finds its conversation**: the pane no longer stays "working" with the message unconfirmed (B328).

## [0.1.73] - 2026-10-23 (macOS keeps its grants across updates, a hook-blocked command reads as blocked, the start-up notice and the /usage card fixed, the QA runner and the suite on the Mac)

Rollback: v0.1.72 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Changed
- **macOS keeps its folder and privacy grants across updates.** With a `Coorbit Local` code-signing certificate in the login keychain, the in-app rebuild signs the app with it instead of an ad-hoc signature, which macOS saw as a new app on every build (CONTRIBUTING has the steps; without the certificate nothing changes) (B156).
- **Claude Code's notices say where they come from.** An informational line such as "This computer was enrolled as a trusted device" now reads `ℹ Claude Code: ...` (B305).

### Fixed
- **A command a hook blocked reads as blocked.** The row says "Hook blocked" with the hook's reason, not "Ran … error" with the hook's command line (B312).
- **The "Claude Code has not started this session after 30 s" notice no longer stays after a start-up card** such as an MCP server approval was answered and the session ran (B313).
- **Tool groups count files and name MCP tools.** Two pending edits of one file read "Editing 1 file"; an MCP tool reads "everything · echo", not "Mcp__everything__echo" (B314).
- **The /usage card:** a wrapped "contributing" row keeps its second line, skill and command names are no longer cut while there is room, and `/cost` leaves a note that names `/cost` and goes when the card opens (B315).
- **One set of initials per session** in the pane header and the sidebar (B316).

### Internal
- **The Mac smoke runs against the audit twin** (`--app-id`, `--product`), and its sidebar step follows the renamed toggle (B306).
- **The QA runner works on macOS** over the app's own UI channel (WKWebView has no CDP): it starts only the signed audit twin, shoots its own window, and never returns partial text silently; `--dry` drives without a model turn (B303). The catalogue follows Claude Code 2.1.309 and a met wait is shot (B318).
- **The suite runs on the Mac:** the memory preflight reads `vm_stat` (B308), the B286 frame recorder samples before the first frame (B311), and the Mac has its own perf baseline.
- **`pnpm release:cut` folds CHANGELOG § Unreleased into the release.** The notes come from that section (a `--notes` file stays possible, and must match a filled section), the release goes under its heading and the heading stays on top, empty; 0.1.72 had put the release above it and left the notes twice (B302).

## [0.1.72] - 2026-10-23 (Claude Code's own usage figures in the gauges and panes, drop a file to attach, the open-questions tray removed, a numbered message no longer opens a false permission card)

Rollback: v0.1.71 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### New
- **Drag a file onto a session to attach it.** While a drag carrying files is over the window, the pane under the cursor shows "Drop to attach" on its input box (a dashed frame, both themes), and the drop lands in that pane: a picture becomes an attachment chip, any other file goes into the text as its path. The drop itself had existed since 0.1.33 but targeted only the focused pane and drew nothing, so nobody could tell (B295).
- **A diagram and a first-steps strip in the README.** How a session flows from your own `claude` through the pseudo-terminal and the transcript to the pane, and three shots of the first two minutes (B291).
- **The usage gauges and the pane statusline read Claude Code's own figures.** Claude Code pipes one JSON to its statusLine command after every API response, and that JSON is the only first-hand source of the 5h / 7d limits and of a session's context share, window size, model, effort, cost and prompt-cache state. The launcher's shim now stores it whole, per session, and the window is told the moment a reading lands (a folder watch, no poll). The pane statusline shows Claude Code's context percentage and window (200k or 1M) when a reading exists, the session's cost in dollars (Claude Code's estimate at list price) in the ctx tooltip, and marks the msg seat CACHE MISS from Claude Code's own cache report instead of a one-hour guess; the transcript-derived figures stay as the fallback for sessions without a shim. The 5-hour gauge projects its pace from the readings' history: when it reaches 100 % before the window resets the gauge turns yellow (red within 30 minutes) and the tooltip names the time (B297; spec in docs/statusline-feed/SPEC.md).

### Removed
- **The open-questions tray is gone.** The questions a turn ended on were pinned above the input box until answered or ticked; in use they piled up faster than they closed. The tray, its Reply chip, the note under a question card, "show in the conversation" and the sidebar's "? N" are removed (B300, reverting B281 from 0.1.70).

### Changed
- **Adapted to Claude Code 2.1.309.** The release adds one CLI flag (`--trust-workspace`, for `claude ultrareview` in scripts; the launcher does not pass it) and moves no screen the launcher parses: the probe's boot, `/` list, question and Bash permission screens and the transcript record shapes are unchanged against the 2.1.308 fixtures; the built-in `/` list is unchanged too (`cc-slash-commands.2.1.309.json`).

### Fixed
- **A message that starts with a number is no longer mistaken for a menu.** For the moment between the launcher typing a message into Claude Code and pressing Enter, a message like "1 yes, 3 yes, 4 yes" sat on Claude Code's prompt row and was read as option 1 of a menu; with a leftover "Esc to cancel · Tab to amend" line below it, a permission card appeared with the finished turn's last line as its title, and the message did not reach the session. A menu option without a dot is told apart by the gap Claude Code draws before its label (B301).
- **A warm prompt cache stops reading warm once its time is up.** Claude Code rewrites its report only after a request, so past the cache's expiry the pane still said warm; it now marks the msg seat CACHE MISS (B299).
- **Smaller fixes from a code review of the statusline feed:** a drop with the focused pane minimized no longer lands out of sight; the gauges read the session folder once per tick instead of twice, and still load when the gauge switch is off; two shims of one session no longer share a temp file (B299).
- **The 5-hour and 7-day gauges show their reset times again.** Claude Code sends the reset instants as Unix epoch seconds; the shim parsed a string and dropped every value to null, so "resets in" never showed (B296).
- **The shim no longer runs the user's own statusLine command.** It ran it at every refresh of every session for an output no launcher surface shows (the pane draws its own statusline); one process chain less per refresh (B294).
- **No more console window flashing on Windows.** The status-line shim (the piece that reads Claude Code's own usage figures for the top bar and then runs the user's own statusLine command) started that command without the no-window flag, so a `cmd.exe` window appeared for a moment at every status-line refresh of every open session. The command runs hidden now; measured with a window watcher over four open sessions: five windows in 30 s before, none in 60 s after (B293).

### Internal
- **No dead code, by tool.** `pnpm knip` is clean (eleven unused exports and types, two duplicate constants, a dead pre-tick hook of the shared clock, seven stale imports in the cc-update test and the redesign mockups) and is a step of the release suite from now on (B269 (1)).

## [0.1.71] - 2026-10-22 (quicker with long tool groups, the app identifier follows the name, the /usage card lists Claude Code's recommendations)

Rollback: v0.1.70 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Changed
- **The app's identifier follows its name: `com.ptarkowski.coorbit`.** The first start of this release copies the old app-data folders into the new place (it never moves or deletes them) and re-points the absolute paths stored inside (the statusline shim, the session-host path), one start at a time and only once. On macOS the identifier also keys the Preferences plist, HTTPStorages, the saved window state and the privacy grants, so the first start asks for folder access again, once; the window opens at its default place (B279, B284).

### New
- **The /usage card lists Claude Code's recommendations.** Claude Code 2.1.308's "What's contributing to your limits usage?" rows (the share and the advice) are drawn under their own heading; the older form of the card is kept, and a line the card does not recognise is no longer glued onto the previous row (B280).

### Fixed
- **Four streaming sessions cost the window less.** A working tool group's summary ("Ran 12 scripts · running a command") changes with every tool row and cross-fades each time; the fade replayed by rebuilding its element and a compositor layer per row in every pane, about 15 ms of main-thread time each. It now restarts on the same element. Measured with four panes streaming at the same point of one run: 778 -> 480 ms/s of main-thread work; the perf budget (`pnpm perf-check`) unchanged within tolerance (B263 (b)). The rest is measured and parked with its figures in the maintainer's tracker.
- **Long tool groups no longer slow the window as they grow.** Every action row on screen re-rendered on each trace event of its session, a working group re-rendered all its rows per new row, and the transcript scroller was painted on the main thread, so the running header's gloss cost more with every row mounted. Rows now render only when their own facts change, and the scroller is composited. Measured in the gate with four panes streaming: the cost from 28 to 336 mounted rows grew 394 -> 614 ms/s before, 374 -> 489 after; the header animations alone at ~840 rows 529 -> 261 ms/s (B289).
- **A peer message that quotes a whole wrapped message is one card.** Such a message was drawn as a card for the inner quote plus a labelled strip for the rest; the outer wrapper is parsed first now, and tags are matched linearly (B285 (a)).

### Internal
- Build and test tooling updated (vite 8.3.5, vitest 4.1.12, undici / postcss / nanoid / source-map-js overridden to patched versions): `pnpm audit` is clean again; nothing shipped was affected.
- The interactions perf script measures the model picker (its control is a span, not a button) and prints the median of three passes per action (B290).
- The gate's states compute their mock times in the page, so a state that runs minutes after the module loaded shows the right age; a guard test keeps it so (B287).

## [0.1.70] - 2026-10-22 (security before going public, open questions stay in view, adapted to Claude Code 2.1.308)

Rollback: v0.1.69 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

Adapted to Claude Code 2.1.308 (from 2.1.306): its screens keep their shape; the only prompt or tool change is the Agent tool's "when in doubt, don't spawn".

### Security (an independent audit before the public release)
- **A path in a reply can no longer reach the network.** A Windows network path (`\\server\share\...`) or a macOS automount path in Claude's output was checked on disk as soon as it was drawn, which sends your Windows credentials' hash to that server; such paths are now refused before any file access.
- **The window stays the app.** A link in a previewed Markdown file opened a remote page inside the app window; links now open in your browser, and every window only navigates within the app.
- **The artifact preview is served to its frame only**, sandboxed, so a previewed page cannot become the window.
- **The local control server answers only to its own address** (no DNS-rebinding read of the status API), and the usage check no longer puts your sign-in token on a command line.
- **Backend commands are stricter:** installing a rebuild takes the finished build only, opening a build log only opens a log, a tmux attach accepts only plain names, "Open in default app" reveals an executable file instead of running it, session settings are validated before they reach `claude`, and git run in an added folder cannot start a command from that repository's config.
- **DevTools are off in release builds**, Remote Control is opt-in for new installs (yours stays on), and a problem report's public GitHub issue leaves your conversation out (the local report keeps it) and has secret-like strings redacted throughout.
- Unused plugins and packages removed; dependencies with known advisories updated (`pnpm audit` clean); `SECURITY.md` says how to report a vulnerability.

### New
- **Open questions stay in view.** A question Claude asks at the end of a turn is pinned in a quiet tray above the input box, so it no longer scrolls away when a subagent's result pushes the conversation on. One open question closes with your next message; with several, "Reply" (it quotes the question) or the tick closes each. The tray folds to one line; the sidebar shows "? N" (B281).

### Fixed
- **A background turn's final reply is drawn.** When a turn after a subagent's update ended, its last reply was folded away behind the "Background update" row (B283).
- **The left panel pins in place from its hover preview** - no blank strip, no second slide-in - and hides 120 ms after the pointer leaves (B286).
- **A crashed view no longer leaves a black window (Windows):** the app reloads it, or after a second crash shows a message and offers a restart (B275).
- **Resume shows how much context a session carried** ("ctx 41%", "~412k context") and the pane keeps that figure after the resume instead of "ctx 0%" (B276).
- **The `/` list shows Claude Code's own bundled skills** (/code-review, /simplify, /schedule ...), taken from Claude Code itself; `/review` goes to Claude Code (B270).
- **A message from another session is a card** "Message from session <name>", not your own bubble with raw tags; such messages no longer vanish from a resumed history (B282).
- **The full `/usage` (and `/cost`) report opens its card** even when it is taller than the screen (B278).
- **Subagent token figures** count each message once (they were two to three times too high) (B278).
- A click on a file in the Files panel opens its preview (B268); wakeup, cron and task-stop rows show their details (B271); an edited queued message keeps its place (B272).
- Every git read has a time limit, so a hung git never blocks.

### Changed
- **Less work at rest:** pane polls pause while the window is hidden, panes in one repository share one `git status`, and an idle session's transcript is read 2.5 times a second instead of 16.

### Inside
- Tools for the release work: `pnpm check:changed`, `build:exe`, `release:cut`, `wt`, `ki`, `clean:target`, `gate --list` (unknown gate flags are refused), tests under full typecheck, and a release suite that checks memory and disk before it starts and re-runs a failed gate state alone.

## [0.1.69] - 2026-10-21 (a big clean-up: what you do not use is gone; zoom in the picture preview)

Rollback: v0.1.68 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Removed (your verdicts on the audit of settings and unused features, B264)
- **The Debug usage view, whole**: the token column, the "+Nk" chips, the session-start row and
  the detail lines in the conversation, the Usage / limits window, the Diagnostic tools switch.
  The Context side panel stays.
- **The hidden-context rows** (hooks, reminders, injected context) and the switch that showed them.
- **Settings rows nothing used**: the view-mode default, the sample update preview, the broadcast
  chirp, the keystroke log, the 1M context switch (always on now), row density (Compact is the one
  look) and the "Approve tools here" hook tab; the Messages tab went with its last rows. The local
  control API stays.
- **Side panels Terminal, Reader and Subagents**; the old xterm pane; the `-p` transport and the
  question window only it used; the classic per-tool widgets nothing could reach any more (measured
  over the whole render gate first).
- **Palette and leftovers**: Show tutorial, Notes, "Open in terminal", the per-project "Copy path"
  rows, the second exporter (Ctrl+Shift+E now runs the same export as the pane menu), dead
  fallbacks in the pane header. Stored values of everything removed are cleared once at start.
- About 7.8 % of the app's code went (frontend 83,141 -> 75,911 lines, Rust 47,753 -> 44,727).

### Fixed
- **The picture preview zooms**: the wheel at the cursor, + / - / 0, a click for actual size, drag
  to pan. A picture whose file is gone (a removed worktree) says "File no longer on disk" instead of
  opening the file panel on an error (B266).
- **Code blocks in a reply wrap their long lines** and keep their colours, a diff included (B267).

### Changed
- **The red Switch chip beside your initials is gone** (it was squeezed to "Sw" next to Update);
  the account menu behind the initials stays (B265).

## [0.1.68] - 2026-10-21 (a skill from the / menu shows it ran; no leftover spinner)

Rollback: v0.1.67 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Fixed
- **A skill you start from the `/` menu shows that it ran**: "Loaded skill boost:which" under your
  command, with its text in the preview, the same row as when Claude starts a skill itself. Its
  text used to be a hidden "injected context" row, so nothing said the skill had run (B262).
- **A pane opened on a session that is already running no longer shows a finished turn's
  spinner** ("Creating... 7m 49s" under "done") or an old tool preview. The pane read Claude Code's
  screen at a different size from the terminal's; it now takes the terminal's size first (B252).

### Inside
- Two gate checks that failed under load now read the moment they mean (the card's glide, the
  wheel in four busy panes).

## [0.1.67] - 2026-10-21 (adapted to Claude Code 2.1.306)

Rollback: v0.1.66 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

Adapted to Claude Code 2.1.306 (from 2.1.303): its screens keep their shape, the system prompt and
the tool definitions are the same from 2.1.304 to 2.1.306, every model gains the token reminder.

### Fixed
- **A permission card for a big new file no longer turns into "cannot read this menu".** On 2.1.306
  the file preview pushes the card's title off the screen and the footer is a bare "Esc to cancel";
  after you picked "Yes, and switch to accept edits" the card fell back and nothing was chosen. The
  question itself now tells it is a file prompt (B261).

## [0.1.66] - 2026-10-21 (the working light moves as one wave)

Rollback: v0.1.65 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Changed
- **The light across a working pane's header runs as one wave over all panes.** It started with
  each pane's own turn, so four working panes flashed at four unrelated moments; now every band
  runs on one clock, a pane a little later than the one to its left and above it, so the light
  passes through the window in reading order. A pane that starts working joins the wave where it
  is; the sidebar rows follow it too. The band's look and strength are unchanged (B259, your pick
  B of four live mockups).

## [0.1.65] - 2026-10-21 (Esc and edit sends one message, long answers on question cards)

Rollback: v0.1.64 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Fixed
- **Taking a message back with Esc, fixing it and sending it sends only the fixed one.** The old
  text could stay in the box a second time (the box's draft was saved a moment after a send, and a
  box redrawn in that moment opened on the message already sent), so both went (B256).
- **A question card stays readable when your own answer is long.** Claude Code wraps a long
  "Other" answer onto its Submit row; the card fell back to "cannot read this menu" and Submit said
  the cursor never got there. Now the card reads it, with your whole answer (B257).
- **Esc right after a send interrupts the turn.** A pane that still looked busy from the turn
  before took the send for a mid-turn one and the Esc found no turn to stop (B250, QA run).
- Esc on a question or permission card reaches Claude Code again (it declines the question).

### Inside
- Gate states for the wheel in busy panes: one pane, and four working panes at 2000 px with the CPU
  slowed 6x (B258: not reproduced on 0.1.64; they guard it from now on), and for the long answer
  on a question card (B257).
- cc-update keeps Claude Code's system prompt and tool definitions per version and compares them
  (`drive.mjs --model --shape`, `prompt-diff.mjs`).

## [0.1.64] - 2026-10-19 (the QA run's findings, and /model never moves your default)

Rollback: v0.1.63 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

Adapted to Claude Code 2.1.303. Most of this release comes from a QA run against real Claude Code
sessions (45 cases, B250): every finding was fixed or answered.

### Changed
- **Changing the model or effort of a session changes that session only.** Claude Code saves a
  `/model` or `/effort` as your default for every new session; Coorbit now puts that default back
  the moment Claude Code writes it, so other projects and later sessions keep yours. The warning
  card before `/model` and the "restore the previous default" button are gone (B255).
- **The model picker opens on the list.** One quiet line says what is remembered for the project,
  with an (i) for the details and the way back to Claude Code's setting (B254).
- **An idle pane says "idle"**, quietly, instead of nothing (B21). The permission-mode word reads
  "manual", as Claude Code 2.1.303 says (A21).
- **A reply keeps its line breaks.** Lines Claude prints one under another stay one under another,
  while it streams and after (B4).
- **The turn footer shows Claude Code's own time** ("for 7s", not the minutes a permission card
  waited for you), and no verb or "for 0s" when there is no time to show (A15, B17).
- Tool rows tell what happened: a call still waiting for approval says so instead of "Created";
  a failed edit says "Edit failed" and is not counted; large output says "saved to file"; a failed
  command shows its first error line; pictures read in a turn all show; a web fetch shows
  "200 OK · 577 bytes", a search "2 searches"; a plan reads "Plan saved" with "open plan"; a
  background command reads "Started ... in background" (A4, A10, A11, A16, A17, A20, B10, B17,
  B19, B20).

### Fixed
- **Claude Code 2.1.303's Bash permission prompt is a permission card again** - its real options,
  no extra "Chat about this", no tip line or rule rows, a picked option goes through, and a card that
  could not act offers "Try again" (A1, A2, A12, A19).
- **Messages were refused for good after you trusted a folder** when Claude Code's footer read
  "manual mode on" (B1).
- **The folder-trust card shows Claude Code's warning** that the folder pre-approves tool
  permissions, and lists them (A3). **A new project MCP server gets a card** with its three answers
  (B2); the 30 s "not started" note stays away while such a card is up (M1).
- **A message typed while Claude Code still asks its start-up question waits** in the tray and goes
  by itself once the session has started (M2). Any other refused send says "not sent" and your text
  is back in the input box (B14).
- /usage and /cost open as a card while Claude Code is still scanning or rate-limited; /plugin opens
  as "Opening /plugin…" instead of a model turn, and Esc closes it without an interrupt (B3, B7, B8).
- /compact shows "Compacting conversation…"; the Write card shows the whole file to approve (B13,
  A13).
- Question cards: an answer review lists what you answered; text already in the conversation is not
  drawn twice; "Chat about this" reads as moved to chat, not an error; the multi-select button says
  "Submit" (A5, A8, A14, A18).
- Esc on a question card is a decline, not an interrupt; an Esc right after sending no longer takes
  your message away when Claude Code answers it anyway (A9, B6).
- /context reads as /context, its legend in one column (B15); an unknown `/model` name is said so,
  picking the model you are on does nothing (B9, B16); a message sent mid-turn keeps the turn's
  clock (B11).
- Flags (🇯🇵) show as flags on Windows (B23).
- Pictures open in the pane they were clicked in, walk every picture of the session, and the
  (+ -) of an edit opens its diff (B246-B249, B253); a message stuck in the tray is never lost
  (B251); a finished turn's leftover spinner no longer restarts the turn (B252).

## [0.1.63] - 2026-10-19 (the right words while work runs in the background)

Rollback: v0.1.62 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

Adapted to Claude Code 2.1.303.

### Changed
- **A background command says "background", not "subagent".** A pane whose main turn is done while
  a command runs in the background reads "background 4:55 · you can write"; "subagent" only when a
  subagent runs (B245).
- **One name for the app in every message.** Tooltips, notes and banners say "Coorbit" where they
  said "the launcher"; the usage tooltip writes ages as "43m", "6h" (B236).

### Fixed
- The "turn may be stuck" warning no longer fires while Claude Code waits for your answer to a
  question, or for a background agent to finish (B228).

## [0.1.62] - 2026-10-19 (what waits for you stays lit; polish everywhere)

Rollback: v0.1.61 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Changed
- **Small finish moments across the app.** Twenty places now show a change as it happens instead of
  a cut, each short (120-240 ms), only when something changes live, never on opening a window or
  scrolling back, and none of it with Motion Off:
  - a pane you jump to (keyboard, palette, a notification, a sidebar row) gets a soft light at its
    edge - no colour, so amber still means only "this needs you"; a mouse click gets none;
  - a working pane's light fades out when its turn ends; a waiting pane's glow melts when you pick
    it up; a pane comes back from the dock along the path it left by;
  - your sent message rises into place, running marks fade instead of vanishing, a picked answer
    pops before the card goes and the input box rises back; the next question of a multi-question
    card slides in;
  - collapsing or expanding all tool groups keeps the line you are reading still;
  - popovers and menus open the same way; a pasted or dropped attachment pops in;
  - a subagent that finishes, a checklist task ticked done, the 5h / 7d meters, the permission
    countdown (a light draining along the card), the update download, the starting overlay, a
    failure's recovery card and "Report saved" each show their change;
  - every copy confirms: a copy from a menu that closes shows "Copied" on the pane (B183).
- **What waits for you stays lit until you pick it up.** A question, or a finished turn you have not
  picked up, glows from the pane's edge at full strength and never fades; it goes when you scroll in
  that pane, press in it or type into it - being the pane you are in no longer counts as having seen
  it. A question dips slowly every 6 s until it is answered. A pane whose subagents still run is not
  lit: its turn comes when they finish. Working panes no longer breathe: a calmer band of light runs
  over the header only, and with the sidebar hidden it no longer runs under the corner's buttons.
  Open sessions shows the same: a waiting row softly warm, a working row with the band (B241).
- **Sending a message takes you to the end of the conversation**, wherever you were reading (B244).
- **A polish pass over every screen** (an outside review of the renders, 40 findings, built as
  agreed): Open sessions rows keep the session name beside a long state; Settings lines stay in their
  column; the update chip says "Restart"; in-word hyphens no longer look like spaced dashes; one name
  for each thing (the sidebar, the app) and one relative-time format; shortcuts as key chips in
  Settings; even rows in Keyboard shortcuts; titled remove-project confirm; plain wording for a
  missing screenshot; amber and honey buttons only where a decision is yours in a floating dialog;
  the question card's edges line up; a pane that failed to start offers only Restart / Close; the
  input keeps its "+" at every width; usage in the hidden sidebar's corner on one readable line;
  scrolling dialogs fade at the footer instead of slicing a line; the Claude Code configuration
  dialog says which file failed and what to do; the palette field, the rebuild-failed popover and
  the new-session options read cleanly (B236).
- **A new project joins the bottom of Projects**, not the top; a clone in progress waits there too,
  and the list scrolls to it (B238).

### Fixed
- On Windows, a top-row pane's grip moved the window instead of the pane, and a double-click on its
  title maximised the window instead of renaming (B240).
- On Windows, the hidden sidebar's toggle did nothing until the hover overlay slid in, and a click
  during the slide could miss (B243).
- A spinner verb with an accented letter ("Flambéing") showed as "ing..." (B242).
- A closed pane left its hidden terminal's window listener behind (an xterm.js 5.5 leak); closed
  panes now release everything (B239, part 1).
- The "sessions end with the launcher" chip reads the host status again (B237).

### Inside
- `pnpm gate --changed [ref]` runs only the state areas a change can reach (B159). A churn script
  measures what closed panes leave behind (`scripts/perf/churn.mjs`). The test suite runs on 4 workers
  (it was stopped for low memory). The gate's mock now unlistens
  like Tauri, and finishes colour transitions before its light-theme scan (B235).

## [0.1.61] - 2026-10-18 (put a pane back in its place)

Rollback: v0.1.60 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Changed
- **Drop a pane into a place in the order.** Drag a pane by its grip: it shrinks to a small card
  under the pointer. Over the gap between two panes a slim ghost card stands in the gap - drop there
  and the pane goes into that place, the others move up by one; nothing moves before the drop. Over
  the middle of a pane it says "Swap" - drop there and the two trade places, as before. Esc puts the
  card back (B224).
- **What Claude Code sent, request by request.** The Context panel has a Requests tab: the last
  request's model, effort, thinking and output limit, the system prompt and tool set it carried
  (exact size, the prompt one click away), how many requests went to the conversation and how many
  to side work such as compaction, and the recent requests with a new prompt or tool set marked
  (B209).
- **Every colour in one place.** The colours of both themes live in one token file, so the look can
  be tuned in one place; nothing on screen changed (B191).

### Inside
- `pnpm release-check` ends with a performance check against a per-machine baseline; a regression
  of the kind fixed in 0.1.60 fails it (B233). The render gate is faster (no silent 30-second waits,
  long conversations replayed in chunks) and builders can run gate states side by side (B221).
- Nothing runs on GitHub on its own any more: the CI workflow is manual-only and disabled.

## [0.1.60] - 2026-10-18 (lighter with many panes; usage in the corner)

Rollback: v0.1.59 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Changed
- **Many open panes stay light.** The gloss on a working pane's spinner word and on a running tool
  group's header no longer repaints every frame (it moves by transform now): with nine panes, five of
  them working, the window's main thread is about three times less busy. The working header light
  moves the same way (B231, B220).
- **Full window is about twice as fast with many panes.** The panes it hides keep their size, so only
  the full-window pane re-measures its messages (B231).
- **The usage in the corner.** With the left panel hidden, the top-left corner reads "5h 30%" over
  "7d 12%" where the search icon was; the 7d line turns red past the week's pace. The command palette
  stays on Ctrl+K / Cmd+K (B225).
- **Open sessions shows every open session**, without a scroll of its own; the Projects list under it
  scrolls (B232).
- **Recent lists closed sessions only**; the running ones are under Open sessions (B227).
- **The subagent tray is a line shorter.** The "N done" chip opens the list of finished agents; the
  separate "List N done" row is gone (B226).
- **Every project its own colour.** 28 colours in a light and a deep row in Project settings; a
  project you add gets a colour no other project has, written to `.coorbit.json` in its folder so it
  travels with the repository; "Give every project its own colour" in the command palette gives the
  existing ones distinct colours (a colour already in a project's file stays) (B230).
- **A pane moves by its grip only**; the top row's headers move the window (B213).
- **The window title counts the panes that wait for you**, as the taskbar and the Dock do.

### Fixed
- **The "msg" age stays in a narrow pane's footer**; the branch name gives way instead (B229).
- **Badge initials are legible on every colour**: purple, pink, indigo and red badges had white
  letters at 2.6:1; the darker ink is chosen where it reads better.
- A long turn that shows "running a long time" now saves what the pane saw, for the next report of a
  false alarm (B228).

### Inside
- `pnpm release-check` runs the whole release suite in order; the render gate waits for a dist being
  rebuilt, ends with its slowest states and replays long conversations faster; the clone tests run on
  Windows too (B221-B223, B198).

## [0.1.59] - 2026-10-18 (which session works and which waits for you)

Rollback: v0.1.58 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

Adapted to Claude Code 2.1.302.

### Changed
- **You see at a glance which session works and which waits for you.** A working pane's header
  carries a soft light that flows across it and the pane breathes; a pane whose only activity is a
  subagent or a background command keeps just the slow header light and says "you can write". A
  question, or a finished turn you have not looked at, glows warm from the pane's edge inwards -
  under the text, never over it - and settles after a few seconds; a question stays warm until
  answered, a finished turn goes plain once you click into the pane. The status is one word in
  every header and sidebar row: "question · 2m", "your turn · 14m", "working 0:42". The amber
  frame, the "needs you" pill and the amber card edge are gone; with motion off the working light
  is still and the words carry the rest (B217).
- **The taskbar button (Windows) and the Dock icon (macOS) say it too.** The number of panes that
  wait for you on the icon, and the button's progress bar runs while sessions work and turns yellow
  (Windows) when one waits (B217).
- **The project list follows outside edits.** A change another program makes to the launcher's
  project list shows when the window gets focus back, without a restart (B216).

### Fixed
- **Esc right after sending gives the message back.** Claude Code puts a message cancelled before
  any reply back into its own input line, and the edited resend went in glued to it. The launcher
  now takes the text back into its box and clears that line, so a resend goes once (B215).
- **Typing a long answer no longer hides what you are reading.** With the transcript scrolled up,
  the growing input box covered the lines above it; the bottom of what you read now stays above
  the box (B214).
- **A pane below the top row moves by its header again.** Every header had become a handle for
  moving the window; only the top row's headers do that now, the others move their pane (B213).
- **The version banner and the window buttons on Windows.** With the Claude Code version notice up,
  the minimise / maximise / close buttons sit on its row instead of in a box hanging below it (B211).
- **Writing to a subagent works again after the first 10 seconds.** Claude Code 2.1.302 hides its
  `← for agents` hint 10 s after a session opens, and the launcher read that hint to know where the
  keyboard was (B218).
- **A usage bar's tooltip says when Claude Code and the usage API disagree** by more than 3 points,
  with the other figure (B210, part).

## [0.1.58] - 2026-10-15 (sign in to another Claude account)

Rollback: v0.1.57 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Added
- **Sign in to another Claude account from the launcher.** A click on the initials in the sidebar
  footer shows who is signed in (name, email, plan) and offers Sign in to another account, which
  runs Claude Code's own sign-in in the browser (a link to copy if the browser does not open;
  Cancel leaves the account as it was). The new login replaces the old one and running sessions
  move to it at their next refresh; the launcher keeps no token. When the 5-hour or 7-day usage
  passes 90 %, a red Switch chip beside the initials offers the same (B206).

## [0.1.57] - 2026-10-15 (Claude Code 2.1.300, a cleaner input line, a sharper icon on Windows)

Rollback: v0.1.56 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

Adapted to Claude Code 2.1.300.

### Fixed
- **Resumed sessions show every turn once.** Claude Code 2.1.300 writes a copy of each request
  into the transcript; the resume replay, the subagent viewer, search, the artifacts panel and the
  Markdown export read the copies as extra messages (a tool result could land on the copy). They
  skip them now, and a resumed session's model comes from the conversation (B208).
- **Claude Code's input line is cleared whole.** Clear, To input and the queue tray's Remove /
  Edit cleared only the last line of a multi-line input (measured: Ctrl+U clears one line), so the
  rest went in later as a cut message. They now empty the whole line wherever the cursor is, and
  the "input line still holds text" note goes away with the text (B202).
- **Update from source says why it stopped.** When the running app's file had been removed under
  it (for example by `cargo clean`), the update failed with "the Rust code did not compile"; it now
  stops before building and says to reopen the app. A linker that cannot write the app reads as a
  locked file, and old copies beside the app are pruned to two (B200).
- **The send menu fits its keys on Windows** ("Ctrl+Shift+Enter" ran past its edge) (B201).
- **The window and taskbar icon is sharp on Windows** at any scaling: each window takes the icon
  size its display asks for (B204).
- **The Claude Code version note keeps clear of the window's buttons** on Windows, and of the
  window controls when the sidebar is hidden (B207).
- **The usage meters line up**: both bars the same length, the percentages in one column (B203).

### Changed
- **Park has a key on Windows**: Alt+Shift+Enter (the Mac keeps ⇧⌘↵) (B197).
- **No vertical line beside the agent's text** in the conversation (B205).

## [0.1.56] - 2026-10-14 (the window's own corner on Windows, a close prompt that fits)

Rollback: v0.1.55 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Changed
- **On Windows the window's buttons have their own corner.** Minimize, maximize and close sit on
  the window's ground in a notch cut out of the top-right session, its edge running round them,
  so the session's own − and × no longer read as a second copy of the window's. The session keeps
  every control, and the notch drags the window (B194).
- **A cloned project only joins the list.** When a clone finishes, its project appears at the top
  of Projects marked "new"; no session starts and nothing takes focus (B195).
- **Dialog buttons share one height** (28 px, as the honey button), so a row no longer sits a
  pixel off (B193).

### Fixed
- **The close prompt's buttons no longer wrap and clip.** "End 1 session" and "Keep running in
  background" broke onto a second line on Windows and the second line was cut off; the prompt is
  wider, and a dialog button never squeezes its label (B193).

### Internal
- The render gate pins each state's platform (Mac unless a state says Windows), so it gives the
  same verdict on a Mac and on a PC; Windows twins of the platform-specific shell states. The Rust
  side passes clippy and its tests on Windows too (B196).

## [0.1.55] - 2026-10-14 (dialogs with life, a clone you can watch, pictures in the reply)

Rollback: v0.1.54 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

Adapted to Claude Code 2.1.299.

### Added
- **A clone from GitHub is an entry in Projects.** "Clone and add" closes the dialog at once; the
  clone sits at the top of Projects with its progress. Click it for the status and Cancel. When it
  finishes, a short finish plays and it becomes the project; a failure keeps the entry with the
  reason, Retry and Remove (B179).
- **Pictures the agent sends show in the reply**, under their caption, at a readable size; a click
  opens them full size. A group that read a picture shows it small on its header (B184).
- **An idle compaction says so.** Claude Code 2.1.299 compacts a long conversation left idle
  (about 54 minutes); its card now reads "while idle" and tells you that `/rewind` to a message
  before it brings the full conversation back (B181).

### Changed
- **Dialogs and popovers have life again.** They sit on an ink panel lit from the top instead of a
  flat grey, fields sink into the window's black, and the one button that commits the decision
  (Save report, Clone and add, Restart to update, Send answers, Allow once) is honey. The main
  window is unchanged; amber there still means "needs you" (B188).
- **Destructive confirms are red** and name their action: Remove, Clear, closing a working
  session, turning on skip-permissions (B188).
- **One look: Dark and Light.** The theme variants and the selection-colour switch are gone; a
  stored variant moves to Dark (B190).
- **The side panels, the subagent view and the separate windows** carry the new look (B171).
- **Launcher sessions compact while idle from 400K tokens**, not 200K; a value you set yourself
  wins (B186).

### Fixed
- **Cloning from GitHub no longer looks frozen** on a Mac set to another language: git's progress
  came back translated and was dropped (B178).
- **The "tested with Claude Code" banner** shows again after Claude Code updates itself while the
  launcher runs (B180).
- **An idle or automatic compaction no longer rings the finished sound** or lights "needs you"
  (B181).
- **The session-host note** fits the left panel instead of being cut off (B187).

## [0.1.54] - 2026-10-13 (add a project from GitHub, one version of the view, calmer dialogs)

Rollback: v0.1.53 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Added
- **Add a project straight from GitHub.** "Add project…" takes a folder, a GitHub URL or
  owner/name in one field and lists your GitHub repositories next to your folders.
  - A repository you already have, matched by its git origin, offers Open or Add instead of a
    second clone.
  - The clone shows its progress and can be cancelled.
  - Signing in to GitHub happens inside the app (B144).

### Changed
- **One version of the view.** The Display panel is gone, and the view keeps the settings it had:
  intermediate messages in full, the default text size, pane borders, injected context shown.
  The footer's Display button became the light / dark switch (B168).
- **A reply runs to the edge of its column.** The copy buttons (Markdown, plain text) appear over
  its last line on hover instead of keeping an empty strip on the right (B164).
- **Calmer dialogs.** Settings, Project settings, Report a problem, confirmations and the session
  history share one look. Their buttons and focus rings are neutral, so amber means only "needs
  you" (B171, B174).
- **A hidden left panel slides in when you hover its button.** The left-edge strip is gone (B175,
  B176).
- **Faster checks before a release:** the visual gate runs three states at a time and waits for
  the page to settle instead of fixed pauses (about 6 minutes, was 31).
- **Fewer buttons:**
  - no search button at the top of the left panel; the palette stays on ⌘K (B172);
  - no Performance HUD button in the footer; the HUD stays on ⌘⇧P (B173);
  - no reorder arrows in Project settings; drag a project by its grip (B177);
  - no protocol log and no count on the pane's ⋯ menu (B167).

### Fixed
- **Hiding the left panel with its button** no longer slides it straight back (B175).
- **Pasting files copied in Finder** now attaches their paths. Dropping files reads them too
  (B161).
- **A long reply no longer blinks** while a tool runs under it (B160). A "Background command …
  completed" notice no longer blinks above the spinner (B162).
- **The window buttons on macOS** sit on the header line again (B165).
- **Long commands** in an open group end with "…" instead of running off the pane (B163).
- **The open-sessions list** no longer scrolls sideways (B169).
- **Right-click on a project** opens its menu again on a trackpad (B166).

## [0.1.53] - 2026-10-13 (a new window layout, a new icon, artifacts in the pane)

Rollback: v0.1.52 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Added
- **Artifacts in the session**: a session's published pages are listed under "Artifacts" in the
  pane menu and open in a panel inside that pane, next to its Files and Plan; "Open in browser"
  shows the live page (B158).
- **Right-click a project** to open its settings or remove it from the list (B152).
- **A project's colour and name travel with the project** in a small `.coorbit.json` in its folder,
  so every machine shows the same (B148).
- **A new app icon** without the Claude Code figure (B140).

### Changed
- **A new window layout**: no top bar - the sessions get the whole height; the left panel runs the
  full height with open sessions on top, slides in from the left edge when hidden and pins with a
  click, and unpins itself in a narrow window; panes sit 6 px apart (B155).
- **One way to see who waits for you**: a "needs you" label and an amber frame on the pane, for a
  question and for a finished turn; a red frame for an error; a session waiting on its subagent
  stays calm. The "Waiting for you" bar and its shortcut are gone (B155).
- **One send button**: hover it (or right-click) for Send after this turn, Park and Broadcast; the
  input box is one height in every pane (B155, B157).
- **Updates download by themselves** and offer one "Restart to update" (B143).

### Fixed
- **The window buttons on macOS** sat too low and moved after a resize (B154).
- **A message pulled back from Claude Code's queue** stayed stuck in the tray, and the next message
  glued onto it; every queued message can now be removed (B147).
- **Screenshots and clips for a report on macOS** no longer need the Screen Recording permission
  (B145).
- **/feedback's later screens** (how much history, the summary, the thank-you) now get their own
  cards (B149); an idle reply's numbered list no longer shows as an unknown menu (B150).
- **The build badge** says "checking" and "?" with a reason instead of showing nothing (B142).

## [0.1.52] - 2026-10-13 (a status API for other apps, panes you can tell apart, multi-line messages that send)

Rollback: v0.1.51 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Added
- **A status API for other local apps**: `GET http://127.0.0.1:1436/api/v1/sessions`,
  `/api/v1/sessions/<slot>` and `/api/v1/summary` say what each pane is doing (`state`, and a
  `level` from 0 calm to 4 needs you, for clients that only read thresholds); slot 1 is the first
  pane in the grid. Read-only, no token, refused to web pages. `coorbit://focus/<slot>` (or
  `--focus <slot>`) brings the window forward on that pane - a stream deck key, a status light or a
  script can drive it (B138).
- **Every pane shows its agent**: the agent's colour along the top of the header and its initials
  before its name, the same initials on its row in the left panel (B134).

### Changed
- **A new or restored pane takes the last slot** in the grid and flashes once; the panes you see
  keep their places (B133).
- **The top bar's layout mini-map is gone**, with its Settings switch (B137).

### Fixed
- **A multi-line message on a session without the bundled ConPTY stayed unsent** in Claude Code's
  input box: it was typed in slices too big for Claude Code to read as typing. Slices are now small
  enough (B130).
- **The top bar no longer overlaps itself in a narrow window**: the title and the waiting chip
  shrink with an ellipsis, the usage gives way below 1280 px (B136).

## [0.1.51] - 2026-10-12 (the name Coorbit, a calmer left panel and composer, /feedback and subagent messages, Restore that restores)

Rollback: v0.1.50 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

Adapted to Claude Code 2.1.296.

**The app is called Coorbit** (*co-orbit* - all your Claude Code sessions in one orbit). Settings and logs stay where they were (the app identifier did not change) (B114).

### Added
- **The left panel lists your open sessions first**, the ones waiting for you on top; minimized
  sessions are listed there (marked "min", a click brings one back), so the strip under the grid
  shows only while the panel is hidden. The panel is narrower (268 px) and "Recent sessions" fills
  it to the bottom (B129, B121, B122).
- **`/feedback` opens as a card**: Claude Code's drafts, a draft's review with Send, and a new
  report's text box. Nothing is sent until you press Send; a discard asks twice (B117).
- **Messages from subagents** to the session are drawn as the agent's, with its name, not as your
  own message with raw tags (B118).
- **Claude Code's session rating** ("How is Claude doing this session?") has buttons above the input
  box (B125).
- **"in background"**: a session whose turn ended while a subagent or background command still runs
  says so, and is not counted as waiting for you (B135).

### Changed
- **Above the input box**: the background chip and the subagents line share one row; the panel folds
  itself while nothing runs (B127).
- **Launch options** are one plain "New sessions: ..." line that opens to the short chips (B112).
- **First run** shows the three steps; the welcome dialog opens only from `?` or the palette (B112).
- **Settings > Interface** no longer carries the layout switches; Settings texts are one line each;
  "Tool approval" is "Approve tools here" (B131).
- **Quieter first minutes**: no second "Add first project" button, no empty "Recent sessions", no
  "no data" gauges before the first figure, no "ctx ? msg ?" in a new pane, "new session" instead of
  the agent's name twice, the build stamp in the version's tooltip (B131).
- **The pane menu's Terminal** opens the raw terminal in its own window (B124).
- **Debug usage is switched off** (the code stays): no Normal / Debug usage switch, no Ctrl+O, no
  Expand all button in the pane header - Expand all is in the pane menu (B128).

### Fixed
- **Restore after a relaunch** reopens each pane's conversation when no session host survived,
  instead of starting empty sessions (B116).
- **A multi-line message sent into a busy session** could lose its first line and stay unsent: the
  paste-marker decision is now made per session at spawn, not once per process (B119, B132: a build
  puts the bundled ConPTY back after the in-app Rebuild moved it aside).
- **A line above the spinner blinked** while a tool ran (Claude Code 2.1.296 draws a running tool as
  its description) (B123).
- **The `end` button** sits inside the conversation's column, not over the reply's copy buttons
  (B126).

## [0.1.50] - 2026-10-09 (installers and updates, a friendlier first run, reports to GitHub, new README)

Rollback: v0.1.49 - an installed copy goes back by building that tag (CONTRIBUTING.md § Release updates).

### Added
- **Installers and signed updates**: `pnpm release:bundle` builds this machine's installer (Windows
  NSIS, macOS `.app` / `.dmg`, Linux AppImage / `.deb`) in its own folder, signs the update and adds
  this platform to the release's `latest.json`. The installers are not code-signed yet. The update
  feed's address goes in with the public repository (B109).
- **A first-run page that shows the way**: with no project yet, "Start with a folder" and three
  steps, instead of a welcome dialog over the page. Two other layouts and a Preview are in Settings >
  Interface (B112).
- **Launch options in plain words** in the sidebar ("Permissions: project's", "Prompt: Claude
  Code's", "Worktree: none"); the one-line short chips and a folded line are in Settings > Interface
  (B112).
- **Diagnostic tools behind one switch** (Settings > Interface): a new install starts without the
  pane's Normal / Debug usage switch in its header (it is in the pane's menu, Ctrl+O still works) and
  without the Performance HUD button; an install already in use keeps them (B112).
- **Report a problem from an installed copy opens a GitHub issue**, prefilled, your home folder shown
  as ~, once the public repository is set (B111).
- **A README for people who would use it**; the developer material moved to `CONTRIBUTING.md` (B113).

### Fixed
- **A streamed reply looks like the reply it turns into**: no bullet while it streams and a bar
  after - the same look from the first frame, as in Claude Code, and no copy buttons for half a
  message (B108).

## Before 0.1.50 - summarised

The history before the first installers (April to early October 2026, 0.1.0 to 0.1.49) is kept in
the maintainer's private repository; in short: Mizar (then Claude Launcher) grew from one terminal
pane into a grid of Claude Code sessions drawn as readable conversations, with permission prompts
and multiple-choice questions as cards, a subagent panel, a Context panel, model / effort /
permission pickers that map to Claude Code's own flags, resume from Claude Code's logs, background
sessions, a Repo view and a file panel, light and dark themes on one visual system, the session
core split into tested modules, and a gate of rendered screen states that every release passes.
