// B646 part 2: one tool call to the hands server (an MCP stdio server named "pc" in an MCP config
// file), for the harness's own cleanup between runs: list the windows it holds, close them.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

export function handsServer(configPath) {
  const cfg = JSON.parse(readFileSync(configPath, "utf8"));
  const s = (cfg.mcpServers ?? cfg).pc;
  if (!s?.command) throw new Error("the hands config has no server named pc");
  return s;
}

/** Start the server, initialize, call one tool, return its first text content parsed as JSON. */
export function handsCall(configPath, tool, args, { timeoutMs = 60000 } = {}) {
  const s = handsServer(configPath);
  return new Promise((resolve, reject) => {
    const child = spawn(s.command, s.args ?? [], { env: { ...process.env, ...(s.env ?? {}) }, windowsHide: true });
    let buf = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`hands ${tool}: no answer in ${timeoutMs} ms`));
    }, timeoutMs);
    const send = (o) => child.stdin.write(JSON.stringify(o) + "\n");
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.id === 1) {
          send({ jsonrpc: "2.0", method: "notifications/initialized" });
          send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args } });
        } else if (m.id === 2) {
          clearTimeout(timer);
          child.stdin.end();
          child.kill();
          if (m.error) return reject(new Error(m.error.message));
          const text = m.result?.content?.find((c) => c.type === "text")?.text ?? "{}";
          try {
            resolve(JSON.parse(text));
          } catch {
            resolve({ text });
          }
        }
      }
    });
    child.on("error", reject);
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "scorecard", version: "1" } } });
  });
}
