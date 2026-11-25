// A byte count as people read it ("512 B", "8.4 kB", "1.2 MB"). B264: moved out of `turn-loads.ts`
// when the per-turn load helpers went with the Debug usage view.

export function formatKb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
