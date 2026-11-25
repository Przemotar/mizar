// T328 Phase 6: 1:1 port of claude-code/utils/file.ts
// Display path = path relative to CWD if it starts with the CWD prefix, else the basename.

export function getDisplayPath(path: string, cwd?: string): string {
  if (!path) return "";
  // We don't have access to cwd in browser — best-effort: shorten to last 2 segments.
  if (cwd && path.startsWith(cwd)) {
    return path.slice(cwd.length).replace(/^[/\\]/, "");
  }
  // Heuristic: if path is long, show last 2 segments
  const parts = path.split(/[/\\]/);
  if (parts.length > 3) {
    return ".../" + parts.slice(-2).join("/");
  }
  return path;
}

export function getBasename(path: string): string {
  if (!path) return "";
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
