// @vitest-environment jsdom
//
// B843: in a long conversation the live list is cut to its newest 300 messages; the cut took rows away
// above a reader who had scrolled up, and what he was reading moved. FAILS BEFORE: cut whatever he did.
import { describe, it, expect, vi } from "vitest";
import { renderHook } from "@testing-library/react";

vi.mock("@/lib/tauri", () => ({ readResumeTranscript: vi.fn(), readResumeState: vi.fn(), backfillObservabilityFromTranscript: vi.fn() }));

import { useResumeHistory } from "../use-resume-history";
import type { RenderedMessage } from "@/lib/claude-session";
import type { Tab } from "@/stores/tabsStore";

const list = (n: number): RenderedMessage[] => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, role: "assistant", contentBlocks: [], timestamp: i, finalized: true }));
const tab = { tabId: "t", overrides: {}, session: null } as unknown as Tab;

describe("B843: the long conversation's cut waits while he reads", () => {
  it("nothing is taken away while he is away from the end; back at the end it is", () => {
    const setMessages = vi.fn();
    const args = (messages: RenderedMessage[], away: boolean) => ({ tab, resumeUuid: undefined, transcriptDir: undefined, messages, setMessages, appendSystemMsg: () => {}, setResumeScrollKey: () => {}, away });
    const h = renderHook((p: ReturnType<typeof args>) => useResumeHistory(p), { initialProps: args(list(340), true) });
    const long = list(360);
    h.rerender(args(long, true));
    expect(setMessages).not.toHaveBeenCalled();
    h.rerender(args(long, false));
    expect(setMessages).toHaveBeenCalledTimes(1);
    expect(setMessages.mock.calls[0]![0]).toHaveLength(300);
    expect(h.result.current.olderHistoricRef.current).toHaveLength(60);
  });
});
