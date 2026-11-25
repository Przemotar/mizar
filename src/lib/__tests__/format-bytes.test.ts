import { describe, it, expect } from "vitest";
import { formatKb } from "../format-bytes";

describe("formatKb", () => {
  it("formats sizes in B below 1 KiB, kB above, MB above 1 MiB", () => {
    expect(formatKb(512)).toBe("512 B");
    expect(formatKb(8554)).toBe("8.4 kB");
    expect(formatKb(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});
