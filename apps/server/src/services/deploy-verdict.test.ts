import { describe, expect, it } from "vitest";

import { judge } from "./deploy-verdict.ts";
import { sidesOf } from "./deploys.ts";

const side = (requests: number, errorRate: number, p95 = 100) => ({ requests, errorRate, p95 });

describe("judge", () => {
    it("calls a deploy worse when errors clearly jump", () => {
        expect(judge(side(500, 0.002), side(500, 0.08))).toEqual({
            verdict: "WORSE",
            problems: ["ERRORS"],
        });
    });

    it("doesn't blame a deploy for a few stray errors", () => {
        expect(judge(side(20, 0), side(20, 0.05)).verdict).toBe("FINE");
        expect(judge(side(1000, 0), side(1000, 0.004)).verdict).toBe("FINE");
        expect(judge(side(1000, 0.1), side(1000, 0.12)).verdict).toBe("FINE");
    });

    it("calls it slow only on a clear jump", () => {
        expect(judge(side(100, 0, 200), side(100, 0, 700)).problems).toEqual(["SLOW"]);
        expect(judge(side(100, 0, 5), side(100, 0, 50)).verdict).toBe("FINE");
        expect(judge(side(100, 0, 1000), side(100, 0, 1200)).verdict).toBe("FINE");
    });

    it("says nothing without 20 requests on both sides", () => {
        expect(judge(side(19, 0), side(500, 1)).verdict).toBe("UNKNOWN");
        expect(judge(side(500, 0), side(19, 1)).verdict).toBe("UNKNOWN");
        expect(judge(undefined, side(500, 1)).verdict).toBe("UNKNOWN");
    });

    it("sees a deploy that made things better as fine", () => {
        expect(judge(side(500, 0.3, 900), side(500, 0, 100)).verdict).toBe("FINE");
    });
});

describe("sidesOf", () => {
    const at = (time: string) => new Date(`2026-12-24T${time}Z`);

    it("takes 30 minutes on each side and skips the switch itself", () => {
        expect(sidesOf(at("17:00:40.000"), undefined, undefined)).toEqual({
            before: { from: at("16:29:00.000"), to: at("16:59:00.000") },
            after: { from: at("17:02:00.000"), to: at("17:32:00.000") },
        });
    });

    it("stops at the deploys around it", () => {
        const sides = sidesOf(at("17:00:00.000"), at("16:50:00.000"), at("17:10:00.000"));

        expect(sides).toEqual({
            before: { from: at("16:52:00.000"), to: at("16:59:00.000") },
            after: { from: at("17:02:00.000"), to: at("17:09:00.000") },
        });
    });
});
