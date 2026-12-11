# Mizar — shell + visual system redesign

Scope: the application shell and its visual system — top bar, sidebar, pane grid + pane chrome,
composer, command palette, permission prompt, inline question, resume list/modal, onboarding, empty
state, light/dark. Transport, stores, renderers and xterm are untouched (their containers are re-skinned
through tokens only).

Inputs used: the brief, the running app (built + rendered through `scripts/render-audit.mjs`), and the
repository's own design rules — the dev-tool house-style note (cold Stone + Amber identity,
3-tier tokens, amber reserved for "needs you"), the dev-tool layout + UX patterns note
(rail widths, 32 px rows, 4/8/12/16/24/32 scale, 6 px controls, stepped near-blacks, anti-slop list),
the `tauri-react-desktop` skill (desktop-not-website, tokens for every value, four states per view,
keyboard operability), the operator's UI preferences (status gauges left / identity right; dense default for
internal tools; English UI) and his build preferences (fuller scope, durable in files). Both are
kept outside this repository.

## 1. Design system

### Color roles (semantic layer — the only layer that changes per theme)

| role | dark (default) | light | used for |
|---|---|---|---|
| `--bg-base` | `oklch(0.145 0.004 265)` | `#ffffff` | the transcript, pane body, composer field ground |
| `--bg-surface` | `oklch(0.175 0.005 265)` | `stone-50` | shell chrome: top bar, sidebar, grid ground, dialog footers |
| `--bg-elevated` | `oklch(0.215 0.006 265)` | `stone-100` | hover, active row, cards inside chrome, kbd chips |
| `--bg-overlay` | `oklch(0.255 0.007 265)` | `#ffffff` | dialogs, palette, prompt cards, menus |
| `--fg-primary` | `oklch(0.93 0.004 75)` | `stone-900` | body text, names |
| `--fg-secondary` | `oklch(0.78 0.006 75)` | `stone-700` | labels, secondary text |
| `--fg-muted` | `oklch(0.66 0.008 75)` | `stone-600` | eyebrows, hints, meta (≥ 4.5:1 on every surface step) |
| `--border` / `--border-strong` | white 8 % / 16 % | `stone-200` / `stone-300` | hairlines / focus of a surface |
| `--accent` | `amber-600` | `amber-700` | ONE meaning: something waits for the operator (attention chip, prompt spine, needs-badge), plus the primary action and focus ring |
| `--accent-fg` | `stone-950` | `#ffffff` | text on the accent (never white on light amber — 2.7:1) |
| `--scrim` | black 55 % | warm 45 % | behind app-level overlays |
| semantic | emerald `0.59 0.14 150` · red `0.58 0.20 25` · blue `0.60 0.16 240` | same | ok / error / setting-on (`--chip-on`) |

Four stepped surfaces one lightness step apart replace the previous three: the transcript is the
darkest thing on screen so 8 h of reading sits on the quietest ground, and every chrome element is
*lighter* than the content it frames. In light mode the roles keep their meaning (transcript = paper,
chrome steps into stone), not their values — never an inversion.

### How to change the look

Every colour of the app, for both themes, is a token in **`src/theme/tokens.css`** (B191): the raw
palette (`@theme`), the roles above (`html.dark, .dark` is dark, `:root:not(.dark)` light), and the
roles of single surfaces (named after them: `--notice-*`, `--lc-float-*`, `--shadow-menu`, ...).
Components read roles with `var(--role)`, never a literal; `src/theme/__tests__/no-literal-colours.test.ts`
fails on a literal colour anywhere else under `src/`, naming the file and line. Kept literal on purpose
(each says so in a "B191 exception" comment): the terminal palette, project identity colours and the ink
computed against them, the taskbar overlay's canvas fill, mask gradients.

1. **Edit a token** in `tokens.css` (or, to try a proposal without touching it, write the changed
   tokens into a scratch stylesheet: `:root.dark { --bg-base: ...; }`).
2. **Render it**: `pnpm gate --only <state>[,<state>...] --out <dir>` after a `vite build`, or lay the
   scratch stylesheet over the same states with `pnpm gate --only a,b,c --css <file.css> --out <dir>`.
   Pick states in both themes (`-dark` / `-light`) and next to what the colour touches.
3. **Compare** the shots with a render of the same states before the change (the same command without
   the edit); `--baseline <dir>` lists which shots differ.
4. **Commit** the token change with the states you looked at in the message.

### Type scale (Inter Variable; JetBrains Mono for data)

11 (eyebrow / hint) · 12 (chrome labels, meta) · 13 (rows, body in chrome) · 14 (palette input, dialog
titles) · 16 · 20 (onboarding title) · 24 (empty-state headline). Weights 510 / 590 for headings and
row names — 700 is not used in chrome. No `tnum` on the body (B236 F5: Inter's tabular hyphen is
figure-wide, so prose hyphens drew as spaced dashes); `tabular-nums` where numbers must line up. Mono only
for DATA (statusline, session numbers, paths, tool input) — never for chrome text.

### Spacing scale

4 / 8 / 12 / 16 / 24 / 32 (48 / 64 reserved). Off-scale tokens 14 / 18 / 22 / 28 / 36 removed from
`@theme`. Rows 32 px (sidebar projects, palette rows, pane header, side-panel headers), composer
send 28 px, dialog heads 44 px, prompt foot 44 px, grid gutter 8 px.

### Radii

controls 6 px · panes and cards 8 px · overlays 12 px · pills 4 px (no 999 px pills except the
attention chip, which is deliberately the one round thing).

### Motion

T1851 spec (`results/2026-09-23-launcher-motion-audit-s850.md` § 3). Two durations: `--motion-fast` 120 ms
(fades, dialog / card enter, chevrons, hover, scrim) and `--motion-move` 180 ms (anything that changes place
or size: grid FLIP of equal-sized panes - a resized pane is in its new place at once, never hidden or
stretched (B844) -, slides, collapse, lightbox); `--ease-out` for every enter and move. `transform` and
`opacity` only (one exception: the tool-group collapse, `grid-template-rows`); enters animate, exits are
instant. Settings > Interface "Motion: Subtle / Off" (default Subtle) sets `data-motion` on `<html>`; Off and
`prefers-reduced-motion` share one blanket CSS rule, and JS motion asks `motionEnabled()`
(`src/lib/motion.ts`). Loops say "running" and nothing else (busy dots, spinners, the action shimmer, a
working pane's flowing header band, a subagent's slower one). A waiting pane never fades: its motions
are the 180 ms fade in (gated) and, for a question only, a slow dip every 6 s (B241).

B103 polish pass (owner 2026-10-09, all eight approved): a third duration, `--motion-glide` 240 ms, for
what arrives with weight - the question card gliding into the composer's place, a reply that has just
landed (`lib/fresh-rows.ts`: only a row that arrived now, never history or a row remounted by scrolling),
the side panels, a pane flying into its dock chip on minimize (a ghost, `lib/dock-flight.ts`), a tool row
he opens growing to its height (`ui/Reveal.tsx`, only after a press on a disclosure). Menus and the model
picker scale in (`lc-pop-in`); the Copied confirmation morphs (`lib/use-copied.ts`). One exit animates: the
side panel stack slides out (`lib/use-presence.ts` keeps it mounted, inert, for 180 ms); every other exit
is still instant. Gate 140 / 140b / 140c pins each of them, and Motion Off.

### Density rules

Compact by default: 32 px rows, 4/8 cell padding, 6 px grid gutters (B155: an off-scale value on
purpose - 8 px read as too loose, 4 px as one block). Comfortable spacing (16–24 px) only inside
dialog and prompt bodies. Rails fixed in px (sidebar 260, right stack 300); the pane grid is the only
greedy region.

## 2. Information hierarchy per screen

**No top bar (B155, A4, owner 2026-10-13).** The window's first 48 px row belongs to the sidebar: the
macOS traffic lights at (16, 18), centred on y 24 - the centre line of every pane header - then the
sidebar toggle at x 76 and search (Cmd/Ctrl+K). Hidden (Cmd/Ctrl+B) the grid takes the whole window and
only the toggle and the usage ("5h N%" over "7d N%", B225; search stays on Cmd/Ctrl+K) stay next to the
lights; the top-left pane header makes room for them. On
Windows / Linux the caption buttons sit in the top-right corner over the top-right pane header. The
empty parts of the sidebar's first row and of every pane header drag the window.

**Sidebar (260 px, surface step).** Open sessions (always on top; badge · project · title · state,
"ready" silent, "needs you · 4m" amber, a minimized row dimmed with "minimized ↥"; every open session
shows, no scroll of its own (B232); the 10/12 count only near the limit) → Projects (sliders = Project settings, "+" = add / new /
launch options; 28 px rows, identity dot · name, no counts; takes the free height and scrolls) →
Recent (three one-line rows, "All N ›") → the 5h / 7d meters (pace tick, the red "⚠ +Npp" pace badge,
day N/7; a stale reading dims the bars) → one row: account (version in its tooltip), Update when
there is one, history search, mute, report, theme (sun / moon), settings. Below 1200 px it unpins
itself; hidden, hovering its toggle slides it over the panes (120 ms in, 120 ms out, Esc closes; B176
dropped the edge zone), and the toggle pins it in place - the column takes the overlay's box (B286).

**Pane grid.** 6 px gutters on the surface ground, panes are base-coloured 8 px cards with a hairline;
the *active* pane wears a 3 px ring in near-text ink, its border plus a 2 px outline, for as long as it
is active (B554, his pick E 2026-11-19, replacing "the strong hairline": a finished pane wore the same
one, so the active pane could not be found; luminance, no hue; `docs/redesign/b554/SPEC.md`). Three panes: two 50/50 columns, the
right one split top/bottom (`GridLayout.tsx`); every boundary drags and is remembered per pane count.
Solo (Ctrl+M) unchanged.

**Attention (B217, 2026-10-18, replacing B155's amber frame + pill; B241, 2026-10-19, his pick
"fresh eye").** Moving = working; warm = something new waits for you; plain = yours to pick up
whenever. Working: a band of light flows across the header, nothing moves in the body (no breathing).
A subagent / background command only: a slower, fainter band and "subagent m:ss · you can write" -
never warm while it runs. A question, or a finished turn he has not picked up: a warm glow from the
pane's edge, under the content, no line, at full strength until it is picked up - it never fades
("it must stand out until I either scroll there or click the input"); a question dips slowly every
6 s and stays until answered, in every pane, the one he is in included. Picked up = a scroll, press
or key in the pane; being the active pane does not count. The header stays plain (project tint only).
The status is a word, one style for all, never amber: "question · 2m", "your turn · 14m", "working
0:42". Error: a thin red frame and a red word. The sidebar rows use the same words and the same
light: a waiting row softly warm, a working row with the band. With the panel hidden the band starts
right of the corner (the panel button and the usage). Spec: `docs/redesign/b217/SPEC.md`, then
`docs/redesign/b241/SPEC.md`.

**Pane header (32 px in every pane).** drag grip · B134 project colour edge, tint and initials badge ·
`agent / title` · status · controls (minimize, pop out, full window, ⋯, close).

**Statusline (24 px).** unchanged ordering (gauges left, identity right) — tabular numbers, 10 px
letter-spaced labels.

**Composer.** the field sits on the surface step inside the base pane, strong hairline, amber ring on
focus; send button is a 28 px accent square with `--accent-fg` text.

**Command palette.** 640 px overlay dialog: search icon + 14 px input + `Esc` kbd → 32 px rows (icon ·
label · subtitle · kind on the right, highlighted row = elevated step) → footer with `↑↓` / `Enter`
kbds and the result count.

**Permission prompt (in-pane).** bottom-anchored card with the ordinary 1 px border (B217: no amber spine; no scrim — the
transcript that produced the call stays readable): `PERMISSION · <tool>` … `auto-deny mm:ss` / tool input
in a mono well / footer "Deny N" · "Allow once Y" (keys wired; Esc = deny).

**Inline question (AskUserQuestion).** ONE card (owner pick 2026-09-30, layout A;
`.lc-auq*` in styles.css): the ordinary 1 px border (B217: no amber spine), a quiet head line ("Question 1 of 2 · topic · pick any"),
the question itself as the 16 px title, rows with a checkbox/radio mark in `--chip-on` and the key
number at the row's end, the own-answer row as an always-visible field, "Chat about this" as a quiet
link-like last row, and one foot: the key hint plus the one amber action (Confirm / Next question /
Send answers). The card walks the questions one at a time, as Claude Code does.

**Resume.** sidebar list as above; the modal is a 720 px `lc-dialog` with the same head/foot.

**Onboarding / auth.** overlay-step card, eyebrow "First launch", a single accent CTA, the login
terminal rendered on tokens (no green-on-black literal).

**Empty state (no open tabs).** surface ground, a 560 px column: eyebrow · "No open tabs" · two-line
lead · a 2-column grid of project cards (name + path) · optional recovery strip ("Last time you had 3
tabs open — Restore / Dismiss") · a row of kbd hints (palette, sidebar, switch, solo, jump, help).

## 3. The 10 most important decisions

1. **Four surface steps, transcript darkest.** The old system had pane bg = page bg (one flat black);
   hierarchy came from borders. Now hierarchy is luminance and borders are hairlines (layout hub §5).
2. **Amber has exactly one meaning** — "waiting for you" (+ primary action/focus). Removed the purple AUQ
   accent and white-on-amber text; added `--accent-fg`. Settings that are ON stay blue (`--chip-on`).
3. **Sidebar 288 px with 32 px rows and a hover-revealed `+`.** Rows were 36 px split-buttons with a
   permanent glyph; the identity dot + name + quiet status now read as a list, not a toolbar.
4. **Palette gets a mouse affordance in the top bar.** Keyboard-only discovery contradicts the owner's
   stated mouse-first use (s792 note in PaneHeader); the field also tells a new user what the palette is for.
5. **Prompts are bottom-anchored cards with a spine, never a scrim** — answering needs the context above.
   The permission prompt was still a scrimmed modal; it now shares the AUQ card and gains Y/N/Esc keys.
6. **Grid gutters 8 px on a surface ground instead of 1 px lines** — panes become objects, the active one
   is the sharpest, the waiting one is the only coloured one.
7. **Off-scale spacing removed at the token level** (14/18/22/28/36 → 16/24/32/48/64) so future work
   cannot pick an off-scale value from `@theme`.
8. **A shell stylesheet (`src/shell.css`) imported after `styles.css`.** All shell classes live in one
   file with the numbers up top; component files lose most inline `style={{}}` colour literals.
9. **Empty state is a launch surface, not a poster.** Cards carry the project path, the recovery strip is
   one line, shortcuts are kbd chips — no 26 px display headline, no serif.
10. **Light mode keeps role order** (paper transcript, stone chrome) rather than inverting values; muted
    text is stone-600 (5.5:1) on every step.

11. **No macOS permission dialogs in a shipped feature.** Automation / System Events (`osascript`), Accessibility and Screen Recording prompts are never a step of a feature: open a `.command` file with `open -a Terminal`, read `TERM_PROGRAM` instead of listing processes, or print the command for the user. A build/debug/test step may ask the developer for one; the product may not. (Owner ruling s844 after "Mizar.app.old wants to control System Events" appeared on his screen: people will not click through it.)

## 3b. Owner principles from the B155 redesign (2026-10-13; `docs/redesign/b155/SPEC.md`)

These are his calls across a day of mockups. Treat them as rules for every screen.

- **A conversation ends with its reply** (owner 2026-11-07, B471: "why not show it the way the session looked"): no jump row, no link under the last turn; what a turn changed is reached from the pane header's chip. A session he returns to looks the way he left it.
- **A state signal never sits on the text** (owner 2026-10-18, B217: "doesn't the highlight muddy the session's text?"): it lives under the content or comes in from the edge; the words keep their colour.
- **Light, not lines, for a state** (B217): a frame round a waiting pane read "so-so"; a soft glow from the pane's edge inwards is the elegant form. A vertical rail is out: next to the gap it reads as the left or the right pane's. A signal sits inside its own pane, never in the gap.
- **A pane moves by its grip only; the top row's headers move the window** (owner 2026-10-18, B213, after the Claude app, which moves no panes). Dragged, the pane shrinks to a card; a drop in the gap between panes inserts it there (a ghost card stands in the gap), a drop on a pane's middle swaps the two; nothing moves before the drop (B224, `docs/redesign/b224/SPEC.md`).

- **Amber means a decision is his** (B188, 2026-10-14, replacing "amber means exactly one thing" of 2026-10-13, which drained the dialogs of life). In the main window it is only the "needs you" signal: since B217 (2026-10-18) the warm glow of a waiting pane, nothing else (no frame, no pill, no amber spine on the question card); not the send button, not focus rings, not a Restart button, not a project colour. Inside a floating surface he opened (a dialog, a popover), the ONE button that commits the decision is a wheat honey, lighter and calmer than the signal's amber so the two never read as one; never on selection, focus, eyebrows, toggles or links; a disabled commit button carries no colour. The asking cards in a pane commit with ONE neutral primary button (the light fill) and keep every other action quiet (owner 2026-10-19, B236 F8: honey only in floating dialogs). A destructive confirm is red. A signal colour must never be one of the project colours. Errors are red; a session that goes on by itself stays neutral.
- **The main window is black; floating surfaces are ink, lit from the top** (B188): a gradient panel with an edge, a top highlight and a deep shadow; inside, the panel, a recess one step down and a well at the window's black for fields; selected rows rise a step. Every colour is a token (SPEC: `docs/redesign/b188/SPEC.md`).
- **Subtle finish moments are wanted** (owner 2026-10-14, on B179's clone finish: "the polish, juice and effects are subtle and nice - I miss them elsewhere"): where an action completes or something lands, a short, quiet moment (a line that fills, a check that pops, one light sweep) within DESIGN § Motion. Never a loop, never on things that do not change. The polish pass over the rest is B183.
- **The pane header carries the project's identity, and its state as an effect** (owner 2026-10-18, replacing "only identity, no state ever tints it" of B155): effects and VFX are welcome on it (the working pane's flowing light, a waiting pane's warm tint) as long as its colour does not change much; the colour edge, initials and NAME stay the project's.
- **Cards with gaps (6 px), never edge to edge.** Separate cards read as movable sessions; a flat 1 px grid felt "sharp" and glued.
- **Less noise, but never less information he uses.** Silence the defaults ("ready", "1 open", labels such as "effort:"), and show a fact once. Keep what he reads: "msg 0s" (the prompt cache is still warm), project names on rows, "day 3/7", the red "⚠ +Npp" pace badge, the session-history search.
- **No hover-only controls for things he uses.** The pane controls and the Project settings icon stay visible. Hover is for extra options (the send button's menu).
- **One action, its variants behind it.** One send button; Send after this turn, Park and Broadcast sit in its hover / right-click menu with their shortcuts.
- **Take nothing away without a home.** Each removed control (the top bar's) gets a new place, and a review checks it.
- **One version, no A/B switches** (2026-10-13, the Display panel). A variant he is not choosing between right now is not a setting: the app draws the one he uses, and the other variants' code goes, not just their switch.
- **What he never uses goes** (2026-10-13: the protocol log, the top search, the footer HUD button, the reorder arrows). A function he may need some day keeps a shortcut or a Settings home, but loses its button.
- **A list that only grows is noise** (owner 2026-10-23, B300: the open-questions tray "piles up a lot - remove it"): a surface that pins things until he closes them each by hand fills faster than he empties it; it goes whole rather than getting a cleanup rule.
- **Every project its own colour, carried by the project** (owner 2026-10-18, B230, his pick C): 28 colours in a light and a deep tier (no hue next to amber); adding a project writes its colour into the project's `.coorbit.json`, and one action deals distinct colours to all. Badge initials take whichever ink contrasts more.
- **Motion polish (B183, owner 2026-10-18: "build them all as you recommend"):** effects only on a live change, never on mount or history; a finish is shown once (a check pops, a light settles), a loop is cut by a short fade, never a jump; amber flashes are gone from arrivals (a neutral edge light marks where focus landed). The agreed list: `docs/redesign/b183/SPEC.md`.
- **Add beside what is shown, do not replace it** (owner 2026-11-05, B463: "so that we also keep what we show now"): a new live signal takes the place the screen already gives that kind of thing, and what was there keeps its look. Claude Code's own words are mirrored there: a sentence reads bright, a counter stays quiet.
- **The working motion stays as it is** (owner 2026-11-02, B447, after the lighter-motion mockups played live: "I would leave these animations as they are now"): performance work keeps every ratified animation and cuts what each frame costs (B449, B395); fewer or calmer loops are not offered again for performance.
- **Lightness with many panes is a feature** (owner 2026-10-18, B231: nine panes felt sluggish): no effect that repaints per frame per pane; `pnpm perf-check` holds the line.
- **One visible way to do a thing.** Reordering is the grip, not the grip and arrows; the hidden sidebar opens from its button, not also from a screen edge (which fought the window's resize edge).
- **Content runs to its column's edge.** Hover controls float over the content on their own background (the copy icons over a reply's last line); they never reserve an empty strip.
- **The window runs to the very top on both platforms; collisions are solved, not dodged** (B194, 2026-10-14: the Claude app on Windows adds a title bar instead - "they dodged it"). On Windows the window's buttons own their corner as a notch in the top-right pane, so nothing repeats the pane's own − and ×.
- **What Claude Code already does, the launcher calls through Claude Code's own commands, and it keeps no secrets of its own** (B206, 2026-10-15: switching the account is `claude auth login`; sign-in only, no sign-out - a new login replaces the old one). A help appears where its need arises: the Switch chip beside the initials near a usage limit.
- **Rows of figures line up** (B203, 2026-10-15): meters of one kind share their columns, so bars have one length and values one edge, whatever extra one row carries.
- **Nothing at the window's top edge sits under the window's controls** (B207, 2026-10-15: the Claude Code version banner hid its Dismiss under Windows' caption buttons): a banner or row along the top keeps clear of the caption buttons, the traffic lights and the window cluster.
- **What waits for him stays lit until he picks it up** (B241, 2026-10-19: "it must stand out until I either scroll there or click the input; I would not lower the side light over time"): no fading, the pane he is in included; picked up = a scroll, press or key in that pane. Working is calm motion on the header only (no breathing). Work running in the background is not a wait.
- **His words are never lost** (B251, 2026-10-19: "I cannot even copy its text to send it again"): every message he wrote can be read in full, copied, and put back into the box, wherever it is stuck.
- **An action lands in the pane it came from** (B253, 2026-10-19: a picture clicked in one session opened in another's panel): previews, panels and cards follow the pane that asked, never the active one.
- **Sending takes him to the end** (B244, 2026-10-19): a sent message scrolls its conversation to the bottom, wherever he was reading.
- **A picker opens on its list** (B254, 2026-10-19, a 440 px pane: "why is there so much text? it makes a terrible mess"; his pick: one muted line + an (i)): the head above the choices is one line - what is remembered and the way back; explanations live in the (i) tooltip.
- **A quiet state still has a quiet word** (B21, 2026-10-19, his pick): an idle pane says a muted "idle", never an empty slot that reads as unknown; quiet words light nothing.
- **A change for one session stays in that session** (B255, 2026-10-19, via another agent: "it changes, but at once restores it globally and breaks nothing"): switching a session's model or effort never moves his Claude Code defaults; the launcher puts back what Claude Code saves.
- **A message he wrote before the session was ready waits, it is not refused** (M2, 2026-10-19, his pick "a queue until the start"): it goes by itself once the session starts; anything refused for another reason is back in his input box.
- **Motion of one kind runs on one clock** (B259, 2026-10-21, his pick B of four live mockups): the working light in every pane header (and the sidebar rows) is one wave in reading order - a pane a little later than the one to its left and above it - never each pane on its own phase; a pane that starts joins the wave where it is.
- **Usage analysis lives in one place, the Context side panel; nothing inline** (B264, 2026-10-21: "I don't use the usage measuring and token debugging inline in the transcript" - "the Context window in the session is fine"): no per-turn tokens, context chips or injected-context rows in the conversation; the side panel is the one home.
- **Smooth and fast, never at the cost of quality or UX** (owner 2026-10-26, his live copy lagging: "UX and responsiveness must be top-notch, without stutter or lag" - "squeeze out everything, but not at the cost of quality and UX"): a performance change keeps the look and behaviour (gate shots before / after), proves its gain by measurement (busy-run, perf-check), and anything that changes what he sees (less shimmer, rows popping in) is his pick.
- **Nothing opens or takes focus on its own.** A finished background job lands where it belongs (a clone joins Projects as "new") and waits for him; it does not start a session or move focus (B195, 2026-10-14).
- **Say a thing once** (B484, 2026-11-08: "'Loaded skill' is needlessly there twice"): a header that would only repeat its one row goes; a header stays only when it says more than the row (several steps, an error, a decline, the diff control).
- **Every voice signed by its speaker** (B485-B487, 2026-11-08: "how should the plugin's messages be shown?" - "as you recommend"): his words in his bubble; a plugin's prompt and notices signed by the plugin, never as Claude Code's or as a "command expansion"; context injected for the model (start hooks) one quiet folded row, never in his voice.
- **Mizar shows the live state as Claude Code shows it** (B482, 2026-11-08: "Mizar shows the live status worse than the terminal"): what the terminal says about the turn (waiting for agents, the spinner's detail, shells and monitors still running) is said in the pane too, in the terminal's words; nothing says "done" or "your turn" while Claude Code still works.
- **What acts can be looked at** (owner 2026-11-18, B526: "if it does something, I want to be able to look at what is there"): a hook, a background job or any other actor that ran shows what it did on demand (a fold with its answer), never only "something produced output".
- **The stack above the input stays one line** (owner 2026-11-18, B525, his pick S1: "so the stacked things do not take too much"): background commands, subagents and tasks share one row in the conversation's width, each folded to one line with the one fact worth seeing; one drawer opens at a time, under the row.
- **The pane's own buttons outrank information chips** (owner 2026-11-18, B531: "the buttons have higher priority"): in a narrow pane minimize, pop out, full window, ⋯ and close always stay; the changed-files chip and the remote mark give way first. Within the crumb the session title gives way before them (the chip is the only way into the Changes view, so two panes side by side keep it); **the status word stays whole** (audit pick 1, his word 2026-11-20 "all six as you recommend"; it replaces B236 F15's "the status gives way first"): a pane reading "w…" leaves where you are in doubt. Only in a corner pane with nothing else left does the status shorten, before the agent's name.
- **Away means really away** (owner 2026-11-19, B546: "shouldn't it show after some time of absence from the window?" - "so the user knows what is going on when he comes back after 40 minutes"; his pick 15 min, a Settings choice): what greets him on return (Claude Code's recap) comes only after a real absence; a glance at another app, a screenshot or the phone is not one.
- **Where you are is never in doubt** (owner 2026-11-19, B554: "when Mizar opens I don't know which window has the focus, which session it was and what I should read"; round 1 "the ring is best, but still too little and does not show"; pick "only the bold ring", lasting): the mark of the pane you are in must read at a glance at 8 panes in both themes - a lasting mark beats a moment of motion he may miss, and a mark another state also wears is no mark.
- **Parked messages are their rows** (owner 2026-11-20, pick D of four mockups, B588): no count chip over rows that say the same; each row leads with a muted pause mark, its actions show on hover or focus, and from three rows they fold behind one "N parked" row.
- **The mark shows what the app does and its name** (owner 2026-11-20, B589 / B590: "how do these relate to what the program does, to its name?", "so very simple and primitive", "I don't like the lack of centring", "nicely, symmetrically"): the app icon is his pick U-b - the letter M drawn as a constellation of five panes, gold Mizar and Alcor (`docs/redesign/b589/final`). A mark is built on a computed grid and optically centred, never reads as a UI glyph (a dotted ring is a loading spinner), and has a 16 px version drawn on the pixel grid (`.claude/skills/icon-design`).
- **Public captures show a working machine** (owner 2026-11-20: "why doesn't the left panel show usage, recent sessions?"): README shots and the demo feed every panel mock data (usage bars, Recent), so no section is empty by accident.

## 4. What I deliberately did NOT do

- Did not re-architect the grid into resizable splitters (the s111 remount scar is real; solo covers the
  need) or change the 6-layout matrix.
- Did not touch the message stream visuals (`Messages`, tool widgets, turn ledger, terminal-look) —
  the brief puts renderer *logic* out of scope and the stream was already tuned with the owner (s813).
- Did not migrate the five theme variants; they inherit the new fallbacks (`--bg-overlay`, `--accent-fg`,
  `--scrim`) but keep their own palettes. (B190, 2026-10-14: the named variants and the selection colour
  switch are gone; the app has Dark and Light only.)
- Did not replace the hand-rolled shell classes with shadcn primitives — the app has none installed and
  adding a primitive library is not a one-line dependency justification.
- Did not remove any feature or shortcut; every control that existed is still reachable (the `+`
  glyph is hover-revealed, not removed; the row itself is the button).
- Did not add dependencies.

## 5. Gates

`pnpm build` / `pnpm test` / `pnpm verify` / `pnpm gate` results are pasted in the run report; the gate's
contrast scan is the instrument for the muted-text claims above (dark = hard fail, light = warn).
Known non-redesign failure: `capabilities-contract.test.ts › the generated ACL manifest is present`
fails in a fresh worktree because `src-tauri/gen/` is produced by a cargo build the box did not
include — it is environment, not this change.
