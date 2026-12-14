import type { Express, NextFunction, Request, Response } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import type { ErrorEvent } from "@visorhq/contract";

import { createErrorHandler } from "./error-handler.ts";
import { EXPRESS_VERSIONS, type ExpressLib } from "./express-versions.ts";

function raise(value: unknown): never {
    throw value as Error;
}

const STARTED_AT = 1_700_000_000_000;

function handler(
    events: ErrorEvent[],
    record: (event: ErrorEvent) => void = (event) => events.push(event),
) {
    return createErrorHandler({
        record,
        clock: { wallClock: () => STARTED_AT },
    });
}

describe.each(EXPRESS_VERSIONS)("createErrorHandler on %s", (name, express: ExpressLib) => {
    function keep(status: number, body: unknown) {
        return (_error: unknown, _req: Request, res: Response, _next: NextFunction) => {
            res.status(status).json(body);
        };
    }

    async function run(
        build: (app: Express) => void,
        path: string,
        options: {
            record?: (event: ErrorEvent) => void;
            method?: "get" | "post";
            host?: (error: unknown, req: Request, res: Response, next: NextFunction) => void;
        } = {},
    ): Promise<{ events: ErrorEvent[]; status: number; body: unknown }> {
        const app = express();
        const events: ErrorEvent[] = [];

        build(app);
        app.use(handler(events, options.record ?? ((event) => events.push(event))));
        if (options.host) app.use(options.host);

        const response = await request(app)[options.method ?? "get"](path);

        return { events, status: response.status, body: response.body as unknown };
    }

    it("records a thrown route error with the template and a relative stack", async () => {
        const { events, status } = await run(
            (app) => {
                app.get("/users/:id", () => {
                    throw new Error("missing");
                });
            },
            "/users/42",
            { host: keep(500, { forwarded: true }) },
        );

        expect(status).toBe(500);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
            id: expect.any(String) as string,
            route: "/users/:id",
            method: "GET",
            type: "Error",
            message: "missing",
            startedAt: STARTED_AT,
        });
        expect(events[0]?.stack.includes(process.cwd())).toBe(false);
        expect(events[0]?.stack).toMatch(/error-handler\.test\.ts:\d+:\d+/);
        expect(events[0]?.stack.startsWith("Error: missing")).toBe(true);
    });

    it("records an error passed to next", async () => {
        const { events } = await run(
            (app) => {
                app.post("/users/:id", (_req, _res, next) => {
                    next(new TypeError("bad"));
                });
            },
            "/users/42",
            { method: "post" },
        );

        expect(events[0]).toMatchObject({
            route: "/users/:id",
            method: "POST",
            type: "TypeError",
            message: "bad",
        });
    });

    if (name === "express 5") {
        it("records a rejected async handler", async () => {
            const { events } = await run((app) => {
                app.get("/users/:id", async () => {
                    await Promise.resolve();
                    throw new Error("later");
                });
            }, "/users/42");

            expect(events[0]).toMatchObject({
                route: "/users/:id",
                method: "GET",
                type: "Error",
                message: "later",
            });
        });
    }

    it("lets the host error handler decide the response", async () => {
        const { status, body, events } = await run(
            (app) => {
                app.get("/checkout", () => {
                    throw new Error("nope");
                });
            },
            "/checkout",
            { host: keep(422, { kept: true }) },
        );

        expect(status).toBe(422);
        expect(body).toEqual({ kept: true });
        expect(events).toHaveLength(1);
    });

    it("leaves Express to answer 500 when the host has no handler", async () => {
        const { status, events } = await run((app) => {
            app.get("/checkout", () => {
                throw new Error("nope");
            });
        }, "/checkout");

        expect(status).toBe(500);
        expect(events).toHaveLength(1);
    });

    it("skips client errors and records 5xx", async () => {
        const app = express();
        const events: ErrorEvent[] = [];

        app.get("/missing", (_req, _res, next) => {
            next(Object.assign(new Error("missing"), { status: 404 }));
        });
        app.get("/bad", (_req, _res, next) => {
            next(Object.assign(new Error("bad json"), { statusCode: 400 }));
        });
        app.get("/down", (_req, _res, next) => {
            next(Object.assign(new Error("down"), { status: 503 }));
        });
        app.use(handler(events));

        expect((await request(app).get("/missing")).status).toBe(404);
        expect((await request(app).get("/bad")).status).toBe(400);
        expect((await request(app).get("/down")).status).toBe(503);
        expect(events.map((event) => event.message)).toEqual(["down"]);
    });

    it("records thrown non-errors with an empty stack", async () => {
        const strings = await run((app) => {
            app.get("/checkout", () => {
                raise("oops");
            });
        }, "/checkout");
        const objects = await run((app) => {
            app.get("/checkout", () => {
                raise({ code: 1 });
            });
        }, "/checkout");

        expect(strings.events[0]).toMatchObject({ type: "NonError", message: "oops", stack: "" });
        expect(objects.events[0]).toMatchObject({
            type: "NonError",
            message: '{"code":1}',
            stack: "",
        });
    });

    it("cuts a long message to 2000 characters", async () => {
        const { events } = await run((app) => {
            app.get("/checkout", () => {
                throw new Error("m".repeat(5000));
            });
        }, "/checkout");

        expect(events[0]?.message).toHaveLength(2000);
        expect(events[0]?.message).toBe("m".repeat(2000));
    });

    it("still responds when recording throws", async () => {
        const { status, body } = await run(
            (app) => {
                app.get("/checkout", () => {
                    throw new Error("nope");
                });
            },
            "/checkout",
            {
                host: keep(422, { kept: true }),
                record: () => {
                    throw new Error("recorder failed");
                },
            },
        );

        expect(status).toBe(422);
        expect(body).toEqual({ kept: true });
    });
});
