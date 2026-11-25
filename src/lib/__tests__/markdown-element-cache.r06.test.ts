// R06 (perf-2): the parsed-Markdown cache - one build per text and config, bounded.

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MARKDOWN_CACHE_MAX_CHARS,
  MARKDOWN_CACHE_MAX_ENTRIES,
  cachedMarkdownElement,
  clearMarkdownElementCache,
  markdownCacheStats,
} from "../markdown-element-cache";

const cfg = () => ({ components: {}, remarkPlugins: [], rehypePlugins: [] });

beforeEach(() => clearMarkdownElementCache());

describe("cachedMarkdownElement", () => {
  it("builds once per text and hands back the same element on a re-mount", () => {
    const c = cfg();
    const build = vi.fn((t: string) => ({ built: t }));
    const a = cachedMarkdownElement("# one", c, build as never);
    const b = cachedMarkdownElement("# one", c, build as never);
    expect(b).toBe(a);
    expect(build).toHaveBeenCalledTimes(1);
    expect(markdownCacheStats()).toEqual({ configs: 1, entries: 1, chars: 5 });
  });

  it("a different config (another theme, math loaded) is a different tree", () => {
    const c1 = cfg();
    const c2 = { ...c1, components: {} };
    const build = vi.fn((t: string) => ({ built: t, at: Date.now() + Math.random() }));
    const a = cachedMarkdownElement("text", c1, build as never);
    const b = cachedMarkdownElement("text", c2, build as never);
    expect(b).not.toBe(a);
    expect(build).toHaveBeenCalledTimes(2);
    // The same config object fields again: a hit, whatever object carried them.
    expect(cachedMarkdownElement("text", { ...c1 }, build as never)).toBe(a);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("drops the least recently used entry past the entry bound", () => {
    const c = cfg();
    const build = (t: string) => ({ built: t });
    for (let i = 0; i < MARKDOWN_CACHE_MAX_ENTRIES; i++) cachedMarkdownElement(`t${i}`, c, build as never);
    // Touch the oldest so it is the freshest, then overflow by one: `t1` goes, `t0` stays.
    const t0 = cachedMarkdownElement("t0", c, build as never);
    cachedMarkdownElement("overflow", c, build as never);
    expect(markdownCacheStats().entries).toBe(MARKDOWN_CACHE_MAX_ENTRIES);
    expect(cachedMarkdownElement("t0", c, build as never)).toBe(t0);
    const spy = vi.fn(build);
    cachedMarkdownElement("t1", c, spy as never);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("drops entries past the character bound and never stores a text above it", () => {
    const c = cfg();
    const build = (t: string) => ({ built: t.length });
    const big = "x".repeat(MARKDOWN_CACHE_MAX_CHARS / 2 + 1);
    cachedMarkdownElement(big, c, build as never);
    cachedMarkdownElement(big + "y", c, build as never);
    // Two halves-plus-one do not fit together: the first is gone.
    expect(markdownCacheStats().entries).toBe(1);
    expect(markdownCacheStats().chars).toBe(big.length + 1);
    cachedMarkdownElement("x".repeat(MARKDOWN_CACHE_MAX_CHARS + 1), c, build as never);
    expect(markdownCacheStats().entries).toBe(1);
  });

  it("a text stored again replaces its entry without double-counting", () => {
    const c = cfg();
    cachedMarkdownElement("abc", c, ((t: string) => t) as never);
    clearMarkdownElementCache();
    cachedMarkdownElement("abc", c, ((t: string) => t) as never);
    cachedMarkdownElement("abc", c, ((t: string) => t) as never);
    expect(markdownCacheStats()).toEqual({ configs: 1, entries: 1, chars: 3 });
  });
});
