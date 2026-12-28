import express, { type ErrorRequestHandler, type Express } from "express";
import type { Server } from "node:http";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ErrorEvent, RequestEvent } from "@visorhq/contract";

import { visor } from "./visor.ts";

const servers: Server[] = [];

async function listen(app: Express): Promise<string> {
    const server = app.listen(0);
    servers.push(server);
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    return `http://127.0.0.1:${port}`;
}

// stands in for the visor server, so the whole chain runs for real
type IngestBody = { events?: RequestEvent[]; errors?: ErrorEvent[] };

async function receiver(): Promise<{
    url: string;
    batches: RequestEvent[][];
    payloads: IngestBody[];
    keys: string[];
}> {
    const batches: RequestEvent[][] = [];
    const payloads: IngestBody[] = [];
    const keys: string[] = [];
    const app = express();

    app.use(express.json());
    app.post("/api/ingest", (req, res) => {
        const body = req.body as IngestBody;
        payloads.push(body);
        batches.push(body.events ?? []);
        keys.push(req.headers.authorization ?? "");
        res.sendStatus(202);
    });

    return { url: await listen(app), batches, payloads, keys };
}

afterEach(() => {
    for (const server of servers.splice(0)) {
        server.close();
    }
});

describe("visor", () => {
    it("delivers a recorded request to the ingest endpoint", async () => {
        const target = await receiver();
        const app = express();
        const middleware = visor({
            url: target.url,
            key: "visor_ingest_abc",
            batchSize: 1,
        });

        app.use(middleware);
        app.get("/users/:id", (_req, res) => {
            res.sendStatus(200);
        });

        await request(app).get("/users/42");
        await middleware.close();

        expect(target.batches.flat()).toHaveLength(1);
        expect(target.batches.flat()[0]).toMatchObject({
            route: "/users/:id",
            method: "GET",
            statusCode: 200,
        });
        expect(target.keys[0]).toBe("Bearer visor_ingest_abc");
    });

    it("never sends headers, cookies, bodies or query values", async () => {
        const target = await receiver();
        const app = express();
        const middleware = visor({
            url: target.url,
            key: "visor_ingest_abc",
            batchSize: 1,
        });

        app.use(middleware);
        app.use(express.json());
        app.post("/users/:id", (_req, res) => {
            res.sendStatus(200);
        });

        await request(app)
            .post("/users/42?token=secret-query")
            .set("Authorization", "Bearer secret-header")
            .set("Cookie", "session=secret-cookie")
            .send({ password: "secret-body" });
        await middleware.close();

        const events = target.batches.flat();
        expect(events).toHaveLength(1);
        expect(Object.keys(events[0] ?? {}).sort()).toEqual([
            "durationUs",
            "id",
            "method",
            "route",
            "startedAt",
            "statusCode",
        ]);
        expect(JSON.stringify(target.batches)).not.toMatch(/secret/);
    });

    it("sends what is left when it closes", async () => {
        const target = await receiver();
        const app = express();
        const middleware = visor({
            url: target.url,
            key: "visor_ingest_abc",
            batchSize: 50,
            flushIntervalMs: 60_000,
        });

        app.use(middleware);
        app.get("/health", (_req, res) => {
            res.sendStatus(200);
        });

        await request(app).get("/health");
        await request(app).get("/health");
        expect(target.batches).toHaveLength(0);

        await middleware.close();

        expect(target.batches.flat()).toHaveLength(2);
    });

    it("sends a thrown error on its own and omits errors from request batches", async () => {
        const target = await receiver();
        const app = express();
        const middleware = visor({
            url: target.url,
            key: "visor_ingest_abc",
            batchSize: 50,
            flushIntervalMs: 60_000,
        });

        app.use(middleware);
        app.get("/health", (_req, res) => {
            res.sendStatus(200);
        });
        app.get("/users/:id", () => {
            throw new Error("nope");
        });
        app.use(middleware.errorHandler());

        await request(app).get("/health");
        await request(app).get("/users/42");
        expect(target.payloads).toHaveLength(0);

        await middleware.close();

        const requests = target.payloads.filter((payload) => (payload.events?.length ?? 0) > 0);
        const errors = target.payloads.filter((payload) => (payload.errors?.length ?? 0) > 0);

        expect(requests).toHaveLength(1);
        expect(requests[0]).not.toHaveProperty("errors");
        expect(errors).toEqual([
            expect.objectContaining({
                events: [],
                errors: [
                    expect.objectContaining({
                        route: "/users/:id",
                        method: "GET",
                        type: "Error",
                        message: "nope",
                    }),
                ],
            }),
        ]);
    });

    it("scrubs captured errors before sending the ingest JSON", async () => {
        const target = await receiver();
        const app = express();
        const middleware = visor({
            url: target.url,
            key: "visor_ingest_abc",
            flushIntervalMs: 60_000,
        });
        let receivedOriginal = "";

        app.use(middleware);
        app.get("/login", () => {
            throw new Error("Invalid login for bob@example.test, password=hunter2");
        });
        app.use(middleware.errorHandler());
        const hostHandler: ErrorRequestHandler = (err, _req, res, _next) => {
            receivedOriginal = (err as Error).message;
            res.status(500).end();
        };
        app.use(hostHandler);

        await request(app).get("/login");
        await middleware.close();

        const sent = JSON.stringify(target.payloads);
        expect(receivedOriginal).toBe("Invalid login for bob@example.test, password=hunter2");
        expect(sent).not.toContain("bob@example.test");
        expect(sent).not.toContain("hunter2");
        expect(sent).toContain("[email]");
        expect(sent).toContain("password=[redacted]");
    });

    it.each([
        { url: undefined, key: "visor_ingest_abc" },
        { url: "https://visor.example", key: undefined },
        { url: "", key: "" },
    ])("turns itself off with a warning when url or key is missing", async (options) => {
        const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
        const signals = process.listenerCount("SIGTERM");
        const app = express();
        const v = visor(options);

        app.use(v);
        app.get("/ok", (_req, res) => {
            res.send("ok");
        });
        app.get("/boom", () => {
            throw new Error("boom");
        });
        app.use(v.errorHandler());
        const hostHandler: ErrorRequestHandler = (err, _req, res, _next) => {
            res.status(500).send((err as Error).message);
        };
        app.use(hostHandler);

        expect((await request(app).get("/ok")).text).toBe("ok");
        expect((await request(app).get("/boom")).text).toBe("boom");
        await v.close();

        expect(warn).toHaveBeenCalledOnce();
        expect(process.listenerCount("SIGTERM")).toBe(signals);
        warn.mockRestore();
    });

    it("keeps the host app alive when a route param holds half an emoji", async () => {
        const crashes: unknown[] = [];
        const onCrash = (error: unknown) => crashes.push(error);
        const others = process.listeners("uncaughtException");
        process.removeAllListeners("uncaughtException");
        process.on("uncaughtException", onCrash);

        try {
            const app = express();
            const v = visor({ url: "http://127.0.0.1:9", key: "k", maxRetries: 0 });
            const router = express.Router({ mergeParams: true });
            router.get("/card", (req, res) => {
                const params = req.params as Record<string, string>;
                params["name"] = (params["name"] ?? "").slice(0, 1);
                res.send("ok");
            });
            app.use(v);
            app.use("/users/:name", router);

            expect((await request(app).get("/users/%F0%9F%98%80/card")).text).toBe("ok");
            await new Promise((resolve) => setTimeout(resolve, 20));
            await v.close();
        } finally {
            process.off("uncaughtException", onCrash);
            for (const other of others) process.on("uncaughtException", other);
        }

        expect(crashes).toEqual([]);
    });

    it("names the redirect when the url is an old address, instead of blaming the key", async () => {
        const moved = express();
        moved.post("/api/ingest", (req, res) => {
            res.status(req.headers.authorization === undefined ? 401 : 202);
            res.json({ error: "Invalid ingest key" });
        });
        const target = await listen(moved);
        const old = express();
        old.use((req, res) => {
            res.redirect(308, `${target}${req.originalUrl}`);
        });
        const errors: string[] = [];
        const app = express();
        const middleware = visor({
            url: await listen(old),
            key: "visor_ingest_abc",
            batchSize: 1,
            onError: (error) => errors.push(error.message),
        });

        app.use(middleware);
        await request(app).get("/");
        await middleware.close();

        expect(errors).toEqual([
            `ingest failed: 401 Invalid ingest key, after a redirect to ${target}/api/ingest`,
        ]);
    });

    it("leaves the host app alone when visor is unreachable", async () => {
        const app = express();
        const middleware = visor({
            url: "http://127.0.0.1:1",
            key: "visor_ingest_abc",
            batchSize: 1,
            maxRetries: 0,
        });

        app.use(middleware);
        app.get("/users/:id", (_req, res) => {
            res.json({ ok: true });
        });

        const first = await request(app).get("/users/1");
        const second = await request(app).get("/users/2");

        expect(first.status).toBe(200);
        expect(second.status).toBe(200);
        await expect(middleware.close()).resolves.toBeUndefined();
    });
});

describe("visor on a new deploy", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout"] });
        vi.stubEnv("RENDER_GIT_COMMIT", "a1f9c2e");
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
    });

    async function deployReceiver(status = 201) {
        const versions: string[] = [];
        const app = express();
        app.use(express.json());
        app.post("/api/deploys", (req, res) => {
            versions.push((req.body as { version: string }).version);
            res.set("Retry-After", "0").sendStatus(status);
        });

        return { url: await listen(app), versions };
    }

    async function startUp() {
        await vi.advanceTimersByTimeAsync(1000);
        vi.useRealTimers();
        await new Promise((resolve) => setTimeout(resolve, 100));
    }

    it.each([
        ["the commit the host sets", undefined, ["a1f9c2e"]],
        ["the version it is given", "v1.4.0", ["v1.4.0"]],
        ["nothing when it is turned off", false as const, []],
    ])("reports %s", async (_name, version, expected) => {
        const target = await deployReceiver();

        const v = visor({ url: target.url, key: "visor_ingest_abc", version });
        await startUp();
        await v.close();

        expect(target.versions).toEqual(expected);
    });

    it("reports nothing when there is no version", async () => {
        vi.stubEnv("RENDER_GIT_COMMIT", undefined);
        const target = await deployReceiver();

        const v = visor({ url: target.url, key: "visor_ingest_abc" });
        await startUp();
        await v.close();

        expect(target.versions).toEqual([]);
    });

    it.each([401, 404, 500])("keeps a %i on the deploy away from onError", async (status) => {
        const onError = vi.fn();
        const target = await deployReceiver(status);

        const v = visor({ url: target.url, key: "visor_ingest_abc", maxRetries: 0, onError });
        await startUp();
        await v.close();

        expect(target.versions).toHaveLength(1);
        expect(onError).not.toHaveBeenCalled();
    });

    it("reports nothing once it is closed", async () => {
        const target = await deployReceiver();

        const v = visor({ url: target.url, key: "visor_ingest_abc" });
        await v.close();
        await startUp();

        expect(target.versions).toEqual([]);
    });
});

describe("visor on shutdown", () => {
    let saved: NodeJS.SignalsListener[] = [];

    // the test runner has its own SIGTERM listeners, take them out so counts are ours
    beforeEach(() => {
        saved = process.listeners("SIGTERM");
        process.removeAllListeners("SIGTERM");
    });

    afterEach(() => {
        process.removeAllListeners("SIGTERM");
        for (const listener of saved) process.on("SIGTERM", listener);
        vi.restoreAllMocks();
    });

    async function queued(target: { url: string }) {
        const app = express();
        const middleware = visor({
            url: target.url,
            key: "visor_ingest_abc",
            batchSize: 50,
            flushIntervalMs: 60_000,
        });

        app.use(middleware);
        app.get("/health", (_req, res) => {
            res.sendStatus(200);
        });
        await request(app).get("/health");

        return middleware;
    }

    it("sends what is queued and re-raises the signal when the host has no handler", async () => {
        const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
        const target = await receiver();
        await queued(target);

        process.emit("SIGTERM", "SIGTERM");

        await vi.waitFor(() => {
            expect(kill).toHaveBeenCalledWith(process.pid, "SIGTERM");
        });
        expect(target.batches.flat()).toHaveLength(1);
    });

    it("sends what is queued and leaves the exit to the host handler", async () => {
        const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
        const target = await receiver();
        process.on("SIGTERM", () => undefined);
        await queued(target);

        process.emit("SIGTERM", "SIGTERM");

        await vi.waitFor(() => {
            expect(target.batches.flat()).toHaveLength(1);
        });
        expect(kill).not.toHaveBeenCalled();
    });

    it("has sent everything by the time a host handler finishes closing it", async () => {
        const target = await receiver();
        const middleware = await queued(target);
        let sentWhenClosed: number | undefined;
        process.on("SIGTERM", () => {
            void middleware.close().then(() => {
                sentWhenClosed = target.batches.flat().length;
            });
        });

        process.emit("SIGTERM", "SIGTERM");

        await vi.waitFor(() => {
            expect(sentWhenClosed).toBe(1);
        });
    });

    it("keeps recording after the signal until a host that handles it closes", async () => {
        const target = await receiver();
        process.on("SIGTERM", () => undefined);
        const app = express();
        const middleware = visor({
            url: target.url,
            key: "visor_ingest_abc",
            flushIntervalMs: 60_000,
        });
        app.use(middleware);
        app.get("/slow", (_req, res) => {
            process.emit("SIGTERM", "SIGTERM");
            setTimeout(() => res.sendStatus(200), 20);
        });

        await request(app).get("/slow");
        await middleware.close();

        expect(target.batches.flat()).toEqual([
            expect.objectContaining({ route: "/slow", statusCode: 200 }),
        ]);
    });

    it("leaves the exit to a host handler that was added first and runs once", async () => {
        const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
        const target = await receiver();
        process.once("SIGTERM", () => undefined);
        await queued(target);

        process.emit("SIGTERM", "SIGTERM");

        await vi.waitFor(() => {
            expect(target.batches.flat()).toHaveLength(1);
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(kill).not.toHaveBeenCalled();
    });

    it("waits for every visor in the process before it exits", async () => {
        const target = await receiver();
        let sentAtExit: number | undefined;
        vi.spyOn(process, "kill").mockImplementation(() => {
            sentAtExit ??= target.batches.flat().length;
            return true;
        });
        const idle = { url: target.url, key: "visor_ingest_abc", flushIntervalMs: 60_000 };
        visor(idle);
        await queued(target);
        visor(idle);

        process.emit("SIGTERM", "SIGTERM");

        await vi.waitFor(() => {
            expect(sentAtExit).toBe(1);
        });
    });

    it("reports no deploy after the signal when the host is still finishing", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout"] });
        const reported = vi.fn();
        const app = express();
        app.post("/api/deploys", (_req, res) => {
            reported();
            res.sendStatus(201);
        });
        process.on("SIGTERM", () => undefined);
        visor({ url: await listen(app), key: "visor_ingest_abc", version: "a1f9c2e" });

        process.emit("SIGTERM", "SIGTERM");
        await vi.advanceTimersByTimeAsync(1000);
        vi.useRealTimers();
        await new Promise((resolve) => setTimeout(resolve, 100));

        expect(reported).not.toHaveBeenCalled();
    });

    it("gives up on a hung visor and still exits", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout"] });
        const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
        const hung = express();
        hung.post("/api/ingest", () => undefined);
        const url = await listen(hung);
        await queued({ url });

        process.emit("SIGTERM", "SIGTERM");
        await vi.advanceTimersByTimeAsync(2000);
        vi.useRealTimers();

        expect(kill).toHaveBeenCalledWith(process.pid, "SIGTERM");
    });

    it("gives up closing after 10 seconds when visor hangs", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const hung = express();
        hung.post("/api/ingest", () => undefined);
        const middleware = await queued({ url: await listen(hung) });
        let closed = false;

        const closing = middleware.close().then(() => {
            closed = true;
        });
        await vi.advanceTimersByTimeAsync(9_900);
        expect(closed).toBe(false);
        await vi.advanceTimersByTimeAsync(200);
        await closing;
        vi.useRealTimers();

        expect(closed).toBe(true);
    });

    it("stops listening once closed", async () => {
        const middleware = await queued(await receiver());
        expect(process.listenerCount("SIGTERM")).toBe(1);

        await middleware.close();

        expect(process.listenerCount("SIGTERM")).toBe(0);
    });

    it("adds no listener when flushOnExit is off", () => {
        visor({ url: "http://127.0.0.1:1", key: "visor_ingest_abc", flushOnExit: false });

        expect(process.listenerCount("SIGTERM")).toBe(0);
    });
});
