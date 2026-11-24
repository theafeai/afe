import { describe, expect, it } from "vitest";
import { displayTitle, MAX_TITLE_LENGTH } from "../src/titles.ts";

const ch = (...cps: number[]) => String.fromCodePoint(...cps);

describe("displayTitle (AFE-103)", () => {
  it("keeps the first line only: no body, no trailers", () => {
    expect(
      displayTitle(
        "Retry card authorisation once on 502\n\nLonger body.\n\nSigned-off-by: Sam <sam@example.com>",
      ),
    ).toBe("Retry card authorisation once on 502");
    expect(displayTitle(`Fix it${ch(0x2028)}second line`)).toBe("Fix it");
    expect(displayTitle("Windows line\r\nnext")).toBe("Windows line");
  });

  it("drops a first line that is itself a trailer", () => {
    expect(displayTitle("Signed-off-by: Sam <sam@example.com>")).toBeNull();
    expect(displayTitle("Co-authored-by: Lee <lee@example.com>\n")).toBeNull();
    expect(displayTitle("Reviewer: Lee <lee@example.com>")).toBeNull();
    expect(displayTitle("fix: handle 502 from the gateway")).toBe(
      "fix: handle 502 from the gateway",
    );
  });

  it("strips control, bidi and zero-width characters", () => {
    const evil = `Safe${ch(0x202e)}gpj.exe${ch(0x202c)} name${ch(0x200b)}${ch(0xfeff)}${ch(0x1b)}[31m${ch(0x7)}${ch(0x2066)}x${ch(0x2069)}`;
    const out = displayTitle(evil)!;
    expect(out).toBe("Safegpj.exe name [31mx");
    for (const cp of [0x202e, 0x202c, 0x200b, 0xfeff, 0x1b, 0x7, 0x2066, 0x2069])
      expect(out.includes(ch(cp))).toBe(false);
    expect(displayTitle(`tab${ch(9)}separated`)).toBe("tab separated");
  });

  it("truncates by code point to 200", () => {
    const emoji = ch(0x1f680);
    const long = emoji.repeat(250);
    const out = displayTitle(long)!;
    expect(Array.from(out)).toHaveLength(MAX_TITLE_LENGTH);
    expect(out.endsWith(emoji)).toBe(true);
    expect(displayTitle("a".repeat(5000))).toHaveLength(200);
  });

  it("returns null for nothing displayable", () => {
    for (const v of [undefined, null, 42, "", "   ", `${ch(0x200b)}${ch(0x202e)}`, "\n\nbody only"])
      expect(displayTitle(v)).toBeNull();
  });
});
