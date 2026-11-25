// B543: the live trace logs the frames where the conversation's last row left its place.
import { describe, it, expect } from "vitest";
import { changes } from "@/lib/tray-jitter-trace";

describe("B543 - tray toggle trace", () => {
  it("names only the frames where a value changed", () => {
    expect(changes([-177, -177, -93, -177, -177])).toEqual(["0:-177", "2:-93", "3:-177"]);
    expect(changes([5])).toEqual(["0:5"]);
  });
});
