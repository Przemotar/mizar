// T1825: the composer's local slash commands - the built-ins the launcher answers itself (/clear,
// /help, /status, /model, /effort, the inspector screens ...), the full-screen commands it forwards
// and reports.

import { DESKTOP_COMMAND_NOTE } from "@/lib/session-end";
import { openResumePicker } from "@/components/session/ResumeModal";
import { openFilePreviewIn } from "@/lib/file-preview-origin";
import { EFFORT_LEVELS, writeSession } from "@/lib/tauri";
import { sendSessionOnly } from "@/lib/cc-global-default";
import { aliasTarget, modelCapability } from "@/generated/cc-capabilities";
import { requestEffortChange } from "@/lib/effort-handoff";
import { toCliModelId } from "@/lib/model-id";
import { useUnreadScreenStore } from "@/stores/unreadScreenStore";
import { isForwardedToCc, isFullScreenTuiCommand, hasLauncherCard, FULLSCREEN_SENT_EVENT, CARD_PROMISE, answersInPane } from "@/lib/slash-fullscreen";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import type { SlashCommandItem } from "./SlashCommandPopover";
import { PRODUCT } from "@/lib/product";
import { formatShortcut } from "@/lib/platform-keys";
import { LOCAL_CLEAR_NOTICE, markLocalClear } from "@/lib/conversation-cleared";
import { writeDraft } from "@/lib/draft-store";


/** B621: what Mizar answers by itself, in its own window, without writing to the session (they run at
 *  once mid-turn); the four CC config screens the inspector renders natively are among them (s804). */
export const RUNS_IN_MIZAR = ["help", "status", "memory", "config", "resume", "permissions", "hooks", "mcp", "skills", "exit"] as const;
/** Bare, they open Mizar's picker; with an argument they go to Claude Code. */
export const MIZAR_PICKERS = ["model", "effort"] as const;

/** Local slash commands (stream-json claude does not run TUI commands): built-ins act or hint;
 *  agent-cmd / user / skill send the .md content as a prompt. True = intercepted (the caller skips
 *  the send). */
export async function handleLocalSlashCommand(
  typed: string,
  fullText: string,
  tab: Tab,
  allCmds: SlashCommandItem[],
): Promise<boolean> {
  // T328: a hardcoded builtin list (the async command list is empty right after a spawn).
  // B270: `/review` is no longer here - Claude Code made it an alias of its `/code-review`, and
  // the launcher does not override Claude Code's commands (the old local review prompt went).
  // s804: `/effort` MUST be intercepted (see its case).
  const HARDCODED_BUILTINS = new Set<string>([...RUNS_IN_MIZAR, ...MIZAR_PICKERS, "clear", "init", "plan"]);

  let cmd = allCmds.find((c) => c.name === typed);
  if (!cmd && HARDCODED_BUILTINS.has(typed)) {
    cmd = { name: typed, description: "", kind: "builtin", tui: true };
  }
  // B270: an alias Claude Code draws (`/reset`, `/new` for `/clear`, `/bg` for `/background`) acts
  // as its command.
  const name = cmd?.aliasOf ?? typed;
  // s825: `/cost` and `/compact` are answered by Claude Code, never the launcher.
  if (isForwardedToCc(typed) || isForwardedToCc(name)) {
    console.info("[slash] forwarding to CC (never intercepted):", typed);
    return false;
  }
  if (!cmd) {
    // s804: forward it and let CC answer (`Unknown command: /x` renders fine); a local refusal would
    // replace CC's own answer.
    console.warn("[slash] unknown command, forwarding to CC:", name);
    return false;
  }
  console.info("[slash] handling", name, "kind=", cmd.kind);
  const sessionId = tab.session?.session_id;
  if (!sessionId) {
    console.warn("[slash] no session_id, falling through");
    return false;
  }

  const showSystem = (msg: string) => {
    window.dispatchEvent(new CustomEvent("lc-system-msg", {
      detail: { sessionId, text: msg },
    }));
  };

  // Built-in commands — local actions
  if (cmd.kind === "builtin") {
    switch (name) {
      case "clear": {
        // T1419 #32: `/clear` keeps the pane (process, worktree) and drops the CONTEXT; it used to
        // close the tab and spawn a fresh session. The real command goes to the TUI, and the pane's
        // rendered messages are wiped. B483: on 2.1.319 it is a new conversation (a new session id
        // and transcript); the tail follows it, and its notice is not repeated (markLocalClear).
        if (!sessionId) return true;
        await writeSession(sessionId, "/clear");
        markLocalClear(sessionId);
        window.dispatchEvent(new CustomEvent("lc-clear-view", { detail: { sessionId } }));
        window.dispatchEvent(
          new CustomEvent("lc-system-msg", { detail: { sessionId, text: LOCAL_CLEAR_NOTICE } }),
        );
        return true;
      }
      case "exit": {
        writeDraft(tab.tabId, ""); // B884: the command is no unsent text for the session's next pane
        await useTabsStore.getState().closeTab(tab.tabId);
        return true;
      }
      case "help": {
        // T328: the locally handled commands with descriptions.
        showSystem(
          [
            "Built-in commands (Mizar):",
            "  /help     — this screen",
            "  /clear    — restart session (clean context, same agent)",
            "  /exit     — close current tab",
            "  /model    — choose model (opens ModelPicker overlay)",
            "  /status   — info about the current session (agent / model / uptime / sessionId)",
            "  /cost     — Claude Code answers it (forwarded); the bottom AppBar also shows 5h/7d",
            "  /memory   — opens the agent's CLAUDE.md in the right panel",
            "  /resume   — picker for previous sessions",
            "  /plan     — plan mode (Claude won't edit files; banner at top)",
            "  /init     — generate CLAUDE.md (scans repo → prompt to Claude)",
            "  /review   — Claude Code answers it (an alias of its /code-review)",
            "  /config   — where Claude + launcher settings live",
            "  /compact  — Claude Code compacts the session (forwarded)",
            "",
            "Custom (your skills + agents):",
            "  /<your-skill-name>  — file content sent as prompt",
            "",
            // B327: no key was bound to Ctrl+/ and the sidebar has no '?' button; '?' opens the list.
            `Keyboard shortcuts: ? (outside a text field) opens the full list, or "Show keyboard shortcuts" in the command palette (${formatShortcut("Mod+K")}).`,
          ].join("\n")
        );
        return true;
      }
      case "status": {
        // T328: real session info.
        const sess = tab.session;
        const model = tab.overrides.model ?? "(default)";
        const perm = tab.overrides.permission ?? "(default)";
        const effort = tab.overrides.effort ?? "(default)";
        const uptime = sess?.spawned_at
          ? Math.round((Date.now() - new Date(sess.spawned_at).getTime()) / 60000) + " min"
          : "—";
        showSystem(
          [
            `Session status ${sess?.session_id?.slice(0, 8) ?? "(no id)"}:`,
            `  agent:      ${tab.agentId} (${tab.label})`,
            `  model:      ${model}`,
            `  permission: ${perm}`,
            `  effort:     ${effort}`,
            `  status:     ${tab.status}`,
            `  uptime:     ${uptime}`,
            `  errorMsg:   ${tab.errorMessage ?? "—"}`,
          ].join("\n")
        );
        return true;
      }
      case "memory": {
        // T328: opens the agent's CLAUDE.md in the FileDrawer.
        openFilePreviewIn("CLAUDE.md", tab.tabId); // B253: this pane, not the active one
        return true;
      }
      case "permissions":
      case "hooks":
      case "mcp":
      case "skills": {
        // s804 (MEASURED): each draws an interactive TUI overlay the transcript cannot render; the
        // launcher shows the same state READ-ONLY, with a button handing the real command to the terminal.
        window.dispatchEvent(new CustomEvent("lc-open-cc-inspector", {
          detail: { tabId: tab.tabId, tab: name },
        }));
        return true;
      }
      case "effort": {
        // s804: bare `/effort` opens an interactive TUI picker the rich view cannot draw (the session
        // looked hung and the next message went into it). With an argument CC applies it directly, so
        // the argument form is forwarded and the bare form opens OUR overlay (like `/model`).
        const arg = fullText.split(/\s+/)[1]?.toLowerCase();
        if (!arg) {
          window.dispatchEvent(new CustomEvent("lc-open-effort-picker", {
            detail: { tabId: tab.tabId },
          }));
          return true;
        }
        if (!EFFORT_LEVELS.includes(arg as (typeof EFFORT_LEVELS)[number])) {
          showSystem(`/effort: "${arg}" is not a level. Allowed: ${EFFORT_LEVELS.join(", ")}.`);
          return true;
        }
        // s827 / B255: CC saves this as its GLOBAL default too; `requestEffortChange` sends it through
        // the guard that puts that default back at once, so no consent step is needed.
        useTabsStore.getState().updateOverrides(tab.tabId, { effort: arg });
        showSystem(
          await requestEffortChange(sessionId, arg),
        );
        return true;
      }
      case "model": {
        // s825: `/model <alias>` switches in place (CC 2.1.257+, the picker's route since s691), so the
        // argument form is forwarded and the chips read the change from the transcript. The bare form
        // opens our overlay (the TUI's is interactive).
        const modelArg = fullText.trim().split(/\s+/)[1];
        if (modelArg) {
          const cliId = toCliModelId(modelArg);
          if (!cliId) {
            showSystem(`/model: "${modelArg}" is not a model the CLI accepts in /model.`);
            return true;
          }
          // s827 / B255: CC also rewrites its GLOBAL default (MEASURED on 2.1.263); the guard puts it
          // back at once, so the switch is this session's only and needs no consent step.
          // B425: Claude Code may confirm the switch in a two-option list of its own.
          useUnreadScreenStore.getState().armOwnScreen(sessionId);
          await sendSessionOnly(sessionId, `/model ${cliId}`);
          useTabsStore.getState().updateOverrides(tab.tabId, { model: modelArg });
          // B250 B9 (QA run C27): a name Claude Code's catalog does not know is said so, next to the
          // switch - Claude Code itself answers whether it takes it.
          const known = Boolean(modelCapability(cliId) || aliasTarget(modelArg) || !/\d/.test(modelArg));
          showSystem(
            `model → ${cliId} (via /model, this session only, no restart)` +
              (known ? "" : ` - not a model the installed Claude Code lists; its answer follows`),
          );
          return true;
        }
        console.info("[slash] opening model picker for tab", tab.tabId);
        window.dispatchEvent(new CustomEvent("lc-open-model-picker", {
          detail: { tabId: tab.tabId },
        }));
        return true;
      }
      case "config": {
        // T1789: a CC-owned screen gets launcher UI, never a pointer to an editor or a terminal: the
        // inspector's Config tab, read-only, each value with the file it came from.
        window.dispatchEvent(new CustomEvent("lc-open-cc-inspector", {
          detail: { tabId: tab.tabId, tab: "config" },
        }));
        return true;
      }
      case "plan": {
        // T328: trigger plan mode.
        window.dispatchEvent(new CustomEvent("lc-enter-plan-mode", {
          detail: { tabId: tab.tabId },
        }));
        // s825: say what was sent, not what happened; the banner follows CC's own footer.
        showSystem("Shift+Tab×2 sent to the session. When Claude Code switches, its footer says ⏸ plan mode on and the banner appears.");
        return true;
      }
      case "resume": {
        openResumePicker(tab.agentId, tab.tabId);
        return true;
      }
      case "init": {
        // T328: an init prompt (stream-json has no /init handler).
        const initPrompt = "Initialize CLAUDE.md for this project. Do: " +
          "(1) Read repo structure (top-level dirs + key files: package.json, README.md, Cargo.toml etc.) " +
          "(2) Identify tech stack, build commands, test commands, key conventions. " +
          "(3) Write CLAUDE.md in the project root with sections: Mission/Purpose, Tech Stack, Key Directories, Build & Test, Conventions, Notes for AI assistants. " +
          "Plain Polish or English (whichever fits project context).";
        window.dispatchEvent(new CustomEvent("lc-local-user-msg", {
          detail: { sessionId, text: "[/init] (forwarded as prompt)" },
        }));
        await writeSession(sessionId, initPrompt);
        return true;
      }
    }

    // s804: any other built-in that opens a TUI overlay would leave the pane in an invisible modal.
    // T1769: the raw terminal no longer opens for every one (`/context` answers in the pane); only the
    // commands MEASURED to have no other surface take the full-screen branch, the rest are
    // forwarded with a note saying where the terminal is.
    // s825: a command that takes over the whole terminal is announced (`/usage` once looked hung
    // for 57 s with its answer in the raw terminal).
    if (isFullScreenTuiCommand(name)) {
      // T1794: `/usage` / `/cost` are mirrored as a card (`UsageTuiCard`); the launcher sends the
      // command ITSELF and reports it handled, so no optimistic turn starts.
      // B315: the note names what he typed (`/cost`, not the `/usage` it is an alias of); the pane
      // takes a card promise back once the card is up (`withoutCardPromiseNotes`).
      showSystem(
        name === "plugin" || name === "plugins"
          ? `/${typed} — Claude Code's own screen for this ${CARD_PROMISE}; ` +
              "answer it in the card. Nothing is installed or changed until you pick a row."
          : hasLauncherCard(name)
          ? `/${typed} — Claude Code's own full-screen view for this ${CARD_PROMISE}; ` +
              "read it in the card and leave it with Back (Esc)."
          : `/${typed} — a full-screen Claude Code TUI view. Its answer cannot be shown in the ` +
              "rich view; open the raw terminal from the pane's ⋯ menu to read it.",
      );
      // B250 B7 / B8: the pane waits for the view ("opening /plugin"), Claude Code's own loading
      // row arms no turn, and Esc closes the view instead of interrupting (`fullScreenReduce`).
      window.dispatchEvent(new CustomEvent(FULLSCREEN_SENT_EVENT, { detail: { sessionId, name } }));
      // B425: Claude Code's own screen, asked for here - not an unread prompt of a newer version.
      useUnreadScreenStore.getState().armOwnScreen(sessionId);
      // s827: no assistant text, result or transcript record ends such a turn (MEASURED: `/cost`
      // spun 2m 25s), so it is sent here and reported handled.
      await writeSession(sessionId, fullText.trim());
      return true;
    }
    // B250 B15 (QA run C39): a command whose answer comes back as a block in the pane (`/context`,
    // `/diff`) gets no "no UI of its own / open the raw terminal" note above its bubble.
    if (answersInPane(name)) return false;
    // B733: /desktop moves the session to Claude Desktop; say so instead of "no UI of its own"
    if (name === "desktop") {
      showSystem(DESKTOP_COMMAND_NOTE);
      return false;
    }
    // B270: the note below is for the commands the launcher has always known as Claude Code TUI
    // commands (`tui`); a bundled skill (`/simplify`, `/code-review`) or a command new to the
    // captured list goes to Claude Code silently, as it did before the list carried them.
    if (!cmd.tui) return false;
    // B425: its list view (`/mcp`, `/hooks`, `/permissions`, `/rewind`, ...) draws `❯ 1.` rows and
    // Enter / Esc hints; it is the screen he asked for, not an unread prompt of a newer version.
    useUnreadScreenStore.getState().armOwnScreen(sessionId);
    // T1778: a command the launcher DRAWS itself never gets the "open the raw terminal" note. The
    // card-backed ones are all full-screen views (above) except `/feedback`, answered here.
    showSystem(
      name === "feedback"
        ? "/feedback — Claude Code's feedback drafts open as a card here in a moment. Nothing " +
            "is sent to Anthropic until you press Send on a draft."
        : `/${typed} — a Claude Code command ${PRODUCT} has no UI of its own for. ` +
            "Its answer appears here if it writes one; if the pane looks stuck, the command is " +
            "waiting for an answer in the terminal — open the raw terminal from the pane's ⋯ menu.",
    );
  }

  // agent-cmd / user / skill: Claude Code resolves them itself (T1854: expanding wrote SKILL.md as a
  // paste and lost the args), so they go to it unchanged.
  return false;
}
