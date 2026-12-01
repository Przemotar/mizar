# Mizar's scorecard times vs bare Claude Code: the measuring artifact and the app's own time

MZ-4 2a, 2026-11-27, from the Windows runs of 2026-11-26 (Mizar at 835d5667, Claude Code 2.1.332).
Made by `node scripts/scorecard/time-split.mjs` (rerun it on any run folder).

**Why split.** The runner drives every product through UI Automation hands. Posted keys do not
reach a text box inside Mizar's web view (WebView2), so each text entry in Mizar became a hunt: a
UI tree dump, an element id, `set_value`, often a retry. A person types into the box. The bare CLI
runner types too, so one typed entry is priced at the CLI runner's median typed-entry step (5.8 s)
and only the rest of a Mizar text-entry step counts as the measuring artifact. The judge's verdict
is used where it differs from the runner's claim (S6: the CLI's diff missed the new file).

| Scenario | Mizar total | text-entry steps | entries | measuring artifact | Mizar without it | bare CLI | real gap |
|---|---|---|---|---|---|---|---|
| S1 | 64 s | 22 s | 2 | 10 s | 54 s | 22 s | 32 s |
| S2 | 68 s | 31 s | 3 | 13 s | 55 s | 20 s | 35 s |
| S3 | 144 s | 97 s | 6 | 63 s | 81 s | 48 s | 33 s |
| S4 | 61 s | 9 s | 2 | 0 s | 61 s | 35 s | 26 s |
| S5 | 69 s | 27 s | 3 | 9 s | 60 s | 40 s | 20 s |
| S6 | 39 s | 0 s | 0 | 0 s | 39 s | failed | - |
| S7 | 176 s | 20 s | 3 | 3 s | 173 s | failed | - |
| S8 | 91 s | 24 s | 3 | 7 s | 84 s | 55 s | 29 s |
| S9 | 150 s | 50 s | 4 | 27 s | 123 s | 66 s | 57 s |
| S10 | 91 s | 25 s | 3 | 8 s | 83 s | failed | - |
| S11 | 60 s | 29 s | 3 | 12 s | 48 s | 36 s | 12 s |
| S12 | 83 s | 52 s | 5 | 23 s | 60 s | 47 s | 13 s |
| S13 | 51 s | 10 s | 1 | 4 s | 47 s | 116 s | -69 s |

**Totals over the ten scenarios both passed** (S1-S5, S8, S9, S11-S13): Mizar 841 s, of which the
artifact is 168 s (20 %); Mizar without it 673 s against the bare CLI's 485 s, so Mizar is still
about 39 % slower there (626 s vs 369 s leaving out S13, where Mizar is faster). The artifact is
counted conservatively: a typed entry whose failure the runner noticed only one step later, and the
runner's screenshot reading (a GUI step costs it a screenshot, a console step mostly does not), stay
on Mizar's side.

**What the real gap is made of** (read from the runs' steps):

1. **Finding and continuing a past session of a project** (S2 +35 s, S9 +57 s, S7): a click on the
   project starts a new empty session; there is no list of that project's past sessions where a
   newcomer looks (the project row, the pane header's "new session" chevron). The runners tried
   Recent > All (764 sessions, no project filter), a right-click on the project, the Ctrl+K label,
   `/resume` in the composer, and only then found Search session history; in S9 they also had to
   close a stray new session. This is the largest real sink (B660 (1)).
2. **Adding a project before the first session** (S1 +32 s, S3): "+", "Add project...", a typed
   path, Add: four steps where the CLI opens a console in the folder. (The first-run folder list,
   B627, came after this build and helps only on a first run.)
3. **More steps per task in a GUI**: Mizar runs took 8-26 steps against 5-14 for the CLI; each
   costs the runner a screenshot. Part artifact, part real clicks.
4. Smaller: after the reply the status bar still said "working" (S4); the first Esc with a queued
   message pulls the message back instead of stopping (S5, B621's rule).

Next (MZ-4 2b): the smallest fix for (1), then the same scenarios rerun for Mizar, before and after.

## MZ-4 2b: the fix for (1) and its numbers (2026-11-27)

The fix (66ffb63d): the chevron after a pane's session title, a decorative caret the runners
clicked for the project's sessions, is now "Past sessions of <project>" and opens the project's
resume picker; the project row's right-click menu has "Past sessions..." first. A pick opens
beside; no pane is closed.

S2 and S9 rerun for Mizar on the audit instance, once on the build before the fix (main of 08:58)
and once after it (13:00), the same runner and scenario text. One run each, so a single runner's
path decides much of it; the time to the moment the runner had yesterday's session open is the
figure the fix targets:

| Scenario | before: total | before: session found at | after: total | after: session found at | what the runner did after |
|---|---|---|---|---|---|
| S9 (continue in Mizar, then a terminal, then back) | 224 s | +92 s | 143 s | +16 s | clicked the chevron, picked the PELICAN row |
| S2 (find yesterday's session, ask it) | 88 s | +55 s | 94 s | +54 s | went to Recent > All first, then Search session history; never tried the chevron or the menu |

S9 lost 81 s, 76 of them before the session was found. S2 did not change: its runner's first move,
in every run so far, is the sidebar's Recent > All list, which has no project filter (255-764
rows). That list is the next smallest fix for (1): a project filter (or the project's name typed
into it) on the full Recent list.
