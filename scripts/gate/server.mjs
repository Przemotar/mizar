// The static server for dist/ on port 14990, or GATE_PORT (owner 2026-10-18: builders in their own
// worktrees run their gate states side by side, each on its own port).
import { createServer } from "node:http";
import { join, extname } from "node:path";
import { readFile } from "node:fs/promises";
import { DIST } from "./env.mjs";

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".json": "application/json" };

// ---------- static server ----------
export const server = createServer(async (req, res) => {
  let p = req.url.split("?")[0];
  if (p === "/") p = "/index.html";
  const file = join(DIST, p);
  try {
    const data = await readFile(file);
    res.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(data);
  } catch {
    // SPA fallback. B223 follow-up (2026-10-18): a build that rewrote dist mid-run crashed the whole
    // gate here with ENOENT; the request waits for the rebuild (up to 30 s) and fails alone if not.
    for (let i = 0; i < 60; i++) {
      try {
        const data = await readFile(join(DIST, "index.html"));
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(data);
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    res.writeHead(503, { "Content-Type": "text/plain" });
    res.end("dist/index.html is missing (a build is rewriting dist?)");
  }
});

const PORT = Number(process.env.GATE_PORT) || 14990;
await new Promise((ok) => server.listen(PORT, ok));

export const URL_ = `http://localhost:${PORT}/`;
