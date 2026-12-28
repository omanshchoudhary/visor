import type { Express } from "express";
import { once } from "node:events";
import { connect, type AddressInfo } from "node:net";
import request from "supertest";
import { describe, expect, it } from "vitest";

import type { RequestEvent } from "@visorhq/contract";

import { EXPRESS_VERSIONS, type ExpressLib } from "./express-versions.ts";
import { createRequestMiddleware, type Clock } from "./middleware.ts";
import { UNMATCHED_ROUTE } from "./route.ts";

const STARTED_AT = 1_700_000_000_000;

function fixedClock(readings: bigint[]): Clock {
    let index = 0;

    return {
        wallClock: () => STARTED_AT,
        monotonic: () => readings[index++] ?? 0n,
    };
}

describe.each(EXPRESS_VERSIONS)("createRequestMiddleware on %s", (_name, express: ExpressLib) => {
    async function collect(
        build: (app: Express) => void,
        path: string,
        options: { clock?: Clock; method?: "get" | "post" } = {},
    ): Promise<RequestEvent[]> {
        const app = express();
        const events: RequestEvent[] = [];
        let settle: (() => void) | undefined;
        const recorded = new Promise<void>((resolve) => {
            settle = resolve;
        });

        app.use(
            createRequestMiddleware({
                clock: options.clock,
                record: (event) => {
                    events.push(event);
                    settle?.();
                },
            }),
        );
        build(app);

        await request(app)[options.method ?? "get"](path);
        await recorded;

        return events;
    }

    it("records the template, method, status and duration", async () => {
        const events = await collect(
            (app) => {
                app.get("/users/:id", (_req, res) => {
                    res.sendStatus(200);
                });
            },
            "/users/42",
            { clock: fixedClock([0n, 12_500_000n]) },
        );

        expect(events).toEqual([
            {
                id: expect.any(String) as string,
                route: "/users/:id",
                method: "GET",
                statusCode: 200,
                durationUs: 12500,
                startedAt: STARTED_AT,
            },
        ]);
    });

    it("records a mounted route without the live id", async () => {
        const events = await collect((app) => {
            const projects = express.Router({ mergeParams: true });
            projects.get("/:projectId", (_req, res) => {
                res.sendStatus(200);
            });
            app.use("/api/orgs/:organizationId/projects", projects);
        }, "/api/orgs/0a9f1c3e/projects/7b2d");

        expect(events[0]?.route).toBe("/api/orgs/:organizationId/projects/:projectId");
    });

    it("records an unmatched request in one bucket", async () => {
        const events = await collect((app) => {
            app.get("/health", (_req, res) => {
                res.sendStatus(200);
            });
        }, "/nothing/here");

        expect(events[0]?.route).toBe(UNMATCHED_ROUTE);
        expect(events[0]?.statusCode).toBe(404);
    });

    it("records a failed request once with its status", async () => {
        const events = await collect((app) => {
            app.get("/users/:id", () => {
                throw new Error("boom");
            });
        }, "/users/42");

        expect(events).toHaveLength(1);
        expect(events[0]?.route).toBe("/users/:id");
        expect(events[0]?.statusCode).toBe(500);
    });

    it("keeps the mount path when a route in a mounted router fails", async () => {
        const events = await collect((app) => {
            const projects = express.Router({ mergeParams: true });
            projects.get("/:projectId", () => {
                throw new Error("boom");
            });
            app.use("/api/orgs/:organizationId/projects", projects);
        }, "/api/orgs/acme/projects/7b2d");

        expect(events[0]?.route).toBe("/api/orgs/:organizationId/projects/:projectId");
        expect(events[0]?.statusCode).toBe(500);
    });

    it("leaves the route readable for the host app", async () => {
        let seen: unknown;
        await collect((app) => {
            app.get("/users/:id", (req, res) => {
                seen = (req.route as { path: string }).path;
                res.sendStatus(200);
            });
        }, "/users/42");

        expect(seen).toBe("/users/:id");
    });

    it("records a request exactly once even though finish and close both fire", async () => {
        const events = await collect((app) => {
            app.get("/health", (_req, res) => {
                res.sendStatus(200);
            });
        }, "/health");
        await new Promise((resolve) => setTimeout(resolve, 50));

        expect(events).toHaveLength(1);
    });

    it.each([
        ["before any answer", false, 499],
        ["in the middle of an answer", true, 200],
    ])("records a client that hung up %s", async (_when, answerStarted, expected) => {
        const app = express();
        const recorded = new Promise<RequestEvent>((resolve) => {
            app.use(createRequestMiddleware({ record: resolve }));
        });
        const started = new Promise<void>((resolve) => {
            app.get("/export", (_req, res) => {
                if (answerStarted) res.write("first line");
                resolve();
            });
        });
        const server = app.listen(0);
        await once(server, "listening");
        const { port } = server.address() as AddressInfo;
        const client = connect(port, "127.0.0.1");
        client.write("GET /export HTTP/1.1\r\nHost: localhost\r\n\r\n");
        await started;
        client.destroy();

        expect(await recorded).toMatchObject({ route: "/export", statusCode: expected });
        server.close();
    });

    it("uses a real clock when none is given", async () => {
        const events = await collect((app) => {
            app.get("/health", (_req, res) => {
                res.sendStatus(200);
            });
        }, "/health");

        expect(events[0]?.durationUs).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(events[0]?.durationUs)).toBe(true);
        expect(events[0]?.startedAt).toBeGreaterThan(1_600_000_000_000);
    });

    it("keeps the method on a non GET request", async () => {
        const events = await collect(
            (app) => {
                app.post("/users", (_req, res) => {
                    res.sendStatus(201);
                });
            },
            "/users",
            { method: "post" },
        );

        expect(events[0]?.method).toBe("POST");
        expect(events[0]?.statusCode).toBe(201);
    });
});
