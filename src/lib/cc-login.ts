// B517 (reports 2026-11-16-0955 / -0956 / -0958; the maintainer's pick 2026-11-17: variant 1, one card in the
// pane, plus the "signed out" mark on the sidebar row) - Claude Code's login, read the way it is
// written and drawn.
//
// THE EXPIRY (MEASURED in his transcript, Claude Code 2.1.325): a request refused for an ended login
// is an assistant record `{ isApiErrorMessage: true, error: "authentication_failed", content: [{ type:
// "text", text: "Login reached its time limit · Please run /login" }] }`, one per failed request.
//
// THE SCREENS (MEASURED on 2.1.326, live probe at 140x45, fixtures `tui-fixtures/login-*-2.1.326.txt`):
//
//     Login
//     Claude Code can be used with your Claude subscription or billed based on ...
//     Select login method:
//     ❯ 1. Claude account with subscription · Individual, Team, or Enterprise
//       2. Anthropic Console account · API usage billing
//       3. 3rd-party platform · Bedrock, Microsoft Foundry, Google Vertex AI
//     Esc to cancel
//
// then, after a method (the browser opens):
//
//     Login
//     Browser didn't open? Use the URL below to sign in (c to copy)
//   https://claude.com/cai/oauth/authorize?...      <- wrapped over rows from column 0
//     Paste code here if prompted
//     ╭────╮ │ │ ╰────╯                               <- the code field
//     ✘ That doesn't look like the full code. ...      <- only after a refused code
//     Esc to cancel
//
// Esc on the browser step ends the login ("Login interrupted" under the /login echo); it does not go
// back to the methods. 2.1.326's changelog adds "Finishing sign-in…" after a submitted code and
// "Login successful" at the end.

import type { AuqMenu, AuqOption } from "@/lib/pty-auq/types";

/** One transcript record: did Claude Code refuse a request because the login ended? */
export function isLoginExpiredRecord(rec: unknown): rec is { content?: unknown } {
  const r = rec as { type?: unknown; isApiErrorMessage?: unknown; error?: unknown } | null;
  return !!r && r.type === "assistant" && r.isApiErrorMessage === true && r.error === "authentication_failed";
}

/** The text of an expiry record ("Login reached its time limit · Please run /login"). */
export function loginExpiredText(rec: unknown): string {
  const msg = (rec as { message?: { content?: unknown } } | null)?.message;
  const blocks = Array.isArray(msg?.content) ? (msg.content as Array<{ type?: string; text?: unknown }>) : [];
  const text = blocks.find((b) => b?.type === "text" && typeof b.text === "string")?.text;
  return typeof text === "string" && text.trim() ? text.trim() : "Your Claude login ended · Please run /login";
}

/** Claude Code's own line when a login worked (the /login answer, or its screen). */
export const LOGIN_SUCCESS_RE = /\bLogin successful\b/;

export type LoginStep = "method" | "browser" | "finishing" | "success";

export interface LoginScreenData {
  step: LoginStep;
  /** The sign-in address Claude Code prints on the browser step. */
  url?: string;
  /** Claude Code's reason under the field after a refused code ("✘ ..." without the mark). */
  error?: string;
}

const TITLE_RE = /^\s*Login\s*$/;
const METHOD_PROMPT_RE = /^\s*Select login method:\s*$/;
const METHOD_ROW_RE = /^\s*(❯\s*)?(\d)\.\s+(.+?)\s*$/;
const BROWSER_RE = /Browser didn't open\? Use the URL below to sign in/i;

const ERROR_RE = /^\s*✘\s+(.+?)\s*$/;
const FINISHING_RE = /^\s*Finishing sign-in…?\s*$/;
const FOOTER_RE = /^\s*Esc to cancel\s*$/;

/** The Login block on screen as a card's menu (`source: "login"`), or null when none is open. */
export function parseLoginScreen(lines: string[]): AuqMenu | null {
  // The newest Login title above Claude Code's footer is the open screen.
  let footer = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (FOOTER_RE.test(lines[i] ?? "")) {
      footer = i;
      break;
    }
  }
  const end = footer >= 0 ? footer : lines.length;
  let title = -1;
  for (let i = end - 1; i >= 0; i--) {
    if (TITLE_RE.test(lines[i] ?? "")) {
      title = i;
      break;
    }
  }
  if (title < 0) return null;
  const block = lines.slice(title + 1, end);

  const prompt = block.findIndex((l) => METHOD_PROMPT_RE.test(l));
  if (prompt >= 0 && footer >= 0) {
    const options: AuqOption[] = [];
    // A narrow terminal wraps a row: its continuation joins the row above it.
    const rows: Array<{ index: number; selected: boolean; text: string }> = [];
    for (const raw of block.slice(prompt + 1)) {
      const m = METHOD_ROW_RE.exec(raw);
      if (m) rows.push({ index: Number(m[2]), selected: !!m[1], text: m[3]! });
      else if (raw.trim() && rows.length) rows[rows.length - 1]!.text += ` ${raw.trim()}`;
    }
    for (const r of rows) {
      const [label, ...rest] = r.text.split(" · ");
      options.push({ index: r.index, label: label!.trim(), desc: rest.join(" · ").trim() || undefined, selected: r.selected });
    }
    if (options.length < 2 || !options.every((o, i) => o.index === i + 1) || options.filter((o) => o.selected).length !== 1) return null;
    const preamble = block.slice(0, prompt).map((l) => l.trim()).filter(Boolean).join(" ");
    return {
      header: "Select login method",
      options,
      tabTitles: null,
      multiSelect: false,
      preamble: preamble || undefined,
      source: "login",
      login: { step: "method" },
    };
  }

  // The browser step, read across wrapped rows: the sentence may break anywhere in a narrow pane.
  const joined = block.map((l) => l.trim()).join(" ");
  if (BROWSER_RE.test(joined.replace(/\s+/g, " "))) {
    const start = block.findIndex((l) => /^\s*https:\/\//.test(l));
    const paste = block.findIndex((l, i) => i > start && /^\s*Paste code/.test(l));
    const urlRows = start >= 0 ? block.slice(start, paste >= 0 ? paste : undefined).map((l) => l.trim()).filter(Boolean) : [];
    const url = urlRows.join("");
    // Claude Code's reason runs from its ✘ to the footer (a narrow pane wraps it).
    const errAt = block.findIndex((l) => ERROR_RE.test(l));
    const error =
      errAt >= 0
        ? [ERROR_RE.exec(block[errAt]!)![1]!, ...block.slice(errAt + 1).map((l) => l.trim()).filter((l) => l && !/^[╭╰│─]/.test(l))].join(" ")
        : undefined;
    const finishing = block.some((l) => FINISHING_RE.test(l));
    if (!/^https:\/\//.test(url) && !finishing) return null;
    return {
      header: "Finish signing in in your browser",
      options: [],
      tabTitles: null,
      multiSelect: false,
      source: "login",
      login: { step: finishing ? "finishing" : "browser", url: /^https:\/\//.test(url) ? url : undefined, error },
    };
  }
  if (block.some((l) => FINISHING_RE.test(l))) {
    return { header: "Finishing sign-in", options: [], tabTitles: null, multiSelect: false, source: "login", login: { step: "finishing" } };
  }
  if (block.some((l) => LOGIN_SUCCESS_RE.test(l))) {
    return { header: "Login successful", options: [], tabTitles: null, multiSelect: false, source: "login", login: { step: "success" } };
  }
  return null;
}
