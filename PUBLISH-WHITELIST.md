# Publish whitelist — what may leave this tree

The public repository is exported from the maintainer's working tree as the root of a fresh
repository, with no inherited history. **The export root is a whitelist, not a blacklist:** a file
ships because it is listed here, never because nobody thought to exclude it.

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
defer KNOWN_ISSUES.md — maintainer-only.
defer docs/brand/** — maintainer-only.
defer KNOWN_ISSUES-done.md — maintainer-only.
defer AGREEMENT.md — maintainer-only (what the product must meet).
defer DECISIONS.md — maintainer-only (the owner's standing rules).
defer BACKLOG.md — maintainer-only (what waits for the owner and the ranked Next).
defer RUN.md — maintainer-only (a run's tasks).
defer docs/variants/** — maintainer-only (the design variants the owner chose).
defer docs/working-notes.md — maintainer-only (how the maintainer works here, by situation).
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
allow docs/qa/cc-commands/coverage.json
allow docs/qa/cc-commands/README.md
allow docs/qa/b250/README.md
allow docs/qa/send/CATALOG.json
allow docs/qa/attention/CATALOG.json
allow docs/qa/perf-a/CATALOG.json
allow docs/qa/b250/fixtures/0b635c01-0000-4000-8000-000000000412.jsonl
allow docs/scenarios/README.md
allow screenshots/readme-hero-dark.png
allow screenshots/readme-hero-light.png
allow screenshots/readme-demo.gif
allow screenshots/state-1-dark.png
allow screenshots/state-1-light.png
allow screenshots/state-2-dark.png
allow screenshots/state-2-light.png
allow screenshots/state-3-dark.png
allow screenshots/state-3-light.png

defer HUB.md — maintainer-only.
defer tasks/** — maintainer-only.
defer docs/hub/** — maintainer-only.
defer CLAUDE.md — maintainer-only.
defer .claude/** — maintainer-only.
defer docs/decisions-log.md — maintainer-only.
defer .githooks/** — maintainer-only.
defer prompts/system-prompts/** — maintainer-only.
defer docs/research/** — maintainer-only.
allow docs/scorecard/**
defer docs/launch/** — maintainer-only.
defer docs/redesign/** — maintainer-only.
defer docs/build/** — maintainer-only.
defer docs/audit/** — maintainer-only.
defer docs/reviews/** — maintainer-only.
defer docs/readme-variants/** — maintainer-only.
defer docs/perf/** — maintainer-only.
defer docs/qa/b250/findings.json — maintainer-only.
defer docs/hub/2026-05-30-opus-4.8-audit-refactor-plan.md — maintainer-only.
defer docs/hub/LAUNCH-VIDEO.md — maintainer-only.
defer docs/hub/MAC-SESSION-2026-10-12.md — maintainer-only.
defer docs/MAC-TEST-PLAN-2026-10.md — maintainer-only.
defer docs/MIGRATION-STATE.md — maintainer-only.
defer docs/dev-machine-macos.md — maintainer-only.
defer docs/hub/lib-rs-module-split-plan.md — maintainer-only.
defer docs/command-aliases.pl.json — maintainer-only.
defer screenshots/s843-auq-card/** — maintainer-only.
defer screenshots/s843-auq-context/** — maintainer-only.
defer screenshots/state-4-*.png — stale captures under the old name; the gate renders state 4 (STATES.md step B).
defer screenshots/state-5-*.png — stale captures under the old name; the gate renders state 5 (STATES.md step B).
defer screenshots/readme-first-run-dark.png — a stale capture under the old name, used by no page.
defer .github/workflows/launcher.yml — maintainer-only; the product's CI is .github/workflows/ci.yml, from export-overlay/.
defer export-overlay/** — files that REPLACE their path in the product (scripts/export.mjs maps export-overlay/<p> onto <p>): the product's own CI workflow, which must not run in the private tree.
defer nightly/** — maintainer-only.
```

## What this check does NOT cover

- **File CONTENTS.** A whitelisted file can still carry Polish comments, an agent name or an owner
  path. That is `node scripts/identity-check.mjs` (`pnpm identity:check`), which reads THIS list and
  scans exactly the paths that ship.
- **Git history.** Exporting with history would carry the whole maintainer tree's past. The export
  is a fresh repo with no inherited history; that is a property of the export procedure, not of this
  list.
