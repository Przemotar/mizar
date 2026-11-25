# TUI fixtures — one captured screen per parsed surface

Every file here is a **verbatim screen** Claude Code drew, kept exactly as the TUI wrote it
(column padding, glyphs and trailing spaces included), plus a header that says **where it came
from and which Claude Code version drew it**.

The header is the point. A capture with no version is a fixture nobody can age, and that is how
13 Claude Code releases went by with a broken AskUserQuestion parser: the tests were green the
whole time, because they were asked whether the parser still parses a 2024 screen — never whether
Claude Code still draws it.

## Header fields

```
# surface:    stable id, also the key the drift gate's expectation table uses
# parser:     the function this screen is fed to
# cc-version: the Claude Code version that DREW this screen (`unknown` is allowed and is reported)
# captured:   date + session, and how (live PTY, CDP, binary branch strings, …)
# anchors:    ` | `-separated CC-OWNED substrings of the screen (never user text) that the gate
#             looks for in the installed binary
# expect:     one sentence: what recognising this screen means
---
<verbatim lines>
```

## How it is checked

`src/lib/tui-drift.test.ts` (hermetic, always) feeds the lines back to the parser, and
`e2e/tui-drift-smoke.mjs` adds the binary half. Read `src/lib/tui-drift.ts`'s header for what a
missing anchor does and does not prove — a `MISS` alone is not drift, because CC composes many of
these strings at render time and they were never literals.

## Adding a surface

Capture the screen verbatim (the launcher's own hidden xterm buffer is the cheapest source — no
extra `claude` spawn), write the header, then add the expectation to `SURFACE_EXPECTATIONS` in
`src/lib/tui-drift.test.ts`. A fixture with no expectation fails the gate: an unchecked capture is
decoration.
