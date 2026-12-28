import type { RequestHandler } from "express";

import type { RequestEvent } from "@visorhq/contract";

import { randomUUID } from "node:crypto";

import { routeTemplate, watchRoute } from "./route.ts";

const CLIENT_CLOSED_REQUEST = 499; // nginx's code, because node still says 200 when nothing was sent

type RecordEvent = (event: RequestEvent) => void;

export type Clock = {
    wallClock: () => number;
    monotonic: () => bigint;
};

type RequestMiddlewareOptions = {
    record: RecordEvent;
    clock?: Clock;
};

export function createRequestMiddleware(options: RequestMiddlewareOptions): RequestHandler {
    const clock = options.clock ?? {
        wallClock: Date.now,
        monotonic: () => process.hrtime.bigint(),
    };

    return (req, res, next) => {
        const startMonotonic = clock.monotonic();
        const startedAt = clock.wallClock();
        let recorded = false;

        // finish covers a sent response, close covers a client that hung up
        const emitTelemetry = () => {
            if (recorded) {
                return;
            }
            recorded = true;
            res.off("finish", emitTelemetry);
            res.off("close", emitTelemetry);

            try {
                const endMonotonic = clock.monotonic();

                options.record({
                    id: randomUUID(),
                    startedAt,
                    route: routeTemplate(req),
                    method: req.method,
                    statusCode: res.headersSent ? res.statusCode : CLIENT_CLOSED_REQUEST,
                    durationUs: Math.round(Number(endMonotonic - startMonotonic) / 1000),
                });
            } catch (cause) {
                void cause;
            }
        };

        watchRoute(req);
        res.once("finish", emitTelemetry);
        res.once("close", emitTelemetry);

        next();
    };
}
