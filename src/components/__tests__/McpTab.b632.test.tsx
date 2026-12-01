// @vitest-environment jsdom
//
// E19 / B632 (T3 plan K12): the MCP servers tab adds and removes ONLY through Claude Code's own
// `claude mcp add / get / remove` (the IPC below is that CLI), never a config write of its own.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const calls: { cmd: string; args: unknown[] }[] = [];
type Row = { name: string; url: string; transport: string | null; status: string };
let servers: Row[] = [
  { name: "alpha", url: "node ./alpha.js", transport: null, status: "✘ Failed to connect — CONNECTION_CLOSED: Connection closed" },
  { name: "claude.ai Docs", url: "https://api.example.com/v1/pages/mcp", transport: null, status: "✔ Connected" },
];
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class {} }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ccMcpServers: async (...args: unknown[]) => {
    calls.push({ cmd: "list", args });
    return { servers, error: null };
  },
  ccMcpGet: async (...args: unknown[]) => {
    calls.push({ cmd: "get", args });
    return args[0] === "alpha"
      ? { scope_label: "Local config (private to you in this project)", removable_scope: "local", error: null }
      : { scope_label: "claude.ai", removable_scope: null, error: null };
  },
  ccMcpRemove: async (...args: unknown[]) => {
    calls.push({ cmd: "remove", args });
    servers = servers.filter((s) => s.name !== args[0]);
    return { ok: true, message: `Removed MCP server ${String(args[0])} from local config` };
  },
  ccMcpAdd: async (...args: unknown[]) => {
    calls.push({ cmd: "add", args });
    const spec = args[0] as { name: string };
    if (spec.name === "dupe") return { ok: false, message: "MCP server dupe already exists in local config" };
    servers = [...servers, { name: spec.name, url: "https://mcp.example.invalid/x", transport: "HTTP", status: "✔ Connected" }];
    return { ok: true, message: `Added HTTP MCP server ${spec.name} with URL: https://mcp.example.invalid/x to project config` };
  },
}));

import { CcInspector } from "../diagnostics/CcInspector";
import { mcpAddSpecFrom, mcpFormProblem, mcpScopeChoices, mcpStatusParts, splitCommandLine } from "@/lib/cc-inspector-view";

beforeEach(() => {
  calls.length = 0;
  servers = [
    { name: "alpha", url: "node ./alpha.js", transport: null, status: "✘ Failed to connect — CONNECTION_CLOSED: Connection closed" },
    { name: "claude.ai Docs", url: "https://api.example.com/v1/pages/mcp", transport: null, status: "✔ Connected" },
  ];
});
afterEach(cleanup);

const open = () => render(<CcInspector tab="mcp" sessionId={null} workingDir="/mock/alpha" onClose={() => {}} />);

describe("E19 / B632: the MCP servers panel", () => {
  it("removes a server from the scope claude mcp get names, after asking, and lists again", async () => {
    open();
    const rows = await screen.findAllByTestId("mcp-server-row");
    fireEvent.click(rows[0]!.querySelector("[data-testid='mcp-remove']")!);
    const yes = await screen.findByTestId("mcp-remove-yes");
    expect(screen.getByTestId("mcp-remove-confirm").textContent).toContain("Remove alpha from Local config (private to you in this project)?");
    expect(calls.map((c) => c.cmd)).toEqual(["list", "get"]); // nothing written before his yes
    fireEvent.click(yes);
    await waitFor(() => expect(screen.getByTestId("mcp-notice").textContent).toBe("Removed MCP server alpha from local config"));
    expect(calls.find((c) => c.cmd === "remove")!.args).toEqual(["alpha", "local", "/mock/alpha"]);
    await waitFor(() => expect(screen.getAllByTestId("mcp-server-row")).toHaveLength(1));
    expect(calls.filter((c) => c.cmd === "list")).toHaveLength(2);
  });

  it("says so when Claude Code offers no remove for a server (a claude.ai connector) and removes nothing", async () => {
    open();
    const rows = await screen.findAllByTestId("mcp-server-row");
    fireEvent.click(rows[1]!.querySelector("[data-testid='mcp-remove']")!);
    await waitFor(() => expect(screen.getByTestId("mcp-remove-confirm").textContent).toMatch(/offers no remove.*claude\.ai/));
    expect(screen.queryByTestId("mcp-remove-yes")).toBeNull();
    expect(calls.some((c) => c.cmd === "remove")).toBe(false);
  });

  it("adds a server through claude mcp add with the form's fields, then lists again", async () => {
    open();
    fireEvent.click(await screen.findByTestId("mcp-add-open"));
    fireEvent.change(screen.getByTestId("mcp-add-name"), { target: { value: "beta" } });
    fireEvent.click(screen.getByTestId("mcp-add-type-http"));
    fireEvent.change(screen.getByTestId("mcp-add-target"), { target: { value: "https://mcp.example.invalid/x" } });
    fireEvent.change(screen.getByTestId("mcp-add-extra"), { target: { value: "X-Api-Key: abc\n" } });
    fireEvent.click(screen.getByTestId("mcp-add-scope-project"));
    fireEvent.click(screen.getByTestId("mcp-add-submit"));
    await waitFor(() => expect(screen.getByTestId("mcp-notice").textContent).toMatch(/^Added HTTP MCP server beta/));
    expect(calls.find((c) => c.cmd === "add")!.args).toEqual([
      { name: "beta", transport: "http", scope: "project", target: "https://mcp.example.invalid/x", args: [], env: [], headers: ["X-Api-Key: abc"] },
      "/mock/alpha",
    ]);
    await waitFor(() => expect(screen.getAllByTestId("mcp-server-row")).toHaveLength(3));
  });

  it("keeps the form and shows Claude Code's own words when it refuses", async () => {
    open();
    fireEvent.click(await screen.findByTestId("mcp-add-open"));
    fireEvent.change(screen.getByTestId("mcp-add-name"), { target: { value: "dupe" } });
    fireEvent.change(screen.getByTestId("mcp-add-target"), { target: { value: "node ./d.js" } });
    fireEvent.click(screen.getByTestId("mcp-add-submit"));
    await waitFor(() => expect(screen.getByTestId("mcp-add-error").textContent).toBe("claude mcp add: MCP server dupe already exists in local config"));
    expect(screen.getByTestId("mcp-add-form")).toBeTruthy();
    expect(calls.filter((c) => c.cmd === "list")).toHaveLength(1);
  });

  it("offers only the user scope with no project folder", () => {
    expect(mcpScopeChoices(null).filter((s) => s.enabled).map((s) => s.scope)).toEqual(["user"]);
    expect(mcpScopeChoices("/mock/alpha").every((s) => s.enabled)).toBe(true);
  });

  it("splits a command line into separate arguments, quotes kept whole, a backslash a plain character", () => {
    expect(splitCommandLine(`npx -y some-server --root "C:\\my dir" ''`)).toEqual(["npx", "-y", "some-server", "--root", "C:\\my dir", ""]);
    expect(splitCommandLine("  node   ./a.js  ")).toEqual(["node", "./a.js"]);
    const stdio = mcpAddSpecFrom({ name: " alpha ", transport: "stdio", scope: "local", target: "node ./a.js --x", extra: "A=1\n\nB=2" });
    expect(stdio).toEqual({ name: "alpha", transport: "stdio", scope: "local", target: "node", args: ["./a.js", "--x"], env: ["A=1", "B=2"], headers: [] });
  });

  it("says what is missing before Claude Code is asked", () => {
    const f = { name: "alpha", transport: "stdio" as const, scope: "local" as const, target: "node ./a.js", extra: "" };
    expect(mcpFormProblem(f)).toBeNull();
    expect(mcpFormProblem({ ...f, name: "bad name!" })).toMatch(/letters, numbers/);
    expect(mcpFormProblem({ ...f, target: " " })).toMatch(/command/);
    expect(mcpFormProblem({ ...f, extra: "NOEQUALS" })).toMatch(/KEY=value/);
    expect(mcpFormProblem({ ...f, transport: "http", target: "not-a-url" })).toMatch(/URL/);
    expect(mcpFormProblem({ ...f, transport: "sse", target: "https://e.example/sse", extra: "no colon" })).toMatch(/Name: value/);
  });

  it("reads the 2.1.332 statuses: the detail after ' — ' and a pending project server", () => {
    expect(mcpStatusParts("✘ Failed to connect — ENOTFOUND: getaddrinfo ENOTFOUND x")).toEqual({
      state: "failed", label: "Failed to connect", detail: "ENOTFOUND: getaddrinfo ENOTFOUND x",
    });
    expect(mcpStatusParts("⏸ Pending approval (run `claude` to approve)")).toEqual({
      state: "pending", label: "Pending approval", detail: "run `claude` to approve",
    });
  });
});
