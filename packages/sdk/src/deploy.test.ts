import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { deployVersion, reportDeploy, type DeployReportOptions } from "./deploy.ts";

type Reply = number | { status: number; headers: Record<string, string> } | "hang" | "cut" | "half";
type Received = { method: string; path: string; key: string; body: unknown };

const servers: http.Server[] = [];
const children: ChildProcess[] = [];
const stops: (() => void)[] = [];

// stands in for the visor server, the last reply repeats
async function receiver(...replies: Reply[]) {
    const received: Received[] = [];
    let closed = 0;
    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
            const reply = replies[Math.min(received.length, replies.length - 1)] ?? 201;
            received.push({
                method: req.method ?? "",
                path: req.url ?? "",
                key: req.headers.authorization ?? "",
                body: JSON.parse(Buffer.concat(chunks).toString()),
            });

            if (reply === "hang") res.once("close", () => (closed += 1));
            else if (reply === "cut") req.socket.destroy();
            else if (reply === "half") {
                res.writeHead(201, { "content-length": "100" }).write("{");
                setTimeout(() => req.socket.destroy(), 20);
            } else if (typeof reply === "number") res.writeHead(reply).end("{}");
            else res.writeHead(reply.status, reply.headers).end("{}");
        });
    });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");

    return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        received,
        closed: () => closed,
    };
}

function report(url: string, overrides: Partial<DeployReportOptions> = {}) {
    const stop = reportDeploy({
        url,
        key: "visor_ingest_abc",
        version: "a1f9c2e",
        startDelayMs: 1,
        baseDelayMs: 1,
        ...overrides,
    });
    stops.push(stop);

    return stop;
}

const quiet = () => new Promise((resolve) => setTimeout(resolve, 150));

afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    for (const child of children.splice(0)) child.kill("SIGKILL");
    for (const server of servers.splice(0)) {
        server.closeAllConnections();
        server.close();
    }
});

describe("deployVersion", () => {
    it.each(["RENDER_GIT_COMMIT", "RAILWAY_GIT_COMMIT_SHA", "HEROKU_BUILD_COMMIT"])(
        "reads %s",
        (name) => {
            expect(deployVersion(undefined, { [name]: "a1f9c2e" })).toBe("a1f9c2e");
        },
    );

    it("prefers the version it is given", () => {
        expect(deployVersion("v1.4.0", { RENDER_GIT_COMMIT: "a1f9c2e" })).toBe("v1.4.0");
    });

    it("falls back to the host when the given version is blank", () => {
        expect(deployVersion("  ", { RENDER_GIT_COMMIT: "a1f9c2e" })).toBe("a1f9c2e");
    });

    it("finds nothing without a version", () => {
        expect(deployVersion(undefined, {})).toBeUndefined();
        expect(deployVersion("", { RENDER_GIT_COMMIT: " " })).toBeUndefined();
    });

    it("finds nothing when it is turned off", () => {
        expect(deployVersion(false, { RENDER_GIT_COMMIT: "a1f9c2e" })).toBeUndefined();
    });

    it("ignores a version that is not text", () => {
        expect(deployVersion(42 as unknown as string, {})).toBeUndefined();
    });

    it("trims and cuts what the server would refuse", () => {
        expect(deployVersion("  v1.4.0\n", {})).toBe("v1.4.0");
        expect(deployVersion("\0 v1\0 ", {})).toBe("v1");
        expect(deployVersion("a".repeat(150), {})).toBe("a".repeat(100));
        expect(deployVersion(`${"a".repeat(99)}😀`, {})).toBe(`${"a".repeat(99)}\uFFFD`);
    });
});

describe("reportDeploy", () => {
    it("sends the version once with the ingest key", async () => {
        const visor = await receiver(201);

        report(`${visor.url}/`);
        await vi.waitFor(() => expect(visor.received).toHaveLength(1));
        await quiet();

        expect(visor.received).toEqual([
            {
                method: "POST",
                path: "/api/deploys",
                key: "Bearer visor_ingest_abc",
                body: { version: "a1f9c2e" },
            },
        ]);
    });

    it("sends the version when the key was read from a file that ends in a newline", async () => {
        const visor = await receiver(201);

        report(visor.url, { key: "visor_ingest_abc\n" });
        await quiet();

        expect(visor.received.map((request) => request.key)).toEqual(["Bearer visor_ingest_abc"]);
    });

    it.each<[string, Reply]>([
        ["a 500", 500],
        ["a 429", 429],
        ["a cut connection", "cut"],
    ])("tries again after %s", async (_name, reply) => {
        const visor = await receiver(reply, 201);

        report(visor.url);
        await vi.waitFor(() => expect(visor.received).toHaveLength(2));
        await quiet();

        expect(visor.received).toHaveLength(2);
    });

    it("tries again when visor does not answer in time", async () => {
        const visor = await receiver("hang", 201);

        report(visor.url, { timeoutMs: 50 });

        await vi.waitFor(() => expect(visor.received).toHaveLength(2));
        expect(visor.closed()).toBe(1);
    });

    it("gives up after the retry budget", async () => {
        const visor = await receiver(503);

        report(visor.url, { maxRetries: 2 });
        await vi.waitFor(() => expect(visor.received).toHaveLength(3));
        await quiet();

        expect(visor.received).toHaveLength(3);
    });

    it.each([400, 401, 404])("does not retry a %i", async (status) => {
        const visor = await receiver(status);

        report(visor.url);
        await vi.waitFor(() => expect(visor.received).toHaveLength(1));
        await quiet();

        expect(visor.received).toHaveLength(1);
    });

    it("waits as long as Retry-After asks", async () => {
        const visor = await receiver({ status: 429, headers: { "retry-after": "1" } }, 201);

        report(visor.url);
        await vi.waitFor(() => expect(visor.received).toHaveLength(1));
        await quiet();
        expect(visor.received).toHaveLength(1);

        await vi.waitFor(() => expect(visor.received).toHaveLength(2), { timeout: 2000 });
    });

    it("gives up when Retry-After is long", async () => {
        const visor = await receiver({ status: 429, headers: { "retry-after": "3600" } });
        const timers = vi.spyOn(globalThis, "setTimeout");

        report(visor.url);
        await vi.waitFor(() => expect(visor.received).toHaveLength(1));
        await quiet();
        const longest = Math.max(...timers.mock.calls.map(([, ms]) => ms ?? 0));
        timers.mockRestore();

        expect(longest).toBeLessThan(3_600_000);
    });

    it("sends nothing when it is stopped before it starts", async () => {
        const visor = await receiver(201);

        report(visor.url, { startDelayMs: 20 })();
        await quiet();

        expect(visor.received).toHaveLength(0);
    });

    it("drops the request it is waiting on when it is stopped", async () => {
        const visor = await receiver("hang");

        const stop = report(visor.url);
        await vi.waitFor(() => expect(visor.received).toHaveLength(1));
        stop();
        await vi.waitFor(() => expect(visor.closed()).toBe(1));
        await quiet();

        expect(visor.received).toHaveLength(1);
    });

    it("does not retry once it is stopped", async () => {
        const visor = await receiver(500);

        const stop = report(visor.url, { baseDelayMs: 100 });
        await vi.waitFor(() => expect(visor.received).toHaveLength(1));
        stop();
        await quiet();

        expect(visor.received).toHaveLength(1);
    });

    it.each(["not a url", "ftp://visor.example"])("stays quiet about the url %s", async (url) => {
        const failures: unknown[] = [];
        const onFailure = (cause: unknown) => failures.push(cause);
        process.on("unhandledRejection", onFailure);

        expect(() => report(url)).not.toThrow();
        await quiet();
        process.off("unhandledRejection", onFailure);

        expect(failures).toEqual([]);
    });

    it("works where timers are plain numbers", async () => {
        const visor = await receiver(201);
        const real = globalThis.setTimeout;
        vi.stubGlobal("setTimeout", (run: () => void, ms: number) => Number(real(run, ms)));

        report(visor.url);
        await new Promise((resolve) => real(resolve, 150));
        vi.unstubAllGlobals();

        expect(visor.received).toHaveLength(1);
    });

    it("survives an answer that breaks off", async () => {
        const failures: unknown[] = [];
        const onFailure = (cause: unknown) => failures.push(cause);
        process.on("uncaughtException", onFailure);
        const visor = await receiver("half");

        report(visor.url);
        await vi.waitFor(() => expect(visor.received).toHaveLength(1));
        await quiet();
        process.off("uncaughtException", onFailure);

        expect(failures).toEqual([]);
        expect(visor.received).toHaveLength(1);
    });
});

// the default timeouts are far above the limits below, so waiting for visor would fail these
describe("a host process", () => {
    function host(url: string, script: string) {
        const child = spawn(
            process.execPath,
            [
                "--input-type=module",
                "--eval",
                `import { visor } from ${JSON.stringify(new URL("./visor.ts", import.meta.url).href)};
                const v = visor({ url: process.env.VISOR_URL, key: "k", version: "a1f9c2e" });
                ${script}`,
            ],
            {
                env: { ...process.env, VISOR_URL: url },
                stdio: ["ignore", "pipe", "inherit", "ipc"],
            },
        );
        children.push(child);

        return child;
    }

    async function exitOf(child: ChildProcess) {
        const start = performance.now();
        const [code, signal] = (await once(child, "exit")) as [number | null, string | null];

        return { code, signal, ms: performance.now() - start };
    }

    it("reports nothing when it ends right away", async () => {
        const visor = await receiver(201);

        const { code } = await exitOf(host(visor.url, ""));

        expect(code).toBe(0);
        expect(visor.received).toHaveLength(0);
    }, 15_000);

    it("ends by itself while visor hangs", async () => {
        const visor = await receiver("hang");
        const child = host(visor.url, `process.once("message", () => process.disconnect());`);
        await vi.waitFor(() => expect(visor.received).toHaveLength(1), { timeout: 8000 });

        child.send("end");
        const { code, ms } = await exitOf(child);

        expect(code).toBe(0);
        expect(ms).toBeLessThan(1000);
    }, 15_000);

    it("ends by itself while waiting to try a dead visor again", async () => {
        const child = host(
            "http://127.0.0.1:1",
            `setTimeout(() => { process.send("ending"); process.disconnect(); }, 1500);`,
        );
        await once(child, "message");

        const { code, ms } = await exitOf(child);

        expect(code).toBe(0);
        expect(ms).toBeLessThan(1000);
    }, 15_000);

    it("is not held long by a visor it can't reach", async () => {
        // the system drops new connections once a blocked server has a full backlog
        const blocked = spawn(
            process.execPath,
            [
                "--eval",
                `const server = require("node:net").createServer();
                server.listen({ port: 0, host: "127.0.0.1", backlog: 1 }, () => {
                    process.send(server.address().port, () => {
                        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
                    });
                });`,
            ],
            { stdio: ["ignore", "inherit", "inherit", "ipc"] },
        );
        children.push(blocked);
        const [port] = (await once(blocked, "message")) as [number];
        const fillers = Array.from({ length: 4 }, () =>
            net.connect(port, "127.0.0.1").on("error", () => undefined),
        );
        const child = host(
            `http://127.0.0.1:${port}`,
            `setTimeout(() => { process.send("ending"); process.disconnect(); }, 1500);`,
        );
        await once(child, "message");

        const { code, ms } = await exitOf(child);
        for (const filler of fillers) filler.destroy();

        expect(code).toBe(0);
        expect(ms).toBeLessThan(6000);
    }, 15_000);

    it("closes at once while visor hangs", async () => {
        const visor = await receiver("hang");
        const child = host(
            visor.url,
            `process.once("message", async () => {
                const start = performance.now();
                await v.close();
                process.send(performance.now() - start);
            });`,
        );
        await vi.waitFor(() => expect(visor.received).toHaveLength(1), { timeout: 8000 });

        child.send("close");
        const [closeMs] = (await once(child, "message")) as [number];
        await vi.waitFor(() => expect(visor.closed()).toBe(1));

        expect(closeMs).toBeLessThan(1000);
    }, 15_000);

    it("stops at once on SIGTERM while visor hangs", async () => {
        const visor = await receiver("hang");
        const child = host(visor.url, `process.once("message", () => undefined);`);
        await vi.waitFor(() => expect(visor.received).toHaveLength(1), { timeout: 8000 });

        child.kill("SIGTERM");
        const { signal, ms } = await exitOf(child);

        expect(signal).toBe("SIGTERM");
        expect(ms).toBeLessThan(1000);
    }, 15_000);
});
