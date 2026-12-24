import { describe, expect, it } from "vitest";

import { decide, readingOf, type RuleState } from "./alert-state.ts";

const now = new Date("2026-12-24T12:00:00.000Z");
const later = new Date("2026-12-24T12:10:00.000Z");
const ok: RuleState = { firing: false, quietUntil: null };
const firing: RuleState = { firing: true, quietUntil: null };

describe("readingOf", () => {
    it("is bad above the limit and good at it or below", () => {
        expect(readingOf(0.051, 0.05, 100)).toBe("bad");
        expect(readingOf(0.05, 0.05, 100)).toBe("good");
        expect(readingOf(0, 0.05, 100)).toBe("good");
    });

    it("doesn't call it bad on fewer than 20 requests", () => {
        expect(readingOf(1, 0.05, 19)).toBe("unknown");
        expect(readingOf(1, 0.05, 20)).toBe("bad");
    });

    it("can't tell anything from no traffic", () => {
        expect(readingOf(0, 0.05, 0)).toBe("unknown");
    });
});

describe("decide", () => {
    it("sends one message when a problem starts and one when it ends", () => {
        expect(decide(ok, "good", now)).toBe("nothing");
        expect(decide(ok, "bad", now)).toBe("start");
        expect(decide(firing, "bad", now)).toBe("nothing");
        expect(decide(firing, "good", now)).toBe("end");
    });

    it("changes nothing while it can't tell", () => {
        expect(decide(ok, "unknown", now)).toBe("nothing");
        expect(decide(firing, "unknown", now)).toBe("nothing");
    });

    it("doesn't start again during the quiet time, and does after it", () => {
        const quiet: RuleState = { firing: false, quietUntil: later };

        expect(decide(quiet, "bad", now)).toBe("nothing");
        expect(decide(quiet, "bad", later)).toBe("start");
    });
});
