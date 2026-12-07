import { describe, expect, it } from "vitest";

import { dayTicks, errorRate, formatPointTime, formatTick, hasAny } from "./chart-format.ts";

const at = "2026-12-06T09:05:00.000Z";

describe("formatTick", () => {
    it("shows the time of day for short ranges", () => {
        expect(formatTick(at, "1h", "UTC")).toBe("09:05");
        expect(formatTick(at, "24h", "UTC")).toBe("09:05");
    });

    it("shows the date for long ranges", () => {
        expect(formatTick(at, "7d", "UTC")).toBe("Dec 6");
        expect(formatTick(at, "30d", "UTC")).toBe("Dec 6");
    });

    it("follows the given time zone", () => {
        expect(formatTick("2026-12-06T23:30:00.000Z", "7d", "Asia/Kolkata")).toBe("Dec 7");
    });
});

describe("formatPointTime", () => {
    it("shows date and time together", () => {
        expect(formatPointTime(at, "UTC")).toBe("Dec 6, 09:05");
    });
});

describe("errorRate", () => {
    it("divides 5xx by requests", () => {
        expect(errorRate({ requests: 200, errors: 5 })).toBe(0.025);
    });

    it("is zero when there were no requests", () => {
        expect(errorRate({ requests: 0, errors: 0 })).toBe(0);
    });
});

describe("hasAny", () => {
    const quiet = { t: at, requests: 0, errors: 0, p50: 0, p95: 0 };

    it("is false for an all zero series", () => {
        expect(hasAny([quiet, quiet], ["requests"])).toBe(false);
        expect(hasAny([], ["requests"])).toBe(false);
    });

    it("is true once any listed key is above zero", () => {
        expect(hasAny([quiet, { ...quiet, p95: 12 }], ["p50", "p95"])).toBe(true);
        expect(hasAny([quiet, { ...quiet, p95: 12 }], ["requests"])).toBe(false);
    });
});

describe("dayTicks", () => {
    const point = (t: string) => ({ t, requests: 0, errors: 0, p50: 0, p95: 0 });
    const points = [
        point("2026-12-05T18:00:00.000Z"),
        point("2026-12-05T22:00:00.000Z"),
        point("2026-12-05T23:00:00.000Z"),
        point("2026-12-06T00:00:00.000Z"),
        point("2026-12-06T01:00:00.000Z"),
        point("2026-12-07T00:00:00.000Z"),
    ];

    it("leaves the 1 hour range to the chart", () => {
        expect(dayTicks(points, "1h", "UTC")).toBeUndefined();
    });

    it("ticks a 24 hour range every 3 hours on the hour", () => {
        expect(dayTicks(points, "24h", "UTC")).toEqual([
            "2026-12-05T18:00:00.000Z",
            "2026-12-06T00:00:00.000Z",
            "2026-12-07T00:00:00.000Z",
        ]);
    });

    it("names the day at midnight on a 24 hour range", () => {
        expect(formatTick("2026-12-06T00:00:00.000Z", "24h", "UTC")).toBe("Dec 6");
        expect(formatTick("2026-12-06T03:00:00.000Z", "24h", "UTC")).toBe("03:00");
        expect(formatTick("2026-12-06T00:00:00.000Z", "1h", "UTC")).toBe("00:00");
    });

    it("puts one tick where each new day starts", () => {
        expect(dayTicks(points, "7d", "UTC")).toEqual([
            "2026-12-06T00:00:00.000Z",
            "2026-12-07T00:00:00.000Z",
        ]);
    });

    it("finds day starts in the given time zone", () => {
        expect(dayTicks(points, "30d", "Asia/Kolkata")).toEqual([
            "2026-12-05T22:00:00.000Z",
            "2026-12-07T00:00:00.000Z",
        ]);
    });
});
