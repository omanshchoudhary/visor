import { describe, expect, it, vi } from "vitest";

import { EVENT_CONTRACT_VERSION, type ErrorEvent, type RequestEvent } from "@visorhq/contract";

import { createTransport, type TransportOptions } from "./transport.ts";

const events: RequestEvent[] = [
    {
        id: "event-1",
        route: "/users/:id",
        method: "GET",
        statusCode: 200,
        durationUs: 12500,
        startedAt: 1,
    },
];

function response(status: number, headers: Record<string, string> = {}): Response {
    return new Response(status === 204 ? null : "{}", { status, headers });
}

function setUp(responses: (Response | Error)[], overrides: Partial<TransportOptions> = {}) {
    const calls: { url: string; init: RequestInit }[] = [];
    let index = 0;

    const fetchImpl = vi.fn((url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: url instanceof Request ? url.url : url.toString(), init: init ?? {} });
        const next = responses[Math.min(index, responses.length - 1)];
        index += 1;

        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    }) as unknown as typeof fetch;

    const send = createTransport({
        url: "https://visor.example",
        key: "visor_ingest_abc",
        baseDelayMs: 1,
        fetchImpl,
        ...overrides,
    });

    return { send, calls, fetchImpl };
}

describe("createTransport", () => {
    it("posts the batch with the ingest key", async () => {
        const { send, calls } = setUp([response(202)]);

        await send({ events, errors: [] });

        expect(calls).toHaveLength(1);
        expect(calls[0]?.url).toBe("https://visor.example/api/ingest");
        expect(calls[0]?.init.method).toBe("POST");
        expect((calls[0]?.init.headers as Record<string, string>).authorization).toBe(
            "Bearer visor_ingest_abc",
        );
        expect(JSON.parse((calls[0]?.init.body as string) ?? "")).toEqual({
            version: EVENT_CONTRACT_VERSION,
            sentAt: expect.any(Number) as number,
            events,
        });
    });

    it("stamps every attempt with its own send time", async () => {
        vi.spyOn(Date, "now").mockReturnValueOnce(1000).mockReturnValueOnce(2000);
        const { send, calls } = setUp([response(500), response(202)]);

        await send({ events, errors: [] });
        vi.restoreAllMocks();

        const sentAt = calls.map(
            (call) => (JSON.parse(call.init.body as string) as { sentAt: number }).sentAt,
        );
        expect(sentAt).toEqual([1000, 2000]);
    });

    it("does not double the slash when the url ends with one", async () => {
        const { send, calls } = setUp([response(202)], { url: "https://visor.example/" });

        await send({ events, errors: [] });

        expect(calls[0]?.url).toBe("https://visor.example/api/ingest");
    });

    it("aborts a request that hangs", async () => {
        const { send, calls } = setUp([response(202)], { timeoutMs: 50 });

        await send({ events, errors: [] });

        expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    });

    it("retries a 500 and resolves when it works", async () => {
        const { send, calls } = setUp([response(500), response(202)]);

        await send({ events, errors: [] });

        expect(calls).toHaveLength(2);
    });

    it("retries a network error", async () => {
        const { send, calls } = setUp([new Error("ECONNREFUSED"), response(202)]);

        await send({ events, errors: [] });

        expect(calls).toHaveLength(2);
    });

    it("does not retry a bad key", async () => {
        const { send, calls } = setUp([response(401)]);

        await expect(send({ events, errors: [] })).rejects.toThrow("ingest failed: 401");
        expect(calls).toHaveLength(1);
    });

    it("does not retry a rejected payload", async () => {
        const { send, calls } = setUp([response(400)]);

        await expect(send({ events, errors: [] })).rejects.toThrow("ingest failed: 400");
        expect(calls).toHaveLength(1);
    });

    it("gives up after the retry budget", async () => {
        const { send, calls } = setUp([response(503)], { maxRetries: 2 });

        await expect(send({ events, errors: [] })).rejects.toThrow("ingest failed: 503");
        expect(calls).toHaveLength(3);
    });

    it("retries a 429", async () => {
        const { send, calls } = setUp([response(429), response(202)]);

        await send({ events, errors: [] });

        expect(calls).toHaveLength(2);
    });

    it("waits as long as a short Retry-After asks before retrying", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout"] });
        const { send, calls } = setUp([response(429, { "retry-after": "2" }), response(202)]);

        const sending = send({ events, errors: [] });
        await vi.advanceTimersByTimeAsync(1900);
        expect(calls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(200);
        await sending;
        vi.useRealTimers();

        expect(calls).toHaveLength(2);
    });

    it("pauses sending when a long Retry-After says the quota is used up", async () => {
        const onError = vi.fn();
        const quota = new Response(JSON.stringify({ error: "Daily event quota reached" }), {
            status: 429,
            headers: { "retry-after": "3600" },
        });
        const { send, calls } = setUp([quota], { onError });

        await expect(send({ events, errors: [] })).rejects.toThrow(
            "ingest failed: 429 Daily event quota reached",
        );
        await expect(send({ events, errors: [] })).rejects.toThrow("paused");
        await expect(send({ events, errors: [] })).rejects.toThrow("paused");

        expect(calls).toHaveLength(1);
        expect(onError).toHaveBeenCalledTimes(1);
    });

    it("sends again once the pause is over", async () => {
        const now = vi.spyOn(Date, "now").mockReturnValue(0);
        const { send, calls } = setUp([response(429, { "retry-after": "3600" }), response(202)]);

        await expect(send({ events, errors: [] })).rejects.toThrow();
        now.mockReturnValue(3_600_001);
        await send({ events, errors: [] });
        vi.restoreAllMocks();

        expect(calls).toHaveLength(2);
    });

    it("stops retrying once it is told to stop", async () => {
        let stopped = false;
        const { send, calls } = setUp([new Error("network down")], {
            isStopped: () => stopped,
            onError: undefined,
        });

        const sending = send({ events, errors: [] });
        stopped = true;

        await expect(sending).rejects.toThrow("closed before everything was sent");
        await expect(send({ events, errors: [] })).rejects.toThrow();
        expect(calls).toHaveLength(1);
    });

    it("reports a failure once per outage", async () => {
        const onError = vi.fn();
        const { send } = setUp([response(500)], { maxRetries: 0, onError });

        await expect(send({ events, errors: [] })).rejects.toThrow();
        await expect(send({ events, errors: [] })).rejects.toThrow();
        await expect(send({ events, errors: [] })).rejects.toThrow();

        expect(onError).toHaveBeenCalledTimes(1);
    });

    it("reports again after a recovery", async () => {
        const onError = vi.fn();
        const { send } = setUp([response(500), response(202), response(500)], {
            maxRetries: 0,
            onError,
        });

        await expect(send({ events, errors: [] })).rejects.toThrow();
        await send({ events, errors: [] });
        await expect(send({ events, errors: [] })).rejects.toThrow();

        expect(onError).toHaveBeenCalledTimes(2);
    });

    it("survives an onError that fails later", async () => {
        const unhandled = vi.fn();
        const others = process.listeners("unhandledRejection");
        process.removeAllListeners("unhandledRejection");
        process.on("unhandledRejection", unhandled);
        const onError = (): unknown => Promise.reject(new Error("host logger is down too"));
        const { send } = setUp([response(401)], { onError });

        await expect(send({ events, errors: [] })).rejects.toThrow("ingest failed: 401");
        await new Promise((resolve) => setTimeout(resolve, 10));
        process.off("unhandledRejection", unhandled);
        for (const other of others) process.on("unhandledRejection", other);

        expect(unhandled).not.toHaveBeenCalled();
    });

    it("sends errors when the list has items", async () => {
        const errorEvents: ErrorEvent[] = [
            {
                id: "err-1",
                route: "/checkout",
                method: "POST",
                type: "TypeError",
                message: "nope",
                stack: "TypeError: nope\n    at src/a.ts:1:1",
                startedAt: 2,
            },
        ];
        const { send, calls } = setUp([response(202)]);

        await send({ events: [], errors: errorEvents });

        expect(JSON.parse((calls[0]?.init.body as string) ?? "")).toEqual({
            version: EVENT_CONTRACT_VERSION,
            sentAt: expect.any(Number) as number,
            events: [],
            errors: errorEvents,
        });
    });

    it("omits the errors key when the list is empty", async () => {
        const { send, calls } = setUp([response(202)]);

        await send({ events, errors: [] });

        expect(JSON.parse((calls[0]?.init.body as string) ?? "")).not.toHaveProperty("errors");
    });
});
