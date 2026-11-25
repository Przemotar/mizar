# Publish whitelist — what may leave this tree

The public repository is exported from the maintainer's private working tree as the root of a
fresh repository, with no inherited history. **The export root is a whitelist, not
a blacklist:** a file ships because it is listed here, never because nobody thought to exclude it.
A blacklist is how a private design workshop and a real session transcript sat in a "clean" tree for
months (the s839 publishability gate, item 10).

`node scripts/export-check.mjs` reads the block below and fails on any tracked path that is neither
allowed nor explicitly deferred. Run it before any export, and add the new path here in the same
commit that adds the file — a check that only runs at export time learns too late.

- `allow <glob>` — ships.
- `defer <glob> — <reason>` — tracked, does NOT ship, and the reason is recorded rather than hidden
  in a widened allow pattern. A `defer` line matching nothing is a FAILURE, not a pass: a stale
  deferral is how a removed component quietly becomes a dangling promise.

Globs: `*` matches within one path segment, `**` matches across segments. Paths are relative to the
repository root.

```text
allow LICENSE
allow README.md
allow CONTRIBUTING.md
allow SECURITY.md
allow CHANGELOG.md
allow DESIGN.md
defer KNOWN_ISSUES.md — the maintainer's private backlog; the public backlog is GitHub issues and the README's known limits.
defer docs/brand/** — the mark of the product's previous name.
defer KNOWN_ISSUES-done.md — the maintainer backlog's history, with KNOWN_ISSUES.md (B555 S4).
defer .t*/** — the maintainer's private agent records (a tool of his own setup, named nowhere public), not part of the app.
allow STATES.md
allow PUBLISH-WHITELIST.md
allow agents-config.example.yaml
allow .gitignore
allow .gitattributes
allow .github/**
allow index.html
allow package.json
allow release.config.json
allow pnpm-lock.yaml
allow tsconfig.json
allow tsconfig.node.json
allow tsconfig.tests.json
allow knip.json
allow vite.config.ts
allow eslint.config.js
allow public/**
allow src/**
allow src-tauri/**
allow scripts/**
allow e2e/**
allow tests/**
allow docs/architecture.svg
allow docs/PTY_TRANSPORT.md
allow docs/hook-events-envelope.md
allow docs/send-and-queue-semantics.md
allow docs/stream-view-and-pane-input.md
allow docs/ui-driver-channel.md
allow docs/component-testing-patterns.md
allow docs/perf-profiling.md
allow docs/statusline-feed/SPEC.md
allow docs/multi-session-monitoring-ux.md
allow docs/orchestration-integration-surface.md
allow docs/qa/b250/CATALOG.json
allow docs/qa/b250/README.md
allow screenshots/readme-hero-dark.png
allow screenshots/readme-hero-light.png
allow screenshots/readme-demo.gif
allow screenshots/state-1-dark.png
allow screenshots/state-1-light.png
allow screenshots/state-2-dark.png
allow screenshots/state-2-light.png
allow screenshots/state-3-dark.png
allow screenshots/state-3-light.png

defer HUB.md — a tombstone from the 2026-05 per-tool-hub convention. Its entire content is two links into the private monorepo (`projects/claude-launcher.md`, `projects/claude-launcher-history.md`), neither of which ships; published, it would be a file whose only job is to send the reader somewhere they cannot go. It stays in the monorepo, where those links resolve.
defer tasks/** — maintainer-only planning notes; the public backlog is GitHub issues.
defer docs/hub/** — maintainer-only context, not documentation of the app.
defer CLAUDE.md — the maintainer's own agent instructions, not something a user of the app reads.
defer .claude/** — the maintainer session's local Claude Code settings.
defer docs/decisions-log.md — maintainer-only; it goes with CLAUDE.md.
defer .githooks/** — the maintainer's commit hooks; they read a private denylist that lives outside the repo and would block nothing for anyone else.
defer prompts/system-prompts/** — captured system prompts that carry a machine's paths and environment; maintainer-only.
defer docs/research/** — maintainer-only planning input, not documentation of the app.
defer docs/scorecard/** — the scorecard's method with an empty card; it goes public once its runs fill it (B646 part 2).
defer docs/launch/** — maintainer-only release planning.
defer docs/redesign/** — maintainer-only design workshops; code comments cite them as history, the shipped code is the result.
defer docs/build/** — builder briefs and inventories of past build rounds: maintainer working notes.
defer docs/audit/** — the maintainer's audit reports.
defer docs/reviews/** — maintainer-only review notes of earlier releases.
defer docs/readme-variants/** — briefs for README drafts, superseded by README.md.
defer docs/perf/** — a scratch diff from a performance experiment.
defer docs/qa/b250/findings.json — findings of a QA run on the maintainer's machine; the catalog and the driver ship.
defer docs/2026-05-30-opus-4.8-audit-refactor-plan.md — a dated refactor plan, done or superseded.
defer docs/LAUNCH-VIDEO.md — maintainer-only release planning.
defer docs/MAC-SESSION-2026-10-12.md — maintainer-only session notes.
defer docs/MAC-TEST-PLAN-2026-10.md — maintainer-only test plan.
defer docs/MIGRATION-STATE.md — maintainer-only history.
defer docs/dev-machine-macos.md — maintainer-only machine notes.
defer docs/lib-rs-module-split-plan.md — a dated refactor plan.
defer docs/command-aliases.pl.json — maintainer-only; the product ships English only.
defer screenshots/s843-auq-card/** — shots of a real session, not mock data (B555).
defer screenshots/s843-auq-context/** — shots of a real session, not mock data (B555).
defer screenshots/state-4-*.png — stale captures under the old name; the gate renders state 4 (STATES.md step B).
defer screenshots/state-5-*.png — stale captures under the old name; the gate renders state 5 (STATES.md step B).
defer screenshots/readme-first-run-dark.png — a stale capture under the old name, used by no page.
defer export-overlay/** — files that REPLACE their path in the product (scripts/export.mjs maps export-overlay/<p> onto <p>): the product's own CI workflow, which must not run in the private tree.
defer nightly/** — the last local nightly report (2026-09), regenerated by scripts/nightly.mjs on the maintainer's machine.
```

## What this check does NOT cover

- **File CONTENTS.** A whitelisted file can still carry Polish comments, an agent name or an owner
  path. That is `node scripts/identity-check.mjs` (`pnpm identity:check`), which reads THIS list and
  scans exactly the paths that ship.
- **Git history.** Exporting with history would carry the whole private monorepo's past. The export
  is a fresh repo with no inherited history; that is a property of the export procedure, not of this
  list.
