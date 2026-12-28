import { useEffect, useRef } from "react";
import { SquareTerminal } from "lucide-react";
import type { RunningBackgroundCommand } from "@/lib/background-commands";
import { commandOutputRedirect, type RedirectContext } from "@/lib/background-redirect";
import { formatElapsedClock } from "@/lib/subagent-row";
import { useFileTail } from "./use-commands";

/** A command that runs in the background; a click shows what it prints. */
export function CommandRow({ cmd, now, open, onToggle, ctx }: { cmd: RunningBackgroundCommand; now: number; open: boolean; onToggle: () => void; ctx: RedirectContext }) {
  const words = cmd.command?.split("\n")[0] ?? cmd.description;
  return (
    <li className="command" data-testid="dock-command">
      <button type="button" className="row" aria-expanded={open} title={cmd.command ?? cmd.description} onClick={onToggle}>
        <SquareTerminal size={14} aria-hidden />
        <code className="name">{words}</code>
        <span className="doing">{cmd.kind === "monitor" ? "monitor" : words === cmd.description ? "" : cmd.description}</span>
        <span className="time">{formatElapsedClock(now - cmd.startedAt)}</span>
      </button>
      {open && <Output cmd={cmd} ctx={ctx} />}
    </li>
  );
}

function Output({ cmd, ctx }: { cmd: RunningBackgroundCommand; ctx: RedirectContext }) {
  // what goes to a file of its own leaves Claude Code's file empty: that file is read then
  const redirect = cmd.kind === "shell" && cmd.command ? commandOutputRedirect(cmd.command, ctx) : null;
  const path = redirect?.path ?? cmd.outputFile;
  const tail = useFileTail(cmd.kind === "monitor" ? null : path);
  const pre = useRef<HTMLPreElement>(null);
  const shown = tail.text !== null;
  useEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [tail.text]);
  // opened, its newest lines come into the panel's view; from then on the panel stays where the user has it
  useEffect(() => {
    if (shown) pre.current?.scrollIntoView?.({ block: "nearest" });
  }, [shown]);
  return (
    <div className="output">
      {cmd.command?.includes("\n") && <pre>{cmd.command}</pre>}
      {redirect && <p data-testid="dock-command-redirect" title={redirect.path ?? redirect.target}>Output goes to {redirect.target}{redirect.path ? "" : " (not reachable from here)"}</p>}
      {cmd.kind === "monitor" ? (
        <p>Each line it prints arrives in the conversation as an event.</p>
      ) : path ? (
        <pre ref={pre} data-testid="dock-command-output" title={path}>
          {tail.text === null ? (tail.error ? `Cannot read the output file: ${tail.error}` : "Reading output…") : tail.text || "(no output yet)"}
        </pre>
      ) : (
        <p>The start did not name an output file.</p>
      )}
    </div>
  );
}
