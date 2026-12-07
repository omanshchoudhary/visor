import { describe, expect, it } from "vitest";

import type { RouteStat } from "../api/metrics.ts";
import {
    errorRateTone,
    filterRoutes,
    formatEdge,
    latencyBands,
    nextSort,
    parseTableState,
    routeDetailPath,
    routesPath,
    sortRoutes,
    statusShares,
    writeTableState,
} from "./route-table.ts";

function stat(method: string, route: string, values: Partial<RouteStat> = {}): RouteStat {
    return { method, route, requests: 0, errorRate: 0, p50: 0, p95: 0, p99: 0, ...values };
}

const routes = [
    stat("GET", "/orders/:id", { requests: 900, p95: 120, errorRate: 0.002 }),
    stat("POST", "/checkout", { requests: 300, p95: 800, errorRate: 0.07 }),
    stat("GET", "/health", { requests: 900, p95: 2, errorRate: 0 }),
    stat("DELETE", "/orders/:id", { requests: 12, p95: 64, errorRate: 0.02 }),
];

describe("parseTableState", () => {
    it("falls back to requests, descending, no search", () => {
        expect(parseTableState(new URLSearchParams())).toEqual({
            sort: "requests",
            dir: "desc",
            q: "",
        });
    });

    it("reads sort, dir and q", () => {
        expect(parseTableState(new URLSearchParams("sort=p95&dir=asc&q=checkout"))).toEqual({
            sort: "p95",
            dir: "asc",
            q: "checkout",
        });
    });

    it("ignores unknown values and gives text columns ascending by default", () => {
        expect(parseTableState(new URLSearchParams("sort=nope&dir=up"))).toMatchObject({
            sort: "requests",
            dir: "desc",
        });
        expect(parseTableState(new URLSearchParams("sort=route"))).toMatchObject({
            sort: "route",
            dir: "asc",
        });
    });
});

describe("writeTableState", () => {
    it("drops defaults and keeps other params like range", () => {
        const next = writeTableState(new URLSearchParams("range=7d&sort=p95"), {
            sort: "requests",
            dir: "desc",
            q: "",
        });

        expect(next.toString()).toBe("range=7d");
    });

    it("writes what differs from the defaults", () => {
        const next = writeTableState(new URLSearchParams(), {
            sort: "p95",
            dir: "asc",
            q: "orders",
        });

        expect(next.toString()).toBe("sort=p95&dir=asc&q=orders");
    });
});

describe("nextSort", () => {
    it("flips direction on the same column and resets on a new one", () => {
        const state = { sort: "p95" as const, dir: "desc" as const, q: "x" };

        expect(nextSort(state, "p95")).toEqual({ sort: "p95", dir: "asc", q: "x" });
        expect(nextSort(state, "route")).toEqual({ sort: "route", dir: "asc", q: "x" });
    });
});

describe("sortRoutes", () => {
    it("sorts numbers and breaks ties by route then method", () => {
        expect(sortRoutes(routes, "requests", "desc").map((r) => r.route)).toEqual([
            "/health",
            "/orders/:id",
            "/checkout",
            "/orders/:id",
        ]);
    });

    it("sorts text in either direction without mutating the input", () => {
        const copy = [...routes];

        expect(sortRoutes(routes, "method", "asc").map((r) => r.method)).toEqual([
            "DELETE",
            "GET",
            "GET",
            "POST",
        ]);
        expect(sortRoutes(routes, "p95", "asc")[0]?.route).toBe("/health");
        expect(routes).toEqual(copy);
    });
});

describe("filterRoutes", () => {
    it("matches method and route text, every term, any case", () => {
        expect(filterRoutes(routes, "orders").length).toBe(2);
        expect(filterRoutes(routes, "get ORDERS").map((r) => r.method)).toEqual(["GET"]);
        expect(filterRoutes(routes, "  ").length).toBe(4);
        expect(filterRoutes(routes, "nothing")).toEqual([]);
    });
});

describe("paths", () => {
    it("puts the route template in the query so slashes survive", () => {
        expect(routeDetailPath("o", "p", "GET", "/orders/:id", "7d")).toBe(
            "/orgs/o/projects/p/routes/detail?method=GET&route=%2Forders%2F%3Aid&range=7d",
        );
        expect(routeDetailPath("o", "p", "GET", "/", "24h")).toBe(
            "/orgs/o/projects/p/routes/detail?method=GET&route=%2F",
        );
    });

    it("keeps a non default range on the way back", () => {
        expect(routesPath("o", "p", "1h")).toBe("/orgs/o/projects/p/routes?range=1h");
        expect(routesPath("o", "p", "24h")).toBe("/orgs/o/projects/p/routes");
    });
});

describe("errorRateTone", () => {
    it("stays plain under 1%, warns from 1%, goes critical from 5%", () => {
        expect(errorRateTone(0.009)).toBeUndefined();
        expect(errorRateTone(0.01)).toBe("warning");
        expect(errorRateTone(0.05)).toBe("critical");
    });
});

describe("latencyBands", () => {
    const edges = [
        1,
        2,
        4,
        8,
        16,
        32,
        64,
        128,
        256,
        512,
        1024,
        2048,
        4096,
        8192,
        16384,
        32768,
        null,
    ];

    function buckets(counts: Record<number, number>) {
        return edges.map((upToMs, index) => ({ upToMs, count: counts[index] ?? 0 }));
    }

    it("formats edges in ms and seconds", () => {
        expect(formatEdge(4)).toBe("4 ms");
        expect(formatEdge(512)).toBe("512 ms");
        expect(formatEdge(1024)).toBe("1 s");
        expect(formatEdge(32768)).toBe("32.8 s");
    });

    it("trims empty edges but keeps one empty band either side and interior gaps", () => {
        const bands = latencyBands(buckets({ 4: 3, 7: 1 }));

        expect(bands.map((band) => band.label)).toEqual([
            "≤ 8 ms",
            "≤ 16 ms",
            "≤ 32 ms",
            "≤ 64 ms",
            "≤ 128 ms",
            "≤ 256 ms",
        ]);
        expect(bands.map((band) => band.count)).toEqual([0, 3, 0, 0, 1, 0]);
        expect(bands[1]?.range).toBe("8 ms to 16 ms");
    });

    it("labels the open ended band and the first band", () => {
        const bands = latencyBands(buckets({ 0: 2, 16: 1 }));

        expect(bands[0]).toEqual({ label: "≤ 1 ms", range: "Up to 1 ms", count: 2 });
        expect(bands.at(-1)).toEqual({
            label: "> 32.8 s",
            range: "Slower than 32.8 s",
            count: 1,
        });
    });

    it("returns nothing when there is no traffic", () => {
        expect(latencyBands(buckets({}))).toEqual([]);
    });
});

describe("statusShares", () => {
    it("adds a share to each status and survives zero traffic", () => {
        expect(
            statusShares([
                { status: "success", count: 6 },
                { status: "4xx", count: 3 },
                { status: "5xx", count: 1 },
            ]).map((entry) => entry.share),
        ).toEqual([0.6, 0.3, 0.1]);
        expect(statusShares([{ status: "success", count: 0 }])[0]?.share).toBe(0);
    });
});
