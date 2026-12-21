# Mizar and the other tools

Anthropic's own tools and several good open-source projects run Claude Code sessions in parallel
too. Mizar's difference is that it hosts the `claude` you already set up, in its own terminal, and makes
it readable; it does not replace the runtime with an SDK or show a bare terminal. From each project's own
documentation and code, November 2026 ("-" = not in its documentation; corrections welcome):

|  | Mizar | [Claude Desktop](https://code.claude.com/docs/en/desktop) | [Agent View](https://code.claude.com/docs/en/agent-view) | [T3 Code](https://github.com/pingdotgg/t3code) | [Conductor](https://www.conductor.build) | [Orca](https://github.com/stablyai/orca) | [herdr](https://github.com/herdrdev/herdr) | [cmux](https://github.com/manaflow-ai/cmux) |
|---|---|---|---|---|---|---|---|---|
| Your own `claude`, settings, plugins and hooks | yes, the interactive CLI, plus a per-session settings layer | mostly (reads the CLI's settings, sets some variables itself) | yes | your `claude` binary driven through the Agent SDK, not its interactive CLI | - | yes, in terminals | yes, in terminals | yes, in terminals |
| Every Claude Code session of the machine | yes, including ones started in a terminal or on the phone | its own | yes, the background ones | its own (it imports Claude Code's projects) | - | its own | its own | its own |
| Shows a session as | a readable page, the terminal one click away | its own app view, with a session rail | a list; attach for the terminal | its own app view | its own app view | terminals, plus a worktree UI | terminals | terminals |
| Which session waits for you | yes, how long, and the cache time left | a notification when one finishes | yes, and how long | yes (status per thread, notifications) | - | yes | yes | yes |
| Questions and permission prompts | cards for both | in the conversation for both (2026-10-15) | questions in the list; permissions need an attach | in the app for both | - | - | - | - |
| Subagents of a session | yes | listed under their parent (2026-10-15) | not as rows | yes, as tabs | - | - | - | yes, as panes |
| Files, changes and a terminal beside the session | yes | side panel tabs on macOS; Windows and Linux "coming soon" (2026-11-23) | - | yes | - | - | - | - |
| Windows / macOS / Linux | yes / from source / from source, experimental | yes / yes / beta | yes / yes / yes | yes / yes / yes | - / yes / - | yes / yes / yes | beta / yes / yes | - / yes / - |
| Telemetry of its own | none (checked by a test, see [Privacy](../README.md#privacy-and-security)) | - | Claude Code's own, opt-out | on by default (PostHog), opt-out | - | - | - | - |
| Open source | MIT | no | no | MIT | - | MIT | Apache 2.0 | GPL-3.0 |
