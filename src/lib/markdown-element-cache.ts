// R06 (perf-2): a row's Markdown is PARSED ONCE per text, not once per mount.
//
// MEASURED (scripts/perf-harness.mjs --profile, a real 1126-record transcript, diffs expanded, one
// pane, a 120-step scroll): nearly every render during the scroll is the MOUNT of a row entering
// Virtuoso's range, and inside those mounts micromark + mdast (`parse` / `fromMarkdown`) were
// 11.4 % of the whole scroll window - more than every other app component together (under 2 %).
// A row that leaves the window and comes back (scrolling up through a session that streamed in,
// switching panes, a theme flip) paid that parse again for the same text.
//
// react-markdown 10's `Markdown` is a pure function (parse -> run -> hast -> JSX, no hooks), so the
// finished element tree is what gets cached, keyed by the text and by the identity of the renderer
// config (the `components` map is built once per theme, the plugin arrays once per math state).
// A React element is an immutable description: the same object can be mounted again, in another
// pane, or at the same time in two places. A cache hit therefore skips the parse, the transforms
// and the JSX conversion at once, and React bails out of a subtree handed the identical element.
//
// Bounded two ways - by entries and by the characters they were built from - so a session that
// streams for hours cannot grow it without limit: the growing tail of a streaming message is
// cached at every throttled tick, and those intermediate versions are exactly the entries LRU
// eviction drops first (never read again, so never refreshed).

import type { ReactNode } from "react";

/** The renderer config an element tree was built with; compared by identity of each field. */
export interface MarkdownRenderConfig {
  components: object;
  remarkPlugins: unknown;
  rehypePlugins: unknown;
}

/** 1 M chars is roughly four long sessions' worth of prose (a 1126-record transcript measured
 *  230 K chars of Markdown). MEASURED: the element trees cost 36 bytes per source character
 *  (react-markdown 10 + remark-gfm on that transcript's texts, node, forced GC), so the bound is
 *  ~36 MB of heap in the worst case and a few MB for one session. */
export const MARKDOWN_CACHE_MAX_CHARS = 1_000_000;
export const MARKDOWN_CACHE_MAX_ENTRIES = 4000;
/** Configs are few (theme x math x the three remark sets: base, typed, his prompt - B591); an old
 *  theme's trees are dropped when a new config arrives. */
const MAX_CONFIGS = 12;

interface Entry {
  el: ReactNode;
  chars: number;
}

class TextLru {
  private map = new Map<string, Entry>();
  chars = 0;

  get size(): number {
    return this.map.size;
  }

  get(text: string): Entry | undefined {
    const hit = this.map.get(text);
    if (!hit) return undefined;
    // Refresh: a Map iterates in insertion order, so the oldest entry is always the first key.
    this.map.delete(text);
    this.map.set(text, hit);
    return hit;
  }

  set(text: string, el: ReactNode): void {
    const chars = text.length;
    if (chars > MARKDOWN_CACHE_MAX_CHARS) return;
    const prev = this.map.get(text);
    if (prev) {
      this.map.delete(text);
      this.chars -= prev.chars;
    }
    this.map.set(text, { el, chars });
    this.chars += chars;
    while (this.map.size > MARKDOWN_CACHE_MAX_ENTRIES || this.chars > MARKDOWN_CACHE_MAX_CHARS) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.chars -= this.map.get(oldest.value)!.chars;
      this.map.delete(oldest.value);
    }
  }

  clear(): void {
    this.map.clear();
    this.chars = 0;
  }
}

const caches: { cfg: MarkdownRenderConfig; lru: TextLru }[] = [];

function lruFor(cfg: MarkdownRenderConfig): TextLru {
  for (const c of caches) {
    if (
      c.cfg.components === cfg.components &&
      c.cfg.remarkPlugins === cfg.remarkPlugins &&
      c.cfg.rehypePlugins === cfg.rehypePlugins
    ) {
      return c.lru;
    }
  }
  const lru = new TextLru();
  caches.push({ cfg: { ...cfg }, lru });
  while (caches.length > MAX_CONFIGS) caches.shift();
  return lru;
}

/**
 * The element tree for `text` under `cfg`: from the cache when it was built before, otherwise
 * built by `build` and remembered.
 */
export function cachedMarkdownElement(
  text: string,
  cfg: MarkdownRenderConfig,
  build: (text: string) => ReactNode,
): ReactNode {
  const lru = lruFor(cfg);
  const hit = lru.get(text);
  if (hit) return hit.el;
  const el = build(text);
  lru.set(text, el);
  return el;
}

/** For tests and the perf HUD: how much the cache holds. */
export function markdownCacheStats(): { configs: number; entries: number; chars: number } {
  let entries = 0;
  let chars = 0;
  for (const c of caches) {
    entries += c.lru.size;
    chars += c.lru.chars;
  }
  return { configs: caches.length, entries, chars };
}

/** For tests. */
export function clearMarkdownElementCache(): void {
  caches.length = 0;
}
