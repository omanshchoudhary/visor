import { describe, expect, it } from "vitest";

import {
    actionsSnippet,
    deployNote,
    marksByPoint,
    outcomeOf,
    shortVersion,
    versionSnippet,
} from "./deploys.ts";

const mark = (version: string, deployedAt: string) => ({ version, url: null, deployedAt });

describe("shortVersion", () => {
    it("shortens a commit and leaves other names alone", () => {
        expect(shortVersion("a1f9c2e0b3d4a1f9c2e0b3d4a1f9c2e0b3d4a1f9")).toBe("a1f9c2e");
        expect(shortVersion("v1.4.0")).toBe("v1.4.0");
    });
});

describe("marksByPoint", () => {
    const points = ["12:00", "12:15", "12:30"].map((time) => ({ t: `2026-12-24T${time}:00.000Z` }));

    it("puts a deploy on the point it happened in", () => {
        const marks = [
            mark("a", "2026-12-24T12:15:00.000Z"),
            mark("b", "2026-12-24T12:29:59.000Z"),
            mark("c", "2026-12-24T12:40:00.000Z"),
            mark("before", "2026-12-24T11:59:00.000Z"),
        ];
        const byPoint = marksByPoint(points, marks);

        expect(
            [...byPoint].map(([t, list]) => [t.slice(11, 16), list.map((m) => m.version)]),
        ).toEqual([
            ["12:15", ["a", "b"]],
            ["12:30", ["c"]],
        ]);
    });
});

describe("deployNote", () => {
    const marks = ["a", "b", "c", "d"].map((version) => mark(version, ""));

    it("names a few and counts many", () => {
        expect(deployNote([])).toBeUndefined();
        expect(deployNote(marks.slice(0, 1))).toBe("Deploy a");
        expect(deployNote(marks.slice(0, 2))).toBe("Deploys a, b");
        expect(deployNote(marks)).toBe("4 deploys");
    });
});

describe("outcomeOf", () => {
    it("shows a problem even while still comparing", () => {
        const side = { requests: 5, errorRate: 0, p50: 1, p95: 1, p99: 1 };
        const sides = { before: side, after: side };
        const watching = { ...sides, comparedUntil: "2026-12-24T12:00:00.000Z" };
        const done = { verdict: "UNKNOWN" as const, problems: [], comparedUntil: null };

        expect(outcomeOf({ verdict: "WORSE", problems: ["ERRORS"], ...watching }).text).toBe(
            "More errors",
        );
        expect(outcomeOf({ verdict: "FINE", problems: [], ...watching }).text).toBe(
            "Still comparing",
        );
        expect(outcomeOf({ ...done, ...sides }).text).toBe("Not enough traffic");
        expect(outcomeOf({ ...done, before: null, after: null }).text).toBe("No data");
    });
});

describe("snippets", () => {
    it("keep the key out of the code", () => {
        for (const snippet of [actionsSnippet, versionSnippet]) {
            const code = snippet("https://visor.example");
            expect(code).toContain("https://visor.example");
            expect(code).toContain("VISOR_INGEST_KEY");
            expect(code).not.toContain("visor_ingest_");
        }
    });

    it("send the version", () => {
        expect(actionsSnippet("https://visor.example")).toContain(
            '"https://visor.example/api/deploys"',
        );
        expect(versionSnippet("https://visor.example")).toContain("version: process.env.");
    });
});
