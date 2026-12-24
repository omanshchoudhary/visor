import { describe, expect, it } from "vitest";

import { THRESHOLDS, historyDetail, historyTitle, lasted } from "./alerts.ts";

describe("thresholds", () => {
    it("shows the error rate as a percent and saves it as a share", () => {
        const field = THRESHOLDS.ERROR_RATE;

        for (const percent of [0.1, 5, 7.3, 99]) {
            const share = field?.fromInput(percent) ?? 0;
            expect(share).toBeCloseTo(percent / 100, 6);
            expect(field?.toInput(share)).toBe(percent);
        }
    });
});

describe("lasted", () => {
    const from = "2026-12-24T12:00:00.000Z";

    it.each([
        ["2026-12-24T12:00:10.000Z", "1 min"],
        ["2026-12-24T12:14:00.000Z", "14 min"],
        ["2026-12-24T14:00:00.000Z", "2 h"],
        ["2026-12-24T14:05:00.000Z", "2 h 5 min"],
    ])("until %s is %s", (to, text) => {
        expect(lasted(from, to)).toBe(text);
    });
});

describe("history", () => {
    it("names one bug and several", () => {
        expect(historyTitle({ kind: "NEW_ISSUE", issueCount: 1 })).toBe("New bug");
        expect(historyTitle({ kind: "NEW_ISSUE", issueCount: 3 })).toBe("3 new bugs");
        expect(historyTitle({ kind: "REGRESSION", issueCount: 2 })).toBe("2 fixed bugs came back");
        expect(historyTitle({ kind: "SLOW", issueCount: null })).toBe("Slow responses");
    });

    it("says what was measured and the limit", () => {
        const alert = { value: 0.301, threshold: 0.05, windowMinutes: 5 };

        expect(historyDetail({ kind: "ERROR_RATE", ...alert })).toBe(
            "30.1% of requests failed in 5 min, limit 5.0%",
        );
        expect(historyDetail({ kind: "SLOW", value: 1800, threshold: 900, windowMinutes: 1 })).toBe(
            "Slowest 5% took 1.8 s or longer in 1 min, limit 900 ms",
        );
        expect(
            historyDetail({ kind: "NEW_ISSUE", value: null, threshold: null, windowMinutes: null }),
        ).toBeUndefined();
    });
});
