import { describe, expect, it } from "vitest";

import type { StackFrame } from "../api/issues.ts";
import {
    brokeIn,
    countErrors,
    frameLocation,
    groupFrames,
    issuePath,
    issuesPath,
    keptNote,
    parseIssueState,
    sharedRoute,
    trendText,
} from "./issues.ts";

function frame(file: string, app: boolean): StackFrame {
    return { function: "run", file, line: 3, column: 7, app };
}

describe("brokeIn", () => {
    const unnamed = { ...frame("src/cart.ts", true), function: "<anonymous>" };
    const at = (stack: StackFrame[]) =>
        brokeIn(stack[0] ?? unnamed, { stack, method: "GET", route: "/cart/:id" });

    it("prefers a name from the same file and falls back to the route", () => {
        expect(at([frame("src/cart.ts", true)])).toBe("run");
        expect(at([unnamed, frame("src/cart.ts", true)])).toBe("run");
        expect(at([unnamed, frame("src/async-handler.ts", true)])).toBe("GET /cart/:id");
    });
});

describe("issue state", () => {
    it("shows open issues unless resolved is asked for", () => {
        expect(parseIssueState(null)).toBe("open");
        expect(parseIssueState("nope")).toBe("open");
        expect(parseIssueState("resolved")).toBe("resolved");
    });
});

describe("paths", () => {
    it("keeps only what differs from the defaults", () => {
        expect(issuesPath("o", "p", "24h", "open")).toBe("/orgs/o/projects/p/issues");
        expect(issuesPath("o", "p", "7d", "resolved")).toBe(
            "/orgs/o/projects/p/issues?range=7d&status=resolved",
        );
        expect(issuePath("o", "p", "i", "1h")).toBe("/orgs/o/projects/p/issues/i?range=1h");
    });
});

describe("keptNote", () => {
    it("speaks up only when the range is longer than errors are kept", () => {
        expect(keptNote("7d", 7)).toBeUndefined();
        expect(keptNote("30d", 30)).toBeUndefined();
        expect(keptNote("30d", 7)).toContain("only counts the last 7 days");
        expect(keptNote("7d", 1)).toContain("for 1 day,");
    });
});

describe("countErrors", () => {
    it("uses the singular for one", () => {
        expect(countErrors(0)).toBe("0 errors");
        expect(countErrors(1)).toBe("1 error");
        expect(countErrors(1200)).toBe("1,200 errors");
    });
});

describe("stack frames", () => {
    it("groups neighbouring library frames and keeps the order", () => {
        const groups = groupFrames([
            frame("src/a.ts", true),
            frame("node_modules/x.js", false),
            frame("node_modules/y.js", false),
            frame("src/b.ts", true),
        ]);

        expect(groups.map((group) => [group.app, group.start, group.frames.length])).toEqual([
            [true, 0, 1],
            [false, 1, 2],
            [true, 3, 1],
        ]);
        expect(groupFrames([])).toEqual([]);
    });

    it("writes the location the way editors open it", () => {
        expect(frameLocation(frame("src/a.ts", true))).toBe("src/a.ts:3:7");
        expect(frameLocation({ ...frame("src/a.ts", true), column: null })).toBe("src/a.ts:3");
        expect(frameLocation({ ...frame("native", false), line: null })).toBe("native");
        expect(frameLocation(frame("", false))).toBe("unknown file");
    });
});

describe("trendText", () => {
    it("compares the older half with the newer half", () => {
        expect(trendText([1, 0, 2, 3])).toBe(
            "1 error in the older half, 5 errors in the newer half",
        );
        expect(trendText([0, 0])).toBe("0 errors in the older half, 0 errors in the newer half");
    });
});

describe("sharedRoute", () => {
    const pay = { method: "POST", route: "/pay" };

    it("names the route only when every error hit the same one", () => {
        expect(sharedRoute([pay, pay])).toBe("POST /pay");
        expect(sharedRoute([pay, { ...pay, method: "GET" }])).toBeUndefined();
        expect(sharedRoute([])).toBeUndefined();
    });
});
