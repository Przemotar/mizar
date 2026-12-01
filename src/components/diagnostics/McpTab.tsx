// B632 (T3 plan K12) - the MCP servers tab of the Claude Code configuration dialog: the list from
// `claude mcp list`, a server added through `claude mcp add` and removed through `claude mcp remove`
// (its scope read from `claude mcp get` first). Mizar writes no MCP config of its own: the CLI is the
// contract, so this tab can never disagree with Claude Code and a project never depends on Mizar.

import { useState } from "react";
import { Copy } from "lucide-react";
import { useCopied } from "@/lib/use-copied";
import { CopySwap } from "@/components/ui/CopySwap";
import "./mcp-tab.css";
import { ccMcpAdd, ccMcpGet, ccMcpRemove, type McpScope, type McpState } from "@/lib/tauri";
import {
  mcpAddSpecFrom,
  mcpFormProblem,
  mcpScopeChoices,
  mcpStatusParts,
  middleTruncate,
  type McpForm,
  type McpFormTransport,
} from "@/lib/cc-inspector-view";

interface Props {
  state: McpState | null;
  workingDir: string | null;
  /** A write went through: the parent asks `claude mcp list` again and shows Claude Code's words. */
  onChanged: (message: string) => void;
}

/** B183 (12): an MCP server's URL copy; the icon turns into a popping check (the B103 morph). */
function CopyUrlButton({ name, url }: { name: string; url: string }) {
  const c = useCopied();
  return (
    <button
      type="button"
      className="lc-icon-btn"
      aria-label={`Copy the URL of ${name}`}
      title="Copy the URL"
      onClick={() => void navigator.clipboard?.writeText(url).then(c.flash, () => {})}
    >
      <CopySwap copied={c.copied} swapClass={c.swapClass} iconOnly size={12} idle={<Copy size={12} aria-hidden />} />
    </button>
  );
}

type Removing =
  | { name: string; phase: "checking" }
  | { name: string; phase: "confirm"; scope: McpScope; label: string }
  | { name: string; phase: "running"; scope: McpScope; label: string }
  | { name: string; phase: "refused"; message: string };

export function McpTab({ state, workingDir, onChanged }: Props) {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Removing | null>(null);

  if (!state) return <p className="lc-mcp-msg">Could not ask Claude Code for its MCP servers.</p>;
  // "Could not ask" and "there are none" are different facts and must not share a screen.
  if (state.error) return <p className="lc-mcp-msg">Could not run `claude mcp list`: {state.error}</p>;

  const askRemove = (name: string) => {
    setRemoving({ name, phase: "checking" });
    void ccMcpGet(name, workingDir).then(
      (r) => {
        if (r.removable_scope) {
          setRemoving({ name, phase: "confirm", scope: r.removable_scope, label: r.scope_label ?? r.removable_scope });
        } else {
          const where = r.scope_label ? ` (it comes from ${r.scope_label})` : "";
          setRemoving({ name, phase: "refused", message: r.error ?? `Claude Code offers no remove for this server${where}.` });
        }
      },
      (e: unknown) => setRemoving({ name, phase: "refused", message: String(e) }),
    );
  };
  const remove = (r: Extract<Removing, { phase: "confirm" }>) => {
    setRemoving({ ...r, phase: "running" });
    void ccMcpRemove(r.name, r.scope, workingDir).then(
      (w) => {
        if (w.ok) {
          setRemoving(null);
          onChanged(w.message || `Removed ${r.name}.`);
        } else setRemoving({ name: r.name, phase: "refused", message: w.message });
      },
      (e: unknown) => setRemoving({ name: r.name, phase: "refused", message: String(e) }),
    );
  };

  // Visual audit r2 C2 / C3: a two-line row - name and a status chip, then the URL cut in the middle
  // with a Copy action - so nothing scrolls sideways at the dialog's width. The status is Claude
  // Code's own `claude mcp list` health check, so a detail it adds is labelled as ITS verdict.
  return (
    <div data-testid="mcp-tab">
      <div className="lc-mcp-head">
        <span className="lc-mcp-count">
          {state.servers.length === 0 ? "No MCP servers configured." : `${state.servers.length} server${state.servers.length === 1 ? "" : "s"}`}
        </span>
        {!adding && (
          <button type="button" className="btn-ghost is-sm" data-testid="mcp-add-open" onClick={() => setAdding(true)}>
            Add a server
          </button>
        )}
      </div>
      {adding && (
        <McpAddForm
          workingDir={workingDir}
          onCancel={() => setAdding(false)}
          onAdded={(m) => {
            setAdding(false);
            onChanged(m);
          }}
        />
      )}
      <ul className="lc-mcp-list">
        {state.servers.map((s) => {
          const st = mcpStatusParts(s.status);
          const r = removing?.name === s.name ? removing : null;
          return (
            <li key={s.name} data-testid="mcp-server-row" className="lc-mcp-row">
              <div className="lc-mcp-line">
                <span className="lc-mcp-name">{s.name}</span>
                <span className={`lc-mcp-chip is-${st.state}`} data-testid="mcp-status" title={s.status}>
                  <span className="dot" aria-hidden />
                  {st.label}
                </span>
                {s.transport && <span className="lc-mcp-type">{s.transport}</span>}
                <span className="lc-mcp-spacer" />
                {!r && (
                  <button
                    type="button"
                    className="btn-ghost is-sm"
                    data-testid="mcp-remove"
                    aria-label={`Remove ${s.name}`}
                    disabled={Boolean(removing && removing.phase !== "refused")}
                    onClick={() => askRemove(s.name)}
                  >
                    Remove
                  </button>
                )}
              </div>
              {s.url && (
                <div className="lc-mcp-url">
                  <span className="u" data-testid="mcp-url" title={s.url}>
                    {middleTruncate(s.url, 72)}
                  </span>
                  <CopyUrlButton name={s.name} url={s.url} />
                </div>
              )}
              {st.detail && (
                <div className="lc-mcp-detail" data-testid="mcp-detail">
                  claude mcp list: {st.detail}
                </div>
              )}
              {r && (
                <div className="lc-mcp-confirm" data-testid="mcp-remove-confirm" role={r.phase === "refused" ? "alert" : undefined}>
                  {r.phase === "checking" && <span className="lc-mcp-confirm-text">Asking Claude Code where {r.name} is configured…</span>}
                  {(r.phase === "confirm" || r.phase === "running") && (
                    <>
                      <span className="lc-mcp-confirm-text">
                        Remove {r.name} from {r.label}?
                      </span>
                      <button type="button" className="btn-ghost is-sm" disabled={r.phase === "running"} onClick={() => setRemoving(null)}>
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn-primary is-sm is-danger"
                        data-testid="mcp-remove-yes"
                        disabled={r.phase === "running"}
                        onClick={() => r.phase === "confirm" && remove(r)}
                      >
                        {r.phase === "running" ? "Removing…" : "Remove"}
                      </button>
                    </>
                  )}
                  {r.phase === "refused" && (
                    <>
                      <span className="lc-mcp-confirm-text is-error">{r.message}</span>
                      <button type="button" className="btn-ghost is-sm" onClick={() => setRemoving(null)}>
                        OK
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="lc-mcp-foot">
        Status from Claude Code&apos;s own health check (`claude mcp list`, run when this tab opens, in
        this pane&apos;s folder). A running session keeps the servers it started with; a new one picks
        up what changed here.
      </p>
    </div>
  );
}

const TRANSPORTS: { key: McpFormTransport; label: string }[] = [
  { key: "stdio", label: "Command" },
  { key: "http", label: "HTTP" },
  { key: "sse", label: "SSE" },
];

function McpAddForm({ workingDir, onCancel, onAdded }: { workingDir: string | null; onCancel: () => void; onAdded: (message: string) => void }) {
  const scopes = mcpScopeChoices(workingDir);
  const [form, setForm] = useState<McpForm>({
    name: "",
    transport: "stdio",
    scope: scopes[0]!.enabled ? "local" : "user",
    target: "",
    extra: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<McpForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setError(null);
  };
  const problem = mcpFormProblem(form);
  // the problem is said once he has typed something, never as a greeting on an empty form
  const touched = Boolean(form.name || form.target || form.extra);
  const stdio = form.transport === "stdio";
  const submit = () => {
    if (problem || busy) return;
    setBusy(true);
    void ccMcpAdd(mcpAddSpecFrom(form), workingDir)
      .then(
        (w) => (w.ok ? onAdded(w.message || `Added ${form.name.trim()}.`) : setError(w.message)),
        (e: unknown) => setError(String(e)),
      )
      .finally(() => setBusy(false));
  };
  const scope = scopes.find((s) => s.scope === form.scope)!;
  return (
    <form
      className="lc-mcp-add"
      data-testid="mcp-add-form"
      aria-label="Add an MCP server"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="lc-mcp-add-row">
        <label className="lc-dialog-label lc-mcp-add-name">
          Name
          <input
            className="lc-field is-mono"
            data-testid="mcp-add-name"
            autoFocus
            spellCheck={false}
            value={form.name}
            placeholder="my-server"
            onChange={(e) => set({ name: e.target.value })}
          />
        </label>
        <div className="lc-dialog-label">
          Type
          <span className="lc-seg is-settings" role="group" aria-label="Server type">
            {TRANSPORTS.map((t) => (
              <button
                key={t.key}
                type="button"
                data-testid={`mcp-add-type-${t.key}`}
                aria-pressed={form.transport === t.key}
                onClick={() => set({ transport: t.key, extra: "" })}
              >
                {t.label}
              </button>
            ))}
          </span>
        </div>
      </div>
      <label className="lc-dialog-label">
        {stdio ? "Command that starts it" : "URL"}
        <input
          className="lc-field is-mono"
          data-testid="mcp-add-target"
          spellCheck={false}
          value={form.target}
          placeholder={stdio ? "npx -y some-mcp-server --flag" : "https://example.com/mcp"}
          onChange={(e) => set({ target: e.target.value })}
        />
      </label>
      <label className="lc-dialog-label">
        {stdio ? "Environment variables (KEY=value, one per line, optional)" : "Headers (Name: value, one per line, optional)"}
        <textarea
          className="lc-field is-mono"
          data-testid="mcp-add-extra"
          rows={2}
          spellCheck={false}
          value={form.extra}
          onChange={(e) => set({ extra: e.target.value })}
        />
      </label>
      <div className="lc-dialog-label">
        Available in
        <span className="lc-seg is-settings" role="group" aria-label="Where the server is available">
          {scopes.map((s) => (
            <button
              key={s.scope}
              type="button"
              data-testid={`mcp-add-scope-${s.scope}`}
              aria-pressed={form.scope === s.scope}
              disabled={!s.enabled}
              title={s.enabled ? s.hint : "Open this from a pane in a project folder to add a server to that project."}
              onClick={() => set({ scope: s.scope })}
            >
              {s.label}
            </button>
          ))}
        </span>
        <span className="lc-mcp-hint">{scope.hint}</span>
      </div>
      {error ? (
        <p className="lc-cci-reason" role="alert" data-testid="mcp-add-error">
          claude mcp add: {error}
        </p>
      ) : (
        touched && problem && <p className="lc-mcp-hint" data-testid="mcp-add-problem">{problem}</p>
      )}
      <div className="lc-mcp-add-actions">
        <span className="lc-mcp-hint">Runs Claude Code&apos;s own `claude mcp add` in this folder.</span>
        <button type="button" className="btn-ghost is-sm" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary is-sm" data-testid="mcp-add-submit" disabled={busy || Boolean(problem)}>
          {busy ? "Adding…" : "Add server"}
        </button>
      </div>
    </form>
  );
}
