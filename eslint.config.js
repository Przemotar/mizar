// ESLint flat config — the JS/TS half of the gate list (`pnpm lint`).
//
// Deliberately the stock recommended sets and nothing invented on top: `@eslint/js` recommended,
// `typescript-eslint` recommended (syntax-only, no type-aware pass — `npx tsc --noEmit` already
// runs in the same gate list and is the authority on types), and `eslint-plugin-react-hooks`
// recommended for the rules-of-hooks checks tsc cannot see.
//
// Scope: the app sources plus the Node-side .mjs drivers (scripts/, e2e/), because a typo in a
// probe is exactly the class this catches. Generated and vendored trees are ignored.

import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

// Rules narrowed from the recommended sets, each with the reason it does not fit THIS codebase.
// Nothing is switched off wholesale: every line below names one rule and why.
const narrowed = {
  // The parsers match Claude Code's TUI verbatim, and that TUI emits NBSP; the skip options keep
  // the rule live for source text and only allow the deliberate literals in regexes and comments.
  "no-irregular-whitespace": ["error", { skipRegExps: true, skipComments: true }],
  // Fires on the `let x = <safe default>; try { x = ... } catch { ... }` idiom, where the default
  // IS the crash-path contract that the catch and the cleanup read.
  "no-useless-assignment": "off",
  // 30 sites, all at an untyped boundary (Claude Code stream-event JSON, third-party renderer
  // props, test doubles); `npx tsc --noEmit` under `strict` is this gate list's type authority, so
  // they stay visible as warnings rather than being either hidden or rewritten by a linter.
  "@typescript-eslint/no-explicit-any": "warn",
  // react-hooks v7 ships the React COMPILER diagnostics in its recommended set. This app does not
  // run the compiler, so they are advisory rewrites of working code rather than correctness gates;
  // `rules-of-hooks` (the actual hook gate) and `exhaustive-deps` stay on, at their stock severity.
  "react-hooks/set-state-in-effect": "off",
  "react-hooks/refs": "off",
  "react-hooks/purity": "off",
  "react-hooks/immutability": "off",
};

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      // subagent worktrees (.claude/worktrees/*) hold whole copies of the repo; vitest skips them too
      ".claude/**",
      "src-tauri/**",
      "src/generated/**",
      "public/**",
      "screenshots/**",
      "vite.config.d.ts",
      "vite.config.js",
    ],
  },

  // --- app sources: browser globals, React hooks rules -------------------------------------
  {
    files: ["src/**/*.{ts,tsx}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended, reactHooks.configs.flat["recommended-latest"]],
    languageOptions: {
      globals: { ...globals.browser },
    },
    rules: {
      ...narrowed,
      // An unused name prefixed with `_` is the project's existing convention for "deliberately
      // ignored" (destructured tuples, unused event args); tsc's noUnusedLocals already flags the rest.
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },

  // --- tests: same rules, plus the vitest globals ---------------------------------------------
  {
    files: ["src/**/__tests__/**/*.{ts,tsx}", "src/**/*.test.{ts,tsx}", "src/test-setup.ts"],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
  },

  // --- B626: scenario replays run on the scenario's clock: no wall clock, no sleep, no retry loop ---
  {
    files: ["src/__tests__/helpers/scenario-replay.ts", "src/lib/__tests__/scenarios.*.test.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        { object: "Date", property: "now", message: "B626: a scenario's clock is its events' `t` (vi.setSystemTime), never the wall clock." },
        { object: "performance", property: "now", message: "B626: a scenario's clock is its events' `t`." },
      ],
      "no-restricted-globals": [
        "error",
        { name: "setTimeout", message: "B626: no sleep or retry in a replay - the next event is the next step." },
        { name: "setInterval", message: "B626: no polling in a replay - the next event is the next step." },
      ],
    },
  },

  // --- Node-side drivers and gates -------------------------------------------------------------
  {
    files: ["scripts/**/*.mjs", "e2e/**/*.mjs", "*.config.{js,ts}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: { ...narrowed },
  },
);
