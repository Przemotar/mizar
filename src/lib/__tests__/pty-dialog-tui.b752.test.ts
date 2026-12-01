// B752: B726's dialog reader took Claude Code's folder-trust and new-MCP-server screens (they have
// unnumbered choices and an arrows / Enter / Esc footer) as a generic dialog, and a dialog screen
// is read before the menu chain - so their own cards (B250: trust answered blind kills the session;
// an MCP server runs code) never showed. Those screens are their own readers'.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDialogTui } from "@/lib/pty-dialog-tui";
import { parseMcpServerDialog, parseTrustDialog } from "@/lib/pty-auq";

const fixture = (f: string) =>
  readFileSync(join(__dirname, "..", "tui-fixtures", f), "utf8").split("\n---\n")[1]!.replace(/\n$/, "").split("\n");

describe("B752: the trust and MCP-server screens keep their own cards", () => {
  it("the folder-trust screen is the trust card's, not a generic dialog", () => {
    const screen = fixture("trust-dialog-preapproved-2.1.303.txt");
    expect(parseTrustDialog(screen)).not.toBeNull();
    expect(parseDialogTui(screen)).toBeNull();
  });
  it("the new-MCP-server screen is the MCP card's, not a generic dialog", () => {
    const screen = fixture("mcp-server-dialog-2.1.303.txt");
    expect(parseMcpServerDialog(screen)).not.toBeNull();
    expect(parseDialogTui(screen)).toBeNull();
  });
});
