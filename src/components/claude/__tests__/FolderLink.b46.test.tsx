// @vitest-environment jsdom
//
// B46 (owner request 2026-10-01): a folder path an agent gives should open the folder on click -
// in Explorer on Windows, in Finder on macOS. His case was an absolute Windows path with spaces and
// a trailing backslash, which was never a link (a path with whitespace was rejected outright), and
// a folder link only emitted an event nobody listened to since s672.
//
// FAILS BEFORE: the path stayed plain code; no folder was ever opened.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, waitFor } from "@testing-library/react";

const FOLDER = "E:\\2023.09.15 Night trip, setup 1\\lights\\APP v2\\";
const BARE_FOLDER = "E:\\_backup_2024";
const FILE = "E:\\notes\\plan.md";

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: { path: string; folder?: boolean }) => {
    calls.push({ cmd, args });
    if (cmd === "preview_path_exists") {
      if (args.path === FOLDER || args.path === BARE_FOLDER) return Promise.resolve(args.folder === true);
      if (args.path === FILE) return Promise.resolve(args.folder !== true);
      return Promise.resolve(false);
    }
    return Promise.resolve(null);
  },
}));

import { Markdown } from "@/components/claude/Markdown";
import { __resetPathLinkCacheForTests } from "@/lib/path-link-check";

beforeEach(() => {
  __resetPathLinkCacheForTests();
  calls.length = 0;
});
afterEach(cleanup);

const chip = (c: HTMLElement, path: string) =>
  [...c.querySelectorAll<HTMLElement>("[data-path-chip]")].find((e) => e.getAttribute("data-path-chip") === path);

describe("B46 - a folder path opens the folder in the system file manager", () => {
  it("THE CASE: an absolute folder path with spaces is a link, and a click opens it in the OS", async () => {
    const { container } = render(<Markdown>{`The original is in \`${FOLDER}\`.`}</Markdown>);
    await waitFor(() => expect(chip(container, FOLDER)).toBeTruthy());
    expect(chip(container, FOLDER)!.getAttribute("data-path-kind")).toBe("folder");
    chip(container, FOLDER)!.click();
    await waitFor(() => expect(calls.some((c) => c.cmd === "open_folder_in_os")).toBe(true));
    expect(calls.find((c) => c.cmd === "open_folder_in_os")!.args.path).toBe(FOLDER);
  });

  it("a folder named without a trailing backslash is found as a folder too", async () => {
    const { container } = render(<Markdown>{`See \`${BARE_FOLDER}\`.`}</Markdown>);
    await waitFor(() => expect(chip(container, BARE_FOLDER)?.getAttribute("data-path-kind")).toBe("folder"));
  });

  it("a file still opens in the preview panel, not the file manager", async () => {
    const seen: string[] = [];
    const onOpen = (e: Event) => seen.push((e as CustomEvent<{ path: string }>).detail.path);
    window.addEventListener("lc-open-file-preview", onOpen);
    const { container } = render(<Markdown>{`Plan: \`${FILE}\``}</Markdown>);
    await waitFor(() => expect(chip(container, FILE)?.getAttribute("data-path-kind")).toBe("file"));
    chip(container, FILE)!.click();
    window.removeEventListener("lc-open-file-preview", onOpen);
    expect(seen).toEqual([FILE]);
    expect(calls.some((c) => c.cmd === "open_folder_in_os")).toBe(false);
  });

  // B273: a UNC path in a reply would make the backend stat it over SMB (NTLM hash leak on render).
  it("a UNC path is not a link and is never looked up", async () => {
    render(<Markdown>{"Get it from `\\\\attacker\\share\\a.txt` or `//attacker/share/b.txt`."}</Markdown>);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.filter((c) => c.cmd === "preview_path_exists")).toHaveLength(0);
  });

  it("a sentence with spaces in code is not a path, and is not even looked up", async () => {
    render(<Markdown>{"Run `npm run build && npm test` first."}</Markdown>);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.filter((c) => c.cmd === "preview_path_exists")).toHaveLength(0);
  });
});
