import { describe, expect, it } from "vitest";

import {
    DEFAULT_RANGE,
    delta,
    formatCount,
    formatMs,
    formatPercent,
    parseRange,
} from "./format.ts";

describe("parseRange", () => {
    it("accepts every known range", () => {
        expect(parseRange("1h")).toBe("1h");
        expect(parseRange("24h")).toBe("24h");
        expect(parseRange("7d")).toBe("7d");
        expect(parseRange("30d")).toBe("30d");
    });

    it("falls back to the default for missing or unknown values", () => {
        expect(parseRange(null)).toBe(DEFAULT_RANGE);
        expect(parseRange("")).toBe(DEFAULT_RANGE);
        expect(parseRange("90d")).toBe(DEFAULT_RANGE);
    });
});

describe("formatCount", () => {
    it("groups thousands", () => {
        expect(formatCount(0)).toBe("0");
        expect(formatCount(999)).toBe("999");
        expect(formatCount(1234567)).toBe("1,234,567");
    });
});

describe("formatPercent", () => {
    it("uses one decimal from 1% up", () => {
        expect(formatPercent(0)).toBe("0.0%");
        expect(formatPercent(0.0125)).toBe("1.3%");
        expect(formatPercent(1)).toBe("100.0%");
    });

    it("uses two decimals for small non zero rates", () => {
        expect(formatPercent(0.0004)).toBe("0.04%");
    });
});

describe("formatMs", () => {
    it("keeps one decimal under 10 ms", () => {
        expect(formatMs(0)).toBe("0 ms");
        expect(formatMs(4.25)).toBe("4.3 ms");
        expect(formatMs(4)).toBe("4 ms");
    });

    it("rounds whole milliseconds from 10 ms up", () => {
        expect(formatMs(87.6)).toBe("88 ms");
        expect(formatMs(999)).toBe("999 ms");
    });

    it("switches to seconds from 1000 ms", () => {
        expect(formatMs(1000)).toBe("1.0 s");
        expect(formatMs(2450)).toBe("2.5 s");
        expect(formatMs(12_400)).toBe("12 s");
    });
});

describe("delta", () => {
    it("is neutral for metrics where higher is not bad", () => {
        expect(delta(150, 100, false)).toEqual({ label: "+50%", tone: "neutral" });
        expect(delta(50, 100, false)).toEqual({ label: "-50%", tone: "neutral" });
    });

    it("marks a rise as bad and a fall as good when higher is bad", () => {
        expect(delta(110, 100, true)).toEqual({ label: "+10%", tone: "bad" });
        expect(delta(95, 100, true)).toEqual({ label: "-5.0%", tone: "good" });
    });

    it("is neutral with no change", () => {
        expect(delta(100, 100, true)).toEqual({ label: "0.0%", tone: "neutral" });
    });

    it("is neutral when the change is too small to show", () => {
        expect(delta(99.99, 100, true)).toEqual({ label: "0.0%", tone: "neutral" });
        expect(delta(100.04, 100, true)).toEqual({ label: "0.0%", tone: "neutral" });
        expect(delta(99.9, 100, true)).toEqual({ label: "-0.1%", tone: "good" });
    });

    it("handles an empty previous period", () => {
        expect(delta(0, 0, true)).toEqual({ label: "No change", tone: "neutral" });
        expect(delta(5, 0, true)).toEqual({ label: "New", tone: "neutral" });
        expect(delta(5, 0, false)).toEqual({ label: "New", tone: "neutral" });
    });
});
