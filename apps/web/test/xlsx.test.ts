import { describe, expect, it } from "vitest";
import { setTimeFormat, timeCell } from "../src/format";
import { xlsx } from "../src/xlsx";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("Excel export", () => {
  it("writes times as real Excel times in the company's format", () => {
    setTimeFormat("12h");
    // 21:30 in Dhaka.
    expect(timeCell("2026-12-02T15:30:00Z")).toEqual({ time: 21.5 / 24, hour12: true });
    expect(timeCell(null)).toBe("");
    setTimeFormat("24h");
    expect(timeCell("2026-12-02T03:05:00Z")).toEqual({ time: (9 * 60 + 5) / 1440, hour12: false });
    setTimeFormat("12h");

    const file = text(xlsx([["In", "Out"], [{ time: 0.375, hour12: true }, { time: 0.75, hour12: false }]]));
    expect(file).toContain('<numFmt numFmtId="164" formatCode="h:mm AM/PM"/>');
    expect(file).toContain('<numFmt numFmtId="165" formatCode="hh:mm"/>');
    expect(file).toContain('<c r="A2" s="2"><v>0.375</v></c>');
    expect(file).toContain('<c r="B2" s="3"><v>0.75</v></c>');
  });
});
