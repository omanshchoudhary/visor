import { describe, expect, it } from "vitest";

import type { SeriesPoint } from "../api/metrics.ts";
import {
    chartPoints,
    dayTicks,
    errorRate,
    formatPointTime,
    formatTick,
    hasAny,
} from "./chart-format.ts";
import { marksByPoint } from "./deploys.ts";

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

describe("chartPoints", () => {
    const MINUTE = 60_000;
    const now = new Date("2026-12-06T10:07:10.000Z").getTime();

    // the server stops at the last bucket it has fully counted
    function series(last: string, step: number, requests = 40): SeriesPoint[] {
        return Array.from({ length: 5 }, (_, index) => ({
            t: new Date(new Date(last).getTime() - (4 - index) * step).toISOString(),
            requests,
            errors: 1,
            p50: 10,
            p95: 20,
        }));
    }

    const minutes = series("2026-12-06T10:04:00.000Z", MINUTE);
    const counting = (points: { t: string; counting?: boolean }[]) =>
        points.filter((point) => point.counting).map((point) => point.t.slice(11, 16));

    it("runs up to now with the buckets the server is still counting", () => {
        const hours = series("2026-12-06T09:00:00.000Z", 60 * MINUTE);

        expect(counting(chartPoints(minutes, now))).toEqual(["10:05", "10:06", "10:07"]);
        expect(counting(chartPoints(hours, now))).toEqual(["10:00"]);
        expect(chartPoints(hours, now).at(-1)).toEqual({
            t: "2026-12-06T10:00:00.000Z",
            requests: 0,
            errors: 0,
            p50: 0,
            p95: 0,
            counting: true,
        });
    });

    it("draws every bucket the server sends", () => {
        const newProject = series("2026-12-06T10:00:00.000Z", 15 * MINUTE);

        expect(chartPoints(newProject, now)).toEqual(newProject);
        expect(chartPoints(minutes, now).slice(0, 5)).toEqual(minutes);
    });

    it("keeps real zeros", () => {
        const quiet = series("2026-12-06T10:04:00.000Z", MINUTE, 0);

        expect(chartPoints(quiet, now).filter((point) => !point.counting)).toEqual(quiet);
    });

    it("still draws the chart when the clock of the visitor is wrong", () => {
        const hours = 5 * 60 * MINUTE;

        expect(chartPoints(minutes, now - hours)).toEqual(minutes);
        expect(chartPoints(minutes, now + hours)).toEqual(minutes);
    });

    it("leaves a deploy on the unfinished bucket it happened in", () => {
        const deploy = { version: "a1", url: null, deployedAt: "2026-12-06T10:06:40.000Z" };
        const marks = marksByPoint(chartPoints(minutes, now), [deploy]);

        expect([...marks.keys()]).toEqual(["2026-12-06T10:06:00.000Z"]);
    });

    it("has nothing to do without points", () => {
        expect(chartPoints([], now)).toEqual([]);
    });
});
