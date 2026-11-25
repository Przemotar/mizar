// @vitest-environment jsdom
//
// L16 point 1 (owner, s845 10:34) — THE DEFECT: an image attached to a PARKED message went out
// with the NEXT message he sent.
//
// His sequence, reproduced below verbatim: attach a screenshot, park the message, type something
// else, send it. Before this batch the park stored the TEXT only, so the attachment stayed in the
// pane's composer queue and the unrelated message's payload carried its path — and the parked
// thought it belonged to was left with nothing to send.
//
// FAILS BEFORE (measured on the HEAD build, s845): "the other message is sent WITHOUT the parked
// image" fails with the payload `another message\n\n/tmp/shot-1.png`, and "the parked row keeps
// its own attachment" fails because `attachments` did not exist on a parked record.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

const writeSession = vi.fn().mockResolvedValue(undefined);
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/tauri", async (orig) => {
  const actual = await orig<typeof import("@/lib/tauri")>();
  return {
    ...actual,
    writeSession: (...a: unknown[]) => writeSession(...a),
    // The chip's thumbnail reader: unreadable here, so the chip falls back to its label. The test
    // is about WHERE the attachment lives, not about the picture.
    readFileBase64: vi.fn().mockRejectedValue(new Error("no backend in jsdom")),
  };
});

import { PaneInput } from "../pane-input/PaneInput";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { __resetComposerStore } from "@/stores/composerStore";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { readWaitingRoom } from "@/lib/waiting-room";
import type { Tab } from "@/stores/tabsStore";

const tab: Tab = {
  tabId: "tab-1",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/w", agent_id: "worker" } as Tab["session"],
};

const type = (value: string) => {
  const box = screen.getByRole("textbox");
  fireEvent.change(box, { target: { value } });
  return box;
};
const attachImage = (path = "/tmp/shot-1.png") =>
  // act(): the chip row is rendered from the store, and the park button follows it.
  act(() => useAttachmentsStore.getState().addImage("tab-1", path));

beforeEach(() => {
  window.localStorage.clear();
  writeSession.mockClear();
  useAttachmentsStore.setState({ byTab: {} });
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  __resetComposerStore();
});
afterEach(cleanup);

describe("a parked message keeps its own attachments (L16 point 1)", () => {
  it("THE DEFECT: the next message is sent WITHOUT the parked image", async () => {
    render(<PaneInput tab={tab} />);
    attachImage();
    const box = type("look at this screenshot");
    fireEvent.contextMenu(screen.getByTestId("composer-send")); // B155: Park is in the send menu
    fireEvent.click(screen.getByTestId("park-button"));

    // The composer is empty of both the words and the file.
    expect((box as HTMLTextAreaElement).value).toBe("");
    expect(useAttachmentsStore.getState().forTab("tab-1")).toHaveLength(0);
    expect(screen.queryByTestId("attachment-chip")).toBeNull();

    fireEvent.change(box, { target: { value: "another message" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalled());
    expect(writeSession).toHaveBeenCalledWith("s1", "another message");
  });

  it("the parked row keeps its own attachment and says so, without a thumbnail", () => {
    render(<PaneInput tab={tab} />);
    attachImage();
    type("look at this screenshot");
    fireEvent.contextMenu(screen.getByTestId("composer-send")); // B155: Park is in the send menu
    fireEvent.click(screen.getByTestId("park-button"));

    expect(readWaitingRoom("s1")[0]!.attachments).toEqual([
      { path: "/tmp/shot-1.png", name: "shot-1.png", label: "[Image #1]" },
    ]);
    expect(screen.getByTestId("waiting-room-attachments").textContent).toBe("1 image");
    // Owner's 09:38 ruling: a chip, never the picture, above a parked row.
    expect(screen.queryByTestId("attachment-thumb")).toBeNull();
  });

  it("Send delivers the parked text and ITS path together", async () => {
    render(<PaneInput tab={tab} />);
    attachImage();
    type("look at this screenshot");
    fireEvent.contextMenu(screen.getByTestId("composer-send")); // B155: Park is in the send menu
    fireEvent.click(screen.getByTestId("park-button"));
    fireEvent.click(screen.getByTestId("waiting-room-send"));

    await vi.waitFor(() => expect(writeSession).toHaveBeenCalled());
    expect(writeSession).toHaveBeenCalledWith("s1", "look at this screenshot\n\n/tmp/shot-1.png");
    expect(readWaitingRoom("s1")).toHaveLength(0);
  });

  it("Edit returns the file to the composer with its label intact", () => {
    render(<PaneInput tab={tab} />);
    attachImage();
    type("look at this screenshot");
    fireEvent.contextMenu(screen.getByTestId("composer-send")); // B155: Park is in the send menu
    fireEvent.click(screen.getByTestId("park-button"));
    fireEvent.click(screen.getByTestId("waiting-room-edit"));

    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
      "look at this screenshot",
    );
    const back = useAttachmentsStore.getState().forTab("tab-1");
    expect(back.map((a) => [a.path, a.label])).toEqual([["/tmp/shot-1.png", "[Image #1]"]]);
    expect(readWaitingRoom("s1")).toHaveLength(0);
  });

  it("an image with no words is parkable on its own", () => {
    render(<PaneInput tab={tab} />);
    attachImage();
    // B155: Park is a row of the send button's menu (right-click opens it).
    fireEvent.contextMenu(screen.getByTestId("composer-send"));
    expect((screen.getByTestId("park-button") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("park-button"));
    expect(readWaitingRoom("s1")[0]!.attachments).toHaveLength(1);
    expect(writeSession).not.toHaveBeenCalled();
  });
});
