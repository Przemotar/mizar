// @vitest-environment jsdom
//
// B184 (owner 2026-10-14, two shots of the Claude app): a picture the agent sends him shows inside
// the reply - its caption as text, the picture large under it - and a group that looked at a
// picture shows it small on its folded header. Before: SendUserFile was one more step of the
// action card ("SendUserFile <caption>"), and the picture only showed inside an opened row.
// Record shape MEASURED on Claude Code 2.1.299 (lib/sent-files.ts).

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const readFileBase64 = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),

  readFileBase64: (...a: unknown[]) => readFileBase64(...a),
}));

import { Messages } from "@/components/claude/Messages";
import { NewActionGroup } from "@/components/conversation/NewConversation";
import { groupActions, type GroupItem } from "@/lib/action-grouping";
import type { RenderedMessage } from "@/lib/claude-session";
import { sentFiles } from "@/lib/sent-files";
import { PaneSessionContext } from "@/components/claude/pane-session-context";
import { useObservabilityStore } from "@/stores/observabilityStore";
import { __resetConversationStyleStoreForTests } from "@/stores/conversationStyleStore";

const S = "s-b184";
const inPane = (node: React.ReactNode) => <PaneSessionContext.Provider value={S}>{node}</PaneSessionContext.Provider>;
const PIC = "/tmp/scratch/icons-before-after.png";
const send = {
  type: "tool_use" as const,
  toolUseId: "send1",
  toolName: "SendUserFile",
  input: { files: [PIC, "/tmp/scratch/notes.pdf"], caption: "Your four keys: before above, after below.", status: "normal", display: "render" },
  result: { content: `1 file delivered to user.\n  ${PIC} → file_uuid: 4a62`, isError: false },
};
const bash = {
  type: "tool_use" as const,
  toolUseId: "b1",
  toolName: "Bash",
  input: { command: "ls" },
  result: { content: "a", isError: false },
};
const msgs: RenderedMessage[] = [
  { id: "m1", role: "assistant", contentBlocks: [bash, send], timestamp: 1, finalized: true },
  { id: "m2", role: "assistant", contentBlocks: [{ type: "text", text: "Sent." }], timestamp: 2, finalized: true },
] as RenderedMessage[];

beforeEach(() => {
  cleanup();
  readFileBase64.mockReset();
  readFileBase64.mockResolvedValue({ mime: "image/png", data: "iVBORw0KGgo=" });
  __resetConversationStyleStoreForTests();
  useObservabilityStore.setState({ eventsBySession: { [S]: [] } });
});

describe("B184: a file the agent sends", () => {
  it("reads the measured input: paths, which are pictures, the caption", () => {
    expect(sentFiles(send.input)).toEqual({
      files: [
        { path: PIC, name: "icons-before-after.png", isImage: true },
        { path: "/tmp/scratch/notes.pdf", name: "notes.pdf", isImage: false },
      ],
      caption: "Your four keys: before above, after below.",
    });
    expect(sentFiles({})).toEqual({ files: [], caption: null });
  });

  it("leaves the action card: the Bash run is a card of its own, the send is reply content", () => {
    const units = groupActions(msgs);
    expect(units.map((u) => (u.kind === "block" && u.block.type === "tool_use" ? u.block.toolName : u.kind))).toEqual([
      "group",
      "SendUserFile",
      "block",
    ]);
  });

  it("draws the caption as reply text and the picture large; a click opens the lightbox", async () => {
    render(inPane(<Messages messages={msgs} />));
    const card = screen.getByTestId("sent-file-card");
    expect(card.textContent).toContain("Your four keys: before above, after below.");
    expect(screen.queryByText(/^SendUserFile/), "no generic tool row").toBeNull();
    const img = await waitFor(() => screen.getByTestId("image-card"));
    expect(readFileBase64).toHaveBeenCalledWith(PIC, undefined, undefined);
    expect(img.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect((img as HTMLImageElement).style.maxHeight).toBe("420px");
    // a file that is not a picture is a quiet row
    expect(screen.getByTestId("sent-file-row").textContent).toBe("notes.pdf");
    fireEvent.click(img);
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });
});

describe("B184: a picture the group looked at, on its header", () => {
  const read = {
    type: "tool_use" as const,
    toolUseId: "r1",
    toolName: "Read",
    input: { file_path: "/tmp/scratch/shot.png" },
    result: { content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }], isError: false },
  };
  it("shows the first picture small on the header", () => {
    const items: GroupItem[] = [
      { kind: "tool", msgId: "m", block: bash },
      { kind: "tool", msgId: "m", block: read },
    ] as GroupItem[];
    render(inPane(<NewActionGroup items={items} />));
    // audit pick 2: the header carries the picture while the group is folded
    const h = screen.getByTestId("nc-group-header");
    if (h.getAttribute("aria-expanded") === "true") fireEvent.click(h);
    const thumb = screen.getByTestId("nc-group-thumb");
    expect(thumb.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
  });

  it("a group with no picture has no thumbnail", () => {
    render(inPane(<NewActionGroup items={[{ kind: "tool", msgId: "m", block: bash }] as GroupItem[]} />));
    expect(screen.queryByTestId("nc-group-thumb")).toBeNull();
  });
});
