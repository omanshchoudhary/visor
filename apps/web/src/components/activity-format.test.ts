import { describe, expect, it } from "vitest";

import {
    activityState,
    envLine,
    isRecentEvent,
    middlewareSnippet,
    statusTone,
    timeAgo,
} from "./activity-format.ts";

describe("statusTone", () => {
    it("colours by status class", () => {
        expect(statusTone(200)).toBe("good");
        expect(statusTone(304)).toBe("good");
        expect(statusTone(404)).toBe("warning");
        expect(statusTone(503)).toBe("critical");
    });
});

describe("timeAgo", () => {
    const at = "2026-12-06T10:00:00.000Z";
    const base = new Date(at).getTime();

    it("says just now for the first few seconds", () => {
        expect(timeAgo(at, base + 3000)).toBe("just now");
    });

    it("steps up through seconds, minutes, hours and days", () => {
        expect(timeAgo(at, base + 42_000)).toBe("42s ago");
        expect(timeAgo(at, base + 5 * 60_000)).toBe("5m ago");
        expect(timeAgo(at, base + 3 * 3_600_000)).toBe("3h ago");
        expect(timeAgo(at, base + 2 * 86_400_000)).toBe("2d ago");
    });

    it("treats a time slightly ahead of the browser clock as just now", () => {
        expect(timeAgo(at, base - 2000)).toBe("just now");
    });
});

describe("isRecentEvent", () => {
    const at = "2026-12-06T10:00:00.000Z";
    const base = new Date(at).getTime();

    it("is recent just now", () => {
        expect(isRecentEvent(at, base)).toBe(true);
    });

    it("is still recent at exactly one hour", () => {
        expect(isRecentEvent(at, base + 3_600_000)).toBe(true);
    });

    it("is not recent just over one hour", () => {
        expect(isRecentEvent(at, base + 3_600_001)).toBe(false);
    });

    it("is recent when the clock is slightly behind", () => {
        expect(isRecentEvent(at, base - 2000)).toBe(true);
    });
});

describe("middlewareSnippet", () => {
    it("points the sdk at this visor and reads the key from env", () => {
        const snippet = middlewareSnippet("https://visor.example.com");

        expect(snippet).toContain(`url: "https://visor.example.com"`);
        expect(snippet).toContain("key: process.env.VISOR_INGEST_KEY");
    });

    it("mounts the middleware before the routes and the error handler after them", () => {
        const lines = middlewareSnippet("https://visor.example.com").split("\n");
        const middleware = lines.indexOf("app.use(v);");
        const routes = lines.indexOf("// your routes");
        const errors = lines.indexOf("app.use(v.errorHandler());");

        expect(middleware).toBeGreaterThan(-1);
        expect(routes).toBeGreaterThan(middleware);
        expect(errors).toBeGreaterThan(routes);
    });
});

describe("envLine", () => {
    it("fills in a key that was just created", () => {
        expect(envLine("visor_ingest_abc")).toBe("VISOR_INGEST_KEY=visor_ingest_abc");
    });

    it("leaves a placeholder otherwise", () => {
        expect(envLine(undefined)).toBe("VISOR_INGEST_KEY=<your ingest key>");
    });
});

describe("activityState", () => {
    const lastEvent = {
        route: "/orders",
        method: "GET",
        statusCode: 200,
        startedAt: "2026-12-06T09:05:00.000Z",
    };

    it("is waiting until the first event ever", () => {
        expect(activityState({ lastEvent: null, hasHistory: false })).toBe("waiting");
        expect(activityState({ lastEvent: null })).toBe("waiting");
    });

    it("is quiet when only old numbers are left", () => {
        expect(activityState({ lastEvent: null, hasHistory: true })).toBe("quiet");
    });

    it("is live while there is a recent event", () => {
        expect(activityState({ lastEvent, hasHistory: true })).toBe("live");
        expect(activityState({ lastEvent })).toBe("live");
    });
});
