import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { addTools } from "./tools.ts";

const visor = { url: "https://visor.test", key: "read-key" };
const numbers = { requests: 50, errorRate: 0.1, p50: 10, p95: 20, p99: 30 };

function visorAnswers(body: unknown, status = 200) {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
        Promise.resolve(
            new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
        ),
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
}

async function connect(): Promise<Client> {
    const handler = createMcpHandler(() => {
        const server = new McpServer({ name: "visor", version: "0.0.0" });
        addTools(server, visor);
        return server;
    });
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(
        new StreamableHTTPClientTransport(new URL("http://mcp.test/mcp"), {
            fetch: (url, init) => handler.fetch(new Request(url, init)),
        }),
    );
    return client;
}

async function call(name: string, input: Record<string, unknown> = {}) {
    const client = await connect();
    const result = await client.callTool({ name, arguments: input });
    const [block] = result.content;
    const text = block?.type === "text" ? block.text : "";

    return { failed: result.isError === true, text };
}

async function read(name: string, input: Record<string, unknown> = {}): Promise<unknown> {
    const { failed, text } = await call(name, input);
    expect(failed).toBe(false);
    return JSON.parse(text);
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("talking to visor", () => {
    it("asks with the read key and never puts it in the address", async () => {
        const fetch = visorAnswers({ ...numbers, previous: numbers });
        await read("project_health", { range: "7d" });

        const [url, init] = fetch.mock.calls[0] ?? [];
        expect(url).toBe("https://visor.test/api/read/overview?range=7d");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer read-key");
    });

    it("says what to do when visor can't answer", async () => {
        visorAnswers({ error: "Invalid api key" }, 401);
        expect(await call("project_health")).toEqual({
            failed: true,
            text: "Visor rejected the read key. It may be wrong or revoked.",
        });

        visorAnswers({ error: "Too many requests" }, 429);
        expect((await call("project_health")).text).toBe("Visor answered 429: Too many requests");

        visorAnswers("<!doctype html>");
        expect((await call("project_health")).text).toContain("Check that VISOR_URL is your Visor");

        vi.stubGlobal("fetch", () => Promise.reject(new TypeError("fetch failed")));
        expect((await call("project_health")).text).toContain(
            "Can't reach Visor at https://visor.test",
        );
    });

    it("names a redirect instead of blaming the key", async () => {
        const moved = new Response("{}", { status: 401 });
        Object.defineProperty(moved, "redirected", { value: true });
        Object.defineProperty(moved, "url", { value: "https://new.test/api/read/overview" });
        vi.stubGlobal("fetch", () => Promise.resolve(moved));

        expect((await call("project_health")).text).toBe(
            "https://visor.test redirects to https://new.test. Set VISOR_URL to that address.",
        );
    });

    it("only offers tools that read", async () => {
        const { tools } = await (await connect()).listTools();

        expect(tools.length).toBeGreaterThan(0);
        for (const tool of tools) {
            expect(tool.annotations?.readOnlyHint).toBe(true);
            expect(tool.description).toBeTruthy();
        }
    });
});

describe("project_health", () => {
    it("looks at the last 24 hours unless asked otherwise", async () => {
        const fetch = visorAnswers({ ...numbers, previous: numbers });

        expect(await read("project_health")).toEqual({ ...numbers, previous: numbers });
        expect(fetch.mock.calls[0]?.[0]).toContain("range=24h");
    });

    it("refuses a range visor doesn't have", async () => {
        const fetch = visorAnswers({});

        expect((await call("project_health", { range: "5d" })).failed).toBe(true);
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe("list_issues", () => {
    const bug = (id: number) => ({
        id: `bug-${id}`,
        type: "TypeError",
        message: "x".repeat(500),
        culprit: "total (src/total.ts)",
        status: "open",
        regressed: false,
        rangeCount: 40 - id,
        totalCount: 90,
        firstSeenAt: "2026-12-24T10:00:00.000Z",
        lastSeenAt: "2026-12-24T11:00:00.000Z",
        trend: new Array<number>(24).fill(1),
    });

    it("keeps the ten most frequent and leaves out what only a chart needs", async () => {
        const issues = Array.from({ length: 14 }, (_, id) => bug(id));
        const fetch = visorAnswers({ openCount: 14, resolvedCount: 3, keptDays: 7, issues });
        const list = (await read("list_issues", { range: "1h" })) as {
            issues: Record<string, unknown>[];
            notShown: number;
        };

        expect(fetch.mock.calls[0]?.[0]).toBe(
            "https://visor.test/api/read/issues?range=1h&status=open",
        );
        expect(list.issues).toHaveLength(10);
        expect(list.notShown).toBe(4);
        expect(list.issues[0]).toEqual({
            id: "bug-0",
            type: "TypeError",
            message: `${"x".repeat(200)}…`,
            culprit: "total (src/total.ts)",
            regressed: false,
            errorsInRange: 40,
            errorsTotal: 90,
            firstSeenAt: "2026-12-24T10:00:00.000Z",
            lastSeenAt: "2026-12-24T11:00:00.000Z",
        });
    });

    it("counts resolved bugs when asked for them", async () => {
        visorAnswers({ openCount: 14, resolvedCount: 1, issues: [bug(1)] });

        expect(await read("list_issues", { status: "resolved" })).toMatchObject({ notShown: 0 });
    });
});

describe("issue_detail", () => {
    const own = { function: "total", file: "src/total.ts", line: 12, column: 5, app: true };
    const library = {
        function: "next",
        file: "node_modules/router/index.js",
        line: 9,
        column: null,
        app: false,
    };
    const detail = (stack: object[]) => ({
        id: "a/b",
        type: "TypeError",
        message: "boom",
        culprit: "total (src/total.ts)",
        status: "open",
        regressed: false,
        rangeCount: 4,
        totalCount: 9,
        firstSeenAt: "2026-12-24T10:00:00.000Z",
        lastSeenAt: "2026-12-24T11:00:00.000Z",
        resolvedAt: null,
        regressedAt: null,
        firstDeploy: { version: "v2", url: null, deployedAt: "2026-12-24T09:59:00.000Z" },
        routes: [{ method: "POST", route: "/pay", count: 4 }],
        latest: {
            id: "e",
            method: "POST",
            route: "/pay",
            message: "boom",
            startedAt: "2026-12-24T11:00:00.000Z",
            stack,
        },
        series: [{ t: "2026-12-24T11:00:00.000Z", count: 4 }],
        recent: [],
    });

    it("shows the app's own lines of the stack and the version", async () => {
        const fetch = visorAnswers(detail([own, library, library]));
        const issue = await read("issue_detail", { issueId: "a/b" });

        expect(fetch.mock.calls[0]?.[0]).toBe("https://visor.test/api/read/issues/a%2Fb?range=7d");
        expect(issue).toMatchObject({
            errorsLast7Days: 4,
            errorsTotal: 9,
            firstSeenInVersion: { version: "v2" },
            routes: [{ method: "POST", route: "/pay", count: 4 }],
            latest: { stack: ["total (src/total.ts:12:5)"], hiddenFrames: 2 },
        });
        expect(issue).not.toHaveProperty("series");
    });

    it("shows library lines when the app has none in the stack", async () => {
        visorAnswers(detail([library]));

        expect(await read("issue_detail", { issueId: "b" })).toMatchObject({
            latest: { stack: ["next (node_modules/router/index.js:9)"], hiddenFrames: 0 },
        });
    });

    it("still answers when the stored errors are gone", async () => {
        visorAnswers({ ...detail([]), latest: null, firstDeploy: null });

        expect(await read("issue_detail", { issueId: "b" })).toMatchObject({
            latest: null,
            firstSeenInVersion: null,
        });
    });

    it("passes on that a bug doesn't exist", async () => {
        visorAnswers({ error: "Issue not found" }, 404);

        expect(await call("issue_detail", { issueId: "nope" })).toEqual({
            failed: true,
            text: "Visor answered 404: Issue not found",
        });
    });
});

describe("route_stats", () => {
    const stat = (route: string, requests: number, errorRate: number, p95: number) => ({
        ...numbers,
        method: "GET",
        route,
        requests,
        errorRate,
        p95,
    });

    async function order(sort?: string) {
        visorAnswers([
            stat("/busy", 1000, 0, 10),
            stat("/failing", 200, 0.5, 20),
            stat("/slow", 5, 1, 900),
        ]);
        const { routes } = (await read("route_stats", sort === undefined ? {} : { sort })) as {
            routes: { route: string }[];
        };
        return routes.map((entry) => entry.route);
    }

    it("puts the routes with the most failed requests first", async () => {
        expect(await order()).toEqual(["GET /failing", "GET /slow", "GET /busy"]);
        expect(await order("slow")).toEqual(["GET /slow", "GET /failing", "GET /busy"]);
        expect(await order("busy")).toEqual(["GET /busy", "GET /failing", "GET /slow"]);
    });

    it("shows twenty routes and says how many are left", async () => {
        visorAnswers(Array.from({ length: 25 }, (_, id) => stat(`/r${id}`, 25 - id, 0, 1)));
        const list = (await read("route_stats")) as { routes: unknown[]; notShown: number };

        expect(list.routes).toHaveLength(20);
        expect(list.notShown).toBe(5);
    });

    it("sums one route's chart into a few steps without losing a request", async () => {
        const series = Array.from({ length: 97 }, (_, id) => ({
            t: new Date(id * 900_000).toISOString(),
            requests: 2,
            errors: id === 96 ? 1 : 0,
            p50: 1,
            p95: id,
        }));
        const fetch = visorAnswers({ ...numbers, statuses: [], series, latencyBuckets: [] });
        const detail = (await read("route_stats", { route: "POST /pay/:id" })) as {
            route: string;
            overTime: { requests: number; errors: number; slowestP95: number }[];
        };

        expect(fetch.mock.calls[0]?.[0]).toBe(
            "https://visor.test/api/read/route?range=24h&method=POST&route=%2Fpay%2F%3Aid",
        );
        expect(detail.route).toBe("POST /pay/:id");
        expect(detail.overTime.length).toBeLessThanOrEqual(12);
        expect(detail.overTime.reduce((sum, step) => sum + step.requests, 0)).toBe(194);
        expect(detail.overTime.at(-1)).toMatchObject({ errors: 1, slowestP95: 96 });
        expect(detail).not.toHaveProperty("latencyBuckets");
    });

    it("says so when a route had no requests, instead of showing a healthy zero", async () => {
        visorAnswers({ ...numbers, requests: 0, statuses: [], series: [] });

        expect(await read("route_stats", { route: "GET /typo" })).toContain("No requests to GET");
        expect((await call("route_stats", { route: "/typo" })).failed).toBe(true);
    });
});

describe("recent_deploys", () => {
    it("shows the ten newest with their verdict", async () => {
        const deploy = (id: number) => ({
            id: `deploy-${id}`,
            version: `v${id}`,
            url: null,
            deployedAt: "2026-12-24T10:00:00.000Z",
            before: id === 0 ? numbers : null,
            after: id === 0 ? { ...numbers, errorRate: 0.4 } : null,
            verdict: id === 0 ? "WORSE" : "UNKNOWN",
            problems: id === 0 ? ["ERRORS"] : [],
            comparedUntil: null,
        });
        visorAnswers(Array.from({ length: 12 }, (_, id) => deploy(id)));
        const deploys = (await read("recent_deploys")) as unknown[];

        expect(deploys).toHaveLength(10);
        expect(deploys[0]).toEqual({
            version: "v0",
            url: null,
            deployedAt: "2026-12-24T10:00:00.000Z",
            before: { requests: 50, errorRate: 0.1, p95: 20 },
            after: { requests: 50, errorRate: 0.4, p95: 20 },
            verdict: "WORSE",
            problems: ["ERRORS"],
            comparedUntil: null,
        });
    });
});

describe("alerts", () => {
    it("keeps a long running alert apart from the ones that ended", async () => {
        const alert = (id: number, endedAt: string | null) => ({
            id: `alert-${id}`,
            kind: "ERROR_RATE",
            startedAt: `2026-12-24T10:${String(59 - id)}:00.000Z`,
            endedAt,
            value: 0.4,
            threshold: 0.05,
            windowMinutes: 5,
            issueCount: null,
            issues: [],
        });
        visorAnswers([
            ...Array.from({ length: 15 }, (_, id) => alert(id, "2026-12-24T11:00:00.000Z")),
            alert(20, null),
        ]);
        const { firing, ended } = (await read("alerts")) as {
            firing: { startedAt: string }[];
            ended: unknown[];
        };

        expect(firing.map((entry) => entry.startedAt)).toEqual(["2026-12-24T10:39:00.000Z"]);
        expect(ended).toHaveLength(10);
    });
});
