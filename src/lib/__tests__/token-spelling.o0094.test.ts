// O0094 (his words 27.11: the whole number in code, 200k / 1.2M on screen; E19): one spelling of a
// token count everywhere it is shown.
import { describe, expect, it } from "vitest";
import { formatTokensCompact } from "@/lib/statusline-bridge";

describe("O0094 - one spelling of a token count", () => {
  it("whole below a thousand, k below a million, M above; a trailing .0 goes", () => {
    expect(formatTokensCompact(940)).toBe("940");
    expect(formatTokensCompact(36_812)).toBe("36.8k");
    expect(formatTokensCompact(200_000)).toBe("200k");
    expect(formatTokensCompact(1_240_000)).toBe("1.2M");
    expect(formatTokensCompact(1_000_000)).toBe("1M");
  });

  it("never prints 1000k or 1000: the edges round up into the next unit", () => {
    expect(formatTokensCompact(999.6)).toBe("1k");
    expect(formatTokensCompact(999_960)).toBe("1M");
  });

  it("a negative delta keeps its sign and its unit", () => {
    expect(formatTokensCompact(-12_400)).toBe("-12.4k");
  });
});
