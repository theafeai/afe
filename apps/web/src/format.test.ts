import { describe, expect, it } from "vitest";
import { formatAgeShort } from "./format.ts";

describe("formatAgeShort (the matrix's compact age, AFE-133)", () => {
  const now = new Date("2026-12-13T12:00:00.000Z");
  const before = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const MIN = 60_000;
  const H = 60 * MIN;
  it("uses the mock-up's forms: minutes, rounded hours, whole days", () => {
    expect(formatAgeShort(before(20_000), now)).toBe("now");
    expect(formatAgeShort(before(12 * MIN), now)).toBe("12 min");
    expect(formatAgeShort(before(2 * H + 58 * MIN), now)).toBe("3 h");
    expect(formatAgeShort(before(2 * H + 22 * MIN), now)).toBe("2 h");
    expect(formatAgeShort(before(23 * H + 40 * MIN), now)).toBe("1 d");
    expect(formatAgeShort(before(3 * 24 * H + 5 * H), now)).toBe("3 d");
  });
  it("says when a time is ahead, and never throws on bad input", () => {
    expect(formatAgeShort(new Date(now.getTime() + 3 * H).toISOString(), now)).toBe("in 3 h");
    expect(formatAgeShort(null, now)).toBe("—");
    expect(formatAgeShort("not a date", now)).toBe("—");
  });
});
