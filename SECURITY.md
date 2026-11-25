# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private reporting instead:
the repository's **Security** tab, **Report a vulnerability**. Include what you found, how to
reproduce it (the smallest steps, the OS and the Mizar version from the sidebar tooltip) and what
an attacker would gain. You will get an answer in the advisory thread; a fix ships as a normal
release, and the advisory is published once that release is out.

## Supported versions

Only the latest release is supported. Every release is a git tag, and an installed copy updates to
the newest one (Settings > Updates), so a fix reaches you by updating.

## What is in scope

Mizar runs on your machine with your user's rights and starts your own `claude`. The parts that
matter most:

- **The app's own window**: model output, tool output and files from your projects are rendered in
  it, so anything that lets such text run script, open a dangerous link or reach the backend
  commands is in scope.
- **Backend commands**: anything that lets the window read or write outside what a command is meant
  to touch, start a process it should not, or send a path or credential somewhere it should not.
- **The local control server** on `127.0.0.1` (default port 1436): control requests need the token
  of the current launch; the read-only status API needs none and must never reveal conversation
  content. Anything that lets a web page or another user drive it is in scope.
- **Updates**: a release is installed only when its signature matches the key built into the app.

Out of scope: what Claude Code itself does (report that to Anthropic), and attacks that need an
attacker to already run code as your user.

How sessions are started and what they may do is described in
[CONTRIBUTING.md](CONTRIBUTING.md#security-what-a-session-is-allowed-to-do-and-who-can-start-one).
