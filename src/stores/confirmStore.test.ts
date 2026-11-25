// s698 #6: the in-app confirm that replaced the dialog-plugin window.confirm shim (runtime ACL
// rejected it in dev despite correct compiled capabilities). Safe-default contract pinned here.
import { describe, it, expect, beforeEach } from "vitest";
import { useConfirmStore, confirmInApp } from "./confirmStore";

describe("confirmStore", () => {
  beforeEach(() => {
    // Drain any leftover pending ask so tests stay independent.
    useConfirmStore.getState().settle(false);
  });

  it("resolves true when settled true", async () => {
    const p = confirmInApp("Close the tab?");
    expect(useConfirmStore.getState().pending?.message).toBe("Close the tab?");
    useConfirmStore.getState().settle(true);
    await expect(p).resolves.toBe(true);
    expect(useConfirmStore.getState().pending).toBeNull();
  });

  it("resolves false when settled false (Esc / Cancel)", async () => {
    const p = confirmInApp("Discard the queue?");
    useConfirmStore.getState().settle(false);
    await expect(p).resolves.toBe(false);
  });

  it("a second ask while one is pending resolves false immediately (no confirm queue)", async () => {
    const first = confirmInApp("first");
    await expect(confirmInApp("second")).resolves.toBe(false);
    expect(useConfirmStore.getState().pending?.message).toBe("first");
    useConfirmStore.getState().settle(true);
    await expect(first).resolves.toBe(true);
  });

  it("settle without a pending ask is a no-op", () => {
    expect(() => useConfirmStore.getState().settle(true)).not.toThrow();
  });
});
